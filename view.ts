// Draws the pane. Pure: everything it shows comes in, lines of text go out.
// The look is the user's choice: cards, state badges and the Rex logo's gradient. Plain text keeps the terminal's
// own colour, so it stays readable on a light theme too.
import type { Helper, Job, LogEntry, Phase } from "./bus.ts";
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
	team: Helper[];
	waitingFor: string[];
	changes?: Changes;
	pull?: Pull;
	/** The branch has work its open pull request does not have. */
	toPush?: boolean;
	watched?: boolean;
	messages: LogEntry[];
};
export type Limit = { id: string; name: string; used: number; resetsAt: number | null };
/** The project's larger goals. `columns` is missing when it has no board. */
export type Board = { project: string; at: number; of: number; columns?: { name: string; goals: { title: string; notes: string[]; chats: Row[] }[] }[]; col: number; row: number };
/** Something a chat wants the user to see. `open`: that chat still is. */
export type Note = { id: string; chat: string; open: boolean; project: string; text: string; link?: string; at: number };
export type Screen = {
	w: number;
	h: number;
	now: number;
	frame: number;
	view: "list" | "details" | "messages" | "keys" | "board" | "notices";
	board?: Board;
	notices: Note[];
	/** The chosen notice. */
	notice?: string;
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
export type Hit = { x1: number; x2: number; y: number; id?: string; key?: string; notice?: string; goal?: { col: number; row: number } };
export type Drawn = { lines: string[]; hits: Hit[]; /** The furthest the open view can scroll. */ maxScroll: number; /** The same for the question, and how many of its lines fit. */ confirmScroll: number; confirmRoom: number };

// ───────────────────────── text ─────────────────────────
const E = "\x1b[";
const sgr = (on: number, off: number) => (s: string) => (s ? `${E}${on}m${s}${E}${off}m` : "");
const bold = sgr(1, 22);
type RGB = [number, number, number];
const CYAN: RGB = [60, 210, 255];
const GREEN: RGB = [110, 220, 140];
const AMBER: RGB = [255, 184, 77];
const RED: RGB = [255, 95, 95];
const GREY: RGB = [140, 145, 163];
const FAINT: RGB = [74, 79, 99];
const LIGHT: RGB = [222, 226, 238];
const INK: RGB = [20, 22, 30];
const fg = ([r, g, b]: RGB, s: string) => (s ? `${E}38;2;${r};${g};${b}m${s}${E}39m` : "");
const bg = ([r, g, b]: RGB, s: string) => `${E}48;2;${r};${g};${b}m${s}${E}49m`;
const dim = (s: string) => fg(GREY, s);
const red = (s: string) => fg(RED, s);
const green = (s: string) => fg(GREEN, s);
const yellow = (s: string) => fg(AMBER, s);
const cyan = (s: string) => fg(CYAN, s);
/** The Rex logo: pink, purple, blue, cyan. */
const REX: RGB[] = [[255, 80, 160], [190, 90, 255], [90, 150, 255], [60, 210, 255]];
function brand(t: number): RGB {
	const x = Math.max(0, Math.min(1, t)) * (REX.length - 1);
	const k = Math.min(REX.length - 2, Math.floor(x));
	return REX[k].map((v, n) => Math.round(v + (REX[k + 1][n] - v) * (x - k))) as RGB;
}
const gradient = (s: string) => [...s].map((c, i, all) => fg(brand(i / Math.max(1, all.length - 1)), c)).join("");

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
	if (m < 1) return "under 1m";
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
const LOOK: Record<State, { color: RGB; label: string }> = {
	blocked: { color: AMBER, label: "NEEDS YOU" },
	error: { color: RED, label: "FAILED" },
	done: { color: GREEN, label: "DONE" },
	working: { color: CYAN, label: "WORKING" },
	idle: { color: GREY, label: "IDLE" },
};
function badge(r: Row, w: number): string {
	const { color, label } = LOOK[r.state];
	return bg(color, fg(INK, bold(` ${label}${r.ask && w >= 60 ? ` · ${r.ask.toUpperCase()}` : ""} `)));
}

/** A rounded box, exactly w wide. The title and a badge sit in its top edge. */
function box(lines: string[], w: number, edge: RGB | "brand", title = "", right = ""): string[] {
	const paint = (s: string, at: number) => fg(edge === "brand" ? brand(at) : edge, s);
	const line = (n: number) => (edge === "brand" ? gradient("─".repeat(n)) : fg(edge, "─".repeat(n)));
	const inner = w - 4;
	const r = right ? ` ${right} ` : "";
	const name = title ? ` ${cut(title, Math.max(1, w - 6 - width(r)))} ` : "";
	const top = `${paint("╭─", 0)}${name}${line(Math.max(0, w - 3 - width(name) - width(r)))}${r}${paint("╮", 1)}`;
	return [top, ...lines.map(l => `${paint("│", 0)} ${pad(cut(l, inner), inner)} ${paint("│", 1)}`), `${paint("╰", 0)}${line(w - 2)}${paint("╯", 1)}`];
}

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
/** Agents by name; commands only counted, since their text means little at a glance. */
function running(jobs: Job[]): string {
	const agents = jobs.filter(j => j.kind === "task").map(jobText);
	const commands = jobs.length - agents.length;
	return [...agents, commands ? `${commands} command${commands === 1 ? "" : "s"} running` : ""].filter(Boolean).join("  ·  ");
}
const jobText = (j: Job) => `${j.label.split("\n")[0]}${j.percent != null ? ` ${j.percent}%` : ""}`;

/** Which agent and project, how long it has needed the user, and who it is waiting for. */
const origin = (r: Row, s: Screen) => [r.kind === "codex" ? "Codex" : "omp", r.project, r.state === "blocked" && r.since ? `waiting ${duration(s.now - r.since)}` : "", r.waitingFor.length ? `waiting for ${r.waitingFor.join(", ")}` : ""].filter(Boolean).join(" · ");
/** The plan without what was given up. */
const steps = (r: Row) => r.plan.flatMap(p => p.tasks).filter(t => t.status !== "abandoned");
/** How far the plan is, or the subagents when there is no plan. */
function progress(r: Row, w: number): string {
	const all = steps(r);
	const [done, total, what] = all.length ? [all.filter(t => FINISHED[t.status]).length, all.length, "steps"] : [r.team.filter(h => h.state !== "running").length, r.team.length, "agents"];
	return total ? cut(`${bar(done / total, Math.min(16, Math.max(6, Math.floor(w / 4))), false)} ${done}/${total}${w < 20 ? "" : ` ${dim(what)}`}`, w) : "";
}
function helperLine(h: Helper, s: Screen, w: number): string {
	const sign = h.state === "running" ? cyan(spin(s)) : h.state === "done" ? green("✓") : red("✗");
	const name = h.state === "running" ? h.id : dim(h.id);
	return cut(`${sign} ${name}${h.percent != null && h.state === "running" ? cyan(` ${h.percent}%`) : ""}${h.what ? dim(`  ${h.what}`) : ""}`, w);
}
function stepLine(t: Phase["tasks"][number], s: Screen, w: number): string {
	return cut(FINISHED[t.status] ? `${green("✓")} ${dim(t.content)}` : ACTIVE[t.status] ? `${cyan(spin(s))} ${bold(t.content)}` : `${dim("○")} ${t.content}`, w);
}
/** The part of the plan around the step being worked on, and the subagents, for a card. */
function checklist(r: Row, s: Screen, w: number): string[] {
	const out: string[] = [];
	const all = steps(r);
	if (r.state !== "idle" && r.state !== "done" && all.some(t => !FINISHED[t.status])) {
		const active = all.findIndex(t => ACTIVE[t.status]);
		const at = active < 0 ? all.findIndex(t => !FINISHED[t.status]) : active;
		const from = Math.max(0, Math.min(at - 1, all.length - 4));
		out.push(...all.slice(from, from + 4).map(t => stepLine(t, s, w)));
		const after = all.slice(from + 4).filter(t => !FINISHED[t.status]).length;
		if (after > 0) out.push(dim(`  ${after} more to do`));
	}
	const team = r.team.toSorted((a, b) => Number(b.state === "running") - Number(a.state === "running") || b.at - a.at);
	if (team.some(h => h.state === "running")) {
		if (all.length) out.push(dim(`${team.filter(h => h.state !== "running").length} of ${team.length} agents finished`));
		out.push(...team.slice(0, 4).map(h => helperLine(h, s, w)));
		if (team.length > 4) out.push(dim(`  ${team.length - 4} more`));
	}
	return out;
}
const changed = (c: Changes) => `${c.files} file${c.files === 1 ? "" : "s"} ${green(`+${c.added}`)} ${red(`-${c.removed}`)}`;

const ORDER: Record<State, number> = { blocked: 0, error: 1, working: 2, done: 3, idle: 4 };
/** Longest waiting first where the user is needed. Elsewhere a fixed order, so cards do not jump while they are read. */
export const inOrder = (rows: Row[]): Row[] => rows.toSorted((a, b) => ORDER[a.state] - ORDER[b.state] || (a.state === "blocked" ? (a.since ?? 0) - (b.since ?? 0) : 0) || a.id.localeCompare(b.id));

// ───────────────────────── views ─────────────────────────
function card(r: Row, s: Screen, w: number): string[] {
	const inner = w - 4;
	const on = r.id === s.selected;
	const lines = [dim(cut(origin(r, s), inner))];
	if ((r.state === "blocked" || r.state === "error") && r.msg) lines.push(fg(LOOK[r.state].color, cut(r.msg, inner)));
	else if (r.goal) lines.push(cut(r.goal, inner));
	if (progress(r, inner)) lines.push(progress(r, inner), ...checklist(r, s, inner));
	const work = [r.changes?.files ? changed(r.changes) : "", r.pull ? pullTag(r.pull, w < 60) : ""].filter(Boolean).join(dim("  ·  "));
	if (work) lines.push(work);
	if (r.jobs.length) lines.push(`${cyan(spin(s))} ${cyan(cut(running(r.jobs), inner - 2))}`);
	return box(lines, w, on ? "brand" : FAINT, `${mark(r, s)} ${on ? bold(r.title) : r.title}`, badge(r, w));
}

/** From this width cards stand in two columns. */
const TWO = 118;
/** How far up or down moves when cards stand side by side. */
export const columns = (w: number) => (w >= TWO ? 2 : 1);
function cards(s: Screen, h: number): { lines: string[]; hits: Hit[] } {
	const rows = inOrder(s.rows);
	if (!rows.length) return { lines: box(wrap("Start omp in any Rex pane and it appears here. A chat that was open before Steersman was installed appears after a restart.", s.w - 4).map(dim), s.w, FAINT, bold("No open chats")).slice(0, h), hits: [] };
	const cols = columns(s.w);
	const w = Math.floor((s.w - (cols - 1)) / cols);
	const all: string[] = [];
	const hits: Hit[] = [];
	const tops: number[] = [];
	let chosen = 0;
	for (let i = 0; i < rows.length; i += cols) {
		const side = rows.slice(i, i + cols).map(r => card(r, s, w));
		if (rows.slice(i, i + cols).some(r => r.id === s.selected)) chosen = tops.length;
		tops.push(all.length);
		const tall = Math.max(...side.map(c => c.length));
		for (let y = 0; y < tall; y++) {
			all.push(side.map(c => pad(c[y] ?? "", w)).join(" "));
			side.forEach((c, k) => y < c.length && hits.push({ x1: k * (w + 1) + 1, x2: k * (w + 1) + w, y: all.length, id: rows[i + k].id }));
		}
	}
	if (all.length <= h || h < 3) return { lines: all.slice(0, h), hits: hits.filter(x => x.y <= h) };
	// Keep the whole chosen card on the screen, with a line above and below for what is hidden.
	const end = tops[chosen + 1] ?? all.length;
	// Start at a card's top edge, so no card is cut in half above.
	const first = end + 1 <= h ? 0 : (tops.slice(0, chosen + 1).find(y => y > 0 && end + 2 - y <= h) ?? tops[chosen]);
	const from = Math.max(0, first - 1);
	const lines = all.slice(from, from + h);
	const kept = hits.map(x => ({ ...x, y: x.y - from })).filter(x => x.y > (from ? 1 : 0) && x.y < (from + h < all.length ? h : h + 1));
	const hidden = (after: boolean) => rows.filter((r, i) => !kept.some(x => x.id === r.id) && (after ? Math.floor(i / cols) > chosen : Math.floor(i / cols) < chosen)).length;
	if (from) lines[0] = dim(`  ↑ ${hidden(false) || "a bit"} more`);
	if (from + h < all.length) lines[h - 1] = dim(`  ↓ ${hidden(true) || "a bit"} more`);
	return { lines, hits: kept };
}

/** Cards below each other, from the first one that keeps the chosen card whole, with a count of the hidden ones. */
function stack(blocks: string[][], chosen: number, h: number): { lines: string[]; tops: Map<number, number> } {
	const last = blocks.length - 1;
	let first = 0;
	while (first < chosen && blocks.slice(first, chosen + 1).flat().length + (first ? 1 : 0) + (chosen < last ? 1 : 0) > h) first++;
	const lines = first ? [dim(`↑ ${first} more`)] : [];
	const tops = new Map<number, number>();
	let i = first;
	for (; i <= last; i++) {
		const room = h - lines.length - (i < last ? 1 : 0);
		if (blocks[i].length > room && i > first) break;
		tops.set(i, lines.length);
		lines.push(...blocks[i].slice(0, Math.max(0, room)));
	}
	if (i <= last) lines.push(dim(`↓ ${last + 1 - i} more`));
	return { lines: lines.slice(0, h), tops };
}

/** Narrower columns than this are unreadable, so then only some stand side by side, around the chosen one. */
const COLUMN = 19;
function boardView(b: Board, s: Screen, h: number): { lines: string[]; hits: Hit[] } {
	const where = b.of > 1 ? dim(`${b.at + 1} of ${b.of} projects`) : "";
	const title = `${pad(cut(bold(b.project), s.w - width(where) - 1), s.w - width(where))}${where}`;
	if (!b.columns?.length) {
		const how = b.columns ? "docs/board.md has no columns yet. Give it headings such as ## Later, ## Next, ## Doing and ## Done, with one list item for each goal." : `No board yet. Ask a chat in this project to "draft docs/board.md from our plans": headings such as ## Later, ## Next, ## Doing and ## Done become columns, and list items become goals.`;
		return { lines: [title, ...box(wrap(how, s.w - 4).map(dim), s.w, FAINT)].slice(0, h), hits: [] };
	}
	const n = b.columns.length;
	const side = Math.max(1, Math.min(n, Math.floor((s.w + 1) / (COLUMN + 1))));
	const w = Math.floor((s.w - (side - 1)) / side);
	const from = Math.max(0, Math.min(n - side, b.col - Math.floor((side - 1) / 2)));
	const hits: Hit[] = [];
	const shown = b.columns.slice(from, from + side).map((c, k) => {
		const col = from + k;
		const name = `${k === 0 && from ? "‹ " : ""}${c.name} ${c.goals.length}${k === side - 1 && from + side < n ? " ›" : ""}`;
		const blocks = c.goals.map((g, row) => {
			const on = col === b.col && row === b.row;
			const lines = wrap(g.title, w - 4).map(l => (on ? bold(l) : l));
			// The chosen goal opens up; the others show the start of their notes.
			lines.push(...(on ? g.notes.flatMap(t => wrap(t, w - 4)) : g.notes.slice(0, 1).map(t => cut(t, w - 4))).map(dim));
			for (const r of g.chats) lines.push(cut(`${mark(r, s)} ${r.title}`, w - 4), ...[progress(r, w - 4)].filter(Boolean));
			return box(lines, w, on ? "brand" : FAINT);
		});
		const { lines, tops } = stack(blocks, col === b.col ? b.row : 0, Math.max(0, h - 2));
		for (const [row, top] of tops) for (let y = top; y < Math.min(lines.length, top + blocks[row].length); y++) hits.push({ x1: k * (w + 1) + 1, x2: k * (w + 1) + w, y: y + 3, goal: { col, row } });
		const color = brand(col / Math.max(1, n - 1));
		return [cut(col === b.col ? fg(color, bold(name)) : fg(color, name), w), ...lines];
	});
	const lines = [title];
	for (let y = 0; y < Math.max(...shown.map(c => c.length)); y++) lines.push(shown.map(c => pad(c[y] ?? "", w)).join(" "));
	return { lines: lines.slice(0, h), hits: hits.filter(x => x.y <= h) };
}

/** What the chats want the user to see, on every screen until it is cleared: the newest three, or one line on a short pane. */
function noticeBar(s: Screen, w: number): { lines: string[]; hits: Hit[] } {
	const newest = s.notices.toSorted((a, b) => b.at - a.at);
	if (!newest.length || s.view === "notices") return { lines: [], hits: [] };
	if (s.h < 30 || s.view === "board") {
		const count = newest.length > 1 ? `${newest.length} notices: ` : "";
		return { lines: [cut(`${yellow("●")} ${yellow(count)}${newest[0].text}`, w)], hits: [{ x1: 1, x2: w, y: 1, notice: newest[0].id }] };
	}
	const inner = w - 4;
	const lines = newest.slice(0, 3).map(n => {
		const right = `${n.link ? cyan("↗ ") : ""}${dim(cut(w >= 60 ? `${n.project} · ${duration(s.now - n.at)}` : n.project, Math.floor(inner / 3)))}`;
		return `${yellow("●")} ${pad(cut(n.text, inner - 4 - width(right)), inner - 4 - width(right))}  ${right}`;
	});
	const hits = lines.map((_, i) => ({ x1: 1, x2: w, y: i + 2, notice: newest[i].id }));
	if (newest.length > 3) lines.push(dim(`  ${newest.length - 3} more`));
	return { lines: box(lines, w, AMBER, bold(yellow("Notices"))), hits };
}
function noticesView(s: Screen, h: number): { lines: string[]; hits: Hit[] } {
	const inner = s.w - 4;
	if (!s.notices.length) return { lines: box(wrap(`Nothing to see. Tell a chat "let me know when this is ready, with a link to test it", and it leaves a notice here that stays until you clear it.`, inner).map(dim), s.w, FAINT, bold(gradient("Notices"))).slice(0, h), hits: [] };
	const blocks = s.notices.map(n => {
		const on = n.id === s.notice;
		const lines = [...wrap(n.text, inner).map(l => (on ? bold(l) : l)), ...(n.link ? (on ? wrap(n.link, inner) : [cut(n.link, inner)]).map(cyan) : []), dim(cut(`${n.chat}${n.open ? "" : " (closed)"}`, inner))];
		return box(lines, s.w, on ? "brand" : FAINT, on ? bold(n.project) : n.project, dim(duration(s.now - n.at)));
	});
	const { lines, tops } = stack(blocks, Math.max(0, s.notices.findIndex(n => n.id === s.notice)), h);
	const hits: Hit[] = [];
	for (const [i, top] of tops) for (let y = top; y < Math.min(lines.length, top + blocks[i].length); y++) hits.push({ x1: 1, x2: s.w, y: y + 1, notice: s.notices[i].id });
	return { lines, hits };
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
	if (!r) return box(wrap(s.only ? "The chat beside this pane has not reported yet. Restart omp there, or press Tab for all chats." : "That chat has closed.", w - 4).map(dim), w, FAINT, bold("Chat"));
	const inner = w - 4;
	const head = [...(width(r.title) > inner - 26 ? wrap(r.title, inner).map(bold) : []), ...wrap(origin(r, s), inner).map(dim)];
	if (r.goal) head.push(...wrap(r.goal, inner).map(bold));
	if (r.msg && r.msg !== r.goal) head.push("", ...wrap(r.msg, inner).map(l => (r.state === "blocked" || r.state === "error" ? fg(LOOK[r.state].color, l) : dim(l))));
	if (progress(r, inner)) head.push("", progress(r, inner));
	if (r.changes?.files) head.push("", `${changed(r.changes)} ${dim(`on ${r.changes.branch}`)}`);
	const out = box(head, w, "brand", `${mark(r, s)} ${bold(r.title)}`, badge(r, w));
	if (r.pull) out.push(...box(pullLines(r, inner), w, FAINT, bold(gradient("Pull request"))));

	const plan: string[] = [];
	r.plan.forEach((p, i) => {
		if (i) plan.push("");
		if (p.name) plan.push(`${fg(brand(i / Math.max(1, r.plan.length - 1)), bold(cut(p.name, inner - 8)))} ${dim(`${p.tasks.filter(t => FINISHED[t.status]).length}/${p.tasks.filter(t => t.status !== "abandoned").length}`)}`);
		p.tasks.forEach((t, k) => {
			const last = k === p.tasks.length - 1;
			const rail = fg(FAINT, last ? "└─" : "├─");
			if (FINISHED[t.status]) plan.push(cut(`${rail} ${green("✓")} ${dim(t.content)}`, inner));
			else if (ACTIVE[t.status]) plan.push(...wrap(t.content, inner - 5).map((l, n) => `${n ? fg(FAINT, last ? "  " : "│ ") : rail} ${n ? " " : cyan(spin(s))} ${bold(l)}`));
			else plan.push(cut(t.status === "abandoned" ? `${rail} ${dim(`– ${t.content}`)}` : `${rail} ${dim("○")} ${t.content}`, inner));
		});
	});
	if (r.jobs.length) plan.push(...(plan.length ? ["", dim("Running")] : []), ...r.jobs.map(j => cut(`${cyan(spin(s))} ${cyan(jobText(j))}`, inner)));
	if (plan.length) out.push(...box(plan, w, FAINT, bold(gradient(r.plan.length ? "Plan" : "Running"))));
	if (r.team.length) out.push(...box(r.team.map(h => helperLine(h, s, inner - 8)).map((l, i) => `${pad(l, inner - 8)}${dim(duration((r.team[i].endedAt ?? s.now) - r.team[i].at).padStart(8))}`), w, FAINT, bold(gradient("Agents"))));
	if (r.messages.length) out.push(...box(messageLines(r.messages.slice(-10), s, inner), w, FAINT, bold(gradient("Messages"))));
	return out;
}

/** A heavy line in the Rex colours for the used part, a faint one for the rest. */
function bar(frac: number, w: number, warn = frac >= 0.8): string {
	const filled = Math.round(Math.max(0, Math.min(1, frac)) * w);
	let out = "";
	for (let i = 0; i < filled; i++) out += fg(warn ? (frac >= 0.9 ? RED : AMBER) : brand(i / Math.max(1, w - 1)), "━");
	return out + fg(FAINT, "─".repeat(w - filled));
}
/** Whose limit it is, by colour: Claude, a Claude model with a limit of its own (Fable), or Codex. None is a warning colour. */
const limitColor = (id: string): RGB => (!id.startsWith("anthropic:") ? [95, 205, 190] : id.split(":").length > 2 ? [190, 140, 255] : [226, 140, 110]);
function usagePanel(s: Screen, w: number): string[] {
	if (!s.limits.length) return box([dim("Reading usage…")], w, "brand", bold(gradient("Usage")));
	const inner = w - 4;
	const name = 12;
	const long = Math.max(4, inner - name - 14);
	const lines = s.limits.map(l => {
		const pct = `${Math.round(l.used * 100)}%`.padStart(4);
		return `${pad(fg(limitColor(l.id), cut(l.name, name - 1)), name)}${bar(l.used, long)} ${l.used >= 0.9 ? red(bold(pct)) : l.used >= 0.8 ? yellow(bold(pct)) : pct} ${dim(l.resetsAt ? duration(l.resetsAt - s.now) : "")}`;
	});
	const old = s.now - s.usageAt;
	return box(lines, w, "brand", bold(gradient("Usage")), old > 5 * 60_000 ? yellow(`read ${duration(old)} ago`) : "");
}
function header(s: Screen, w: number): string {
	const n = (state: State) => s.rows.filter(r => r.state === state).length;
	const parts = [dim(`${s.rows.length} chat${s.rows.length === 1 ? "" : "s"}`), n("working") ? cyan(`${n("working")} working`) : "", n("blocked") ? yellow(`${n("blocked")} need${n("blocked") === 1 ? "s" : ""} you`) : "", dim(new Date(s.now).toTimeString().slice(0, 5))].filter(Boolean);
	const left = bold(gradient("◆ steersman"));
	while (parts.length > 1 && width(left) + 2 + width(parts.join(" · ")) > w) parts.shift();
	return cut(`${pad(left, w - width(parts.join(" · ")))}${parts.join(fg(FAINT, " · "))}`, w);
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
	["Arrows", "choose a chat, or scroll"],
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
	["i", "notices the chats left for you, and back"],
	["Enter", "on a notice: open its link"],
	["g", "on a notice: go to the chat that left it"],
	["x", "on a notice: clear it"],
	["", ""],
	["b", "board of the project's larger goals, and back"],
	["⇧Arrow", "on the board: move the goal (or H J K L)"],
	["Tab", "on the board: the next project"],
	["", ""],
	["m", "messages between agents"],
	["s", "stop messages between agents, or allow them"],
	["Tab", "only the chat beside this pane, or all"],
	["Esc", "back"],
	["q", "close this pane"],
];

function footer(s: Screen, w: number, row: Row | undefined): { text: string; hits: Hit[] } {
	const keys: [string, string, string][] = [];
	if (s.view === "keys" || s.view === "messages") keys.push(["Esc", "back", "\x1b"]);
	else if (s.view === "board") {
		const goal = s.board?.columns?.[s.board.col]?.goals[s.board.row];
		keys.push(["Esc", "back", "\x1b"]);
		// Not a key to click: it needs a direction.
		if (goal) keys.push(["⇧Arrow", "move", ""]);
		if (goal?.chats.length) keys.push(["Enter", "go", "\r"]);
		if (s.board && s.board.of > 1) keys.push(["Tab", "next project", "\t"]);
	} else if (s.view === "notices") {
		const n = s.notices.find(x => x.id === s.notice);
		if (n?.link) keys.push(["Enter", "open link", "\r"]);
		if (n) keys.push(["x", "clear", "x"]);
		if (n?.open) keys.push(["g", "go to chat", "g"]);
		keys.push(["Esc", "back", "\x1b"]);
	} else {
		if (row && !s.only) keys.push(["Enter", "go", "\r"]);
		if (s.view === "list" && row && !s.only) keys.push(["Space", "details", " "]);
		if (s.view === "details" && !s.only) keys.push(["Esc", "back", "\x1b"]);
		if (s.view === "details" || s.only) {
			if (row?.changes?.files) keys.push(["r", "review", "r"]);
			const step = row && pullStep(row);
			if (step) keys.push(["p", step, "p"]);
		}
		if (s.rows.some(r => r.state === "blocked")) keys.push(["n", "next", "n"]);
		if (s.notices.length) keys.push(["i", "notices", "i"]);
		keys.push(["b", "board", "b"]);
	}
	// The way to every other key always fits.
	const last: [string, string, string] = ["?", "keys", "?"];
	const len = (k: [string, string, string]) => width(k[0]) + 3 + width(k[1]);
	while (keys.length && keys.reduce((n, k) => n + len(k) + 2, 0) + len(last) > w) keys.pop();
	if (s.view !== "keys") keys.push(last);
	const hits: Hit[] = [];
	let text = "";
	for (const k of keys) {
		if (text) text += "  ";
		const x = width(text) + 1;
		text += `${bg(FAINT, fg(LIGHT, ` ${k[0]} `))} ${dim(k[1])}`;
		hits.push({ x1: x, x2: x + len(k) - 1, y: 0, key: k[2] });
	}
	return { text, hits };
}

/** Asks before anything leaves this PC or is deleted. */
function confirmLines(c: NonNullable<Screen["confirm"]>, w: number, h: number): { lines: string[]; hits: Hit[]; maxScroll: number; room: number } {
	const inner = Math.min(w, 90) - 4;
	const body = c.lines.flatMap(l => (l.startsWith("  ") ? wrap(l, inner - 4).map(x => dim(`    ${x}`)) : wrap(l, inner - 2).map((x, i) => (i ? `  ${x}` : `• ${x}`))));
	const all = [...wrap(c.title, inner).map(l => bold(gradient(l))), ...body];
	const room = Math.max(1, h - 4);
	const maxScroll = Math.max(0, all.length - room);
	const from = Math.min(c.scroll, maxScroll);
	const text = all.slice(from, from + room);
	const read = c.read || from >= maxScroll;
	const key = (k: string, what: string) => `${bg(FAINT, fg(LIGHT, ` ${k} `))} ${what}`;
	const lines = box([...text, "", read ? `${key("y", "yes")}  ${key("Esc", "no")}${maxScroll ? dim("   ↑↓ scroll") : ""}` : `${key("↓", "read on")}  ${key("Esc", "no")}`], inner + 4, "brand");
	const y = lines.length - 1;
	return { lines, maxScroll, room, hits: read ? [{ x1: 3, x2: 9, y, key: "y" }, { x1: 12, x2: 19, y, key: "\x1b" }] : [{ x1: 3, x2: 13, y, key: "\x1b[B" }, { x1: 16, x2: 23, y, key: "\x1b" }] };
}

export function draw(s: Screen): Drawn {
	const w = s.w;
	const row = s.rows.find(r => r.id === s.selected);
	const hits: Hit[] = [];
	// On a very short pane the chats matter more than the usage. The board and the notices need all the room.
	const usage = s.h >= 18 && s.view !== "board" && s.view !== "notices" ? usagePanel(s, w) : [];
	const notices = noticeBar(s, w);
	for (const x of notices.hits) hits.push({ ...x, y: 1 + x.y });
	const top = [header(s, w), ...notices.lines, ...usage, ...(s.paused ? [yellow(cut("Messages between agents are stopped. Press s to allow them.", w))] : [])];

	const foot = footer(s, w, row);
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
	if (view === "keys") body = scrolled(box(KEYS.map(([k, what]) => (k ? `${bold(pad(k, 7))}${dim(cut(what, w - 11))}` : "")), w, FAINT, bold(gradient("Keys"))), w);
	else if (view === "messages") body = scrolled(box(s.messages.length ? messageLines(s.messages.toReversed(), s, w - 4) : wrap("None yet. Ask a chat to work with another one, or to start a Codex or omp agent.", w - 4).map(dim), w, FAINT, bold(gradient("Messages between agents"))), w);
	else if (view === "details") body = scrolled(detailLines(row, s, w), w);
	else {
		const list = view === "notices" ? noticesView(s, room) : view === "board" && s.board ? boardView(s.board, s, room) : cards(s, room);
		body = list.lines;
		for (const x of list.hits) hits.push({ ...x, y: top.length + x.y });
	}
	while (body.length < room) body.push("");
	const lines = [...[...top, ...body.slice(0, room), ""].slice(0, s.h - bottom.length), ...bottom].map(l => cut(l, w));
	const start = lines.length - bottom.length;
	for (const k of bottomHits) hits.push({ ...k, y: start + k.y });
	return { lines, hits, maxScroll, confirmScroll, confirmRoom };
}
