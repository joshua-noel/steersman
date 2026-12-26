// What a chat has changed in its folder: committed on its branch, uncommitted, and new files.
import { execFile } from "node:child_process";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export type Changes = {
	/** Top folder of the checkout; a worktree has its own. */
	root: string;
	branch: string;
	/** What the changes are compared with, in words, and as a commit. */
	against: string;
	base: string;
	files: number;
	added: number;
	removed: number;
};

export function git(cwd: string, args: string[], env?: NodeJS.ProcessEnv, timeout = 30_000): Promise<string> {
	const { promise, resolve, reject } = Promise.withResolvers<string>();
	// The user's git settings may ask for an external diff viewer, colours or other path prefixes.
	const fixed = ["-c", "core.quotepath=false", "-c", "color.ui=false", "-c", "diff.noprefix=false", "-c", "diff.mnemonicPrefix=false"];
	execFile("git", [...fixed, ...args], { cwd, env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", ...env }, windowsHide: true, timeout, maxBuffer: 64 << 20, encoding: "utf8" }, (e, out, err) => (e ? reject(new Error(err.trim() || e.message)) : resolve(out)));
	return promise;
}
export const tryGit = (cwd: string, args: string[]) => git(cwd, args).then(s => s.trim(), () => "");

/** Where this branch left the main branch, and that branch's name. Nothing on the main branch itself. */
async function forkPoint(root: string, branch: string): Promise<{ commit: string; from: string } | undefined> {
	const remote = await tryGit(root, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]);
	let best: { commit: string; from: string } | undefined;
	for (const from of new Set([remote, "origin/main", "origin/master", "main", "master"])) {
		if (!from || !(await tryGit(root, ["rev-parse", "--verify", "--quiet", `${from}^{commit}`]))) continue;
		if (from.replace(/^origin\//, "") === branch) return undefined;
		const commit = await tryGit(root, ["merge-base", "HEAD", from]);
		// The local main may be ahead of GitHub's, or behind it: the later point leaves out main's own commits.
		if (commit && (!best || (await git(root, ["merge-base", "--is-ancestor", best.commit, commit]).then(() => commit !== best?.commit, () => false)))) best = { commit, from };
	}
	return best;
}

/** Runs `use` with a copy of the index that also knows the new files, so the real index is never touched. */
export async function withNewFiles<T>(root: string, use: (env: NodeJS.ProcessEnv) => Promise<T>): Promise<T> {
	const dir = mkdtempSync(join(tmpdir(), "steersman-index-"));
	const env = { GIT_INDEX_FILE: join(dir, "index") };
	try {
		const real = (await git(root, ["rev-parse", "--path-format=absolute", "--git-path", "index"])).trim();
		try {
			copyFileSync(real, env.GIT_INDEX_FILE);
		} catch {
			// A repository without a first `git add` has no index yet.
		}
		// One file git cannot take (a Windows device name, a half-made repository) must not hide all the others.
		await git(root, ["add", "--intent-to-add", "--all", "--ignore-errors"], env).catch(() => {});
		return await use(env);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

const DIFF = ["diff", "--no-ext-diff", "--no-textconv", "--no-color", "--find-renames"];

/** `undefined` when the folder is not in a git repository with at least one commit. */
export async function changesIn(folder: string): Promise<Changes | undefined> {
	const root = await tryGit(folder, ["rev-parse", "--show-toplevel"]);
	const head = root && (await tryGit(root, ["rev-parse", "--verify", "--quiet", "HEAD"]));
	if (!head) return undefined;
	const branch = (await tryGit(root, ["symbolic-ref", "--short", "--quiet", "HEAD"])) || head.slice(0, 7);
	const fork = await forkPoint(root, branch);
	const base = fork?.commit ?? head;
	const against = fork && fork.commit !== head ? fork.from : "the last commit";
	const numbers = await withNewFiles(root, env => git(root, [...DIFF, "--numstat", "-z", base], env));
	let files = 0;
	let added = 0;
	let removed = 0;
	for (const m of numbers.matchAll(/(?:^|\0)(\d+|-)\t(\d+|-)\t/g)) {
		files++;
		added += Number(m[1]) || 0;
		removed += Number(m[2]) || 0;
	}
	return { root, branch, against, base, files, added, removed };
}

export const diffOf = (c: Changes): Promise<string> => withNewFiles(c.root, env => git(c.root, [...DIFF, c.base], env));

export const describeChanges = (c: Changes) => `${c.branch}: ${c.files} file${c.files === 1 ? "" : "s"}, +${c.added} -${c.removed} against ${c.against}`;

/** Cuts a diff into parts that fit omp's review screen (20 files, 50,000 characters). A file that is too big alone is only named. */
export function splitDiff(diff: string, maxFiles = 20, maxChars = 49_000): { parts: string[]; tooBig: string[] } {
	const parts: string[] = [];
	const tooBig: string[] = [];
	let part = "";
	let files = 0;
	for (const file of diff.split(/^(?=diff --git )/m).filter(Boolean)) {
		if (file.length > maxChars) {
			tooBig.push(/^\+\+\+ b\/(.*?)\t?$/m.exec(file)?.[1] ?? file.slice(0, file.indexOf("\n")).replace("diff --git a/", ""));
			continue;
		}
		if (part && (files >= maxFiles || part.length + file.length > maxChars)) {
			parts.push(part);
			part = "";
			files = 0;
		}
		part += file;
		files++;
	}
	if (part) parts.push(part);
	return { parts, tooBig };
}
