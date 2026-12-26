// Draws the pane. Pure: everything it shows comes in, lines of text go out.
// Colours are the terminal's own, so light and dark themes both work. Colour marks state and nothing else;
// the one exception is the usage bar, which keeps the Rex colours.
import type { Job, LogEntry, Phase } from "./bus.ts";
import type { Changes } from "./changes.ts";
import type { Pull } from "./pulls.ts";

export type State = "blocked" | "error" | "done" | "working" | "idle";
export type Row = {
	id: string;
	title: string;
	kind: "omp" | "codex";
	project: string;
	goal: string;
	state: State;
	/** What Rex says it is blocked on, such as "permission". */
	ask?: string;
	msg?: string;
	since?: number;
	plan: Phase[];
	jobs: Job[];
	waitingFor: string[];
	changes?: Changes;
	pull?: Pull;
	/** The branch has work its open pull request does not have. */
	toPush?: boolean;
	watched?: boolean;
	messages: LogEntry[];
};
export type Limit = { id: string; used: number; resetsAt: number | null };
export type Screen = {
	w: number;
	h: number;
	now: number;
	frame: number;
	view: "list" | "details" | "messages" | "keys";
	/** Show only the chat beside the pane. */
	only?: boolean;
	rows: Row[];
	selected: string;
	scroll: number;
	limits: Limit[];
	usageAt: number;
	paused: boolean;
	messages: LogEntry[];
	note: string;
	/** `read`: the user has seen all of it, so it can be answered. */
	confirm?: { title: string; lines: string[]; scroll: number; read: boolean };
};
export type Hit = { x1: number; x2: number; y: number; id?: string; key?: string };
export type Drawn = { lines: string[]; hits: Hit[]; /** The furthest the open view can scroll. */ maxScroll: number; /** The same for the question, and how many of its lines fit. */ confirmScroll: number; confirmRoom: number };

// ───────────────────────── text ─────────────────────────
const E = "\x1b[";
const sgr = (on: number, off: number) => (s: string) => (s ? `${E}${on}m${s}${E}${off}m` : "");
const bold = sgr(1, 22);
const dim = sgr(2, 22);
const red = sgr(31, 39);
const green = sgr(32, 39);
const yellow = sgr(33, 39);
const cyan = sgr(36, 39);

const strip = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, "");
// Terminal cell width: emoji and wide CJK take two cells, joiners and variation selectors none.
function cells(cp: number): number {
	if (cp === 0x200d || (cp >= 0xfe00 && cp <= 0xfe0f) || (cp >= 0x300 && cp <= 0x36f)) return 0;
	if ((cp >= 0x1f300 && cp <= 0x1faff) || (cp >= 0x2e80 && cp <= 0xa4cf) || (cp >= 0xac00 && cp <= 0xd7a3) || (cp >= 0xff00 && cp <= 0xff60)) return 2;
	return 1;
}
export const width = (s: string) => [...strip(s)].reduce((n, c) => n + cells(c.codePointAt(0) ?? 0), 0);
/** Shortens to w cells with "…". Colour codes pass through uncounted and are reset after the cut. */
export function cut(s: string, w: number): string {
	if (width(s) <= w) return s;
	if (w <= 0) return "";
	let out = "";
	let n = 0;
	for (const [tok] of s.matchAll(/\x1b\[[0-9;]*m|[\s\S]/gu)) {
		if (tok.length > 1 && tok.startsWith("\x1b")) {
			out += tok;
			continue;
		}
		const k = cells(tok.codePointAt(0) ?? 0);
		if (n + k > w - 1) break;
		out += tok;
		n += k;
	}
	return `${out}…${E}0m`;
}
const pad = (s: string, w: number) => s + " ".repeat(Math.max(0, w - width(s)));
/** Left text gives way; the right stays whole while it leaves the left at least half. */
function spread(left: string, right: string, w: number): string {
	const r = right ? cut(right, Math.floor(w / 2)) : "";
	return r ? `${pad(cut(left, w - width(r) - 2), w - width(r))}${r}` : cut(left, w);
}
export function wrap(s: string, w: number): string[] {
	const out: string[] = [];
	let line = "";
	for (let word of s.split(/\s+/)) {
		while (width(word) > w) {
			if (line) out.push(line);
			line = "";
			let part = "";
			for (const c of word) {
				if (width(part + c) > w) break;
				part += c;
			}
			out.push(part);
			word = word.slice(part.length);
		}
		if (line && width(line) + 1 + width(word) > w) {
			out.push(line);
			line = word;
		} else line = line ? `${line} ${word}` : word;
	}
	if (line) out.push(line);
	return out;
}

function duration(ms: number): string {
	const m = Math.max(0, Math.floor(ms / 60_000));
	if (m < 1) return "now";
	if (m < 60) return `${m}m`;
	if (m < 24 * 60) return `${Math.floor(m / 60)}h ${m % 60}m`;
	return `${Math.floor(m / 1440)}d ${Math.floor((m % 1440) / 60)}h`;
}

// ───────────────────────── pieces ─────────────────────────
const SPIN = "◐◓◑◒";
const spin = (s: Screen) => SPIN[s.frame % SPIN.length];
function mark(r: Row, s: Screen): string {
	switch (r.state) {
		case "blocked":
			return yellow(r.ask === "permission" ? "!" : "?");
		case "error":
			return red("✗");
		case "done":
			return green("✓");
		case "working":
			return cyan(spin(s));
		default:
			return dim("○");
	}
}
const stateWords = (r: Row): string => ({ blocked: `needs you${r.ask ? `: ${r.ask}` : ""}`, error: "failed", done: "done", working: "working", idle: "idle" })[r.state];

/** The one thing that matters most about a pull request right now. */
export function pullWord(p: Pull): { text: string; tone: "bad" | "good" | "" } {
	if (p.state === "MERGED") return { text: "merged", tone: "good" };
	if (p.conflict) return { text: "conflicts", tone: "bad" };
	if (p.checks === "failed") return { text: "checks failed", tone: "bad" };
	if (p.decision === "CHANGES_REQUESTED") return { text: "changes asked", tone: "bad" };
	if (p.checks === "running") return { text: "checks running", tone: "" };
	if (p.draft) return { text: "draft", tone: "" };
	if (p.decision === "REVIEW_REQUIRED") return { text: "needs a review", tone: "" };
	return p.mergeable ? { text: "ready to merge", tone: "good" } : { text: "open", tone: "" };
}
function pullTag(p: Pull, short = false): string {
	const { text, tone } = pullWord(p);
	const s = short ? `#${p.number}${tone === "bad" ? " ✗" : tone === "good" ? " ✓" : ""}` : `#${p.number} ${text}`;
	return tone === "bad" ? red(s) : tone === "good" ? green(s) : dim(s);
}

const FINISHED: Record<string, true> = { completed: true, done: true };
const ACTIVE: Record<string, true> = { in_progress: true, active: true };
const jobText = (j: Job) => `${j.label.split("\n")[0]}${j.percent != null ? ` ${j.percent}%` : ""}`;

/** What the chat is doing or asking, in one line. */
function gist(r: Row): string {
	if ((r.state === "blocked" || r.state === "error") && r.msg) return r.msg;
	if (r.waitingFor.length) return `waiting for ${r.waitingFor.join(", ")}`;
	const all = r.plan.flatMap(p => p.tasks);
	const at = all.find(t => ACTIVE[t.status])?.content;
	const count = all.length && r.state === "working" ? `${all.filter(t => FINISHED[t.status]).length}/${all.length} ` : "";
	if (r.state === "working") return `${count}${at ?? r.jobs.map(jobText).join(", ")}`.trim() || r.msg || r.goal;
	return r.goal || r.msg || "";
}
const place = (r: Row) => [r.kind === "codex" ? "Codex" : "", r.project].filter(Boolean).join(" · ");

const GROUPS: { name: string; states: State[] }[] = [
	{ name: "Needs you", states: ["blocked", "error"] },
	{ name: "Done", states: ["done"] },
	{ name: "Working", states: ["working"] },
	{ name: "Quiet", states: ["idle"] },
];
/** Longest waiting first where the user is needed. Elsewhere a fixed order, so rows do not jump while they are read. */
export function inOrder(rows: Row[]): Row[] {
	return GROUPS.flatMap(g =>
		rows
			.filter(r => g.states.includes(r.state))
			.sort((a, b) => (g.name === "Needs you" ? (a.since ?? 0) - (b.since ?? 0) : 0) || a.id.localeCompare(b.id)),
	);
}

// ───────────────────────── views ─────────────────────────
type Line = { text: string; id?: string };

function rowLines(r: Row, s: Screen, w: number): Line[] {
	const on = r.id === s.selected;
	const head = `${on ? bold("›") : " "} ${mark(r, s)} `;
	const name = on ? bold(r.title) : r.title;
	const tag = r.pull ? pullTag(r.pull, w < 60) : "";
	const inner = w - 4;
	if (r.state === "idle") return [{ id: r.id, text: `${head}${spread(name, [w >= 60 ? dim(place(r)) : "", tag].filter(Boolean).join("  "), inner)}` }];
	const right = [w >= 60 ? dim(place(r)) : "", tag].filter(Boolean).join("  ");
	return [
		{ id: r.id, text: `${head}${spread(name, r.since ? dim(duration(s.now - r.since)) : "", inner)}` },
		{ id: r.id, text: `    ${spread(dim(gist(r)), right, inner)}` },
	];
}

function listLines(s: Screen, w: number, h: number): Line[] {
	const out: Line[] = [];
	for (const g of GROUPS) {
		const rows = inOrder(s.rows).filter(r => g.states.includes(r.state));
		if (!rows.length) continue;
		if (out.length) out.push({ text: "" });
		out.push({ text: `${bold(g.name)} ${dim(String(rows.length))}` });
		for (const r of rows) out.push(...rowLines(r, s, w));
	}
	if (!out.length) return wrap("No open chats. Start omp in any Rex pane and it appears here. A chat that was open before Steersman was installed appears after a restart.", w).map(text => ({ text: dim(text) }));
	if (out.length <= h || h < 3) return out.slice(0, h);
	// Keep the selected chat, and its heading if possible, on the screen.
	const last = out.findLastIndex(l => l.id === s.selected);
	const from = Math.max(0, Math.min(out.length - h, last - h + 3));
	const shown = out.slice(from, from + h);
	const count = (lines: Line[]) => new Set(lines.flatMap(l => (l.id ? [l.id] : []))).size;
	if (from) shown[0] = { text: dim(`↑ ${count(out.slice(0, from + 1))} more`) };
	if (from + h < out.length) shown[h - 1] = { text: dim(`↓ ${count(out.slice(from + h - 1))} more`) };
	return shown;
}

function messageLines(entries: LogEntry[], s: Screen, w: number): string[] {
	const name = (id: string, then: string) => s.rows.find(r => r.id === id)?.title ?? then;
	return entries.flatMap(m => [
		`${dim(new Date(m.at).toTimeString().slice(0, 5))} ${cut(name(m.from, m.fromName), Math.floor((w - 9) / 2))} → ${cut(name(m.to, m.toName), Math.floor((w - 9) / 2))}`,
		// Only three lines are shown, so do not lay out all of a long message on every redraw.
		...wrap(m.text.slice(0, 4 * w), w - 6).slice(0, 3).map((l, i, all) => `      ${m.type === "refused" ? yellow(l) : dim(i === 2 && all.length === 3 && width(m.text) > 3 * (w - 6) ? cut(`${l} …`, w - 6) : l)}`),
	]);
}

function pullLines(r: Row, w: number): string[] {
	const p = r.pull;
	if (!p) return [];
	const checks = { none: dim("none have run"), passed: green("passed"), running: "running", failed: red(`failed: ${p.failed.map(c => c.name).join(", ") || "see GitHub"}`) }[p.checks];
	const review = p.decision === "APPROVED" ? green("approved") : p.decision === "CHANGES_REQUESTED" ? red("changes asked") : p.decision === "REVIEW_REQUIRED" ? "needed" : dim("none asked for");
	const out = [...wrap(`#${p.number} ${p.title}`, w)];
	if (p.state === "MERGED") return [...out, green(`Merged into ${p.base}`)];
	out.push(cut(`Checks   ${checks}`, w), cut(`Review   ${review}`, w));
	if (p.conflict) out.push(cut(`Merge    ${red(`conflicts with ${p.base}`)}`, w));
	if (p.draft) out.push("Merge    still a draft");
	if (r.toPush) out.push(cut("Changes here are not in it yet", w));
	out.push(dim(cut(r.watched ? "Watching: this chat is woken when something needs fixing" : "Not watched: press w to wake this chat when something needs fixing", w)));
	return out;
}

/** Everything about one chat, as long as it needs to be. */
export function detailLines(r: Row | undefined, s: Screen, w: number): string[] {
	if (!r) return wrap(s.only ? "The chat beside this pane has not reported yet. Restart omp there, or press Tab for all chats." : "That chat has closed.", w).map(dim);
	const out: string[] = [];
	const section = (name: string, lines: string[]) => {
		if (lines.length) out.push("", bold(name), ...lines);
	};
	out.push(...wrap(r.title, w - 2).map((l, i) => `${i ? " " : mark(r, s)} ${bold(l)}`));
	out.push(dim(cut(`  ${[stateWords(r), r.kind === "codex" ? "Codex" : "omp", r.project].filter(Boolean).join(" · ")}`, w)));
	if (r.goal) out.push("", ...wrap(r.goal, w));
	if (r.state === "blocked" || r.state === "error") section(r.state === "error" ? "What went wrong" : "It asks", r.msg ? wrap(r.msg, w) : []);
	if (r.waitingFor.length) section("Waiting for", r.waitingFor.map(n => cut(n, w)));
	const c = r.changes;
	if (c?.files) section("Changes", [cut(`${c.files} file${c.files === 1 ? "" : "s"}  ${green(`+${c.added}`)} ${red(`-${c.removed}`)}  ${dim(`on ${c.branch}`)}`, w)]);
	section("Pull request", pullLines(r, w));

	const plan: string[] = [];
	for (const p of r.plan) {
		if (p.name && r.plan.length > 1) plan.push(cut(`${p.name} ${dim(`${p.tasks.filter(t => FINISHED[t.status]).length}/${p.tasks.length}`)}`, w));
		for (const t of p.tasks) {
			if (FINISHED[t.status]) plan.push(cut(`  ${green("✓")} ${dim(t.content)}`, w));
			else if (ACTIVE[t.status]) plan.push(...wrap(t.content, w - 4).map((l, i) => `  ${i ? " " : cyan(spin(s))} ${bold(l)}`));
			else plan.push(cut(`  ${dim("○")} ${t.content}`, w));
		}
	}
	section("Plan", plan);
	section("Running", r.jobs.map(j => cut(`  ${cyan(spin(s))} ${jobText(j)}`, w)));
	section("Messages", messageLines(r.messages.slice(-10), s, w));
	return out;
}

const NAMES: Record<string, string> = { "anthropic:5h": "5 hours", "anthropic:7d": "Week", "anthropic:7d:fable": "Fable" };
const REX = [[240, 70, 150], [190, 90, 255], [90, 150, 255], [60, 210, 255]];
function bar(frac: number, w: number): string {
	const filled = Math.round(Math.max(0, Math.min(1, frac)) * w);
	const rest = dim("─".repeat(w - filled));
	if (frac >= 0.8) return (frac >= 0.9 ? red : yellow)("━".repeat(filled)) + rest;
	let out = "";
	for (let i = 0; i < filled; i++) {
		const x = (i / Math.max(1, w - 1)) * (REX.length - 1);
		const k = Math.min(REX.length - 2, Math.floor(x));
		const [r, g, b] = REX[k].map((v, n) => Math.round(v + (REX[k + 1][n] - v) * (x - k)));
		out += `${E}38;2;${r};${g};${b}m━`;
	}
	return `${out}${filled ? `${E}39m` : ""}${rest}`;
}
function usageLines(s: Screen, w: number): string[] {
	if (!s.limits.length) return [dim("Reading Claude usage…")];
	const cols = Math.max(1, Math.min(s.limits.length, Math.floor((w + 3) / 34)));
	const each = Math.floor((w - 3 * (cols - 1)) / cols);
	const one = s.limits.map(l => {
		const pct = `${Math.round(l.used * 100)}%`.padStart(4);
		return `${pad(NAMES[l.id] ?? l.id, 8)}${bar(l.used, Math.max(4, each - 21))} ${l.used >= 0.9 ? red(pct) : l.used >= 0.8 ? yellow(pct) : pct} ${dim(pad(l.resetsAt ? duration(l.resetsAt - s.now) : "", 7))}`;
	});
	const out: string[] = [];
	for (let i = 0; i < one.length; i += cols) out.push(cut(one.slice(i, i + cols).join("   "), w));
	const old = s.now - s.usageAt;
	if (old > 5 * 60_000) out.push(yellow(cut(`Usage was read ${duration(old)} ago`, w)));
	return out;
}

/** What `p` would do now. */
export function pullStep(r: Row): string | undefined {
	const p = r.pull;
	if (p?.state === "MERGED") return "clean up";
	if (p && r.toPush) return "push changes";
	if (p) return pullWord(p).text === "ready to merge" ? `merge #${p.number}` : undefined;
	return r.changes?.files ? "open pull request" : undefined;
}

export const KEYS: [string, string][] = [
	["↑ ↓", "choose a chat, or scroll"],
	["Enter", "go to the chat"],
	["Space", "details of the chat, and back"],
	["n", "go to the chat waiting longest for you"],
	["", ""],
	["r", "review its changes yourself, line by line"],
	["v", "have the other provider review them"],
	["p", "pull request: open, push, merge or clean up"],
	["w", "watch its pull request, or stop watching"],
	["o", "open its pull request in the browser"],
	["", ""],
	["m", "messages between agents"],
	["s", "stop messages between agents, or allow them"],
	["Tab", "only the chat beside this pane, or all"],
	["Esc", "back"],
	["q", "close this pane"],
];

function footer(s: Screen, w: number, row: Row | undefined, split: boolean): { text: string; hits: Hit[] } {
	const keys: [string, string, string][] = [];
	if (s.view === "keys" || s.view === "messages") keys.push(["Esc", "back", "\x1b"]);
	else {
		if (row && !s.only) keys.push(["Enter", "go", "\r"]);
		if (s.view === "list" && row && !split) keys.push(["Space", "details", " "]);
		if (s.view === "details" && !s.only) keys.push(["Esc", "back", "\x1b"]);
		if (s.view === "details" || split) {
			if (row?.changes?.files) keys.push(["r", "review", "r"]);
			const step = row && pullStep(row);
			if (step) keys.push(["p", step, "p"]);
		}
		if (s.rows.some(r => r.state === "blocked")) keys.push(["n", "next", "n"]);
	}
	// The way to every other key always fits.
	const last: [string, string, string] = ["?", "keys", "?"];
	const len = (k: [string, string, string]) => width(k[0]) + 1 + width(k[1]);
	while (keys.length && keys.reduce((n, k) => n + len(k) + 3, 0) + len(last) > w) keys.pop();
	if (s.view !== "keys") keys.push(last);
	const hits: Hit[] = [];
	let text = "";
	for (const k of keys) {
		if (text) text += "   ";
		const x = width(text) + 1;
		text += `${bold(k[0])} ${dim(k[1])}`;
		hits.push({ x1: x, x2: x + len(k) - 1, y: 0, key: k[2] });
	}
	return { text, hits };
}

/** The only box on the screen: it asks before anything leaves this PC or is deleted. */
function confirmLines(c: NonNullable<Screen["confirm"]>, w: number, h: number): { lines: string[]; hits: Hit[]; maxScroll: number; room: number } {
	const inner = Math.min(w, 90) - 4;
	const edge = (l: string) => `│ ${pad(l, inner)} │`;
	const body = c.lines.flatMap(l => (l.startsWith("  ") ? wrap(l, inner - 4).map(x => dim(`    ${x}`)) : wrap(l, inner - 2).map((x, i) => (i ? `  ${x}` : `• ${x}`))));
	const all = [...wrap(c.title, inner).map(bold), ...body];
	const room = Math.max(1, h - 4);
	const maxScroll = Math.max(0, all.length - room);
	const from = Math.min(c.scroll, maxScroll);
	const text = all.slice(from, from + room);
	const read = c.read || from >= maxScroll;
	const lines = [`╭${"─".repeat(inner + 2)}╮`, ...text.map(edge), edge(""), edge(cut(read ? `${bold("y")} yes   ${bold("Esc")} no${maxScroll ? dim("   ↑↓ scroll") : ""}` : `${bold("↓")} read on   ${bold("Esc")} no`, inner)), `╰${"─".repeat(inner + 2)}╯`];
	const y = lines.length - 1;
	return { lines, maxScroll, room, hits: read ? [{ x1: 3, x2: 7, y, key: "y" }, { x1: 11, x2: 16, y, key: "\x1b" }] : [{ x1: 3, x2: 11, y, key: "\x1b[B" }, { x1: 15, x2: 20, y, key: "\x1b" }] };
}

/** From this width the details stand beside the list. */
export const SPLIT = 110;

export function draw(s: Screen): Drawn {
	const w = s.w;
	const row = s.rows.find(r => r.id === s.selected);
	const split = w >= SPLIT && s.view === "list" && !s.only;
	const hits: Hit[] = [];
	const usage = usageLines(s, w);
	const top = [...(s.h < 16 ? usage.slice(0, 1) : usage), ...(s.paused ? [yellow(cut("Messages between agents are stopped. Press s to allow them.", w))] : []), ""];

	const foot = footer(s, w, row, split);
	let bottom = [s.note ? "" : foot.text];
	if (s.note) bottom = wrap(s.note, w).slice(0, 4);
	let bottomHits = s.note ? [] : foot.hits.map(k => ({ ...k, y: 1 }));
	let confirmScroll = 0;
	let confirmRoom = 0;
	if (s.confirm) {
		const c = confirmLines(s.confirm, w, s.h);
		bottom = c.lines;
		bottomHits = c.hits;
		confirmScroll = c.maxScroll;
		confirmRoom = c.room;
	}
	const room = Math.max(0, s.h - top.length - bottom.length - 1);

	let body: string[];
	let maxScroll = 0;
	const scrolled = (all: string[], cols: number) => {
		maxScroll = Math.max(0, all.length - room);
		const from = Math.min(s.scroll, maxScroll);
		const shown = all.slice(from, from + room);
		if (from && room > 2) shown[0] = dim(cut("↑ more", cols));
		if (from < maxScroll && room > 2) shown[room - 1] = dim(cut("↓ more", cols));
		return shown;
	};
	const view = s.only && s.view === "list" ? "details" : s.view;
	if (view === "keys") body = scrolled([bold("Keys"), "", ...KEYS.map(([k, what]) => (k ? `${bold(pad(k, 7))}${dim(cut(what, w - 7))}` : ""))], w);
	else if (view === "messages") body = scrolled([bold("Messages between agents"), "", ...(s.messages.length ? messageLines(s.messages.toReversed(), s, w) : wrap("None yet. Ask a chat to work with another one, or to start a Codex or omp agent.", w).map(dim))], w);
	else if (view === "details") body = scrolled(detailLines(row, s, w), w);
	else {
		const left = split ? Math.min(60, Math.floor(w * 0.45)) : w;
		const list = listLines(s, left, room);
		list.forEach((l, i) => l.id && hits.push({ x1: 1, x2: left, y: top.length + i + 1, id: l.id }));
		body = list.map(l => l.text);
		if (split && row) {
			const side = scrolled(detailLines(row, s, w - left - 3), w - left - 3);
			body = Array.from({ length: Math.max(body.length, room) }, (_, i) => `${pad(body[i] ?? "", left)} ${dim("│")} ${side[i] ?? ""}`);
		}
	}
	while (body.length < room) body.push("");
	const lines = [...[...top, ...body.slice(0, room), ""].slice(0, s.h - bottom.length), ...bottom];
	const start = lines.length - bottom.length;
	for (const k of bottomHits) hits.push({ ...k, y: start + k.y });
	return { lines, hits, maxScroll, confirmScroll, confirmRoom };
}
