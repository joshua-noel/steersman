// Starts a new agent in its own Rex tab, optionally in its own git worktree, with a first task.
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { type Agent, allowed, box, folderOf, handle, isPaused, findProject, LIMITS, listAgents, loadAgent, nameOf, projectOf, repoRoot, saveAgent, send, withdraw } from "./bus.ts";
import { changesIn, describeChanges, diffOf } from "./changes.ts";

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

export type StartOptions = { kind: "omp" | "codex"; name: string; task: string; folder?: string; worktree?: boolean; /** It may look but not change anything, and its tab closes once it has answered. */ readOnly?: boolean; then?: string };

/** Opens a command in a new Rex tab without moving the user there. Returns its pane. */
async function openTab(name: string, cwd: string, command: string[], env: string[] = []): Promise<string | null> {
	const pass = [...env, ...(process.env.STEERSMAN_DIR ? ["STEERSMAN_DIR"] : [])].flatMap(e => ["--env", e]);
	const out = JSON.parse(await run(REX(), ["window", "new", name, "-c", cwd, "--focus=false", "--shell=none", ...pass, "--json", "--", ...command])) as { block_ids?: string[] };
	return out.block_ids?.[0] ?? null;
}
const ompArgs = (): string[] => JSON.parse(process.env.STEERSMAN_OMP_ARGS ?? "[]");

export async function startAgent(me: Agent, o: StartOptions, askUser: (question: string) => Promise<boolean>, byUser = false): Promise<{ agent: Agent; messageId: string; note: string }> {
	if (!/^[a-z0-9][a-z0-9-]{0,31}$/.test(o.name)) throw new Error("The name must be short: lowercase letters, digits and dashes.");
	if (isPaused()) throw new Error("The user has stopped work between agents.");
	if (me.parent && !byUser) throw new Error("An agent that was started by another agent cannot start more.");
	if (listAgents().filter(a => a.parent === me.sessionId).length >= LIMITS.started) throw new Error(`Limit reached: ${LIMITS.started} started agents still open.`);
	const folder = resolve(o.folder ?? me.projectDir ?? me.cwd);
	if (!existsSync(folder)) throw new Error(`No such folder: ${folder}`);

	const agent: Agent = { sessionId: randomUUID(), kind: o.kind, pid: process.pid, rexBlock: null, cwd: folder, title: o.name, goal: o.task.replace(/\s+/g, " ").trim().slice(0, 100), card: me.card, plan: [], jobs: [], parent: me.sessionId, starting: true, updatedAt: 0 };
	// A reviewer works for the chat it reviews, wherever that chat was started.
	agent.project = o.readOnly ? projectOf(me) : findProject(agent);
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
	const sent = await send(me, agent, o.task, askUser, undefined, o.then);
	if (sent.refused) {
		saveAgent({ ...agent, pid: 0 });
		throw new Error(sent.refused);
	}
	// extension.ts holds it to these. Only tools every omp has: it refuses to start when one is missing.
	const readOnlyTools = ["--tools", "read,grep,glob,answer_agent"];
	const command =
		o.kind === "codex"
			? [findExe("node"), join(import.meta.dirname, "codex.ts"), "--id", agent.sessionId, "--name", o.name, ...(o.readOnly ? ["--read-only", "--once"] : [])]
			: [OMP(), "--session-id", agent.sessionId, "--cwd", agent.cwd, ...(o.readOnly ? readOnlyTools : []), ...ompArgs()];
	try {
		agent.rexBlock = await openTab(o.name, agent.cwd, command, o.readOnly ? ["STEERSMAN_REVIEWER=1"] : []);
		// Until the new program writes its own record, this one lets the pane notice if it never opens.
		if (loadAgent(agent.sessionId)?.starting) saveAgent(agent);
		// Its record names this process until then, so leaving earlier would make it look closed.
		for (const end = Date.now() + 20_000; Date.now() < end && loadAgent(agent.sessionId)?.starting; ) await sleep(200);
	} catch (e) {
		saveAgent({ ...agent, pid: 0 });
		withdraw(me, sent.id, "The agent could not be opened.");
		throw new Error(`Rex could not open a tab: ${e instanceof Error ? e.message : e}`);
	}
	return { agent, messageId: sent.id, note };
}

/** Opens omp's review screen on a chat's changes. What the user writes there goes to that chat (see extension.ts). */
export async function openReview(of: Agent): Promise<string> {
	const c = await changesIn(folderOf(of));
	if (!c?.files) return "No changes to review.";
	await openTab(`review ${nameOf(of)}`.slice(0, 40), c.root, [OMP(), ...ompArgs()], [`STEERSMAN_REVIEW=${of.sessionId}`]);
	return "Review opened in a new tab.";
}

/** Has an agent of the other provider review a chat's changes. Its findings go to that chat. */
export async function reviewByOther(of: Agent, byUser: boolean, askUser: (question: string) => Promise<boolean>): Promise<{ started: boolean; text: string }> {
	const c = await changesIn(folderOf(of));
	if (!c?.files) return { started: false, text: "No changes to review." };
	const name = `review-${handle(of)}`.toLowerCase();
	if (listAgents().some(a => a.title === name)) return { started: false, text: "A reviewer of this chat is still open. Close its tab first." };
	const patch = join(box(of.sessionId, "in"), "..", "review.diff");
	writeFileSync(patch, await diffOf(c));
	const kind = of.kind === "codex" ? "omp" : "codex";
	await startAgent(
		of,
		{
			kind,
			name,
			folder: c.root,
			readOnly: true,
			task: `Review the changes another agent made in this folder (${describeChanges(c)}). The full diff is in the file ${patch}; read it first, then the code around it.
${of.goal ? `What that agent is working on: ${of.goal}\n` : ""}Report only real problems: bugs, lost data, security, broken callers, missing checks for cases that can happen. No style remarks and no praise.
For each: file and line, what goes wrong and when, and the smallest fix. Most serious first. If you find nothing, say so and name what you checked. Change nothing.`,
			then: "Check each finding yourself before acting on it. Fix the ones that are right, then tell the user what you changed and which findings you rejected, and why.",
		},
		askUser,
		byUser,
	);
	return { started: true, text: `${kind === "codex" ? "Codex" : "omp"} is reviewing in a new tab; its findings go to the chat.` };
}
