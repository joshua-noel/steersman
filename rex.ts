// What steersman asks of Rex: each agent's status, and moving the user to a chat.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { type Agent, listAgents, nameOf } from "./bus.ts";
import { REX } from "./start.ts";

export type RexStatus = { state: string; kind?: string; msg?: string; updated_at?: string };

const rexPath = REX();
/** Opens a web address in the user's browser. Throws when it cannot. */
export async function openPage(url: string) {
	const run = promisify(execFile);
	const options = { windowsHide: true, timeout: 8000 };
	try {
		// Rex opens it where the user sits, also when this runs on another computer.
		await run(rexPath, ["open", url], options);
	} catch {
		// Rex refuses while Remote Control is off in its settings.
		if (process.platform === "darwin") await run("open", [url], options);
		else if (process.platform === "win32") await run("rundll32", ["url.dll,FileProtocolHandler", url], options);
		else await run("xdg-open", [url], options);
	}
}
export function rex(args: string[], timeout = 8000): Promise<string> {
	const { promise, resolve } = Promise.withResolvers<string>();
	execFile(rexPath, args, { windowsHide: true, timeout, encoding: "utf8", maxBuffer: 4 << 20 }, (_e, out) => resolve(out ?? ""));
	return promise;
}
function parse<T>(raw: string): T | undefined {
	try {
		return JSON.parse(raw) as T;
	} catch {
		return undefined;
	}
}

/** `undefined`: Rex did not answer for this pane. */
export async function programStatus(block: string): Promise<RexStatus | undefined> {
	const raw = await rex(["block", "call", "-b", block, "program_status"]);
	if (!raw.trim()) return undefined;
	return parse<{ records?: RexStatus[] }>(raw)?.records?.find(r => r.state) ?? { state: "idle" };
}

/** Focuses the chat's pane and, when it lives in another Rex session, switches the app to that session. */
export async function goToBlock(block: string): Promise<string> {
	const where = parse<{ session_id?: string; block?: { window_id?: string } }>(await rex(["block", "inspect", block, "--json"]));
	if (!where?.session_id) return "That pane is gone.";
	await rex(["block", "focus", block]);
	const here = process.env.REX_BLOCK ? parse<{ session_id?: string }>(await rex(["block", "inspect", process.env.REX_BLOCK, "--json"]))?.session_id : undefined;
	if (here === where.session_id) return "";
	const apps = (parse<{ clients?: { client_id: string; info?: { kind?: string } }[] }>(await rex(["client", "ls", "--json"]))?.clients ?? []).filter(c => c.info?.kind === "app");
	if (apps.length !== 1) return "The chat is in another Rex session; switch to it there.";
	const args = ["-C", apps[0].client_id, "do", "session.select", `session_id=${where.session_id}`];
	if (where.block?.window_id) args.push(`window_id=${where.block.window_id}`);
	const { promise, resolve } = Promise.withResolvers<string>();
	execFile(rexPath, args, { windowsHide: true, timeout: 8000 }, e => resolve(e ? "The chat is in another Rex session. Rex needs Remote Control on to switch by itself." : ""));
	return promise;
}

/** Chats that need the user, longest waiting first. */
export function needsYou(agents: Agent[], status: (a: Agent) => RexStatus | undefined): Agent[] {
	const since = (a: Agent) => Date.parse(status(a)?.updated_at ?? "") || 0;
	return agents.filter(a => status(a)?.state === "blocked").sort((a, b) => since(a) - since(b));
}

export async function goNext(): Promise<string> {
	const agents = listAgents().filter(a => a.rexBlock);
	const found = new Map(await Promise.all(agents.map(async a => [a.sessionId, await programStatus(a.rexBlock as string)] as const)));
	const next = needsYou(agents, a => found.get(a.sessionId))[0];
	if (!next) return "Nothing needs you.";
	return (await goToBlock(next.rexBlock as string)) || nameOf(next);
}
