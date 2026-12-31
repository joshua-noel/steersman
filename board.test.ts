import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { findGoal, moveGoal, readBoard } from "./board.ts";

const root = mkdtempSync(join(tmpdir(), "steersman-board-"));
after(() => rmSync(root, { recursive: true, force: true }));
mkdirSync(join(root, "docs"));
const file = join(root, "docs", "board.md");
const now = () => readFileSync(file, "utf8");
const BOARD = `# Plan

Why these goals.

## Next

Most important first.

- **M1 Calendar**: see [the plan](plan.md)
  - Dragging moves posts

  Times use the brand's zone
- [ ] M10 Smarts
- M7 Studio

## Doing

## Done
- M0 Skeleton`;

test("headings are columns, list items goals, and indented lines their notes", () => {
	writeFileSync(file, BOARD);
	assert.deepEqual(readBoard(root), [
		{ name: "Next", goals: [{ title: "M1 Calendar: see the plan", notes: ["Dragging moves posts", "Times use the brand's zone"] }, { title: "M10 Smarts", notes: [] }, { title: "M7 Studio", notes: [] }] },
		{ name: "Doing", goals: [] },
		{ name: "Done", goals: [{ title: "M0 Skeleton", notes: [] }] },
	]);
	assert.equal(readBoard(join(root, "docs")), undefined);
});

test("moving a goal takes its notes along and leaves all other text alone", () => {
	writeFileSync(file, BOARD);
	moveGoal(root, "M1 Calendar: see the plan", "doing");
	const block = "- **M1 Calendar**: see [the plan](plan.md)\n  - Dragging moves posts\n\n  Times use the brand's zone";
	assert.equal(now(), BOARD.replace(`${block}\n`, "").replace("## Doing\n", `## Doing\n\n${block}\n`));
	moveGoal(root, "M1 Calendar: see the plan", "Next");
	assert.equal(now(), BOARD);
	moveGoal(root, "M10 Smarts", "Next", 2);
	assert.deepEqual(readBoard(root)?.[0].goals.map(g => g.title), ["M1 Calendar: see the plan", "M7 Studio", "M10 Smarts"]);
	moveGoal(root, "M7 Studio", "Done");
	assert.ok(now().endsWith("## Done\n- M7 Studio\n- M0 Skeleton"));
	moveGoal(root, "M0 Skeleton", "Doing");
	moveGoal(root, "M7 Studio", "Doing");
	moveGoal(root, "M0 Skeleton", "Done");
	assert.deepEqual(readBoard(root)?.map(c => c.goals.length), [2, 1, 1]);
});

test("Windows line endings stay, and what is gone or unknown changes nothing", () => {
	const crlf = "## Next\r\n\r\n- A\r\n- B\r\n\r\n## Done\r\n";
	writeFileSync(file, crlf);
	moveGoal(root, "B", "Next", 0);
	assert.equal(now(), "## Next\r\n\r\n- B\r\n- A\r\n\r\n## Done\r\n");
	assert.throws(() => moveGoal(root, "C", "Done"), /no longer on the board/);
	assert.throws(() => moveGoal(root, "A", "Shipped"), /no column "Shipped".*Next, Done/);
	assert.equal(now(), "## Next\r\n\r\n- B\r\n- A\r\n\r\n## Done\r\n");
	moveGoal(root, "A", "Done");
	assert.equal(now().replace(/\r\n/g, "").includes("\n"), false, "no bare line breaks among the others");
});

test("an agent may name a goal by a part that only one goal has", () => {
	writeFileSync(file, BOARD);
	const b = readBoard(root) ?? [];
	assert.equal(findGoal(b, "studio")?.title, "M7 Studio");
	assert.equal(findGoal(b, "m10 smarts")?.title, "M10 Smarts");
	assert.equal(findGoal(b, "M1"), undefined, "M1 and M10");
	assert.equal(findGoal(b, " "), undefined);
});
