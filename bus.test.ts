import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, beforeEach, test } from "node:test";
import type { Agent, Message } from "./bus.ts";

const root = mkdtempSync(join(tmpdir(), "steersman-"));
process.env.STEERSMAN_DIR = join(root, "data");
// Loaded after STEERSMAN_DIR is set: bus.ts reads it once, and tests must not touch real chats.
const bus = await import("./bus.ts");
after(() => rmSync(root, { recursive: true, force: true }));

const repo = (name: string) => {
	mkdirSync(join(root, name, ".git"), { recursive: true });
	mkdirSync(join(root, name, "src"), { recursive: true });
	return join(root, name);
};
const A = repo("alpha");
const B = repo("beta");
const outside = join(root, "nowhere");
mkdirSync(outside, { recursive: true });

function agent(id: string, cwd: string, extra: Partial<Agent> = {}): Agent {
	const a: Agent = { sessionId: `test-agent-${id}`, pid: process.pid, rexBlock: null, cwd, title: id, goal: "", plan: [], jobs: [], beats: true, updatedAt: 0, ...extra };
	bus.saveAgent(a);
	return a;
}
const never = async () => assert.fail("the user should not be asked");
beforeEach(() => rmSync(process.env.STEERSMAN_DIR as string, { recursive: true, force: true }));

test("agents in the same project talk freely, from any folder of it", async () => {
	const a = agent("aaaaa1", A);
	const b = agent("bbbbb1", join(A, "src"));
	const sent = await bus.send(a, b, "hello", never);
	assert.equal(sent.refused, undefined);
	const got = bus.takeNext(b.sessionId);
	assert.equal(got?.text, "hello");
	assert.equal(got?.fromName, "aaaaa1");
	bus.answer(got as NonNullable<typeof got>, { text: "hi" });
	assert.deepEqual(await bus.waitReply(a.sessionId, sent.id), { text: "hi" });
	assert.equal(bus.takeNext(b.sessionId), undefined);
});

test("a git worktree belongs to its main repository", async () => {
	const wt = join(root, "elsewhere");
	mkdirSync(join(A, ".git", "worktrees", "wt"), { recursive: true });
	mkdirSync(wt, { recursive: true });
	writeFileSync(join(wt, ".git"), `gitdir: ${join(A, ".git", "worktrees", "wt")}\n`);
	writeFileSync(join(A, ".git", "worktrees", "wt", "gitdir"), `${join(wt, ".git")}\n`);
	assert.equal(bus.projectOf(agent("wtwtwt", wt)).key, bus.projectOf(agent("mainmm", A)).key);
});

test("another project asks the user once; yes is remembered for that direction only", async () => {
	const a = agent("aaaaa2", A);
	const b = agent("bbbbb2", B);
	let asked = 0;
	const yes = async () => (asked++, true);
	assert.equal((await bus.send(a, b, "one", yes)).refused, undefined);
	assert.equal((await bus.send(a, b, "two", never)).refused, undefined);
	assert.equal(asked, 1);
	await bus.send(b, a, "back", yes);
	assert.equal(asked, 2);
});

test("a no is not delivered and is not asked again", async () => {
	const c = agent("ccccc3", repo("gamma"));
	const b = agent("bbbbb3", B);
	assert.match((await bus.send(c, b, "x", async () => false)).refused ?? "", /did not allow/);
	assert.match((await bus.send(c, b, "x", never)).refused ?? "", /did not allow/);
	assert.equal(bus.takeNext(b.sessionId), undefined);
});

test("chats outside any project are not one shared project", async () => {
	const a = agent("aaaaa4", outside);
	const b = agent("bbbbb4", outside);
	let asked = 0;
	await bus.send(a, b, "x", async () => (asked++, false));
	assert.equal(asked, 1);
	const named = agent("ddddd4", outside, { projectDir: A });
	assert.equal((await bus.send(named, agent("eeeee4", A), "x", never)).refused, undefined);
});

test("two agents, or a ring of three, cannot wait for each other for ever", async () => {
	const a = agent("aaaaa5", A, { waiting: ["test-agent-bbbbb5"] });
	const b = agent("bbbbb5", A, { waiting: ["test-agent-ccccc5"] });
	const c = agent("ccccc5", A);
	assert.match((await bus.send(b, a, "x", never)).refused ?? "", /waiting for your answer/);
	assert.match((await bus.send(c, a, "x", never)).refused ?? "", /waiting for your answer/);
	assert.equal((await bus.send(a, c, "x", never)).refused, undefined);
});

test("open questions and hourly messages are limited", async () => {
	const a = agent("aaaaa6", A);
	const b = agent("bbbbb6", A);
	for (let i = 0; i < bus.LIMITS.open; i++) assert.equal((await bus.send(a, b, "x", never)).refused, undefined);
	assert.match((await bus.send(a, b, "x", never)).refused ?? "", /unanswered/);
	for (let i = bus.LIMITS.open; i < bus.LIMITS.perPairPerHour; i++) {
		bus.answer(bus.takeNext(b.sessionId) as Message, { text: "ok" });
		assert.equal((await bus.send(a, b, "x", never)).refused, undefined);
	}
	assert.match((await bus.send(a, b, "x", never)).refused ?? "", /an hour/);
});

test("stop blocks messages, also when pressed while the user is being asked", async () => {
	const a = agent("aaaaa7", A);
	const b = agent("bbbbb7", B);
	const r = await bus.send(a, b, "x", async () => (bus.setPaused(true), true));
	assert.match(r.refused ?? "", /stopped/);
	bus.setPaused(false);
	assert.equal((await bus.send(a, b, "x", never)).refused, undefined);
});

test("closed agents are not found, and ids cannot leave the data folder", () => {
	agent("fffff8", A, { pid: 0 });
	assert.throws(() => bus.findAgent("fffff8"), /No open agent/);
	agent("ggggg8", A);
	assert.equal(bus.findAgent("GGGGG8").title, "ggggg8");
	assert.throws(() => bus.box("../../evil", "out"), /Bad agent id/);
	assert.equal(bus.loadAgent("../../evil"), undefined);
});

test("a forged .git file or a link does not make a folder part of another project", () => {
	const forged = join(root, "forged");
	mkdirSync(forged, { recursive: true });
	writeFileSync(join(forged, ".git"), `gitdir: ${join(A, ".git", "worktrees", "nope")}\n`);
	assert.notEqual(bus.projectOf(agent("forge9", forged)).key, bus.projectOf(agent("reala9", A)).key);
	symlinkSync(join(B, "src"), join(A, "link"), "junction");
	assert.equal(bus.projectOf(agent("linkk9", join(A, "link"))).key, bus.projectOf(agent("realb9", B)).key);
});

test("the project a host decided at the start is kept", () => {
	const a = agent("fixed1", B, { project: { key: "k", name: "n" } });
	assert.equal(bus.projectOf(a).key, "k");
});

test("a message id cannot be used twice", async () => {
	const a = agent("aaaa10", A);
	const b = agent("bbbb10", A);
	assert.equal((await bus.send(a, b, "x", never, "12345678")).refused, undefined);
	bus.answer(bus.takeNext(b.sessionId) as Message, { text: "ok" });
	assert.match((await bus.send(a, b, "y", never, "12345678")).refused ?? "", /already used/);
});

test("reusing the id of an open question does not free a place for another", async () => {
	const a = agent("aaaa13", A);
	const b = agent("bbbb13", A);
	for (let i = 0; i < bus.LIMITS.open; i++) await bus.send(a, b, "x", never, `1234567${i}`);
	assert.match((await bus.send(a, b, "", never, "12345670")).refused ?? "", /already used/);
	assert.match((await bus.send(a, b, "x", never)).refused ?? "", /unanswered/);
});

test("a question refused for a closed chat is gone when the chat opens again", async () => {
	const a = agent("aaaa14", A);
	const b = agent("bbbb14", A);
	await bus.send(a, b, "x", never);
	bus.saveAgent({ ...b, pid: 0 });
	bus.settleLost(a.sessionId);
	bus.saveAgent(b);
	assert.equal(bus.takeNext(b.sessionId), undefined);
});

test("a question taken back leaves no second answer", async () => {
	const a = agent("aaaa15", A);
	const b = agent("bbbb15", A);
	const sent = await bus.send(a, b, "x", never);
	bus.withdraw(a, sent.id, "not opened");
	assert.equal(bus.takeNext(b.sessionId), undefined);
	assert.deepEqual(bus.waitingReplies(a.sessionId), []);
	assert.equal(bus.openAsks(a.sessionId).length, 0);
});

test("a record that stopped being updated is closed, even if its process number is in use", () => {
	const a = agent("aaaa16", A, { beats: true });
	assert.equal(bus.isOpen(a), true);
	assert.equal(bus.isOpen({ ...a, updatedAt: Date.now() - 6 * 60_000 }), false);
});

test("every waiting question is answered when a chat closes", async () => {
	const a = agent("aaaa11", A);
	const b = agent("bbbb11", A);
	const one = await bus.send(a, b, "one", never);
	const two = await bus.send(a, b, "two", never);
	bus.takeNext(b.sessionId);
	bus.refuseAll(b.sessionId, "closed");
	for (const { id } of [one, two]) assert.deepEqual(bus.takeReply(a.sessionId, id), { refused: "closed" });
	assert.equal(bus.openAsks(a.sessionId).length, 0);
});

test("a chat that crashes does not leave its senders waiting", async () => {
	const a = agent("aaaa12", A);
	const b = agent("bbbb12", A);
	const sent = await bus.send(a, b, "x", never);
	bus.takeNext(b.sessionId);
	bus.settleLost(a.sessionId);
	assert.equal(bus.takeReply(a.sessionId, sent.id), undefined);
	bus.saveAgent({ ...b, pid: 0 });
	bus.settleLost(a.sessionId);
	assert.match(bus.takeReply(a.sessionId, sent.id)?.refused ?? "", /closed before answering/);
});

test("escape sequences in agents' text are removed", () => {
	assert.equal(bus.plain("a\x1b[2Jb\x1b]0;title\x07c\rd\ne"), "abcd\ne");
});

test("a chat still on the old version is refused at once instead of swallowing messages", async () => {
	const a = agent("aaaa17", A);
	const b = agent("bbbb17", A, { beats: undefined });
	assert.match((await bus.send(a, b, "x", never)).refused ?? "", /restart that chat/);
	assert.equal(bus.openAsks(a.sessionId).length, 0);
});

test("open questions survive when the log is rotated", async () => {
	const a = agent("aaaa18", A);
	const b = agent("bbbb18", A);
	const sent = await bus.send(a, b, "still open", never);
	appendFileSync(join(process.env.STEERSMAN_DIR as string, "mail", "log.jsonl"), `${JSON.stringify({ id: "filler00", type: "reply", text: "x".repeat(5 << 20) })}\n`);
	await bus.send(b, agent("cccc18", A), "next entry rotates", never);
	assert.deepEqual(bus.openAsks(a.sessionId).map(e => e.id), [sent.id]);
	bus.settleLost(a.sessionId);
	bus.saveAgent({ ...b, pid: 0 });
	bus.settleLost(a.sessionId);
	assert.match(bus.takeReply(a.sessionId, sent.id)?.refused ?? "", /closed before answering/);
});

test("what the user wrote for a chat waits for it, in order, and is taken once", () => {
	const a = agent("aaaa19", A, { pid: 0 });
	bus.tellAsUser(a.sessionId, "first");
	const later = Date.now() + 5;
	while (Date.now() < later);
	bus.tellAsUser(a.sessionId, "second");
	assert.deepEqual([bus.takeFromUser(a.sessionId), bus.takeFromUser(a.sessionId), bus.takeFromUser(a.sessionId)], ["first", "second", undefined]);
});
