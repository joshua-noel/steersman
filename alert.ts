// A Mac notification for each notice, so it is seen while the pane is closed. It uses terminal-notifier; without that,
// or on another system, notices are only in the pane. STEERSMAN_ALERTS=off turns it off, as the tests do.
import { execFile } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import type { Notice } from "./notices.ts";
import { findExe } from "./start.ts";

const group = (id: string) => `steersman-${id}`;
const quoted = (s: string) => `'${s.replaceAll("'", "'\\''")}'`;
/** What a click runs, with few of the usual settings around it: only the notice's id, never text from an agent. */
function onClick(id: string): string {
	const dir = process.env.STEERSMAN_DIR ? ` STEERSMAN_DIR=${quoted(process.env.STEERSMAN_DIR)}` : "";
	return `exec env${dir} ${quoted(findExe("node", ["/opt/homebrew/bin/node", "/usr/local/bin/node"]))} ${quoted(join(import.meta.dirname, "steersman.ts"))} notice ${id}`;
}
const REGISTER = "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister";
const NOT_ALLOWED = 3;
/** Resolves to the exit code, or to the reason it did not run. */
async function notifier(args: string[], text = ""): Promise<number | string> {
	if (process.platform !== "darwin" || process.env.STEERSMAN_ALERTS === "off") return "ENOENT";
	const exe = findExe("terminal-notifier", ["/opt/homebrew/bin/terminal-notifier", "/usr/local/bin/terminal-notifier"]);
	const run = () => {
		const { promise, resolve } = Promise.withResolvers<number | string>();
		const child = execFile(exe, args, e => resolve(e ? (e.code ?? "it was stopped") : 0));
		child.stdin?.on("error", () => {});
		child.stdin?.end(text);
		// The first time, macOS asks the user, and the notification follows their answer. Do not wait for that here,
		// but do not end it either: macOS takes that for a no.
		setTimeout(() => resolve("WAITING"), 20_000).unref();
		return promise;
	};
	const code = await run();
	if (code !== NOT_ALLOWED) return code;
	// macOS refuses without asking while it does not know the app, as after Homebrew installs or updates it.
	const app = join(dirname(realpathSync(exe)), "..", "terminal-notifier.app");
	if (!existsSync(app)) return code;
	await promisify(execFile)(REGISTER, ["-f", app]).catch(() => {});
	return run();
}

/** Shows the notice, in place of its earlier version. Returns why it could not, or nothing. */
export async function alertUser(n: Notice): Promise<string> {
	// The text goes in through stdin: as an argument, one that starts with a bracket or quote would be misread.
	const code = await notifier(["-title", `Steersman · ${n.projectName}`, "-subtitle", `From ${n.fromName}`, "-group", group(n.id), "-sound", "default", "-execute", onClick(n.id)], n.text);
	if (code === 0 || code === "ENOENT") return "";
	if (code === "WAITING") return "macOS is asking the user whether to allow notifications; it appears as one after they do.";
	return `It is not shown as a Mac notification: ${code === NOT_ALLOWED ? "the user has not allowed them for terminal-notifier in System Settings > Notifications" : `terminal-notifier failed (${code})`}.`;
}
export const withdrawAlert = (id: string) => notifier(["-remove", group(id)]);
