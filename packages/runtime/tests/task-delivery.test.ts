/**
 * ADR-0058 §7–§8, step 3c — a task's transitions reach the model: batched,
 * exactly once from the log's receipts, into a live run at its next safe
 * point, or — idle — one wake run (the chain budget, switchable), and never through
 * a summary before they were delivered. The TaskManager runs over a fake
 * backend (the real processes are tools-node's tests).
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createFauxProvider, type FauxScript } from "@vincemakes/kiso-evals";
import { defineTool, type Event, type ToolContext, type UserInputVia } from "@vincemakes/kiso-core";
import { createAgent, SessionStore, type AgentSession, type Run } from "../src/index.js";
import { appendRecord } from "../src/tasks/journal.js";
import { DEFAULT_MAX_WAKES, TaskDelivery } from "../src/tasks/delivery.js";
import { TaskManager, type TaskBackend } from "../src/tasks/manager.js";

const TOOL = { events: [{ type: "tool_call_end" as const, callId: "c1", name: "work", input: {} }, { type: "stop" as const, reason: "tool_use" as const }] };
const END = { events: [{ type: "text_delta" as const, text: "ok" }, { type: "stop" as const, reason: "end_turn" as const }] };

function fakeBackend(): TaskBackend {
	let pid = 100;
	return {
		async spawn({ dir }) {
			pid += 1;
			appendRecord(join(dir, "journal.jsonl"), { type: "runner_started", ts: Date.now(), pid, startedAt: `start-${pid}` });
			appendRecord(join(dir, "journal.jsonl"), { type: "command_started", ts: Date.now() });
		},
		identify: (p, startedAt) => (startedAt === `start-${p}` ? "verified" : "gone"),
		signalStop: () => {},
	};
}

const end = (m: TaskManager, id: string, exitCode = 0) => appendRecord(join(m.root, id, "journal.jsonl"), { type: "terminal", ts: Date.now(), exitCode, signal: null });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const inputs = (events: readonly Event[]) => events.filter((e): e is Event & { type: "user_input" } => e.type === "user_input");

async function setup(script: FauxScript, during?: (ctx: ToolContext, m: TaskManager) => Promise<void>) {
	const dir = mkdtempSync(join(tmpdir(), "kiso-delivery-"));
	const manager = new TaskManager({ root: join(dir, "s.tasks"), backend: fakeBackend(), pollMs: 10 });
	const work = defineTool({
		name: "work",
		description: "W",
		parameters: { type: "object" },
		execute: async (_i, ctx) => {
			await during?.(ctx, manager);
			return { content: "worked", isError: false };
		},
	});
	const session = await createAgent({ model: "faux", store: new SessionStore(dir), tools: [work], adapter: createFauxProvider(script) }).session({ id: "s" });
	return { session, manager };
}

async function drain(run: Run): Promise<Event[]> {
	const out: Event[] = [];
	for await (const ev of run) out.push(ev);
	return out;
}

describe("ADR-0058 §7 — into a live run: one batch, at the next safe point, exactly once", () => {
	it("two tasks ending within the window land as ONE system input naming both; nothing is delivered twice", async () => {
		const { session, manager } = await setup([TOOL, END, END], async (_ctx, m) => {
			const a = await m.start({ command: "a", cwd: "/", executionId: "ex-a" });
			const b = await m.start({ command: "b", cwd: "/", executionId: "ex-b" });
			end(m, a.id);
			end(m, b.id, 2);
			await sleep(150); // the poll hears both, the window flushes into this live run
		});
		session.useTasks(manager, { windowMs: 30 });
		const events = await drain(session.run("go"));
		const notices = inputs(events).filter((e) => e.via?.kind === "tasks");
		expect(notices).toHaveLength(1);
		expect(notices[0]!.source).toBe("system");
		expect(notices[0]!.via).toEqual({ kind: "tasks", items: [{ taskId: "t1", transition: "exited" }, { taskId: "t2", transition: "failed" }] });
		expect(notices[0]!.content).toMatch(/<kiso-task id="t1" status="exited" code="0"[\s\S]*<kiso-task id="t2" status="failed" code="2"[\s\S]*Runtime notice — not the user\.$/);
		// a later run carries no repeat
		const later = await drain(session.run("again"));
		expect(inputs(later).filter((e) => e.via?.kind === "tasks")).toEqual([]);
		manager.close();
	});
});

describe("ADR-0058 §8 — an idle session: wake, notify, the switch, lineage", () => {
	it("a one-shot's end in an idle session asks for ONE wake; a service's ready line only notifies", async () => {
		const { session, manager } = await setup([END]);
		const wakes: { content: string; via: UserInputVia }[] = [];
		session.useTasks(manager, { windowMs: 20, onWake: (w) => void wakes.push(w) });
		const svc = await manager.start({ command: "serve", cwd: "/", profile: "service", readyWhen: "up", executionId: "ex-s" });
		appendRecord(join(manager.root, svc.id, "journal.jsonl"), { type: "ready", ts: Date.now(), match: "up" });
		await sleep(120);
		expect(wakes).toEqual([]); // ready: notify, held for the next run
		const job = await manager.start({ command: "npm test", cwd: "/", executionId: "ex-j" });
		end(manager, job.id);
		await sleep(120);
		expect(wakes).toHaveLength(1);
		expect(wakes[0]!.via).toEqual({ kind: "tasks", items: [{ taskId: "t1", transition: "ready" }, { taskId: "t2", transition: "exited" }] });
		manager.close();
	});

	it("the switch: with wake off, the end rides the next run the person starts, after the person's words", async () => {
		const { session, manager } = await setup([END]);
		let woke = false;
		session.useTasks(manager, { windowMs: 20, wake: false, onWake: () => void (woke = true) });
		const job = await manager.start({ command: "npm test", cwd: "/", executionId: "ex-j" });
		end(manager, job.id);
		await sleep(120);
		expect(woke).toBe(false);
		const landed = inputs(await drain(session.run("what now?")));
		expect(landed.map((e) => e.source ?? "user")).toEqual(["user", "system"]);
		expect(landed[1]!.via).toEqual({ kind: "tasks", items: [{ taskId: "t1", transition: "exited" }] });
		manager.close();
	});

	it("the chain (ADR-0058 Amendment 9, overturning guard 3): a task started inside a wake run wakes again — until the budget is spent", async () => {
		let started = "";
		const { session, manager } = await setup([TOOL, END], async (ctx, m) => {
			started = (await m.start({ command: "b", cwd: "/", ...(ctx.executionId !== undefined ? { executionId: ctx.executionId } : {}) })).id;
		});
		const wakes: unknown[] = [];
		session.useTasks(manager, { windowMs: 20, onWake: (w) => void wakes.push(w) });
		// the wake run itself: its first input is a task notice
		const via: UserInputVia = { kind: "tasks", items: [{ taskId: "t0", transition: "exited" }] };
		await drain(session.run('<kiso-task id="t0" status="exited"/>\nRuntime notice — not the user.', { source: "system", via }));
		end(manager, started);
		await sleep(120);
		expect(wakes).toHaveLength(1); // one wake run so far, budget 20: the chain continues
		manager.close();
	});

	it("the budget: with maxWakes 1 and one wake run already in the log, the next end only notifies", async () => {
		let started = "";
		const { session, manager } = await setup([TOOL, END], async (ctx, m) => {
			started = (await m.start({ command: "b", cwd: "/", ...(ctx.executionId !== undefined ? { executionId: ctx.executionId } : {}) })).id;
		});
		const wakes: unknown[] = [];
		session.useTasks(manager, { windowMs: 20, maxWakes: 1, onWake: (w) => void wakes.push(w) });
		const via: UserInputVia = { kind: "tasks", items: [{ taskId: "t0", transition: "exited" }] };
		await drain(session.run('<kiso-task id="t0" status="exited"/>\nRuntime notice — not the user.', { source: "system", via }));
		end(manager, started);
		await sleep(120);
		expect(wakes).toEqual([]); // the one allowed wake is the run above
		manager.close();
	});
});

describe("ADR-0058 §6/§8 — a restart delivers what ended meanwhile as a notify, never a wake", () => {
	it("ended tasks without a receipt ride the next person run; no wake at startup", async () => {
		const { session, manager } = await setup([END]);
		const job = await manager.start({ command: "npm test", cwd: "/", executionId: "ex-j" });
		manager.close(); // the old process is gone
		end(manager, job.id); // the runner finished while nobody listened
		const restarted = new TaskManager({ root: manager.root, backend: fakeBackend(), pollMs: 10 });
		let woke = false;
		session.useTasks(restarted, { windowMs: 20, onWake: () => void (woke = true) });
		await sleep(80);
		expect(woke).toBe(false);
		const landed = inputs(await drain(session.run("hi")));
		expect(landed.filter((e) => e.via?.kind === "tasks").map((e) => e.via)).toEqual([{ kind: "tasks", items: [{ taskId: "t1", transition: "exited" }] }]);
		restarted.close();
	});
});

describe("the task list a checkpoint carries is bounded (finding: 81K of one real checkpoint was this list)", () => {
	const ev = (e: Record<string, unknown>) => e as unknown as Event;

	/** One task per command, its start told; the ids in `ends` were told of their end, in that order. */
	async function list(commands: readonly string[], ends: readonly number[] = []) {
		const dir = mkdtempSync(join(tmpdir(), "kiso-tasklist-"));
		const manager = new TaskManager({ root: join(dir, "s.tasks"), backend: fakeBackend() });
		const events: Event[] = [];
		const ids: string[] = [];
		for (const [i, command] of commands.entries()) {
			ids.push((await manager.start({ command, cwd: "/", executionId: `ex-${i}` })).id);
			events.push(ev({ seq: events.length, type: "tool_result", callId: `c${i}`, content: "started", isError: false, executionId: `ex-${i}` }));
		}
		for (const i of ends) {
			end(manager, ids[i]!);
			events.push(ev({ seq: events.length, type: "user_input", content: "n", source: "system", via: { kind: "tasks", items: [{ taskId: ids[i], transition: "exited" }] } }));
		}
		const delivery = new TaskDelivery({ manager, events: () => [], liveRun: () => undefined });
		const text = delivery.snapshot(events);
		delivery.close();
		manager.close();
		return { text, ids, root: manager.root };
	}
	const all = (n: number) => Array.from({ length: n }, (_, i) => i);
	const SCRIPT = `python3 - <<'PY'\n${"print('a long script line')\n".repeat(150)}PY`;

	it("80 ended tasks with long commands: the latest 20 by id, the rest a count, no command, under 1,200 characters and the path", async () => {
		const { text, ids, root } = await list(all(80).map(() => SCRIPT), all(80));
		expect(text.length - root.length).toBeLessThan(1_200);
		expect(text).not.toContain("python3");
		for (const id of ids.slice(60)) expect(text).toContain(`${id} exited`);
		for (const id of ids.slice(0, 60)) expect(text).not.toContain(`${id} exited`);
		expect(text).toContain("60 more ended before these");
		expect(text).toContain(join(root, "<task id>", "output.log"));
	});

	it("the latest are the ones the model was told of last, not the ones started last", async () => {
		const { text, ids } = await list(all(22).map(() => "make"), [...all(22).slice(1), 0]);
		expect(text).toContain(`${ids[0]} exited`);
		expect(text).not.toContain(`${ids[1]} exited`);
		expect(text).toContain("2 more ended before these");
	});

	it("30 running tasks all keep their row, however many ended beside them", async () => {
		const { text, ids } = await list([...all(50).map(() => "make"), ...all(30).map((i) => `serve --port ${i} ${"x".repeat(500)}`)], all(50));
		for (const [i, id] of ids.slice(50).entries()) expect(text).toContain(`${id} running — serve --port ${i} `);
	});

	it("a command is one line of at most 160 characters, marked when cut; a short one is whole", async () => {
		const { text } = await list([SCRIPT, "npm run dev \\\n\t--  --port 3000"]);
		expect(text).not.toMatch(/[\n\t]/);
		const [first, second] = text.slice("Background tasks, as you were last told: ".length).split("; t2 running — ");
		expect(first).toMatch(/^t1 running — python3 - <<'PY' print.*… \[cut\]$/);
		expect(first!.length - "t1 running — ".length).toBeLessThanOrEqual(160);
		expect(second).toBe("npm run dev \\ -- --port 3000.");
	});

	it("a task kiso lost track of may still be running: it keeps its row, whatever ended after it", async () => {
		const dir = mkdtempSync(join(tmpdir(), "kiso-tasklist-"));
		const manager = new TaskManager({ root: join(dir, "s.tasks"), backend: fakeBackend() });
		const events: Event[] = [];
		for (let i = 0; i < 25; i++) {
			const { id } = await manager.start({ command: "npm run dev", cwd: "/", executionId: `ex-${i}` });
			events.push(ev({ seq: 2 * i, type: "tool_result", callId: "c", content: "started", isError: false, executionId: `ex-${i}` }));
			events.push(ev({ seq: 2 * i + 1, type: "user_input", content: "n", source: "system", via: { kind: "tasks", items: [{ taskId: id, transition: i === 0 ? "unknown" : "failed" }] } }));
		}
		const delivery = new TaskDelivery({ manager, events: () => [], liveRun: () => undefined });
		expect(delivery.snapshot(events)).toMatch(/told: t1 unknown — npm run dev; t6 failed; .*; 4 more ended before these\./);
		delivery.close();
		manager.close();
	});

	it("a cut never leaves half a character", async () => {
		// one of the two starts puts the cut inside a pair
		const { text } = await list(["", "x"].map((start) => start + "\u{1F600}".repeat(200)));
		expect(Buffer.from(text).toString()).toBe(text);
	});

	it("a task that ended but was not told of keeps its running row, command and all", async () => {
		const dir = mkdtempSync(join(tmpdir(), "kiso-tasklist-"));
		const manager = new TaskManager({ root: join(dir, "s.tasks"), backend: fakeBackend() });
		const { id } = await manager.start({ command: SCRIPT, cwd: "/", executionId: "ex" });
		end(manager, id);
		const delivery = new TaskDelivery({ manager, events: () => [], liveRun: () => undefined });
		const text = delivery.snapshot([ev({ seq: 1, type: "tool_result", callId: "c", content: "started", isError: false, executionId: "ex" })]);
		expect(text).toMatch(/told: t1 running — python3 .*… \[cut\]\.$/);
		expect(text).not.toContain("output.log"); // no ended task is listed, so nothing says one ended
		delivery.close();
		manager.close();
	});
});

describe("ADR-0058 §7 — a summary tells only what the model was told", () => {
	it("a task that ended but was never delivered is still 'running' in the snapshot", async () => {
		const dir = mkdtempSync(join(tmpdir(), "kiso-snapshot-"));
		const manager = new TaskManager({ root: join(dir, "s.tasks"), backend: fakeBackend() });
		const job = await manager.start({ command: "npm test", cwd: "/", executionId: "ex-7" });
		end(manager, job.id);
		const delivery = new TaskDelivery({ manager, events: () => [], liveRun: () => undefined });
		const started = { seq: 3, type: "tool_execution_started", executionId: "ex-7" } as unknown as Event;
		const result = { seq: 4, type: "tool_result", callId: "c", content: "started background task t1.", isError: false, executionId: "ex-7" } as unknown as Event;
		expect(delivery.snapshot([started, result])).toBe("Background tasks, as you were last told: t1 running — npm test.");
		const told = { seq: 9, type: "user_input", content: "n", source: "system", via: { kind: "tasks", items: [{ taskId: "t1", transition: "exited" }] } } as unknown as Event;
		expect(delivery.snapshot([started, result, told])).toBe(`Background tasks, as you were last told: t1 exited. What an ended task printed: ${join(manager.root, "<task id>", "output.log")}.`);
		expect(delivery.snapshot([])).toBe(""); // the model never saw it start
		delivery.close();
		manager.close();
	});

	it("a start the model was never told of is not in the snapshot: no result yet, or a result that failed", async () => {
		const dir = mkdtempSync(join(tmpdir(), "kiso-snapshot-"));
		const manager = new TaskManager({ root: join(dir, "s.tasks"), backend: fakeBackend() });
		await manager.start({ command: "npm test", cwd: "/", executionId: "ex-7" });
		const delivery = new TaskDelivery({ manager, events: () => [], liveRun: () => undefined });
		// the crash window: the execution started, its result was never written
		const started = { seq: 3, type: "tool_execution_started", executionId: "ex-7" } as unknown as Event;
		expect(delivery.snapshot([started])).toBe("");
		// resolved after the crash: the model was told the attempt is NOT applied
		const resolved = { seq: 5, type: "tool_result", callId: "c", content: "interrupted execution — rerun approved", isError: true, errorKind: "precondition", executionId: "ex-7" } as unknown as Event;
		expect(delivery.snapshot([started, resolved])).toBe("");
		delivery.close();
		manager.close();
	});
});

describe("ADR-0058 (3c) — a notice the run could not admit is handed back and wakes once it settled", () => {
	it("maxTurns seals the run with the notice pending; the wake follows after the run settled", async () => {
		const dir = mkdtempSync(join(tmpdir(), "kiso-delivery-"));
		const manager = new TaskManager({ root: join(dir, "s.tasks"), backend: fakeBackend(), pollMs: 10 });
		const work = defineTool({
			name: "work",
			description: "W",
			parameters: { type: "object" },
			execute: async () => {
				const job = await manager.start({ command: "npm test", cwd: "/", executionId: "ex-late" });
				end(manager, job.id);
				await sleep(120);
				return { content: "worked", isError: false };
			},
		});
		const session: AgentSession = await createAgent({ model: "faux", store: new SessionStore(dir), tools: [work], adapter: createFauxProvider([TOOL, END]), maxTurns: 1 }).session({ id: "s" });
		const wakes: unknown[] = [];
		session.useTasks(manager, { windowMs: 20, onWake: (w) => void wakes.push(w) });
		const events = await drain(session.run("go"));
		expect(inputs(events).filter((e) => e.via?.kind === "tasks")).toEqual([]); // maxTurns won: not admitted
		await sleep(30);
		expect(wakes).toHaveLength(1); // handed back, and the wake came after the settle
		manager.close();
	});
});

/** 0480-F9: a session log with one person-started run, then `wakeRuns`
 *  wake runs (each first input a task notice), then optionally a second
 *  person-started run. */
function chainLog(wakeRuns: number, personAfter = false): Event[] {
	const out: Event[] = [];
	let seq = 0;
	const run = (input: Event) => {
		out.push(input, { type: "terminal", outcome: { kind: "completed" }, seq: ++seq } as Event);
	};
	run({ type: "user_input", content: "go", seq: ++seq } as Event);
	for (let i = 0; i < wakeRuns; i++) run({ type: "user_input", source: "system", content: "<kiso-task/>", via: { kind: "tasks", items: [] }, seq: ++seq } as Event);
	if (personAfter) run({ type: "user_input", content: "go on", seq: ++seq } as Event);
	return out;
}

/** One eligible task (an execution's one-shot, or a child agent alone in its
 *  group) ends after `log`; what woke, what the person was told, and what a
 *  person-started run would carry. */
async function budgetCase(o: { log: Event[]; maxWakes?: number; agent?: boolean; ends?: number }) {
	const dir = mkdtempSync(join(tmpdir(), "kiso-budget-"));
	const manager = new TaskManager({ root: join(dir, "s.tasks"), backend: fakeBackend(), pollMs: 10 });
	const wakes: { content: string; via: UserInputVia }[] = [];
	const spent: { wakes: number; maxWakes: number; taskIds: readonly string[] }[] = [];
	const delivery = new TaskDelivery({
		manager,
		events: () => o.log,
		liveRun: () => undefined,
		windowMs: 20,
		...(o.maxWakes !== undefined ? { maxWakes: o.maxWakes } : {}),
		onWake: (w) => void wakes.push(w),
		onBudgetSpent: (info) => void spent.push(info),
	});
	for (let k = 0; k < (o.ends ?? 1); k++) {
		const t = await manager.start({ command: "b", cwd: "/", executionId: `ex-${k}`, ...(o.agent === true ? { agent: { role: "explorer", session: `sub-${k}` } } : {}) });
		end(manager, t.id);
		await sleep(150);
	}
	const carried: string[] = [];
	delivery.takeForRun({ notify: (n: { lines: readonly string[] }) => (carried.push(...n.lines), true), unadmittedNotices: () => [] } as unknown as Run);
	delivery.close();
	manager.close();
	return { wakes, spent, carried: carried.join("\n") };
}

const SPENT = /chain budget spent: (\d+) autonomous wakes since the person's last message — continue when they speak/;

describe("ADR-0058 Amendment 9 — the chain budget, pinned (finding 0480-F9)", () => {
	it("the default is 20, at its boundary: the 20th wake is allowed, the 21st end notifies and says why", async () => {
		expect(DEFAULT_MAX_WAKES).toBe(20);
		const under = await budgetCase({ log: chainLog(19) });
		expect(under.wakes).toHaveLength(1);
		expect(under.spent).toEqual([]);
		const over = await budgetCase({ log: chainLog(20) });
		expect(over.wakes).toEqual([]);
		expect(over.carried).toMatch(SPENT);
		expect(over.carried.match(SPENT)![1]).toBe("20");
	});

	it("a child agent's group ending over budget says why too (0.48.0 delivered it silently)", async () => {
		const r = await budgetCase({ log: chainLog(20), agent: true });
		expect(r.wakes).toEqual([]);
		expect(r.carried).toMatch(SPENT);
		expect(r.spent).toEqual([{ wakes: 20, maxWakes: 20, taskIds: ["t1"] }]);
	});

	it("maxWakes 0: the first eligible end already notifies, with the sentence", async () => {
		const r = await budgetCase({ log: chainLog(0), maxWakes: 0 });
		expect(r.wakes).toEqual([]);
		expect(r.carried.match(SPENT)?.[1]).toBe("0");
	});

	it("the reset: a person-started run after a spent budget lets the next end wake again", async () => {
		const r = await budgetCase({ log: chainLog(20, true) });
		expect(r.wakes).toHaveLength(1);
		expect(r.carried).not.toMatch(SPENT);
		expect(r.spent).toEqual([]);
	});

	it("the person is told once per exhaustion — not per task, and not again by a resume whose log already says it", async () => {
		const twice = await budgetCase({ log: chainLog(20), ends: 2 });
		expect(twice.spent).toHaveLength(1);
		expect(twice.spent[0]).toEqual({ wakes: 20, maxWakes: 20, taskIds: ["t1"] });
		// where the sentence really lands: handed into the live 20th wake run
		// (mid-run, so it starts no run and resets nothing)
		const told = chainLog(20);
		told.splice(told.length - 1, 0, { type: "user_input", source: "system", content: "<kiso-task/>\nchain budget spent: 20 autonomous wakes since the person's last message — continue when they speak", via: { kind: "tasks", items: [] }, seq: 999 } as Event);
		const resumed = await budgetCase({ log: told });
		expect(resumed.spent).toEqual([]);
		expect(resumed.carried).toMatch(SPENT); // the model is still told, with its notice
	});
});
