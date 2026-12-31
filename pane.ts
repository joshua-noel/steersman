// The steersman pane. Run: node pane.ts [--anchor <rex block id>]   (Node 24+ runs .ts directly)
// Reads the chats' records, Rex's status of each, their changes and pull requests, Claude and Codex usage, and the
// projects' boards.
// Drawing is in view.ts; press ? in the pane for the keys.
import { execFile } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { withdrawAlert } from "./alert.ts";
import { type Column, moveGoal, readBoard } from "./board.ts";
import { type Agent as Chat, allAgents, checkoutOf, DIR, folderOf, isPaused, type LogEntry, listAgents, loadAgent, plain, projectOf, readLog, repoRoot, setPaused } from "./bus.ts";
import { type Changes, changesIn } from "./changes.ts";
import { clearNotice, listNotices, type Notice } from "./notices.ts";
import { isWatching, type Plan, type PullState, planNext, pullState, unwatch, watch } from "./pulls.ts";
import { goToBlock, needsYou, openPage, programStatus, type RexStatus } from "./rex.ts";
import { OMP as findOmp, openReview, reviewByOther } from "./start.ts";
import { type Drawn, draw as drawScreen, columns, inOrder, type Limit, type Row, type Screen, type State } from "./view.ts";

mkdirSync(DIR, { recursive: true });
const PREFS = join(DIR, "pane-prefs.json");
const anchorArg = process.argv.indexOf("--anchor");
const ANCHOR = anchorArg > 0 ? process.argv[anchorArg + 1] : (process.env.REX_OVERVIEW_ANCHOR ?? "");
const OMP = findOmp();
// Names, goals and messages come from agents and must not carry terminal codes or line breaks.
const oneLine = (s: string) => plain(s).replace(/\s+/g, " ").trim();

// ───────────────────────── what is shown ─────────────────────────
let chats: Chat[] = [];
const status = new Map<string, RexStatus>();
// Three failed status reads in a row mean the chat's Rex block is gone (a crashed chat leaves its pid behind).
const misses = new Map<string, number>();
const changes = new Map<string, Changes | undefined>();
const pulls = new Map<string, PullState | undefined>();
const projects = new Map<string, string>();
let messages: LogEntry[] = [];
/** The last answer for each provider, so one that cannot be read just now keeps its bars. */
const usage = new Map<string, { at: number; limits: Limit[] }>();
let paused = isPaused();

let view: Screen["view"] = "list";
/** Where Esc in the key list leads. */
let before: Screen["view"] = "list";
let only = false;
let selected = "";
let scroll = 0;
let note = "";
let frame = 0;
/** The project whose board is shown, those Tab goes through, and the chosen goal. */
let boardOf = "";
let boards: string[] = [];
let board: Column[] | undefined;
let goal = { col: 0, row: 0, title: "" };
let notices: Notice[] = [];
/** Id of the chosen notice. */
let notice = "";
/** The main folder of each chat's project. */
const roots = new Map<string, string | undefined>();
let asked: { plan: Plan; at: number; scroll: number; read: boolean } | undefined;
/** Something the user said yes to is under way. */
let doing = false;
let drawn: Drawn = { lines: [], hits: [], maxScroll: 0, confirmScroll: 0, confirmRoom: 0 };
try {
	only = JSON.parse(readFileSync(PREFS, "utf8")).mode === "chat";
} catch {}

function loadChats() {
	chats = listAgents()
		.filter(c => (misses.get(c.rexBlock ?? "") ?? 0) < 3)
		.map(c => JSON.parse(JSON.stringify(c), (_key, v) => (typeof v === "string" ? oneLine(v) : v)) as Chat);
	for (const c of chats) {
		// Started outside any project, a chat is named after the one it works in.
		const top = projectOf(c).key.startsWith("chat:") ? checkoutOf(folderOf(c)) : undefined;
		projects.set(c.sessionId, top ? basename(repoRoot(top) ?? top) : projectOf(c).name);
		roots.set(c.sessionId, repoRoot(folderOf(c)));
	}
	if (view === "board") loadBoard();
	notices = listNotices().map(n => ({ ...n, text: oneLine(n.text), fromName: oneLine(n.fromName), projectName: oneLine(n.projectName) }));
	messages = readLog().slice(-200).map(m => ({ ...m, text: oneLine(m.text), fromName: oneLine(m.fromName), toName: oneLine(m.toName) }));
	paused = isPaused();
}

async function loadStatus() {
	await Promise.all(
		chats.map(async c => {
			if (!c.rexBlock) return;
			const block = c.rexBlock;
			const s = await programStatus(block);
			if (s) {
				misses.delete(block);
				status.set(c.sessionId, { ...s, msg: s.msg && oneLine(s.msg) });
			} else {
				misses.set(block, (misses.get(block) ?? 0) + 1);
				status.delete(c.sessionId);
			}
		}),
	);
}

/** The chat whose details are on the screen. */
const inView = (): Chat | undefined => (only ? chats.find(c => c.rexBlock && c.rexBlock === ANCHOR) : view === "details" ? chats.find(c => c.sessionId === selected) : undefined);

/** Beside one chat, or in its details, only what is about its project. */
function noticesHere(): Notice[] {
	const c = inView();
	return c ? notices.filter(n => n.from === c.sessionId || n.project === (roots.get(c.sessionId) ?? projectOf(c).key)) : notices;
}

const pullAt = new Map<string, number>();
const lastState = new Map<string, string>();
const lastFolder = new Map<string, string>();
const askAgain = new Map<string, number>();
/** Asking git is slow, so only when a chat stops working, when it is first seen, or while it is looked at. */
async function loadChanges() {
	for (const c of chats) {
		const state = status.get(c.sessionId)?.state ?? "";
		const folder = folderOf(c);
		const ended = (lastState.get(c.sessionId) !== state && state !== "working") || lastFolder.get(c.sessionId) !== folder;
		if (lastFolder.get(c.sessionId) !== folder) pullAt.delete(c.sessionId);
		lastFolder.set(c.sessionId, folder);
		lastState.set(c.sessionId, state);
		if (!ended && !(inView()?.sessionId === c.sessionId && Date.now() > (askAgain.get(c.sessionId) ?? 0))) continue;
		const began = Date.now();
		changes.set(c.sessionId, await changesIn(folderOf(c)).catch(() => undefined));
		// A huge folder takes seconds; spend at most a twentieth of the time on it.
		askAgain.set(c.sessionId, Date.now() + 20 * (Date.now() - began));
	}
}

/** GitHub allows 5,000 requests an hour: every half minute for the chat in view, every three minutes for the others. */
async function loadPulls() {
	for (const c of chats) {
		const branch = changes.get(c.sessionId)?.branch;
		if (!branch || branch === "main" || branch === "master") {
			pulls.delete(c.sessionId);
			continue;
		}
		const every = inView()?.sessionId === c.sessionId ? 30_000 : 180_000;
		if (Date.now() - (pullAt.get(c.sessionId) ?? 0) >= every) await loadPull(c);
	}
}
async function loadPull(c: Chat) {
	pullAt.set(c.sessionId, Date.now());
	try {
		pulls.set(c.sessionId, await pullState(folderOf(c)));
	} catch {
		// GitHub is out of reach: keep showing what was known. An action on it says why.
	}
}

/** Reads the shown project's board anew and keeps the chosen goal chosen, also when an agent moved it. */
function loadBoard() {
	board = readBoard(boardOf);
	const all = board ?? [];
	if (all[goal.col]?.goals[goal.row]?.title !== goal.title) {
		const col = all.findIndex(c => c.goals.some(g => g.title === goal.title));
		if (col >= 0) goal = { ...goal, col, row: all[col].goals.findIndex(g => g.title === goal.title) };
	}
	choose(goal.col, goal.row);
}
function choose(col: number, row: number) {
	const c = Math.max(0, Math.min((board?.length ?? 1) - 1, col));
	const r = Math.max(0, Math.min((board?.[c]?.goals.length ?? 1) - 1, row));
	goal = { col: c, row: r, title: board?.[c]?.goals[r]?.title ?? "" };
}

const PROVIDERS: Record<string, string> = { anthropic: "Claude", "openai-codex": "Codex" };
const WINDOWS: Record<string, string> = { "5h": "5 h", "7d": "week" };
type Report = { provider: string; limits?: { id: string; amount: { usedFraction: number }; window?: { id?: string; label?: string; resetsAt?: number }; scope?: { tier?: string } }[] };
async function loadUsage() {
	const { promise, resolve } = Promise.withResolvers<string>();
	execFile(OMP, ["usage", "--json"], { windowsHide: true, timeout: 60_000, encoding: "utf8", maxBuffer: 4 << 20 }, (_e, out) => resolve(out ?? ""));
	try {
		const data = JSON.parse(await promise) as { reports?: Report[] };
		const at = Date.now();
		for (const [provider, who] of Object.entries(PROVIDERS)) {
			const next = (data.reports ?? []).filter(r => r.provider === provider).flatMap(r => r.limits ?? []).map(l => {
				const tier = l.scope?.tier;
				return { id: l.id, name: oneLine(`${tier ? tier[0].toUpperCase() + tier.slice(1) : who} ${WINDOWS[l.window?.id ?? ""] ?? l.window?.label ?? ""}`), used: l.amount.usedFraction, resetsAt: l.window?.resetsAt ?? null };
			});
			if (next.length) usage.set(provider, { at, limits: next });
			// Signed out, most likely.
			else if (at - (usage.get(provider)?.at ?? at) > 3600_000) usage.delete(provider);
		}
	} catch {}
}

const STATES: Record<string, State> = { blocked: "blocked", error: "error", done: "done", working: "working" };
function toRow(c: Chat): Row {
	const s = status.get(c.sessionId);
	const g = pulls.get(c.sessionId);
	const pull = g?.pull;
	const title = (x: Chat) => x.title || "untitled chat";
	return {
		id: c.sessionId,
		title: title(c),
		kind: c.kind ?? "omp",
		project: projects.get(c.sessionId) ?? "",
		goal: c.goal,
		state: STATES[s?.state ?? ""] ?? "idle",
		ask: s?.kind && oneLine(s.kind),
		msg: s?.msg,
		since: Date.parse(s?.updated_at ?? "") || undefined,
		plan: c.plan,
		jobs: c.jobs,
		team: c.team ?? [],
		waitingFor: (c.waiting ?? []).map(id => chats.find(x => x.sessionId === id)).map(x => (x ? title(x) : "a closed chat")),
		changes: changes.get(c.sessionId),
		pull: pull && { ...pull, title: oneLine(pull.title), failed: pull.failed.map(f => ({ ...f, name: oneLine(f.name) })) },
		toPush: !!pull && pull.state === "OPEN" && !!(g.dirty.length || g.unpushed),
		watched: !!pull && isWatching(c.sessionId) === pull.url,
		messages: messages.filter(m => m.from === c.sessionId || m.to === c.sessionId),
	};
}

function draw() {
	const rows = inOrder(chats.map(toRow));
	const beside = only ? (chats.find(c => c.rexBlock && c.rexBlock === ANCHOR)?.sessionId ?? "") : undefined;
	if (beside === undefined && !rows.some(r => r.id === selected) && view !== "details") selected = rows[0]?.id ?? "";
	const here = noticesHere();
	if (!here.some(n => n.id === notice)) notice = here[0]?.id ?? "";
	drawn = drawScreen({
		w: Math.max(24, (process.stdout.columns ?? 80) - 1),
		h: Math.max(8, process.stdout.rows ?? 30),
		now: Date.now(),
		frame,
		view,
		only,
		rows,
		selected: beside ?? selected,
		scroll,
		board: view !== "board" ? undefined : {
			project: basename(boardOf),
			at: boards.indexOf(boardOf),
			of: boards.length,
			columns: board?.map(c => ({ name: c.name, goals: c.goals.map(g => ({ ...g, chats: workingOn(g.title).map(toRow) })) })),
			col: goal.col,
			row: goal.row,
		},
		notices: here.map(n => {
			const chat = chats.find(c => c.sessionId === n.from);
			return { id: n.id, chat: chat?.title || n.fromName, open: !!chat, project: n.projectName, text: n.text, link: n.link, at: n.at };
		}),
		notice,
		// In the order of PROVIDERS; the age shown is that of the oldest.
		limits: Object.keys(PROVIDERS).flatMap(p => usage.get(p)?.limits ?? []),
		usageAt: Math.min(...[...usage.values()].map(u => u.at)),
		paused,
		messages,
		note,
		confirm: asked && { ...asked.plan, scroll: asked.scroll, read: asked.read },
	});
	if (asked) {
		asked.scroll = Math.min(asked.scroll, drawn.confirmScroll);
		asked.read ||= asked.scroll >= drawn.confirmScroll;
	}
	scroll = Math.min(scroll, drawn.maxScroll);
	process.stdout.write(`\x1b[H${drawn.lines.map(l => `${l}\x1b[0m\x1b[K`).join("\r\n")}\x1b[J`);
}

// ───────────────────────── actions ─────────────────────────
let noteTimer: NodeJS.Timeout | undefined;
function tell(s: string, keep = false) {
	clearTimeout(noteTimer);
	note = oneLine(s);
	// Long enough to read; "…" stays until the work is done.
	if (s && !keep) noteTimer = setTimeout(() => tell("", true), Math.max(4000, s.length * 80));
	draw();
}

const picked = () => chats.find(c => (only ? c.rexBlock && c.rexBlock === ANCHOR : c.sessionId === selected));

let working = false;
/** Does one thing at a time to the chosen chat and says how it went. */
async function act(what: string, todo: (c: Chat) => Promise<string>, c = picked()) {
	if (!c || working) return;
	working = true;
	tell(`${what}…`, true);
	try {
		// The list holds cleaned-up copies for drawing; work with the record itself.
		const agent = loadAgent(c.sessionId);
		tell(agent ? await todo(agent) : "That chat has closed.");
	} catch (e) {
		tell(e instanceof Error ? e.message : String(e));
	} finally {
		working = false;
	}
}

const ask = (plan: Plan) => {
	// File names and commit titles are other people's text.
	asked = { plan: { ...plan, title: oneLine(plan.title), lines: plan.lines.map(l => (l.startsWith("  ") ? `  ${oneLine(l)}` : oneLine(l))) }, at: Date.now(), scroll: 0, read: false };
	return "";
};
function pullRequest() {
	void act("Looking at the pull request", async agent => {
		const plan = await planNext(agent);
		return ask({
			...plan,
			async act() {
				try {
					return await plan.act();
				} finally {
					changes.set(agent.sessionId, await changesIn(folderOf(agent)).catch(() => undefined));
					await loadPull(agent);
				}
			},
		});
	});
}
function toggleWatch() {
	void act("Looking at the pull request", async agent => {
		if (isWatching(agent.sessionId)) {
			unwatch(agent.sessionId);
			return "No longer watching.";
		}
		const s = await pullState(folderOf(agent));
		const p = s?.pull;
		if (!s || p?.state !== "OPEN") return "This chat's branch has no open pull request.";
		return ask({
			title: `Watch pull request #${p.number}?`,
			lines: ["Wake this chat when a check fails, someone comments, or it conflicts", agent.kind === "codex" ? "It then changes the files here; you push them with p" : "It then fixes the problem and pushes to the pull request by itself"],
			act: async () => (watch(agent.sessionId, p.url, s.root), `Watching #${p.number}.`),
		});
	});
}
function openInBrowser() {
	void act("Opening", async agent => {
		const url = pulls.get(agent.sessionId)?.pull?.url;
		if (!url) return "This chat has no pull request.";
		await openPage(url);
		return "";
	});
}
function secondReview() {
	const c = picked();
	if (!c || working) return;
	if (!changes.get(c.sessionId)?.files) return tell("No changes to review.");
	const other = c.kind === "codex" ? "omp" : "Codex";
	ask({
		title: `Have ${other} review these changes?`,
		lines: [`Opens ${other} in a new tab. It can read but not change anything`, "Its findings go to this chat, which fixes what is right"],
		act: async () => {
			const agent = loadAgent(c.sessionId);
			return agent ? (await reviewByOther(agent, true, async () => false)).text : "That chat has closed.";
		},
	});
}

const go = (c?: Chat) => act("Opening the chat", async a => (a.rexBlock ? await goToBlock(a.rexBlock) : "That chat is not in a Rex pane."), c);
let lastNext = "";
/** Longest-waiting chat first; pressing again moves on to the one after it. */
async function goNext() {
	await loadStatus();
	const all = needsYou(chats, c => status.get(c.sessionId));
	if (!all.length) return tell("Nothing needs you.");
	const next = all[(all.findIndex(c => c.sessionId === lastNext) + 1) % all.length];
	lastNext = next.sessionId;
	await go(next);
}

// ───────────────────────── the board ─────────────────────────
const workingOn = (title: string) => chats.filter(c => c.card === title && roots.get(c.sessionId) === boardOf);
function openBoard() {
	const c = picked();
	const here = c && roots.get(c.sessionId);
	// Closed chats count too, so a project's board can be read while nobody works on it.
	const known = new Set(allAgents().map(a => repoRoot(folderOf(a))).filter(r => r !== undefined && readBoard(r) !== undefined) as string[]);
	boards = [...(here ? [here] : []), ...[...known].filter(r => r !== here).toSorted()];
	if (!boards.length) return tell("Choose a chat that works in a git repository; its project's board opens here.");
	show("board");
	showBoard(boards[0]);
}
function showBoard(root: string) {
	if (boardOf !== root) goal = { col: 0, row: 0, title: "" };
	boardOf = root;
	loadBoard();
}
function moveCard(cols: number, rows: number) {
	const to = board?.[goal.col + cols];
	const row = cols ? 0 : goal.row + rows;
	if (!to || !goal.title || row < 0 || row >= to.goals.length + (cols ? 1 : 0)) return;
	try {
		moveGoal(boardOf, goal.title, to.name, row);
	} catch (e) {
		tell(e instanceof Error ? e.message : String(e));
	}
	loadBoard();
}
/** Keys that mean something else on the board. Returns false for the others. */
function onBoardKey(k: string): boolean {
	const by: Record<string, [number, number]> = { "[A": [0, -1], "[B": [0, 1], "[C": [1, 0], "[D": [-1, 0], "[1;2A": [0, -1], "[1;2B": [0, 1], "[1;2C": [1, 0], "[1;2D": [-1, 0], h: [-1, 0], j: [0, 1], k: [0, -1], l: [1, 0] };
	const step = by[k.replace("\x1b", "").toLowerCase()] ?? by[k.replace("\x1b", "")];
	if (step) {
		if (k.includes(";2") || /^[HJKL]$/.test(k)) moveCard(...step);
		else choose(goal.col + step[0], goal.row + step[1]);
	} else if (k === "\t") showBoard(boards[(boards.indexOf(boardOf) + 1) % boards.length]);
	else if (k === "\r") {
		const c = workingOn(goal.title)[0];
		if (c) void go(c);
		else tell("No open chat works on this goal.");
	} else return false;
	return true;
}

// ───────────────────────── notices ─────────────────────────
function showNotices(id = noticesHere()[0]?.id) {
	notice = id ?? "";
	show("notices");
}
async function openLink() {
	const n = notices.find(x => x.id === notice);
	if (!n?.link) return tell("This notice has no link.");
	try {
		await openPage(n.link);
		tell("Opened. The notice stays until you clear it with x.");
	} catch (e) {
		tell(`Could not open it: ${e instanceof Error ? e.message : e}`);
	}
}
/** Keys that mean something else among the notices. Returns false for the others. */
function onNoticeKey(k: string): boolean {
	const all = noticesHere();
	const at = all.findIndex(n => n.id === notice);
	const step = { "\x1b[A": -1, k: -1, "\x1b[B": 1, j: 1, "\x1b[5~": -5, "\x1b[6~": 5 }[k];
	if (step) notice = all[Math.max(0, Math.min(all.length - 1, at + step))]?.id ?? "";
	else if (k === "\r") void openLink();
	else if (k === "g") {
		const c = chats.find(x => x.sessionId === all[at]?.from);
		if (c) void go(c);
		else tell("That chat has closed.");
	} else if (k === "x" && all[at]) {
		clearNotice(notice);
		void withdrawAlert(notice);
		notices = notices.filter(n => n.id !== notice);
		notice = (all[at + 1] ?? all[at - 1])?.id ?? "";
		if (!notice) show("list");
	} else return false;
	return true;
}

function quit() {
	process.stdout.write("\x1b[?1000l\x1b[?1006l\x1b[?25h\x1b[?1049l");
	process.exit(0);
}

function show(next: Screen["view"]) {
	view = next;
	scroll = 0;
}
function move(by: number, side = false) {
	if (only || view !== "list") {
		scroll = Math.max(0, Math.min(drawn.maxScroll, scroll + by));
		return;
	}
	const cols = side ? 1 : columns((process.stdout.columns ?? 80) - 1);
	const rows = inOrder(chats.map(toRow));
	const at = rows.findIndex(r => r.id === selected);
	const last = Math.ceil(rows.length / cols) - 1;
	const row = Math.max(0, Math.min(last, Math.floor(at / cols) + by));
	selected = rows[Math.min(rows.length - 1, row * cols + (Math.max(0, at) % cols))]?.id ?? "";
	scroll = 0;
}

function onKey(k: string) {
	if (k === "\x03") return quit();
	if (asked) {
		// A key typed for something else, just as the question appeared, is not an answer.
		if (Date.now() - asked.at < 300) return;
		if (k === "y" && asked.read) {
			const { plan } = asked;
			asked = undefined;
			doing = true;
			void act("Working", () => plan.act()).finally(() => (doing = false));
		} else if (k === "\x1b[B" || k === "j") asked.scroll++;
		else if (k === "\x1b[6~" || k === " ") asked.scroll += drawn.confirmRoom;
		else if (k === "\x1b[A" || k === "k") asked.scroll = Math.max(0, asked.scroll - 1);
		else if (k === "\x1b[5~") asked.scroll = Math.max(0, asked.scroll - drawn.confirmRoom);
		else if (k === "\x1b" || k === "n" || k === "q") asked = undefined;
		return draw();
	}
	if (view === "board" && onBoardKey(k)) return draw();
	if (view === "notices" && onNoticeKey(k)) return draw();
	switch (k) {
		case "b":
			if (view === "board") show("list");
			else openBoard();
			break;
		case "i":
			if (view === "notices") show("list");
			else showNotices();
			break;
		case "q":
			// Leaving now could stop it half way.
			if (doing) return;
			return quit();
		case "\x1b":
		case "\x7f":
			if (view === "keys") show(before);
			else show("list");
			break;
		case "?":
			if (view !== "keys") before = view;
			show(view === "keys" ? before : "keys");
			break;
		case "m":
			show(view === "messages" ? "list" : "messages");
			break;
		case "\t":
			only = !only;
			show("list");
			try {
				writeFileSync(PREFS, JSON.stringify({ mode: only ? "chat" : "overview" }));
			} catch {}
			break;
		case "s":
			setPaused(!paused);
			paused = !paused;
			break;
		case "n":
			void goNext();
			break;
		case "\x1b[A":
		case "k":
			move(-1);
			break;
		case "\x1b[B":
		case "j":
			move(1);
			break;
		case "\x1b[D":
		case "h":
			if (view === "list" && !only) move(-1, true);
			else show("list");
			break;
		case "\x1b[C":
		case "l":
			if (view === "list" && !only) move(1, true);
			break;
		case "\x1b[5~":
			move(-10);
			break;
		case "\x1b[6~":
			move(10);
			break;
	}
	// These act on a chat, so only where the screen shows which one.
	if (view === "list" || view === "details") {
		if (k === " " && !only) show(view === "details" ? "list" : "details");
		else if (k === "\r" && !only) void go();
		else if (k === "r") void act("Opening the review", openReview);
		else if (k === "v") secondReview();
		else if (k === "p") pullRequest();
		else if (k === "w") toggleWatch();
		else if (k === "o") openInBrowser();
	}
	draw();
}

function onMouse(b: number, x: number, y: number, press: boolean) {
	if (b === 64 || b === 65) {
		if (asked) asked.scroll = Math.max(0, asked.scroll + (b === 64 ? -1 : 1));
		else if (view === "board") choose(goal.col, goal.row + (b === 64 ? -1 : 1));
		else if (view === "notices") onNoticeKey(b === 64 ? "k" : "j");
		else move(b === 64 ? -1 : 1);
	} else if (b === 0 && press) {
		const hit = drawn.hits.find(r => y === r.y && x >= r.x1 && x <= r.x2);
		if (hit?.key) return onKey(hit.key);
		if (hit?.goal && !asked) choose(hit.goal.col, hit.goal.row);
		if (hit?.notice && !asked) {
			// A second click on the chosen one opens its link.
			if (view === "notices" && notice === hit.notice) void openLink();
			else showNotices(hit.notice);
		}
		if (hit?.id && !asked) {
			selected = hit.id;
			show("details");
		}
	}
	draw();
}

process.stdin.setRawMode?.(true);
process.stdin.setEncoding("utf8");
process.stdin.on("data", (data: string) => {
	const re = /\x1b\[<(\d+);(\d+);(\d+)([Mm])|\x1b\[(?:(?:1;2)?[A-D]|\d+~)|\x1b|[^\x1b]/g;
	for (const m of data.matchAll(re)) {
		if (m[1] !== undefined) onMouse(Number(m[1]), Number(m[2]), Number(m[3]), m[4] === "M");
		else onKey(m[0]);
	}
});
process.stdout.on("resize", () => {
	// Lines break elsewhere now, so what was scrolled past may not be what was read.
	if (asked && !asked.read) asked.scroll = 0;
	draw();
});
process.on("SIGINT", quit);
process.stdout.write("\x1b[?1049h\x1b[?25l\x1b[?1000h\x1b[?1006h\x1b[2J");

/** Runs again only after the last run ended. */
function every(ms: number, todo: () => Promise<void>) {
	const next = () => void todo().catch(() => {}).finally(() => setTimeout(next, ms));
	setTimeout(next, ms);
}
loadChats();
draw();
void loadStatus().then(loadChanges).then(loadPulls).then(draw);
void loadUsage().then(draw);
setInterval(loadChats, 2000);
every(3000, loadStatus);
every(5000, async () => {
	await loadChanges();
	await loadPulls();
});
every(60_000, loadUsage);
// Animate only while something is working; otherwise redraw once a second for the times.
setInterval(() => {
	const busy = chats.some(c => status.get(c.sessionId)?.state === "working" || c.jobs.length);
	frame++;
	if (busy || frame % 6 === 0) draw();
}, 160);
