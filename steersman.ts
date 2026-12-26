// Command for people and for sandboxed agents.
//   node steersman.ts agents                     list open agents
//   node steersman.ts ask <agent> <text> --as <id>  (used by Codex) ask an agent and wait for the answer
//   node steersman.ts next                       go to the chat that has needed you longest
//   node steersman.ts stop | resume              stop or allow messages between agents
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { box, describeAgents, LIMITS, newMessageId, type Reply, setPaused, writeJson } from "./bus.ts";
import { goNext } from "./rex.ts";

const [command, ...rest] = process.argv.slice(2);
const as = rest.indexOf("--as");
const me = as >= 0 ? rest.splice(as, 2)[1] : undefined;

async function ask() {
	const [to, ...words] = rest;
	const text = words.join(" ");
	if (!me || !to || !text) throw new Error('Usage: node steersman.ts ask <agent> "<text>" --as <your id>');
	const id = newMessageId();
	// Only this agent's own "out" folder is writable from its sandbox. Its host (codex.ts) checks the
	// message, takes the sender from the folder, and delivers it.
	const out = join(box(me, "out"), `${id}.json`);
	writeJson(out, { id, to, text });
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
	else if (command === "next") console.log(await goNext());
	else if (command === "stop" || command === "resume") {
		setPaused(command === "stop");
		console.log(command === "stop" ? "Messages between agents are stopped." : "Messages between agents are allowed.");
	} else {
		console.log("Usage: node steersman.ts agents | ask <agent> <text> --as <id> | next | stop | resume");
		process.exitCode = command ? 1 : 0;
	}
} catch (e) {
	console.error(e instanceof Error ? e.message : e);
	process.exitCode = 1;
}
