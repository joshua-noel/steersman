// A project's larger goals, kept in its own docs/board.md: "## " headings are columns, top-level list items are goals,
// and indented lines below an item are its notes. Moving a goal moves its lines and leaves all other text as it is.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { plain } from "./bus.ts";

export const BOARD = "docs/board.md";
type Lines = { from: number; to: number };
export type Goal = { title: string; notes: string[] };
export type Column = { name: string; goals: Goal[] };

const clean = (s: string) => plain(s).replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").replace(/\*\*|`/g, "").replace(/\s+/g, " ").trim();
const same = (a: string, b: string) => clean(a).toLowerCase() === clean(b).toLowerCase();

function parse(lines: string[]) {
	const columns: { name: string; at: number; goals: (Goal & Lines)[] }[] = [];
	let column: (typeof columns)[number] | undefined;
	let goal: (Goal & Lines) | undefined;
	lines.forEach((line, i) => {
		const item = /^[-*+] +(?:\[[ xX]\] +)?(.*\S)/.exec(line);
		if (/^##? /.test(line)) {
			goal = undefined;
			column = line.startsWith("## ") ? { name: clean(line.slice(3)), at: i, goals: [] } : undefined;
			if (column) columns.push(column);
		} else if (item && column) {
			goal = { title: clean(item[1]), notes: [], from: i, to: i + 1 };
			column.goals.push(goal);
		} else if (goal && /^\s+\S/.test(line)) {
			goal.notes.push(clean(line.replace(/^\s+[-*+] +/, "")));
			goal.to = i + 1;
		} else if (line.trim()) goal = undefined;
	});
	return columns;
}

/** `undefined` when the project has no board. */
export function readBoard(root: string): Column[] | undefined {
	try {
		return parse(readFileSync(join(root, BOARD), "utf8").split(/\r?\n/)).map(c => ({ name: c.name, goals: c.goals.map(g => ({ title: g.title, notes: g.notes })) }));
	} catch {
		return undefined;
	}
}

/** The goal an agent means: its title, or a part of it that only one goal has. */
export function findGoal(columns: Column[], text: string): Goal | undefined {
	const all = columns.flatMap(c => c.goals);
	const part = clean(text).toLowerCase();
	const near = all.filter(g => part && g.title.toLowerCase().includes(part));
	return all.find(g => same(g.title, text)) ?? (near.length === 1 ? near[0] : undefined);
}

/** Puts a goal at a place in a column, the top by default. Reads the file anew, since an agent may have changed it. */
export function moveGoal(root: string, title: string, column: string, at = 0) {
	const text = readFileSync(join(root, BOARD), "utf8");
	const lines = text.split(/\r?\n/);
	const goal = parse(lines).flatMap(c => c.goals).find(g => same(g.title, title));
	if (!goal) throw new Error(`"${title}" is no longer on the board.`);
	const block = lines.splice(goal.from, goal.to - goal.from);
	// Taking out the only goal of a column would leave two empty lines.
	if (!lines[goal.from - 1]?.trim() && lines[goal.from] !== undefined && !lines[goal.from].trim()) lines.splice(goal.from, 1);
	const columns = parse(lines);
	const to = columns.find(c => same(c.name, column));
	if (!to) throw new Error(`The board has no column "${column}". Its columns: ${columns.map(c => c.name).join(", ")}.`);
	const next = to.goals[Math.max(0, at)];
	const last = to.goals.at(-1);
	if (next || last) lines.splice(next?.from ?? last?.to ?? 0, 0, ...block);
	else {
		// The end of the file must not end up inside the goal's last line.
		const after = lines[to.at + 1];
		lines.splice(to.at + 1, 0, "", ...block, ...(after === undefined || after.trim() ? [""] : []));
	}
	writeFileSync(join(root, BOARD), lines.join(text.includes("\r\n") ? "\r\n" : "\n"));
}

export const describeBoard = (columns: Column[]) => columns.map(c => `${c.name}: ${c.goals.map(g => g.title).join("; ") || "nothing"}`).join(" | ");
