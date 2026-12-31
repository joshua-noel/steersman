import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, beforeEach, test } from "node:test";
import type { Agent } from "./bus.ts";

const root = mkdtempSync(join(tmpdir(), "steersman-notices-"));
process.env.STEERSMAN_DIR = join(root, "data");
// Loaded after STEERSMAN_DIR is set: bus.ts reads it once.
const { clearNotice, leaveNotice, listNotices } = await import("./notices.ts");
after(() => rmSync(root, { recursive: true, force: true }));
beforeEach(() => rmSync(process.env.STEERSMAN_DIR as string, { recursive: true, force: true }));

const chat = (id: string, project: string): Agent => {
	mkdirSync(join(root, project, ".git"), { recursive: true });
	return { sessionId: id, pid: 0, rexBlock: null, cwd: join(root, project), title: id, goal: "", plan: [], jobs: [], updatedAt: 0 };
};

test("notices stay after the chat has closed, by project, until cleared", t => {
	t.mock.timers.enable({ apis: ["Date"], now: 1000 });
	const map = chat("map-chat", "island");
	const first = leaveNotice(map, { text: "Map is\nready\x1b[31m", link: "http://localhost:5173/map" });
	t.mock.timers.tick(1000);
	leaveNotice(chat("shop-chat", "shop"), { text: "Shop is ready" });
	t.mock.timers.tick(1000);
	leaveNotice(map, { text: "Menu is ready" });
	assert.deepEqual(listNotices().map(n => [n.projectName, n.text, n.link]), [["island", "Menu is ready", undefined], ["island", "Map is ready", "http://localhost:5173/map"], ["shop", "Shop is ready", undefined]]);
	clearNotice(first.id);
	clearNotice("../../x");
	assert.equal(listNotices().length, 2);
});

test("only web links are taken", () => {
	const c = chat("chat-1", "shop");
	for (const link of ["file:///etc/passwd", "javascript:alert(1)", "localhost:3000", "--help", "/tmp/a.sh", "vscode://x"]) assert.throws(() => leaveNotice(c, { text: "x", link }), /http or https/, link);
	assert.throws(() => leaveNotice(c, { text: " \n" }), /empty/);
	assert.throws(() => leaveNotice(c, { text: "x".repeat(301) }), /301 characters/);
	assert.equal(listNotices().length, 0);
	assert.equal(leaveNotice(c, { text: "x", link: "" }).link, undefined);
});

test("a chat updates its own notice, not another chat's, and cannot flood the pane", () => {
	const a = chat("chat-a", "shop");
	const n = leaveNotice(a, { text: "Ready", link: "http://localhost:1/" });
	leaveNotice(a, { text: "The server stopped", replaces: n.id });
	assert.deepEqual(listNotices().map(x => [x.id, x.text, x.link]), [[n.id, "The server stopped", undefined]]);
	assert.throws(() => leaveNotice(chat("chat-b", "shop"), { text: "x", replaces: n.id }), /another chat/);
	clearNotice(n.id);
	leaveNotice(a, { text: "Ready again", replaces: n.id });
	for (let i = 1; i < 10; i++) leaveNotice(a, { text: `n${i}` });
	assert.throws(() => leaveNotice(a, { text: "one more" }), /10 open notices/);
	leaveNotice(a, { text: "still can update", replaces: listNotices()[0].id });
	leaveNotice(chat("chat-b", "shop"), { text: "others still can" });
	assert.equal(listNotices().length, 11);
});
