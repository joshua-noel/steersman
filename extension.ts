// Overview pane feed (Workstation, 25 Dec 2026).
// Each main omp chat writes its goal, plan and running jobs to
// ~/.omp/agent/overview/<session id>.json; the Rex overview pane
// (pane.ts beside this file) reads those files.
import type { ExtensionAPI } from "@oh-my-pi/pi-coding-agent";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const DIR = join(homedir(), ".omp", "agent", "overview");
mkdirSync(DIR, { recursive: true });

type Step = { content: string; status: string };
type Phase = { name: string; tasks: Step[] };
type State = {
	sessionId: string;
	pid: number;
	rexBlock: string | null;
	cwd: string;
	title: string;
	goal: string;
	plan: Phase[];
	jobs: { id: string; label: string; kind: string; percent: number | null }[];
	updatedAt: number;
};

const states = new Map<string, State>();
const file = (id: string) => join(DIR, `${id}.json`);

function load(id: string): Partial<State> {
	try {
		return JSON.parse(readFileSync(file(id), "utf8"));
	} catch {
		return {};
	}
}

function save(s: State) {
	s.updatedAt = Date.now();
	const tmp = `${file(s.sessionId)}.tmp`;
	writeFileSync(tmp, JSON.stringify(s));
	renameSync(tmp, file(s.sessionId));
}

// Todo phases and job snapshots are host data whose exact shape is not
// exported; read only the fields the pane needs.
const rec = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

function phasesOf(phases: unknown): Phase[] {
	return list(phases).map(raw => {
		const p = rec(raw);
		return {
			name: String(p.name ?? p.phase ?? ""),
			tasks: list(p.tasks ?? p.items).map(rawTask => {
				const t = rec(rawTask);
				return { content: String(t.content ?? t.text ?? ""), status: String(t.status ?? "pending") };
			}),
		};
	});
}

function jobsOf(snap: unknown): State["jobs"] {
	return list(rec(snap).running).map(raw => {
		const j = rec(raw);
		return {
			id: String(j.id ?? ""),
			label: String(j.label ?? j.name ?? j.description ?? ""),
			kind: String(j.type ?? j.kind ?? ""),
			percent: typeof j.completionPercent === "number" ? j.completionPercent : null,
		};
	});
}

export default function overview(pi: ExtensionAPI) {
	const z = pi.zod;
	pi.setLabel("Overview pane");

	const stateFor = (ctx: { sessionManager: { getSessionId(): string } }): State | undefined =>
		states.get(ctx.sessionManager.getSessionId());

	pi.on("session_start", async (_event, ctx) => {
		if (ctx.agent.kind !== "main") {
			// Subagents don't own the chat's goal: keep the tool out of their prompt.
			await pi.setActiveTools(pi.getActiveTools().filter(t => t !== "set_goal"));
			return;
		}
		const id = ctx.sessionManager.getSessionId();
		const old = load(id);
		const s: State = {
			sessionId: id,
			pid: process.pid,
			rexBlock: process.env.REX_BLOCK ?? null,
			cwd: ctx.cwd,
			title: pi.getSessionName() ?? "",
			goal: old.goal ?? "",
			plan: old.plan ?? [],
			jobs: [],
			updatedAt: 0,
		};
		states.set(id, s);
		save(s);

		// Select this extension's todo backend for the session unless the user chose one.
		try {
			// Dynamic: this subpath names an internal file; if it moves, only this step fails, not the extension.
			const { lookup } = await import("@oh-my-pi/pi-coding-agent/config/registry");
			const h = lookup("todo.backend");
			if (h && !h.isConfigured(pi.pi.settings)) h.override(pi.pi.settings, "overview");
		} catch (e) {
			pi.logger?.warn?.(`overview: todo backend not selected: ${e}`);
		}

		if (!s.goal) {
			pi.sendMessage(
				{
					customType: "overview",
					content:
						"Overview pane: once you know what this chat is for, call set_goal with its end goal in one plain line (under 100 characters). Call it again only when the goal changes.",
					display: false,
				},
				{ deliverAs: "nextTurn" },
			);
		}

		let last = "";
		ctx.setInterval(() => {
			const cur = stateFor(ctx);
			if (!cur) return;
			cur.jobs = jobsOf(ctx.getAsyncJobSnapshot());
			cur.title = pi.getSessionName() ?? cur.title;
			const key = JSON.stringify([cur.jobs, cur.title]);
			if (key !== last) {
				last = key;
				save(cur);
			}
		}, 3000);
	});

	pi.on("session_shutdown", async (_event, ctx) => {
		const s = stateFor(ctx);
		if (!s) return;
		s.pid = 0;
		s.jobs = [];
		save(s);
		states.delete(s.sessionId);
	});

	pi.registerTodoBackend({
		id: "overview",
		label: "Overview pane",
		description: "Shows this chat's plan in the Rex overview pane",
		async replace(phases, ctx) {
			const s = states.get(ctx.sessionManager.getSessionId());
			if (!s) return;
			s.plan = phasesOf(phases);
			save(s);
		},
	});

	pi.registerTool({
		name: "set_goal",
		label: "Set goal",
		description:
			"Record this chat's end goal in one plain line for the user's overview pane. Call once the goal is clear, and again only when it changes.",
		parameters: z.object({ goal: z.string().describe("The end goal, one plain line, under 100 characters") }),
		async execute(_id, params, _signal, _onUpdate, ctx) {
			const s = states.get(ctx.sessionManager.getSessionId());
			if (!s) return { content: [{ type: "text", text: "Only the main chat sets a goal." }] };
			s.goal = params.goal.replace(/\s+/g, " ").trim().slice(0, 160);
			save(s);
			return { content: [{ type: "text", text: `Goal set: ${s.goal}` }] };
		},
	});
}
