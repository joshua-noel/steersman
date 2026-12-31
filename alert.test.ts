// Uses a stand-in for terminal-notifier, so no real notification appears.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { alertUser, withdrawAlert } from "./alert.ts";

const root = mkdtempSync(join(tmpdir(), "steersman-alert-"));
after(() => rmSync(root, { recursive: true, force: true }));
const seen = join(root, "seen");
const standIn = (exit: number) => writeFileSync(join(root, "terminal-notifier"), `#!/bin/sh\nprintf '%s\\n' "$@" > "${seen}"\ncat >> "${seen}"\nexit ${exit}\n`, { mode: 0o755 });
const notice = { id: "abcd1234", from: "chat-1", fromName: "Map", project: "/p", projectName: "island", text: `["Map" is ready`, at: 0 };

test("a notice becomes one notification that leads back to it, and goes when it is cleared", { skip: process.platform !== "darwin" }, async () => {
	process.env.PATH = `${root}:${process.env.PATH}`;
	standIn(0);
	assert.equal(await alertUser(notice), "");
	const args = readFileSync(seen, "utf8");
	assert.match(args, /-group\nsteersman-abcd1234\n/);
	assert.ok(args.endsWith(notice.text));
	const click = /-execute\n(.*)\n/.exec(args)?.[1] ?? "";
	assert.ok(!click.includes("Map"), "no text from an agent reaches the shell");
	const bin = join(root, "bin");
	mkdirSync(bin);
	writeFileSync(join(bin, "open"), `#!/bin/sh\necho "$@" > "${seen}"\n`, { mode: 0o755 });
	// As macOS runs it: a bare shell. The notice is not on disk here, so it only brings up Rex.
	execFileSync("/bin/sh", ["-c", click], { env: { PATH: `${bin}:/usr/bin:/bin`, HOME: root } });
	assert.equal(readFileSync(seen, "utf8"), "-b com.superlogical.rex\n");
	await withdrawAlert(notice.id);
	assert.equal(readFileSync(seen, "utf8"), "-remove\nsteersman-abcd1234\n");
	standIn(3);
	assert.match(await alertUser(notice), /not allowed/);
});
