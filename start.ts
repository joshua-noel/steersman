// Starts a new agent in its own Rex tab, optionally in its own git worktree, with a first task.
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { type Agent, allowed, isPaused, findProject, LIMITS, listAgents, loadAgent, repoRoot, saveAgent, send, withdraw } from "./bus.ts";

export function findExe(name: string, fallbacks: string[] = []): string {
	const exts = process.platform === "win32" ? [".exe", ".cmd", ""] : [""];
	for (const dir of (process.env.PATH ?? "").split(delimiter)) for (const ext of exts) if (dir && existsSync(join(dir, name + ext))) return join(dir, name + ext);
	return fallbacks.find(p => existsSync(p)) ?? name;
}
export const REX = () => findExe("rex", [join(homedir(), "AppData/Local/Superlogical/Rex/bin/rex.exe"), "/Applications/Rex.app/Contents/MacOS/rex"]);
export const OMP = () => findExe("omp", [join(homedir(), "AppData/Local/omp/omp.exe")]);

function run(cmd: string, args: string[], cwd?: string): Promise<string> {
	const { promise, resolve: ok, reject } = Promise.withResolvers<string>();
	execFile(cmd, args, { cwd, windowsHide: true, timeout: 60_000, encoding: "utf8" }, (e, out, err) => (e ? reject(new Error((err || e.message).trim())) : ok(out)));
	return promise;
}

export async function addWorktree(repo: string, name: string): Promise<{ dir: string; branch: string }> {
	const dir = join(repo, ".tmp", name);
	const branch = `steersman/${name}`;
	// Without this the worktree would show up as untracked files in the main checkout.
	await run("git", ["check-ignore", "-q", ".tmp/x"], repo).catch(() => {
		throw new Error(`${repo} does not ignore .tmp/. Add ".tmp/" to its .gitignore first, or start the agent without a worktree.`);
	});
	await run("git", ["worktree", "add", dir, "-b", branch], repo);
	return { dir, branch };
}

export type StartOptions = { kind: "omp" | "codex"; name: string; task: string; folder?: string; worktree?: boolean };

export async function startAgent(me: Agent, o: StartOptions, askUser: (question: string) => Promise<boolean>): Promise<{ agent: Agent; messageId: string; note: string }> {
	if (!/^[a-z0-9][a-z0-9-]{0,31}$/.test(o.name)) throw new Error("The name must be short: lowercase letters, digits and dashes.");
	if (isPaused()) throw new Error("The user has stopped work between agents.");
	if (me.parent) throw new Error("An agent that was started by another agent cannot start more.");
	if (listAgents().filter(a => a.parent === me.sessionId).length >= LIMITS.started) throw new Error(`Limit reached: ${LIMITS.started} started agents still open.`);
	const folder = resolve(o.folder ?? me.projectDir ?? me.cwd);
	if (!existsSync(folder)) throw new Error(`No such folder: ${folder}`);

	const agent: Agent = { sessionId: randomUUID(), kind: o.kind, pid: process.pid, rexBlock: null, cwd: folder, title: o.name, goal: o.task.replace(/\s+/g, " ").trim().slice(0, 100), plan: [], jobs: [], parent: me.sessionId, starting: true, updatedAt: 0 };
	agent.project = findProject(agent);
	const no = await allowed(me, agent.project, askUser);
	if (no) throw new Error(no);

	let note = `folder ${folder}`;
	if (o.worktree) {
		const repo = repoRoot(folder);
		if (!repo) throw new Error(`${folder} is not in a git repository, so it cannot have a worktree.`);
		const w = await addWorktree(repo, o.name);
		agent.cwd = w.dir;
		note = `worktree ${w.dir}, branch ${w.branch}`;
	}
	// The record exists before the program does, so its first task is already waiting when it opens.
	saveAgent(agent);
	const sent = await send(me, agent, o.task, askUser);
	if (sent.refused) {
		saveAgent({ ...agent, pid: 0 });
		throw new Error(sent.refused);
	}
	const command =
		o.kind === "codex"
			? [findExe("node"), join(import.meta.dirname, "codex.ts"), "--id", agent.sessionId, "--name", o.name]
			: [OMP(), "--session-id", agent.sessionId, "--cwd", agent.cwd, ...JSON.parse(process.env.STEERSMAN_OMP_ARGS ?? "[]")];
	const env = process.env.STEERSMAN_DIR ? ["--env", "STEERSMAN_DIR"] : [];
	try {
		const out = JSON.parse(await run(REX(), ["window", "new", o.name, "-c", agent.cwd, "--focus=false", "--shell=none", ...env, "--json", "--", ...command]));
		agent.rexBlock = out.block_ids?.[0] ?? null;
		// Until the new program writes its own record, this one lets the pane notice if it never opens.
		if (loadAgent(agent.sessionId)?.starting) saveAgent(agent);
	} catch (e) {
		saveAgent({ ...agent, pid: 0 });
		withdraw(me, sent.id, "The agent could not be opened.");
		throw new Error(`Rex could not open a tab: ${e instanceof Error ? e.message : e}`);
	}
	return { agent, messageId: sent.id, note };
}
