// Sample chats for view.test.ts: every state the pane can show.
import type { Pull } from "./pulls.ts";
import type { Row, Screen } from "./view.ts";
const now = Date.parse("2026-12-25T21:30:00Z");
const min = (n: number) => now - n * 60_000;
const pull = (o: Partial<Pull>): Pull => ({ number: 142, title: "Retry logins that hit the rate limit", url: "", state: "OPEN", draft: false, head: "", base: "main", conflict: false, mergeable: true, decision: null, checks: "passed", failed: [], remarks: [], ...o });
const changes = (branch: string, files: number, added: number, removed: number) => ({ root: "", branch, against: "main", base: "", files, added, removed });
const row = (id: string, o: Partial<Row>): Row => ({ id, title: "", kind: "omp", project: "sunday-market", goal: "", state: "idle", plan: [], jobs: [], team: [], waitingFor: [], messages: [], ...o });
const t = (content: string, status: string) => ({ content, status });
const msgs = [
	{ type: "ask", id: "a1", from: "2", fromName: "", to: "4", toName: "", at: min(9), text: "Review the changes in checkout.ts. The order total must stay the same after the refactor." },
	{ type: "reply", id: "a1", from: "4", fromName: "", to: "2", toName: "", at: min(6), text: "checkout.ts:88: a discount above the subtotal gives a negative total. Clamp it at zero before tax is added." },
] as Screen["messages"];
export const rows: Row[] = [
	row("1", { title: "Fix login retry", state: "blocked", ask: "question", msg: "Retry after a 429, or show the error to the shopper?", since: min(14), goal: "Logins survive short rate limits without the shopper noticing", changes: changes("steersman/login-retry", 3, 64, 12), pull: pull({ checks: "failed", failed: [{ name: "test (windows)", url: "" }] }), watched: true, plan: [{ name: "Build", tasks: [t("Find where the 429 is dropped", "completed"), t("Add a retry with backoff", "completed"), t("Test the give-up path", "in_progress"), t("Update the error text", "pending")] }] }),
	row("3", { title: "Remove the old importer", state: "blocked", ask: "permission", msg: "Run: git rm -r tools/importer", since: min(3), project: "easel" }),
	row("5", { title: "Export orders as CSV", state: "done", since: min(22), goal: "Sellers download a month of orders as one CSV file", changes: changes("steersman/csv-export", 5, 210, 8), pull: pull({ number: 139, title: "Export a month of orders as CSV", decision: "APPROVED" }), watched: true }),
	row("2", { title: "Checkout totals refactor", state: "working", since: min(41), goal: "One place computes order totals, with the same results as today", waitingFor: [], changes: changes("steersman/totals", 9, 340, 295), team: [{ id: "TotalsMap", what: "Finding every place that adds up a total", state: "done", percent: null, at: min(38), endedAt: min(31) }, { id: "CartMove", what: "Moving the cart to the new function", state: "running", percent: 60, at: min(12) }, { id: "TaxCheck", what: "Checking tax rounding", state: "running", percent: null, at: min(4) }], jobs: [{ id: "k", label: "until [ -f /tmp/STOP ]; do sleep 30; done", kind: "bash", percent: null }], messages: msgs, plan: [{ name: "Prepare", tasks: [t("List every place that adds up a total", "completed"), t("Write tests for today's results", "completed")] }, { name: "Move", tasks: [t("Move cart and checkout to the new function", "in_progress"), t("Move invoices", "pending"), t("Delete the old helpers", "pending")] }] }),
	row("4", { title: "review-totals", kind: "codex", state: "working", since: min(9), goal: "Review the order total refactor" }),
	row("6", { title: "Notes on the parity research", project: "no project" }),
	row("7", { title: "日本語の説明を追加 🎉 and a very long chat name that will not fit in any narrow pane at all", kind: "codex", project: "whiteboard", pull: pull({ number: 88, state: "MERGED", title: "Add descriptions" }) }),
];
const goal = (title: string, notes: string[] = [], ...ids: string[]) => ({ title, notes, chats: rows.filter(r => ids.includes(r.id)) });
export const board = (o: Partial<NonNullable<Screen["board"]>> = {}): NonNullable<Screen["board"]> => ({
	project: "sunday-market", at: 0, of: 2, col: 2, row: 0,
	columns: [
		{ name: "Later", goals: Array.from({ length: 9 }, (_, i) => goal(`Goal ${i + 1} for later`, ["A note about it"])) },
		{ name: "Next", goals: [goal("Sellers manage their own stock"), goal("日本語の目標 🎉 with a very long title that has to be wrapped over several lines")] },
		{ name: "Doing", goals: [goal("Checkout nobody abandons", ["Done when 9 of 10 carts are paid for", "Starts with the order totals"], "1", "2"), goal("Orders as files", [], "5")] },
		{ name: "Done", goals: [] },
	],
	...o,
});
export const notices: Screen["notices"] = [
	{ id: "n1", chat: "Map of the island", open: true, project: "trinbago3d", text: "The new map is ready to test: walk from the savannah to the harbour and check that nothing pops in", link: "http://localhost:5173/map?seed=42", at: min(4) },
	{ id: "n2", chat: "Menu", open: false, project: "trinbago3d", text: "日本語のメニュー 🎉", at: min(200) },
	{ id: "n3", chat: "Fix login retry", open: true, project: "sunday-market", text: "Choose the error text", link: `https://example.com/${"long/".repeat(30)}`, at: min(14) },
	{ id: "n4", chat: "Fix login retry", open: true, project: "sunday-market", text: "Checkout can be tested", at: min(50) },
];
export const screen = (o: Partial<Screen>): Screen => ({ w: 80, h: 34, now, frame: 0, view: "list", rows, selected: "1", scroll: 0, limits: [{ id: "anthropic:5h", name: "Claude 5 h", used: 0.24, resetsAt: now + 80 * 60_000 }, { id: "anthropic:7d", name: "Claude week", used: 0.84, resetsAt: now + 3.4 * 86400_000 }, { id: "anthropic:7d:fable", name: "Fable week", used: 0.18, resetsAt: now + 3.4 * 86400_000 }, { id: "openai-codex:primary", name: "Codex 5 h", used: 1, resetsAt: now + 150 * 60_000 }, { id: "openai-codex:secondary", name: "Codex week", used: 0.16, resetsAt: now + 6.4 * 86400_000 }], usageAt: now, paused: false, messages: msgs, note: "", notices: [], ...o });
