// Command for people and for sandboxed agents.
//   node steersman.ts agents                     list open agents
//   node steersman.ts ask <agent> <text> --as <id>  (used by Codex) ask an agent and wait for the answer
//   node steersman.ts notify <text> [--link <url>] [--replaces <id>] --as <id>  (used by Codex) leave the user a notice
//   node steersman.ts notice <id>                (a click on a Mac notification) open the notice's link, or go to its chat
//   node steersman.ts next                       go to the chat that has needed you longest
//   node steersman.ts stop | resume              stop or allow messages between agents
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { box, describeAgents, LIMITS, listAgents, newMessageId, type Reply, setPaused, writeJson } from "./bus.ts";
import { listNotices } from "./notices.ts";
import { goNext, goToBlock } from "./rex.ts";

const [command, ...rest] = process.argv.slice(2);
const option = (name: string) => {
	const at = rest.indexOf(name);
	return at >= 0 ? rest.splice(at, 2)[1] : undefined;
};
const me = option("--as");

async function ask() {
	const [to, ...words] = rest;
	const text = words.join(" ");
	if (!me || !to || !text) throw new Error('Usage: node steersman.ts ask <agent> "<text>" --as <your id>');
	await throughHost(me, { to, text });
}
async function notify() {
	const notice = { link: option("--link"), replaces: option("--replaces"), text: rest.join(" ") };
	if (!me || !notice.text) throw new Error('Usage: node steersman.ts notify "<text>" [--link <url>] [--replaces <notice id>] --as <your id>');
	await throughHost(me, { notice });
}
/** The notice's link, or the chat that left it when it has none. */
async function openNotice(id: string) {
	const n = listNotices().find(x => x.id === id);
	// Not through Rex: outside one of its panes that takes seconds, and the click was on this computer.
	if (n?.link) return void execFileSync("open", [n.link]);
	// Rex first: going to the chat can take seconds after it is already in view.
	execFileSync("open", ["-b", "com.superlogical.rex"]);
	const block = listAgents().find(a => a.sessionId === n?.from)?.rexBlock;
	if (block) await goToBlock(block);
}
async function throughHost(me: string, request: object) {
	const id = newMessageId();
	// Only this agent's own "out" folder is writable from its sandbox. Its host (codex.ts) checks the
	// message, takes the sender from the folder, and delivers it.
	const out = join(box(me, "out"), `${id}.json`);
	writeJson(out, { id, ...request });
	const reply = join(box(me, "replies"), `${id}.json`);
	const end = Date.now() + LIMITS.waitMs;
	while (Date.now() < end) {
		if (existsSync(reply)) {
			const r = JSON.parse(readFileSync(reply, "utf8")) as Reply;
			writeJson(join(box(me, "out"), `${id}.read`), {});
			return console.log(r.refused ? `NOT SENT OR NOT ANSWERED: ${r.refused}` : r.text);
		}
		await sleep(400);
	}
	console.log("No answer yet. Carry on; the answer will arrive as a later message.");
}

try {
	if (command === "agents") console.log(describeAgents(me));
	else if (command === "ask") await ask();
	else if (command === "notify") await notify();
	else if (command === "notice") await openNotice(rest[0]);
	else if (command === "next") console.log(await goNext());
	else if (command === "stop" || command === "resume") {
		setPaused(command === "stop");
		console.log(command === "stop" ? "Messages between agents are stopped." : "Messages between agents are allowed.");
	} else {
		console.log("Usage: node steersman.ts agents | ask <agent> <text> --as <id> | notify <text> --as <id> | next | stop | resume");
		process.exitCode = command ? 1 : 0;
	}
} catch (e) {
	console.error(e instanceof Error ? e.message : e);
	process.exitCode = 1;
}
