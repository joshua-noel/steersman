// Notices a chat leaves for the user, such as "ready to test" with a link. One file each in <DIR>/notices, so they stay,
// also after the chat closes, until the user clears them in the pane.
import { mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { basename, join } from "node:path";
import { type Agent, DIR, folderOf, nameOf, newMessageId, plain, projectOf, repoRoot, writeJson } from "./bus.ts";

const NOTICES = join(DIR, "notices");
const ID = /^[a-z0-9]{8}$/;
/** Open notices one chat may have, so none can bury the others. */
const MOST = 10;

export type Notice = { id: string; from: string; fromName: string; /** The project's main folder, or the chat's own key outside any repository. */ project: string; projectName: string; text: string; link?: string; at: number };

/** By project, the one with the newest notice first; newest first within it. */
export function listNotices(): Notice[] {
	let names: string[] = [];
	try {
		names = readdirSync(NOTICES);
	} catch {}
	const all = names.filter(n => n.endsWith(".json")).flatMap(n => {
		try {
			return [JSON.parse(readFileSync(join(NOTICES, n), "utf8")) as Notice];
		} catch {
			// Cleared in another pane just now.
			return [];
		}
	}).toSorted((a, b) => b.at - a.at || a.id.localeCompare(b.id));
	const order = [...new Set(all.map(n => n.project))];
	return all.toSorted((a, b) => order.indexOf(a.project) - order.indexOf(b.project));
}

/** Leaves a notice, or updates the chat's own earlier one. Throws with the reason when it cannot. */
export function leaveNotice(from: Agent, o: { text: string; link?: string; replaces?: string }): Notice {
	const text = plain(o.text).replace(/\s+/g, " ").trim();
	if (!text) throw new Error("The notice is empty.");
	if (text.length > 300) throw new Error(`The notice has ${text.length} characters; keep it to 300 and put the rest in your reply.`);
	let link: string | undefined;
	if (o.link?.trim()) {
		const url = URL.canParse(o.link.trim()) ? new URL(o.link.trim()) : undefined;
		// The user opens it with one key, so nothing that could start a program.
		if (!url || !/^https?:$/.test(url.protocol) || url.href.length > 2000) throw new Error("The link must be a full http or https address.");
		link = url.href;
	}
	const mine = listNotices().filter(n => n.from === from.sessionId);
	const old = o.replaces?.trim();
	const same = mine.find(n => n.id === old);
	// One the user has cleared is not an error: the update is news again.
	if (old && !same && listNotices().some(n => n.id === old)) throw new Error("That notice is from another chat.");
	if (!same && mine.length >= MOST) throw new Error(`You have ${MOST} open notices already. Update one with replaces: ${mine.map(n => `${n.id} (${n.text.slice(0, 40)})`).join(", ")}.`);
	const root = repoRoot(folderOf(from));
	const notice: Notice = { id: same?.id ?? newMessageId(), from: from.sessionId, fromName: nameOf(from), project: root ?? projectOf(from).key, projectName: root ? basename(root) : projectOf(from).name, text, link, at: Date.now() };
	mkdirSync(NOTICES, { recursive: true });
	writeJson(join(NOTICES, `${notice.id}.json`), notice);
	return notice;
}
export const noticeLeft = (n: Notice) => `The notice is in the user's pane until they clear it. Its id is ${n.id}: if it stops being true, for example because the link no longer works, update it with replaces.`;

export function clearNotice(id: string) {
	if (ID.test(id)) rmSync(join(NOTICES, `${id}.json`), { force: true });
}
