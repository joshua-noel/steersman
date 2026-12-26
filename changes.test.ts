import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { type Changes, changesIn, diffOf, splitDiff } from "./changes.ts";

const root = mkdtempSync(join(tmpdir(), "steersman-changes-"));
after(() => rmSync(root, { recursive: true, force: true }));
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "core.autocrlf=false", ...args], { cwd, encoding: "utf8" });

function repo(name: string): string {
	const dir = join(root, name);
	mkdirSync(dir);
	git(dir, "init", "-q", "-b", "main");
	git(dir, "config", "core.autocrlf", "false");
	writeFileSync(join(dir, "a.txt"), "one\ntwo\n");
	git(dir, "add", ".");
	git(dir, "commit", "-qm", "first");
	return dir;
}

test("a branch shows its commits, open edits and new files together, against main", async () => {
	const dir = repo("branch");
	git(dir, "switch", "-qc", "work");
	writeFileSync(join(dir, "b.txt"), "committed\n");
	git(dir, "add", ".");
	git(dir, "commit", "-qm", "second");
	writeFileSync(join(dir, "a.txt"), "one\n2\n");
	writeFileSync(join(dir, "new file.txt"), "x\ny\n");
	const before = git(dir, "status", "--porcelain");
	const c = (await changesIn(dir)) as Changes;
	assert.deepEqual([c.branch, c.against, c.files, c.added, c.removed], ["work", "main", 3, 4, 1]);
	const diff = await diffOf(c);
	for (const text of ["+committed", "-two", "+2", "+++ b/new file.txt"]) assert.ok(diff.includes(text), text);
	assert.equal(git(dir, "status", "--porcelain"), before, "the real index is untouched");
});

test("on main itself, only what is not committed yet counts", async () => {
	const dir = repo("onmain");
	assert.equal((await changesIn(dir))?.files, 0);
	writeFileSync(join(dir, "a.txt"), "one\n");
	const c = (await changesIn(join(dir))) as Changes;
	assert.deepEqual([c.against, c.files, c.removed], ["the last commit", 1, 1]);
});

test("a worktree is compared with main, not with the other checkout's edits", async () => {
	const dir = repo("trees");
	writeFileSync(join(dir, ".gitignore"), ".tmp/\n");
	git(dir, "add", ".");
	git(dir, "commit", "-qm", "ignore");
	git(dir, "worktree", "add", "-q", join(dir, ".tmp", "w"), "-b", "side");
	writeFileSync(join(dir, "a.txt"), "main edit\n");
	writeFileSync(join(dir, ".tmp", "w", "w.txt"), "w\n");
	const c = (await changesIn(join(dir, ".tmp", "w"))) as Changes;
	assert.deepEqual([c.branch, c.files, c.added], ["side", 1, 1]);
});

test("a folder outside git, or a repository without commits, has nothing to review", async () => {
	const dir = join(root, "empty");
	mkdirSync(dir);
	assert.equal(await changesIn(dir), undefined);
	git(dir, "init", "-q");
	assert.equal(await changesIn(dir), undefined);
});

test("commits that main has but GitHub does not yet are not counted as a chat's", async () => {
	const dir = repo("ahead");
	git(dir, "update-ref", "refs/remotes/origin/main", "HEAD");
	git(dir, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
	writeFileSync(join(dir, "m.txt"), "m\n");
	git(dir, "add", ".");
	git(dir, "commit", "-qm", "on main, not pushed");
	assert.equal((await changesIn(dir))?.files, 0);
	git(dir, "switch", "-qc", "work");
	writeFileSync(join(dir, "w.txt"), "w\n");
	const c = (await changesIn(dir)) as Changes;
	assert.deepEqual([c.files, c.added], [1, 1]);
	git(dir, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/gone");
	assert.equal((await changesIn(dir))?.files, 1);
});

test("a diff is cut between files, within omp's limits, and nothing disappears silently", () => {
	const file = (name: string, size: number) => `diff --git a/${name} b/${name}\n--- a/${name}\n+++ b/${name}\n@@ -0,0 +1 @@\n+${"x".repeat(size)}\n`;
	const many = Array.from({ length: 45 }, (_, i) => file(`f${i}`, 10)).join("");
	const cut = splitDiff(many);
	assert.deepEqual(cut.parts.map(p => p.match(/^diff --git/gm)?.length), [20, 20, 5]);
	assert.equal(cut.parts.join(""), many);
	const big = splitDiff(file("a", 30_000) + file("huge name.txt", 60_000) + file("b", 30_000));
	assert.equal(big.parts.length, 2);
	assert.deepEqual(big.tooBig, ["huge name.txt"]);
});
