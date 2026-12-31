import assert from "node:assert/strict";
import { test } from "node:test";
import { detailLines, draw, inOrder, width } from "./view.ts";
import type { Screen } from "./view.ts";
import { board, notices, rows, screen } from "./view.fixture.ts";

const text = (lines: string[]) => lines.map(l => l.replace(/\x1b\[[0-9;]*m/g, "")).join("\n");
const confirm = { title: "Merge pull request #139 of a repository with quite a long name?", lines: ["one", "  two"], scroll: 0, read: false };

test("every view fits its pane at any size, and always shows the way to all keys or an answer", () => {
	for (const w of [24, 50, 80, 120, 200])
		for (const h of [8, 14, 40])
			for (const o of [{}, { view: "details" }, { view: "messages" }, { view: "keys" }, { view: "board", board: board() }, { view: "board", board: board({ columns: undefined }) }, { view: "board", board: board({ columns: [] }) }, { notices }, { notices, view: "details" }, { notices, view: "board", board: board() }, { notices, view: "notices", notice: "n3" }, { view: "notices" }, { notices, confirm }, { confirm }, { note: "x ".repeat(300) }, { rows: [], limits: [] }, { paused: true, scroll: 99 }, { only: true }] as Partial<Screen>[]) {
				const d = draw(screen({ w, h, ...o }));
				const at = `${w}x${h} ${JSON.stringify(Object.keys(o))}`;
				assert.ok(d.lines.length <= h, `${at}: ${d.lines.length} lines`);
				for (const l of d.lines) assert.ok(width(l) <= w, `${at}: ${width(l)} cells: ${text([l])}`);
				if (o.confirm) assert.match(text(d.lines), d.confirmScroll ? /↓ +read on/ : /y +yes +Esc +no/, at);
				else if (!o.note) assert.match(text(d.lines), o.view === "keys" ? /Esc +back/ : /\? +keys/, at);
			}
});

test("the chosen chat stays on a short screen, with a count of the hidden ones", () => {
	for (const r of inOrder(rows)) for (const w of [50, 120]) for (const h of [9, 10, 12, 17, 19, 24]) assert.ok(draw(screen({ w, h, selected: r.id })).hits.some(x => x.id === r.id), `${r.title} at ${w}x${h}`);
	for (const r of inOrder(rows)) {
		const d = draw(screen({ w: 50, h: 14, selected: r.id }));
		assert.ok(d.hits.some(x => x.id === r.id), r.title);
		assert.match(text(d.lines), /[↑↓] (\d|a bit) more/);
	}
});

test("the chosen goal stays on the board at any size, with the chats that work on it", () => {
	for (const w of [24, 50, 80, 200])
		for (const h of [12, 20, 40])
			for (const [col, row] of [[0, 0], [0, 8], [1, 1], [2, 0]]) {
				const d = draw(screen({ w, h, view: "board", board: board({ col, row }) }));
				assert.ok(d.hits.some(x => x.goal?.col === col && x.goal.row === row), `${col}/${row} at ${w}x${h}`);
			}
	const all = text(draw(screen({ w: 120, h: 40, view: "board", board: board() })).lines);
	assert.match(all, /Later 9 .*Next 2 .*Doing 2 .*Done 0/);
	assert.match(all, /Fix login retry/);
	assert.match(all, /2\/4 steps/);
});

test("notices show on every screen, and the chosen one with its whole link", () => {
	for (const w of [24, 50, 120])
		for (const h of [8, 20, 40]) {
			for (const o of [{}, { view: "details" }, { view: "board", board: board() }, { view: "messages" }] as Partial<Screen>[]) {
				const d = draw(screen({ w, h, notices, ...o }));
				const hit = d.hits.find(x => x.notice === "n1");
				assert.ok(hit, `${w}x${h}`);
				assert.match(text([d.lines[hit.y - 1]]), /●/, `${w}x${h}: the click lands on the notice`);
			}
			for (const n of notices) assert.ok(draw(screen({ w, h, notices, view: "notices", notice: n.id })).hits.some(x => x.notice === n.id), `${n.id} at ${w}x${h}`);
		}
	const all = text(draw(screen({ w: 60, h: 40, notices, view: "notices", notice: "n3" })).lines).replace(/[│\s]/g, "");
	assert.ok(all.includes(notices[2].link as string));
	assert.match(all, /Menu\(closed\)/);
});

test("clicking a key in the footer or the question presses that key", () => {
	for (const [o, key, label] of [[{}, " ", "Space"], [{ confirm }, "y", "y  yes"], [{ confirm }, "\x1b", "Esc"]] as const) {
		const d = draw(screen(o));
		const hit = d.hits.find(x => x.key === key);
		assert.ok(hit, label);
		assert.equal(text([d.lines[hit.y - 1]]).slice(hit.x1 - 1, hit.x2).trim().startsWith(label), true, label);
	}
});

test("long details scroll to their last line", () => {
	const s = screen({ w: 50, h: 16, view: "details", selected: "2" });
	const end = draw({ ...s, scroll: draw(s).maxScroll });
	const last = text(detailLines(rows.find(r => r.id === "2"), s, 50)).trimEnd().split("\n").at(-1) ?? "";
	assert.ok(last && text(end.lines).includes(last.trim()));
});

test("a question can only be answered once all of it was on the screen", () => {
	const long = { title: "Clean up?", lines: Array.from({ length: 30 }, (_, i) => `line ${i}`), scroll: 0, read: false };
	const first = draw(screen({ w: 40, h: 12, confirm: long }));
	assert.ok(!first.hits.some(x => x.key === "y"));
	const end = draw(screen({ w: 40, h: 12, confirm: { ...long, scroll: first.confirmScroll } }));
	assert.ok(end.hits.some(x => x.key === "y"));
	assert.match(text(end.lines), /line 29/);
	const seen = new Set<string>();
	for (let scroll = 0; ; scroll += first.confirmRoom) {
		for (const m of text(draw(screen({ w: 40, h: 12, confirm: { ...long, scroll } })).lines).matchAll(/line \d+/g)) seen.add(m[0]);
		if (scroll >= first.confirmScroll) break;
	}
	assert.equal(seen.size, 30, "a page at a time skips nothing");
});
