// Runs the omp extension against a stand-in for omp, so its rules do not depend on what a model does.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, beforeEach, type TestContext, test } from "node:test";
import type { Agent, Message } from "./bus.ts";

const root = mkdtempSync(join(tmpdir(), "steersman-ext-"));
process.env.STEERSMAN_DIR = join(root, "data");
process.env.STEERSMAN_ALERTS = "off";
// Loaded after STEERSMAN_DIR is set: bus.ts reads it once, and tests must not touch real chats.
const bus = await import("./bus.ts");
const { default: steersman } = await import("./extension.ts");
const { listNotices } = await import("./notices.ts");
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
	const o = { idle: true, session: id, jobs: [] as string[], recent: [] as object[], sent: [] as string[], aborted: 0, cancelled: [] as string[], closed: 0, later: async () => {}, shown: [] as string[], reviews: [] as unknown[], asked: [] as string[][], picks: [] as string[] };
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
		setTimeout: (act: () => Promise<void>) => (o.later = act),
		annotations: { open: async (r: { source: { diff: string } }) => {
				o.shown.push(r.source.diff);
				const next = o.reviews.shift();
				if (next instanceof Error) throw next;
				return next;
			} },
		ui: { select: async (_title: string, options: string[]) => (o.asked.push(options), o.picks.shift()) },
		isIdle: () => o.idle,
		hasPendingMessages: () => false,
		abort: () => o.aborted++,
		shutdown: () => o.closed++,
		getAsyncJobSnapshot: () => ({ running: o.jobs.map(j => ({ id: j, label: j, type: "task", status: "running", intent: `Doing ${j}`, startTime: 1 })), recent: o.recent }),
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

test("set_goal names the board's goals, links the chat to one and moves it", async t => {
	const project = join(root, "boarded");
	mkdirSync(join(project, ".git"), { recursive: true });
	mkdirSync(join(project, "docs"));
	writeFileSync(join(project, "docs", "board.md"), "## Next\n\n- Calendar\n- Studio\n\n## Doing\n\n## Done\n");
	const chat = fakeOmp(t, "chat-board01");
	await chat.emit("session_start");
	const card = () => bus.loadAgent("chat-board01")?.card;
	assert.match(await chat.call("set_goal", { goal: "g", folder: project }), /Next: Calendar; Studio.*board_goal/);
	assert.match(await chat.call("set_goal", { goal: "g", board_goal: "Film" }), /No single goal/);
	assert.equal(card(), undefined);
	assert.match(await chat.call("set_goal", { goal: "g", board_goal: "calendar", column: "doing" }), /"Calendar" on the board, now in doing/);
	assert.equal(card(), "Calendar");
	assert.equal(readFileSync(join(project, "docs", "board.md"), "utf8"), "## Next\n\n- Studio\n\n## Doing\n\n- Calendar\n\n## Done\n");
	assert.match(await chat.call("set_goal", { goal: "g", column: "Shipped" }), /not moved: The board has no column "Shipped"/);
	assert.equal(card(), "Calendar");
	await chat.call("set_goal", { goal: "g", board_goal: "" });
	assert.equal(card(), undefined);
});

test("notify_user leaves a notice under the project the chat works in, and says why when it cannot", async t => {
	const chat = fakeOmp(t, "chat-notice1");
	assert.match(await chat.call("notify_user", { text: "x" }), /Only the main chat/);
	await chat.emit("session_start");
	assert.match(await chat.call("notify_user", { text: "Ready", link: "localhost:3000" }), /No notice left: .*http/);
	const said = await chat.call("notify_user", { text: "Ready", link: "http://localhost:3000" });
	const [n, ...others] = listNotices();
	assert.ok(said.includes(n.id) && !others.length);
	assert.deepEqual([n.projectName, n.from, n.link], ["repo", "chat-notice1", "http://localhost:3000/"]);
});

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

test("review comments arrive as the user's words, also while messages are stopped or the chat works", async t => {
	const chat = fakeOmp(t, "chat-aaaa12");
	await chat.emit("session_start");
	bus.setPaused(true);
	chat.o.idle = false;
	bus.tellAsUser("chat-aaaa12", "please rename this");
	chat.seconds(1);
	assert.deepEqual(chat.o.sent, ["please rename this"]);
	chat.seconds(5);
	assert.equal(chat.o.sent.length, 1);
	bus.setPaused(false);
});

test("a reviewer closes after its answer, not before, and not once the user uses the chat", async t => {
	for (const used of [false, true]) {
		t.mock.timers.reset();
		process.env.STEERSMAN_REVIEWER = "1";
		const id = `chat-once${used ? 1 : 0}1`;
		const chat = fakeOmp(t, id);
		delete process.env.STEERSMAN_REVIEWER;
		for (const toolName of ["edit", "write", "bash", "eval", "ask_agent", "start_agent", "some_mcp_tool"]) assert.ok(await chat.emit("tool_call", { toolName, input: {} }), toolName);
		for (const toolName of ["read", "grep", "glob", "answer_agent"]) assert.equal(await chat.emit("tool_call", { toolName, input: {} }), undefined, toolName);
		await chat.emit("session_start");
		const asked = await ask(asker(), id);
		chat.seconds(1);
		await chat.emit("before_agent_start", { prompt: chat.o.sent[0] });
		if (used) await chat.emit("input", { text: "hello" });
		await chat.emit("agent_end");
		assert.equal(chat.o.closed, 0);
		await chat.emit("agent_start");
		await chat.call("answer_agent", { id: asked, answer: "one bug" });
		await chat.emit("agent_end");
		assert.equal(chat.o.closed, used ? 0 : 1);
		await chat.emit("session_shutdown");
	}
});

test("a review asked for through the pane passes on what to do with the findings", async t => {
	const chat = fakeOmp(t, "chat-aaaa13");
	await chat.emit("session_start");
	const reviewer = asker();
	await bus.send(bus.loadAgent("chat-aaaa13") as Agent, reviewer, "review", async () => assert.fail("same project"), bus.newMessageId(), "Check each finding first.");
	bus.answer(bus.takeNext(reviewer.sessionId) as Message, { text: "one bug" });
	chat.seconds(1);
	assert.match(chat.o.sent[0], /one bug[\s\S]*\[Check each finding first\.\]/);
});

test("the review screen: Esc loses nothing, a big change comes in parts, and all comments arrive once", async t => {
	const dir = join(root, "big");
	mkdirSync(dir);
	const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: dir });
	git("init", "-q", "-b", "main");
	git("commit", "-q", "--allow-empty", "-m", "x");
	for (let i = 0; i < 25; i++) writeFileSync(join(dir, `f${i}.txt`), "x\n");
	const author: Agent = { ...asker(), sessionId: "author-00001", cwd: dir };
	bus.saveAgent(author);
	const line = { kind: "diff", review: false, annotations: [{ scope: "line", path: "f0.txt", newLine: 1, rawLine: "+x", note: "why x?" }] };
	const file = { kind: "diff", review: false, annotations: [{ scope: "file", path: "f9.txt", note: "drop this" }] };
	const run = async (reviews: unknown[], picks: string[]) => {
		t.mock.timers.reset();
		process.env.STEERSMAN_REVIEW = author.sessionId;
		const omp = fakeOmp(t, "review-00001");
		await omp.emit("session_start");
		delete process.env.STEERSMAN_REVIEW;
		t.mock.timers.reset();
		Object.assign(omp.o, { reviews, picks });
		await omp.o.later();
		assert.equal(omp.o.closed, 1);
		assert.equal(bus.loadAgent("review-00001"), undefined, "a review is not a chat");
		return omp.o;
	};
	const all = await run([undefined, line, file], ["Go back to the review"]);
	assert.equal(all.shown.length, 3);
	assert.equal(all.shown[0], all.shown[1]);
	const text = bus.takeFromUser(author.sessionId) ?? "";
	assert.match(text, /f0\.txt:1\n> \+x\nwhy x\?/);
	assert.match(text, /f9\.txt\ndrop this/);
	assert.equal(bus.takeFromUser(author.sessionId), undefined);
	await run([undefined], ["Close without sending"]);
	assert.equal(bus.takeFromUser(author.sessionId), undefined);
	const skipped = await run([undefined, file], ["Go on to part 2, without comments on part 1"]);
	assert.deepEqual(skipped.asked[0], ["Go back to the review", "Go on to part 2, without comments on part 1", "Close without sending"]);
	assert.match(bus.takeFromUser(author.sessionId) ?? "", /drop this/);
	const some = await run([line, undefined], ["Send the 1 comment from the parts before"]);
	assert.equal(some.asked.length, 1);
	assert.match(bus.takeFromUser(author.sessionId) ?? "", /why x/);
	await run([line, new Error("No reviewable files")], []);
	assert.match(bus.takeFromUser(author.sessionId) ?? "", /why x/, "a part omp cannot show does not lose the others");
	const none = await run([new Error("No reviewable files"), new Error("No reviewable files")], ["OK"]);
	assert.deepEqual(none.asked, [["OK"]]);
	// While the user reads, the chat makes way for another one in the same Rex pane.
	const sameProject: Agent = { ...author, sessionId: "after-new-001", rexBlock: "block:1" };
	const otherProject: Agent = { ...author, sessionId: "other-proj-01", rexBlock: "block:1", cwd };
	for (const [next, gets] of [[sameProject, true], [otherProject, false]] as const) {
		bus.saveAgent({ ...author, rexBlock: "block:1", pid: 0 });
		bus.saveAgent(next);
		await run([line, file], ["OK"]);
		assert.equal(/why x/.test(bus.takeFromUser(next.sessionId) ?? ""), gets, next.sessionId);
		assert.equal(/why x/.test(bus.takeFromUser(author.sessionId) ?? ""), !gets);
		bus.saveAgent({ ...next, pid: 0 });
	}
	bus.saveAgent({ ...author, pid: 0 });
	const gone = await run([line, file], ["OK"]);
	assert.deepEqual(gone.asked, [["OK"]], "the user is told where the comments are");
	assert.match(bus.takeFromUser(author.sessionId) ?? "", /why x/);
});

test("subagents stay on the list when they finish, until the user asks for something new", async t => {
	const chat = fakeOmp(t, "chat-team-01");
	await chat.emit("session_start");
	const team = () => bus.loadAgent("chat-team-01")?.team?.map(h => `${h.id} ${h.state}`);
	chat.o.recent = [{ id: "Before", type: "task", status: "completed" }];
	chat.o.jobs = ["One", "Two", "Three"];
	chat.seconds(3);
	assert.deepEqual(team(), ["One running", "Two running", "Three running"]);
	chat.o.jobs = ["Three"];
	chat.o.recent = [{ id: "One", type: "task", status: "failed" }];
	chat.seconds(3);
	assert.deepEqual(team(), ["One failed", "Two done", "Three running"]);
	chat.o.recent = [];
	chat.seconds(3);
	assert.deepEqual(team(), ["One failed", "Two done", "Three running"]);
	await chat.emit("input", { source: "interactive", text: "next" });
	chat.seconds(3);
	assert.deepEqual(team(), ["Three running"]);
});

test("the pane follows the checkout a chat edits, not every note it writes elsewhere", async t => {
	const chat = fakeOmp(t, "chat-work-01");
	const two = join(root, "two");
	mkdirSync(join(two, ".git"), { recursive: true });
	await chat.emit("session_start");
	const work = () => bus.loadAgent("chat-work-01")?.work;
	const edit = (path: string, more: object = {}) => chat.emit("tool_result", { toolName: "write", input: { path }, isError: false, ...more });
	await edit(join(root, "loose.txt"));
	await edit("local://plan.md");
	await edit(join(two, "x.ts"), { isError: true });
	await edit(join(two, "x.ts"), { toolName: "read" });
	assert.equal(work(), undefined);
	await edit("src/a.ts");
	assert.equal(work(), cwd);
	await edit(join(two, "note.md"));
	await edit(join(cwd, "b.ts"));
	await edit(join(two, "note.md"));
	await edit(join(two, "c.ts"));
	assert.equal(work(), cwd);
	assert.deepEqual(bus.loadAgent("chat-work-01")?.touched, [cwd, two]);
	await chat.emit("tool_result", { toolName: "edit", input: { input: `@@:open ${join(two, "d.ts")}\n@@:find\nx` }, isError: false });
	assert.equal(work(), two);
	await chat.call("set_goal", { goal: "g", folder: cwd });
	assert.equal(work(), cwd);
	const three = join(root, "three");
	mkdirSync(join(three, ".git"), { recursive: true });
	assert.match(await chat.call("set_goal", { goal: "g", folder: three }), /Working in .*three/);
	await chat.call("set_goal", { goal: "g", folder: cwd });
	assert.deepEqual(bus.loadAgent("chat-work-01")?.touched, [two, three, cwd], "a folder it only named still counts as its own");
	assert.match(await chat.call("set_goal", { goal: "g", folder: root }), /not in a git repository/);
	assert.equal(work(), cwd);
	assert.equal(bus.projectOf(bus.loadAgent("chat-work-01") as Agent).key, bus.findProject({ ...asker(), cwd }).key);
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
