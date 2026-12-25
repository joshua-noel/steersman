// Rex overview pane. Run: node pane.ts [--anchor <rex block id>]   (Node 24+ runs .ts directly)
// Reads ~/.omp/agent/overview/*.json (written by extension.ts), Rex program status and `omp usage`.
// Keys: ↑↓/jk select · Enter open · Esc back · Tab overview ⇄ this chat · g go to chat · q quit.
// Mouse: click a card to open it, wheel to move.
import { execFile } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";

const DIR = join(homedir(), ".omp", "agent", "overview");
const PREFS = join(DIR, "pane-prefs.json");
const HISTORY = join(DIR, "usage-history.json");
const anchorArg = process.argv.indexOf("--anchor");
const ANCHOR = anchorArg > 0 ? process.argv[anchorArg + 1] : (process.env.REX_OVERVIEW_ANCHOR ?? "");

type Step = { content: string; status: string };
type Phase = { name: string; tasks: Step[] };
type Job = { id: string; label: string; kind: string; percent: number | null };
type Chat = { sessionId: string; pid: number; rexBlock: string | null; title: string; goal: string; plan: Phase[]; jobs: Job[]; updatedAt: number };
type RexStatus = { state: string; kind?: string; msg?: string };
type Limit = { id: string; used: number; resetsAt: number | null };
type Hit = { x1: number; x2: number; y1: number; y2: number; id: string };

function findExe(name: string, fallbacks: string[]): string {
	const exts = process.platform === "win32" ? [".exe", ".cmd", ""] : [""];
	for (const dir of (process.env.PATH ?? "").split(delimiter))
		for (const ext of exts) if (dir && existsSync(join(dir, name + ext))) return join(dir, name + ext);
	return fallbacks.find(p => existsSync(p)) ?? name;
}
const REX = findExe("rex", [join(homedir(), "AppData/Local/Superlogical/Rex/bin/rex.exe"), "/Applications/Rex.app/Contents/MacOS/rex"]);
const OMP = findExe("omp", [join(homedir(), "AppData/Local/omp/omp.exe")]);

function run(cmd: string, args: string[], timeout = 20000): Promise<string> {
	const { promise, resolve } = Promise.withResolvers<string>();
	execFile(cmd, args, { windowsHide: true, timeout, encoding: "utf8", maxBuffer: 4 << 20 }, (_e, out) => resolve(out ?? ""));
	return promise;
}

// ───────────────────────── state ─────────────────────────
let chats: Chat[] = [];
const status = new Map<string, RexStatus>();
// Three failed status reads in a row mean the chat's Rex block is gone (a crashed chat leaves its pid behind).
const misses = new Map<string, number>();
let limits: Limit[] = [];
let usageAt = 0;
let history: { at: number; used: number }[] = [];
let mode: "overview" | "chat" = "overview";
let view: "list" | "detail" = "list";
let selected = 0;
let detailId = "";
let hits: Hit[] = [];
let note = "";
let frame = 0;
try {
	mode = JSON.parse(readFileSync(PREFS, "utf8")).mode === "chat" ? "chat" : "overview";
} catch {}
try {
	history = JSON.parse(readFileSync(HISTORY, "utf8"));
} catch {}

function alive(pid: number): boolean {
	if (!pid) return false;
	try {
		process.kill(pid, 0);
		return true;
	} catch (e) {
		return (e as NodeJS.ErrnoException).code === "EPERM";
	}
}

function loadChats() {
	const out: Chat[] = [];
	let names: string[] = [];
	try {
		names = readdirSync(DIR).filter(n => n.endsWith(".json") && !n.startsWith("pane-") && !n.startsWith("usage-"));
	} catch {}
	for (const n of names) {
		try {
			const c = JSON.parse(readFileSync(join(DIR, n), "utf8")) as Chat;
			if (alive(c.pid) && (misses.get(c.rexBlock ?? "") ?? 0) < 3) out.push(c);
		} catch {}
	}
	chats = out;
}

async function loadStatus() {
	await Promise.all(
		chats.map(async c => {
			if (!c.rexBlock) return;
			const block = c.rexBlock;
			const raw = await run(REX, ["block", "call", "-b", block, "program_status"], 8000);
			if (!raw.trim()) {
				misses.set(block, (misses.get(block) ?? 0) + 1);
				status.delete(c.sessionId);
				return;
			}
			misses.delete(block);
			try {
				const recs = (JSON.parse(raw).records ?? []) as RexStatus[];
				status.set(c.sessionId, recs.find(r => r.state) ?? { state: "idle" });
			} catch {
				status.delete(c.sessionId);
			}
		}),
	);
}

async function loadUsage() {
	const raw = await run(OMP, ["usage", "--json", "--provider", "anthropic"], 60000);
	try {
		const data = JSON.parse(raw) as { reports?: { limits?: { id: string; amount: { usedFraction: number }; window?: { resetsAt?: number } }[] }[] };
		const next: Limit[] = [];
		for (const r of data.reports ?? []) for (const l of r.limits ?? []) next.push({ id: l.id, used: l.amount.usedFraction, resetsAt: l.window?.resetsAt ?? null });
		if (!next.length) return;
		limits = next;
		usageAt = Date.now();
		const five = next.find(l => l.id.endsWith(":5h"));
		if (five) {
			history.push({ at: usageAt, used: five.used });
			history = history.filter(h => usageAt - h.at < 5 * 3600_000).slice(-300);
			writeFileSync(HISTORY, JSON.stringify(history));
		}
	} catch {}
}

// ───────────────────────── colour and text ─────────────────────────
const E = "\x1b[";
type RGB = [number, number, number];
const PINK: RGB = [255, 80, 160];
const PURPLE: RGB = [190, 90, 255];
const BLUE: RGB = [90, 150, 255];
const CYAN: RGB = [60, 210, 255];
const GREEN: RGB = [110, 220, 140];
const AMBER: RGB = [255, 184, 77];
const RED: RGB = [255, 95, 95];
const GREY: RGB = [120, 124, 140];
const FAINT: RGB = [62, 66, 82];
const TEXT: RGB = [222, 226, 238];
const INK: RGB = [20, 22, 30];

const fg = ([r, g, b]: RGB, s: string) => `${E}38;2;${r};${g};${b}m${s}${E}39m`;
const bg = ([r, g, b]: RGB, s: string) => `${E}48;2;${r};${g};${b}m${s}${E}49m`;
const bold = (s: string) => `${E}1m${s}${E}22m`;
const strip = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, "");

function mix(a: RGB, b: RGB, t: number): RGB {
	return [0, 1, 2].map(i => Math.round(a[i] + (b[i] - a[i]) * t)) as RGB;
}
// The REX logo gradient: pink → purple → blue → cyan.
function brand(t: number): RGB {
	const stops = [PINK, PURPLE, BLUE, CYAN];
	const x = Math.max(0, Math.min(1, t)) * (stops.length - 1);
	const i = Math.min(stops.length - 2, Math.floor(x));
	return mix(stops[i], stops[i + 1], x - i);
}
function gradient(s: string, from = 0, to = 1): string {
	const ch = [...s];
	return ch.map((c, i) => fg(brand(from + ((to - from) * i) / Math.max(1, ch.length - 1)), c)).join("");
}

// Terminal cell width: emoji and wide CJK take two cells, joiners and variation selectors none.
function cw(cp: number): number {
	if (cp === 0x200d || (cp >= 0xfe00 && cp <= 0xfe0f) || (cp >= 0x300 && cp <= 0x36f)) return 0;
	if ((cp >= 0x1f300 && cp <= 0x1faff) || (cp >= 0x2e80 && cp <= 0xa4cf) || (cp >= 0xac00 && cp <= 0xd7a3) || (cp >= 0xff00 && cp <= 0xff60)) return 2;
	return 1;
}
const width = (s: string) => [...strip(s)].reduce((n, c) => n + cw(c.codePointAt(0) ?? 0), 0);
// Shortens to w cells with "…"; colour codes pass through uncounted, and colours are reset after the cut.
function cut(s: string, w: number): string {
	if (width(s) <= w) return s;
	let out = "";
	let n = 0;
	for (const m of s.matchAll(/\x1b\[[0-9;]*m|[\s\S]/gu)) {
		const tok = m[0];
		if (tok.length > 1 && tok.startsWith("\x1b")) {
			out += tok;
			continue;
		}
		const k = cw(tok.codePointAt(0) ?? 0);
		if (n + k > w - 1) break;
		out += tok;
		n += k;
	}
	return `${out}…${E}0m`;
}
const pad = (s: string, w: number) => s + " ".repeat(Math.max(0, w - width(s)));

function until(ms: number | null): string {
	if (!ms) return "";
	let s = Math.max(0, Math.round((ms - Date.now()) / 1000));
	const d = Math.floor(s / 86400);
	s %= 86400;
	const h = Math.floor(s / 3600);
	const m = Math.floor((s % 3600) / 60);
	if (d) return `${d}d ${h}h`;
	if (h) return `${h}h ${String(m).padStart(2, "0")}m`;
	return `${m}m ${String(s % 60).padStart(2, "0")}s`;
}

const SPIN = "◐◓◑◒";
type Look = { color: RGB; label: string; icon: string };
function look(id: string): Look {
	const s = status.get(id);
	switch (s?.state) {
		case "working":
			return { color: CYAN, label: "WORKING", icon: SPIN[frame % SPIN.length] };
		case "blocked":
			return { color: AMBER, label: s.kind ? `NEEDS YOU · ${s.kind.toUpperCase()}` : "NEEDS YOU", icon: "●" };
		case "done":
			return { color: GREEN, label: "DONE", icon: "✓" };
		case "error":
			return { color: RED, label: "FAILED", icon: "✗" };
		default:
			return { color: GREY, label: "IDLE", icon: "○" };
	}
}
const pill = (l: Look) => bg(l.color, fg(INK, bold(` ${l.label} `)));

// A rounded box. `title` sits in the top border; `lines` are already styled.
function box(lines: string[], w: number, border: RGB | "brand", title = "", right = ""): string[] {
	const paint = (s: string, t: number) => (border === "brand" ? fg(brand(t), s) : fg(border, s));
	const inner = w - 4;
	const r = right ? ` ${right} ` : "";
	// Shorten the title so the top border always ends at the corner.
	const t = title ? ` ${cut(title, Math.max(4, w - 6 - width(r)))} ` : "";
	const fill = Math.max(0, w - 2 - width(t) - width(r) - 1);
	const top = paint("╭─", 0) + t + paint("─".repeat(fill), 0.5) + r + paint("╮", 1);
	const body = lines.map(l => `${paint("│", 0)} ${pad(cut(l, inner), inner)} ${paint("│", 1)}`);
	return [top, ...body, paint(`╰${"─".repeat(w - 2)}╯`, 0.5)];
}

// A thin line bar: heavy line in the brand gradient for the used part, faint line for the rest.
function bar(frac: number, w: number, warn: boolean): string {
	const filled = Math.round(Math.max(0, Math.min(1, frac)) * w);
	let out = "";
	for (let i = 0; i < w; i++) {
		const col = warn ? (frac >= 0.9 ? RED : AMBER) : brand(i / Math.max(1, w - 1));
		out += i < filled ? fg(col, "━") : fg(FAINT, "─");
	}
	return out;
}

function spark(values: number[], w: number): string {
	if (values.length < 2) return "";
	const ticks = "▁▂▃▄▅▆▇█";
	const v = values.slice(-w);
	return v.map((x, i) => fg(brand(i / Math.max(1, v.length - 1)), ticks[Math.min(7, Math.floor(x * 8))])).join("");
}

// ───────────────────────── views ─────────────────────────
const NAMES: Record<string, string> = { "anthropic:5h": "5 hours", "anthropic:7d": "Week", "anthropic:7d:fable": "Fable week" };
const titleOf = (c: Chat) => c.title || "untitled chat";
const ORDER: Record<string, number> = { blocked: 0, error: 1, working: 2, done: 3, idle: 4 };
const rank = (c: Chat) => ORDER[status.get(c.sessionId)?.state ?? "idle"] ?? 4;
const sorted = () => [...chats].sort((a, b) => rank(a) - rank(b) || b.updatedAt - a.updatedAt);
const DONE: Record<string, true> = { completed: true, done: true };
const ACTIVE: Record<string, true> = { in_progress: true, active: true };
const steps = (c: Chat) => c.plan.flatMap(p => p.tasks);

function header(w: number): string[] {
	const n = chats.length;
	const working = chats.filter(c => status.get(c.sessionId)?.state === "working").length;
	const needs = chats.filter(c => status.get(c.sessionId)?.state === "blocked").length;
	const clock = new Date().toTimeString().slice(0, 5);
	const left = `${gradient("◆ overview")}`;
	const parts = [fg(GREY, `${n} chat${n === 1 ? "" : "s"}`), working ? fg(CYAN, `${working} working`) : "", needs ? fg(AMBER, `${needs} need you`) : "", fg(GREY, clock)].filter(Boolean);
	// On a narrow pane drop the counts from the right until the line fits.
	let right = parts.join(fg(FAINT, " · "));
	while (parts.length > 1 && width(left) + 1 + width(right) > w) {
		parts.splice(0, 1);
		right = parts.join(fg(FAINT, " · "));
	}
	return [`${left}${" ".repeat(Math.max(1, w - width(left) - width(right)))}${right}`, ""];
}

function usagePanel(w: number): string[] {
	const inner = w - 4;
	if (!limits.length) return box([fg(GREY, "reading omp usage…")], w, "brand", bold("Usage"));
	const labelW = 11;
	const tail = 14;
	const barW = Math.max(8, inner - labelW - tail);
	const lines: string[] = [];
	for (const l of limits) {
		const pct = Math.round(l.used * 100);
		const warn = l.used >= 0.8;
		const p = `${String(pct).padStart(3)}%`;
		lines.push(`${fg(TEXT, pad(NAMES[l.id] ?? l.id, labelW))}${bar(l.used, barW, warn)} ${warn ? fg(l.used >= 0.9 ? RED : AMBER, bold(p)) : fg(TEXT, p)} ${fg(GREY, pad(until(l.resetsAt), 7))}`);
	}
	const s = spark(
		history.map(h => h.used),
		barW,
	);
	if (s) lines.push(`${fg(GREY, pad("last 5 h", labelW))}${s}`);
	const age = Math.round((Date.now() - usageAt) / 60000);
	return box(lines, w, "brand", bold(gradient("Usage")), age >= 2 ? fg(AMBER, `read ${age} min ago`) : fg(GREY, "live"));
}

function progressLine(c: Chat, w: number): string {
	const all = steps(c);
	if (!all.length) return fg(GREY, "no plan yet");
	const done = all.filter(t => DONE[t.status]).length;
	const cur = all.find(t => ACTIVE[t.status]);
	const count = `${done}/${all.length}`;
	const barW = Math.min(16, Math.max(6, Math.floor(w / 4)));
	const rest = w - barW - width(count) - 3;
	return `${bar(done / all.length, barW, false)} ${fg(TEXT, count)}${cur && rest > 6 ? fg(GREY, ` · ${cut(cur.content, rest - 3)}`) : ""}`;
}

function card(c: Chat, w: number, isSel: boolean): string[] {
	const l = look(c.sessionId);
	const inner = w - 4;
	const lines = [
		c.goal ? fg(TEXT, cut(c.goal, inner)) : fg(GREY, "no goal set yet"),
		progressLine(c, inner),
	];
	const msg = status.get(c.sessionId)?.msg;
	if (msg) lines.push(fg(GREY, cut(msg, inner)));
	if (c.jobs.length) {
		// Cut the plain text first: cutting a styled string would split its colour codes.
		const plain = c.jobs.map(j => `${j.label.split("\n")[0]}${j.percent != null ? ` ${j.percent}%` : ""}`).join("  ·  ");
		lines.push(`${fg(CYAN, SPIN[frame % SPIN.length])} ${fg(CYAN, cut(plain, inner - 2))}`);
	}
	const title = `${fg(l.color, l.icon)} ${bold(fg(isSel ? TEXT : mix(TEXT, GREY, 0.3), cut(titleOf(c), Math.max(6, inner - width(l.label) - 6))))}`;
	return box(lines, w, isSel ? "brand" : FAINT, title, pill(l));
}

function listView(w: number, top: number, h: number): string[] {
	const list = sorted();
	if (selected >= list.length) selected = Math.max(0, list.length - 1);
	if (!list.length) return box([fg(GREY, "No omp chats with the overview extension are open."), fg(GREY, "Chats started before it was installed show up once restarted.")], w, FAINT, bold("Chats"));
	const cols = w >= 118 ? 2 : 1;
	const cardW = cols === 2 ? Math.floor((w - 1) / 2) : w;
	const out: string[] = [];
	const cardTops: number[] = [];
	for (let i = 0; i < list.length; i += cols) {
		const row = list.slice(i, i + cols).map((c, k) => card(c, cardW, i + k === selected));
		const tall = Math.max(...row.map(r => r.length));
		cardTops.push(out.length);
		for (let y = 0; y < tall; y++) out.push(row.map(r => pad(r[y] ?? "", cardW)).join(" "));
		row.forEach((r, k) => {
			const id = list[i + k].sessionId;
			hits.push({ x1: k * (cardW + 1) + 1, x2: (k + 1) * cardW + k, y1: top + cardTops.at(-1)! + 1, y2: top + cardTops.at(-1)! + r.length, id });
		});
	}
	// Scroll so the selected card stays in view.
	const selTop = cardTops[Math.floor(selected / cols)] ?? 0;
	const shift = Math.max(0, Math.min(selTop, out.length - h));
	if (shift) for (const hit of hits) (hit.y1 -= shift), (hit.y2 -= shift);
	return out.slice(shift, shift + h);
}

function detailView(c: Chat | undefined, w: number): string[] {
	if (!c)
		return box([fg(GREY, mode === "chat" ? "This pane's chat hasn't reported yet." : "That chat has closed."), fg(GREY, mode === "chat" ? "It needs the overview extension: restart omp in that pane." : "")], w, FAINT, bold("Chat"));
	const l = look(c.sessionId);
	const inner = w - 4;
	const out: string[] = [];
	const msg = status.get(c.sessionId)?.msg;
	const head = c.goal ? wrap(c.goal, inner).map(line => fg(TEXT, bold(line))) : [fg(GREY, "No goal yet: the chat sets one once it knows what it is for.")];
	if (msg) head.push(fg(GREY, cut(msg, inner)));
	head.push("", progressLine(c, inner));
	out.push(...box(head, w, "brand", `${fg(l.color, l.icon)} ${bold(cut(titleOf(c), inner - width(l.label) - 8))}`, pill(l)), "");

	const plan: string[] = [];
	if (!c.plan.length) plan.push(fg(GREY, "No plan yet. It appears the next time the chat updates its todo list."));
	c.plan.forEach((p, pi) => {
		const done = p.tasks.filter(t => DONE[t.status]).length;
		if (p.name) plan.push(`${fg(brand(pi / Math.max(1, c.plan.length - 1)), bold(cut(p.name, inner - 8)))} ${fg(GREY, `${done}/${p.tasks.length}`)}`);
		p.tasks.forEach((t, ti) => {
			const last = ti === p.tasks.length - 1;
			const rail = fg(FAINT, last ? "└─" : "├─");
			if (DONE[t.status]) plan.push(`${rail} ${fg(GREEN, "✓")} ${fg(GREY, cut(t.content, inner - 6))}`);
			else if (ACTIVE[t.status]) {
				plan.push(`${rail} ${fg(CYAN, SPIN[frame % SPIN.length])} ${fg(TEXT, bold(cut(t.content, inner - 6)))}`);
				for (const j of c.jobs) plan.push(`${fg(FAINT, last ? "  " : "│ ")}   ${fg(CYAN, "↳")} ${fg(CYAN, cut(`${j.label}${j.percent != null ? ` · ${j.percent}%` : ""}${j.kind ? ` · ${j.kind}` : ""}`, inner - 8))}`);
			} else plan.push(`${rail} ${fg(GREY, "○")} ${fg(TEXT, cut(t.content, inner - 6))}`);
		});
		if (pi < c.plan.length - 1) plan.push("");
	});
	const anyActive = steps(c).some(t => ACTIVE[t.status]);
	if (c.jobs.length && !anyActive) {
		plan.push("", fg(GREY, "Running"));
		for (const j of c.jobs) plan.push(`${fg(CYAN, SPIN[frame % SPIN.length])} ${fg(CYAN, cut(`${j.label}${j.percent != null ? ` · ${j.percent}%` : ""}`, inner - 4))}`);
	}
	out.push(...box(plan, w, FAINT, bold(gradient("Plan"))));
	return out;
}

function wrap(s: string, w: number): string[] {
	const out: string[] = [];
	let line = "";
	for (const word of s.split(/\s+/)) {
		if (line && width(line) + 1 + width(word) > w) {
			out.push(line);
			line = word;
		} else line = line ? `${line} ${word}` : word;
	}
	if (line) out.push(line);
	return out;
}

function keycaps(pairs: [string, string][], w: number): string {
	const narrow = w < 60;
	const parts = pairs.map(([k, label]) => `${bg(FAINT, fg(TEXT, ` ${k} `))}${narrow ? "" : fg(GREY, ` ${label}`)}`);
	let out = "";
	for (const p of parts) {
		if (width(out) + width(p) + 2 > w) break;
		out += (out ? "  " : "") + p;
	}
	return out;
}

function draw() {
	const w = Math.max(24, (process.stdout.columns ?? 80) - 1);
	const h = process.stdout.rows ?? 30;
	hits = [];
	const top = [...header(w), ...usagePanel(w), ""];
	let body: string[];
	let keys: [string, string][];
	const anchorChat = chats.find(c => c.rexBlock && ANCHOR && c.rexBlock === ANCHOR);
	if (mode === "chat") {
		body = detailView(anchorChat, w);
		keys = [["⇥", "all chats"], ["q", "close"]];
	} else if (view === "detail") {
		body = detailView(
			chats.find(c => c.sessionId === detailId),
			w,
		);
		keys = [["esc", "back"], ["g", "go to chat"], ["⇥", "this chat"], ["q", "close"]];
	} else {
		body = listView(w, top.length, h - top.length - 2);
		keys = [["↑↓", "select"], ["⏎", "open"], ["g", "go"], ["⇥", "this chat"], ["q", "close"]];
	}
	const lines = [...top, ...body].slice(0, h - 2);
	while (lines.length < h - 2) lines.push("");
	lines.push("", note ? fg(CYAN, cut(note, w)) : keycaps(keys, w));
	process.stdout.write(`${E}H${lines.map(l => `${l}${E}0m${E}K`).join("\r\n")}${E}J`);
}

// ───────────────────────── input ─────────────────────────
function savePrefs() {
	try {
		writeFileSync(PREFS, JSON.stringify({ mode }));
	} catch {}
}

function openSelected() {
	const c = sorted()[selected];
	if (c) {
		detailId = c.sessionId;
		view = "detail";
	}
}

async function goTo() {
	const id = mode === "chat" ? undefined : view === "detail" ? detailId : sorted()[selected]?.sessionId;
	const c = chats.find(x => x.sessionId === id);
	if (!c?.rexBlock) return;
	note = `Opening ${titleOf(c)}…`;
	draw();
	await run(REX, ["block", "focus", c.rexBlock]);
	note = "";
	draw();
}

function quit() {
	process.stdout.write(`${E}?1000l${E}?1006l${E}?25h${E}?1049l`);
	process.exit(0);
}

function onKey(k: string) {
	const n = sorted().length;
	const cols = (process.stdout.columns ?? 80) - 1 >= 118 ? 2 : 1;
	if (k === "q" || k === "\x03") return quit();
	if (k === "\t") {
		mode = mode === "chat" ? "overview" : "chat";
		savePrefs();
	} else if (mode === "overview" && view === "list") {
		if (k === "\x1b[A" || k === "k") selected = Math.max(0, selected - cols);
		else if (k === "\x1b[B" || k === "j") selected = Math.min(n - 1, selected + cols);
		else if (k === "\x1b[D" || k === "h") selected = Math.max(0, selected - 1);
		else if (k === "\x1b[C" || k === "l") selected = Math.min(n - 1, selected + 1);
		else if (k === "\r") openSelected();
		else if (k === "g") void goTo();
	} else if (mode === "overview" && view === "detail") {
		if (k === "\x1b" || k === "\x7f" || k === "\x1b[D") view = "list";
		else if (k === "g") void goTo();
	}
	draw();
}

function onMouse(b: number, x: number, y: number, press: boolean) {
	if (mode !== "overview") return;
	if (b === 64 || b === 65) {
		if (view === "list") selected = Math.max(0, Math.min(sorted().length - 1, selected + (b === 64 ? -1 : 1)));
	} else if (b === 0 && press && view === "list") {
		const hit = hits.find(r => y >= r.y1 && y <= r.y2 && x >= r.x1 && x <= r.x2);
		if (hit) {
			selected = sorted().findIndex(c => c.sessionId === hit.id);
			openSelected();
		}
	}
	draw();
}

process.stdin.setRawMode?.(true);
process.stdin.setEncoding("utf8");
process.stdin.on("data", (data: string) => {
	const re = /\x1b\[<(\d+);(\d+);(\d+)([Mm])|\x1b\[[A-D]|\x1b|[^\x1b]/g;
	for (const m of data.matchAll(re)) {
		if (m[1] !== undefined) onMouse(Number(m[1]), Number(m[2]), Number(m[3]), m[4] === "M");
		else onKey(m[0]);
	}
});
process.stdout.on("resize", draw);
process.on("SIGINT", quit);
process.stdout.write(`${E}?1049h${E}?25l${E}?1000h${E}?1006h${E}2J`);

loadChats();
draw();
void loadStatus().then(draw);
void loadUsage().then(draw);
setInterval(loadChats, 2000);
setInterval(() => void loadStatus(), 3000);
setInterval(() => void loadUsage(), 60000);
// Animate spinners only while something is working; otherwise redraw once a second for the clock and countdowns.
setInterval(() => {
	const busy = chats.some(c => status.get(c.sessionId)?.state === "working" || c.jobs.length);
	frame++;
	if (busy || frame % 6 === 0) draw();
}, 160);
