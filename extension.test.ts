// Runs the omp extension against a stand-in for omp, so its rules do not depend on what a model does.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, beforeEach, type TestContext, test } from "node:test";
import type { Agent, Message } from "./bus.ts";

const root = mkdtempSync(join(tmpdir(), "steersman-ext-"));
process.env.STEERSMAN_DIR = join(root, "data");
// Loaded after STEERSMAN_DIR is set: bus.ts reads it once, and tests must not touch real chats.
const bus = await import("./bus.ts");
const { default: steersman } = await import("./extension.ts");
after(() => rmSync(root, { recursive: true, force: true }));
beforeEach(() => rmSync(process.env.STEERSMAN_DIR as string, { recursive: true, force: true }));
mkdirSync(join(root, "repo", ".git"), { recursive: true });
const cwd = join(root, "repo");

type Handler = (event: Record<string, unknown>, ctx: unknown) => Promise<unknown>;
type Tool = { name: string; execute: (...args: unknown[]) => Promise<{ content: { text: string }[] }> };

/** One omp chat. `idle` and `jobs` are what omp would report; `sent` is what the extension gave it to do. */
function fakeOmp(t: TestContext, id: string) {
	t.mock.timers.enable({ apis: ["setInterval", "Date"], now: Date.now() });
	const on = new Map<string, Handler[]>();
	const tools = new Map<string, Tool>();
	const o = { idle: true, session: id, jobs: [] as string[], sent: [] as string[], aborted: 0, cancelled: [] as string[] };
	const any = (): unknown => new Proxy(() => any(), { get: () => any() });
	steersman({
		zod: any(),
		setLabel() {},
		on: (name: string, h: Handler) => on.set(name, [...(on.get(name) ?? []), h]),
		registerTool: (tool: Tool) => tools.set(tool.name, tool),
		registerCommand() {},
		registerTodoBackend() {},
		getSessionName: () => id,
		sendMessage() {},
		sendUserMessage: (text: string) => o.sent.push(text),
		pi: { settings: {} },
	} as never);
	const ctx = {
		agent: { kind: "main" },
		cwd,
		hasUI: false,
		sessionManager: { getSessionId: () => o.session },
		setInterval,
		isIdle: () => o.idle,
		hasPendingMessages: () => false,
		abort: () => o.aborted++,
		getAsyncJobSnapshot: () => ({ running: o.jobs.map(j => ({ id: j, label: j })) }),
		cancelAsyncJob: (j: string) => o.cancelled.push(j),
	};
	const emit = async (type: string, event: Record<string, unknown> = {}) => {
		let result: unknown;
		for (const h of on.get(type) ?? []) result = (await h({ type, messages: [], ...event }, ctx)) ?? result;
		return result;
	};
	const call = async (name: string, params: object) => (await (tools.get(name) as Tool).execute("call", params, undefined, undefined, ctx)).content[0].text;
	return { ...ctx, o, emit, call, seconds: (n: number) => t.mock.timers.tick(n * 1000) };
}
function asker(): Agent {
	const a: Agent = { sessionId: "asker-000001", pid: process.pid, rexBlock: null, cwd, title: "asker", goal: "", plan: [], jobs: [], beats: true, updatedAt: 0 };
	bus.saveAgent(a);
	return a;
}
const ask = async (from: Agent, to: string, text = "question") => (await bus.send(from, bus.loadAgent(to) as Agent, text, async () => assert.fail("same project"))).id;

test("a question is delivered, and only what answer_agent gets is sent back", async t => {
	const chat = fakeOmp(t, "chat-aaaa01");
	await chat.emit("session_start");
	const me = asker();
	const id = await ask(me, "chat-aaaa01");
	chat.seconds(1);
	assert.equal(chat.o.sent.length, 1);
	await chat.emit("before_agent_start", { prompt: chat.o.sent[0] });
	assert.match(await chat.call("answer_agent", { id: "deadbeef", answer: "for someone else" }), /nothing was sent/);
	assert.match(await chat.call("answer_agent", { id, answer: "42" }), /Sent/);
	assert.match(await chat.call("answer_agent", { id, answer: "again" }), /nothing was sent/);
	await chat.emit("agent_end", { messages: [{ role: "assistant", content: "private words" }] });
	assert.deepEqual(bus.takeReply(me.sessionId, id), { text: "42" });
	assert.equal(bus.takeReply(me.sessionId, id), undefined);
});

test("a turn that ends without an answer tells the sender so, but not while its job still runs", async t => {
	const chat = fakeOmp(t, "chat-aaaa02");
	await chat.emit("session_start");
	const me = asker();
	const id = await ask(me, "chat-aaaa02");
	chat.seconds(1);
	await chat.emit("before_agent_start", { prompt: chat.o.sent[0] });
	await chat.emit("agent_end", { willContinue: true, awaitingAsyncWork: true });
	assert.equal(bus.takeReply(me.sessionId, id), undefined);
	await chat.emit("agent_end");
	chat.seconds(20);
	assert.equal(bus.takeReply(me.sessionId, id), undefined);
	chat.seconds(12);
	assert.match(bus.takeReply(me.sessionId, id)?.refused ?? "", /without sending an answer/);
});

test("an agent woken after its turn, as the advisor does, can still answer, and its question can still be refused", async t => {
	const chat = fakeOmp(t, "chat-aaaa09");
	await chat.emit("session_start");
	const me = asker();
	const woken = async () => {
		const id = await ask(me, "chat-aaaa09");
		chat.seconds(1);
		await chat.emit("before_agent_start", { prompt: chat.o.sent.at(-1) });
		await chat.emit("agent_start");
		await chat.emit("agent_end");
		chat.seconds(10);
		await chat.emit("agent_start");
		chat.o.idle = false;
		chat.seconds(60);
		assert.equal(bus.takeReply(me.sessionId, id), undefined);
		return id;
	};
	const first = await woken();
	assert.match(await chat.call("answer_agent", { id: first, answer: "7" }), /Sent/);
	chat.o.idle = true;
	await chat.emit("agent_end");
	assert.deepEqual(bus.takeReply(me.sessionId, first), { text: "7" });
	const second = await woken();
	bus.setPaused(true);
	chat.seconds(1);
	assert.match(bus.takeReply(me.sessionId, second)?.refused ?? "", /stopped/);
});

test("stop and the time limit refuse the question and tell the agent, but never interrupt the chat", async t => {
	for (const how of ["stop", "time"]) {
		t.mock.timers.reset();
		const id = `chat-${how}01`;
		const chat = fakeOmp(t, id);
		await chat.emit("session_start");
		const me = asker();
		const asked = await ask(me, id);
		chat.seconds(1);
		await chat.emit("before_agent_start", { prompt: chat.o.sent[0] });
		chat.o.jobs = ["a-job"];
		chat.o.idle = false;
		if (how === "stop") bus.setPaused(true);
		chat.seconds(how === "stop" ? 1 : 31 * 60);
		assert.equal(chat.o.aborted, 0);
		assert.deepEqual(chat.o.cancelled, []);
		assert.match(bus.takeReply(me.sessionId, asked)?.refused ?? "", how === "stop" ? /stopped work/ : /time limit/);
		assert.equal(chat.o.sent.length, 2);
		assert.match(chat.o.sent[1], new RegExp(`Stop working on message ${asked}`));
		assert.match(await chat.call("answer_agent", { id: asked, answer: "late" }), /nothing was sent/);
		await chat.emit("session_shutdown");
		bus.setPaused(false);
	}
});

test("the time limit does not touch work that goes on after an answer arrived", async t => {
	const chat = fakeOmp(t, "chat-aaaa10");
	await chat.emit("session_start");
	const other = asker();
	const sent = await bus.send(bus.loadAgent("chat-aaaa10") as Agent, other, "do this", async () => assert.fail("same project"));
	bus.answer(bus.takeNext(other.sessionId) as Message, { text: "done" });
	chat.seconds(1);
	assert.match(chat.o.sent[0], new RegExp(`<message ${sent.id}>`));
	await chat.emit("before_agent_start", { prompt: chat.o.sent[0] });
	await chat.emit("agent_start");
	chat.o.idle = false;
	chat.seconds(31 * 60);
	assert.equal(chat.o.aborted, 0);
	assert.equal(chat.o.sent.length, 1);
});

test("work given up before omp took it up is withdrawn, never by stopping a turn", async t => {
	const chat = fakeOmp(t, "chat-aaaa05");
	await chat.emit("session_start");
	const me = asker();
	const first = await ask(me, "chat-aaaa05");
	chat.seconds(1);
	chat.seconds(61);
	assert.match(bus.takeReply(me.sessionId, first)?.refused ?? "", /did not take up/);
	// The second one is dropped by Stop while the user's own prompt runs.
	const second = await ask(me, "chat-aaaa05");
	chat.seconds(1);
	await chat.emit("before_agent_start", { prompt: "the user's turn" });
	chat.o.idle = false;
	bus.setPaused(true);
	chat.seconds(1);
	assert.match(bus.takeReply(me.sessionId, second)?.refused ?? "", /stopped/);
	assert.equal(await chat.emit("before_agent_start", { prompt: "only the user" }), undefined);
	const both = (await chat.emit("before_agent_start", { prompt: `${chat.o.sent[1]}\n\nand the user's words` })) as { message: { content: string } };
	assert.match(both.message.content, new RegExp(`${second} was withdrawn`));
	assert.equal(chat.o.aborted, 0);
	assert.deepEqual(chat.o.cancelled, []);
	assert.match(await chat.call("answer_agent", { id: second, answer: "late" }), /nothing was sent/);
});

test("/new answers what the old conversation still owed and opens the new one", async t => {
	const chat = fakeOmp(t, "chat-aaaa06");
	await chat.emit("session_start");
	const me = asker();
	const id = await ask(me, "chat-aaaa06");
	chat.seconds(1);
	await chat.emit("before_agent_start", { prompt: chat.o.sent[0] });
	chat.o.session = "chat-bbbb06";
	await chat.emit("session_switch");
	assert.match(bus.takeReply(me.sessionId, id)?.refused ?? "", /moved on/);
	assert.equal(bus.loadAgent("chat-aaaa06")?.pid, 0);
	assert.equal(bus.loadAgent("chat-bbbb06")?.pid, process.pid);
	assert.match(await chat.call("answer_agent", { id, answer: "late" }), /nothing was sent/);
});

test("only a real direct message to another chat is redirected", async t => {
	const chat = fakeOmp(t, "chat-aaaa07");
	const blocked = async (toolName: string, input: object) => !!(await chat.emit("tool_call", { toolName, input }));
	for (const path of ["agent://123", "agent://123/Sub", "agent://123?progress"]) assert.equal(await blocked("write", { path }), true, path);
	for (const command of ["echo hi > agent://123", "echo hi >| agent://123", 'echo hi > "agent://123"', "echo hi | tee agent://123", `echo "it's ok" > "agent://123"`, "cat > a <<EOF\nx\nEOF\necho hi > agent://123", `cat "agent://12" > "agent://123"`]) assert.equal(await blocked("bash", { command }), true, command);
	for (const path of ["agent://Scout", "agent://3Reviewer", "notes.md"]) assert.equal(await blocked("write", { path }), false, path);
	for (const command of ["rg '=> agent://1' src", "cat > notes.md <<EOF\n> agent://12\nEOF", "echo hi > agent://3Reviewer", "cat agent://123", "tee x\ncat agent://123", `cat <<EOF${"\n".repeat(19_000)}`]) assert.equal(await blocked("bash", { command }), false, command);
});
