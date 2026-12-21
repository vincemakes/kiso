/**
 * A request that is kept alive is not a silent one (owner 2026-12-21).
 * Before the first model output two clocks run: silence, which an adapter
 * event or a transport keep-alive starts again, and a deadline, which
 * nothing does. An attempt that reaches the deadline is not resent by
 * itself. The guard's listener stands in front of the tracer's on the same
 * symbol, so the trace must still get every mark.
 */

import { mkdtempSync, readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Adapter, AdapterEvent, StreamOptions } from "@vincemakes/kiso-core";
import { createOpenAICompatProvider } from "@vincemakes/kiso-provider-openai";
import { FIRST_OUTPUT_DEADLINE_MS, StallBudget, TRANSPORT_PROBE, deadlineError, idleGuard, stalledError, type IdleGuardOptions, type StallHold, type TransportMark } from "../src/idle-guard.js";
import { createAgent, SessionStore, type RequestWait } from "../src/index.js";
import { overflowBelt } from "../src/overflow-belt.js";
import { failureReason } from "../src/request-wait.js";
import { RequestTracer, traceGuard } from "../src/trace/guard.js";
import { validateTraceRecord } from "../src/trace/record.js";

const S = 1000;
const MIN = 60 * S;
const OPTS: StreamOptions = { model: "m", messages: [{ role: "user", content: "x" }] };
const text = { seq: 0, type: "text_delta", text: "hi" } as AdapterEvent;
const usage = { seq: 0, type: "usage", inputTokens: 1, outputTokens: 1, cacheRead: 0, cacheWrite: null, known: true } as unknown as AdapterEvent;
const stop = { seq: 0, type: "stop", reason: "end_turn" } as AdapterEvent;

type Step = { readonly at: number; readonly ev?: AdapterEvent; readonly end?: true };

/** Each request plays the next script on the clock: keep-alives as probe marks, events as events, then the end or silence. */
function scripted(...calls: { keepAlives?: readonly number[]; steps?: readonly Step[] }[]): { adapter: Adapter; sent: () => number } {
	let n = 0;
	const adapter: Adapter = {
		async *stream(o: StreamOptions): AsyncIterable<AdapterEvent> {
			const { keepAlives = [], steps = [] } = calls[n++] ?? {};
			const probe = (o as { [TRANSPORT_PROBE]?: (m: TransportMark) => void })[TRANSPORT_PROBE];
			probe?.({ kind: "sent" });
			probe?.({ kind: "headers", status: 200 });
			const timers = keepAlives.map((at) => setTimeout(() => probe?.({ kind: "keepalive" }), at));
			const aborted = new Promise<never>((_, reject) => o.signal?.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" }))));
			aborted.catch(() => undefined);
			try {
				let now = 0;
				for (const step of steps) {
					await Promise.race([new Promise((r) => setTimeout(r, step.at - now)), aborted]);
					now = step.at;
					if (step.end === true) return;
					yield step.ev!;
				}
				await aborted;
			} finally {
				for (const t of timers) clearTimeout(t);
			}
		},
	};
	return { adapter, sent: () => n };
}

const every = (gap: number, until: number): number[] => Array.from({ length: Math.floor(until / gap) }, (_, i) => (i + 1) * gap);

/** One attempt: how it ended, and when. */
function attempt(adapter: Adapter, signal?: AbortSignal): { readonly done: () => boolean; readonly result: Promise<{ err: unknown; at: number }> } {
	const t0 = Date.now();
	let done = false;
	const result = (async () => {
		let err: unknown = null;
		try {
			for await (const _ of adapter.stream({ ...OPTS, ...(signal !== undefined ? { signal } : {}) })) {
				// drain
			}
		} catch (e) {
			err = e;
		}
		done = true;
		return { err, at: Date.now() - t0 };
	})();
	return { done: () => done, result };
}

const guard = (adapter: Adapter, opts: IdleGuardOptions = {}, idleMs = 2 * MIN): Adapter => idleGuard(adapter, idleMs, { firstEventMs: 2 * MIN, ...opts });

describe("the two clocks before the first output", () => {
	beforeEach(() => void vi.useFakeTimers());
	afterEach(() => void vi.useRealTimers());

	it("keep-alives every 15 s and a word at 250 s: one request, answered", async () => {
		const s = scripted({ keepAlives: every(15 * S, 250 * S), steps: [{ at: 250 * S, ev: text }, { at: 251 * S, ev: stop }, { at: 251 * S + 1, end: true }] });
		const a = attempt(guard(s.adapter, { stalls: new StallBudget(2) }));
		await vi.advanceTimersByTimeAsync(252 * S);
		expect(await a.result).toEqual({ err: null, at: 251 * S + 1 });
		expect(s.sent()).toBe(1);
	});

	it("one keep-alive at 2 s and then nothing: silence at 122 s, resent as any silence is", async () => {
		const s = scripted({ keepAlives: [2 * S] }, { keepAlives: [2 * S] });
		const holds: StallHold[] = [];
		const g = guard(s.adapter, { stalls: new StallBudget(2, { held: (h) => holds.push(h), released: () => undefined }) });
		const a = attempt(g);
		await vi.advanceTimersByTimeAsync(121 * S);
		expect(a.done()).toBe(false);
		await vi.advanceTimersByTimeAsync(2 * S);
		expect(await a.result).toEqual({ err: stalledError(120 * S, 122 * S), at: 122 * S });
		expect(holds).toEqual([]);
		const b = attempt(g);
		await vi.advanceTimersByTimeAsync(122 * S);
		expect((await b.result).err).toMatchObject({ code: "network", retryable: true });
		expect(holds).toEqual([{ end: "silence", stalls: 2, boundMs: 120 * S }]);
	});

	it("kept alive for ever, a person there: held at 10 minutes after one request; Retry gives a whole new attempt", async () => {
		const s = scripted({ keepAlives: every(15 * S, 20 * MIN) }, { keepAlives: every(15 * S, 20 * MIN) });
		const holds: StallHold[] = [];
		const budget = new StallBudget(2, { held: (h) => holds.push(h), released: () => undefined });
		const g = guard(s.adapter, { stalls: budget });
		const a = attempt(g);
		await vi.advanceTimersByTimeAsync(10 * MIN - 1);
		expect(a.done()).toBe(false);
		await vi.advanceTimersByTimeAsync(1);
		expect(await a.result).toEqual({ err: deadlineError(10 * MIN, true), at: FIRST_OUTPUT_DEADLINE_MS });
		expect(holds).toEqual([{ end: "deadline", stalls: 0, boundMs: 10 * MIN }]);
		const b = attempt(g); // the kernel's retry waits at the door
		await vi.advanceTimersByTimeAsync(30 * MIN);
		expect(s.sent()).toBe(1);
		budget.release("retry");
		await vi.advanceTimersByTimeAsync(10 * MIN);
		expect(await b.result, "held 30 minutes, then its own 10").toMatchObject({ at: 40 * MIN });
		expect(s.sent()).toBe(2);
		expect(holds).toHaveLength(2);
	});

	it("after a deadline the person released, one silent attempt holds again, and counts as one", async () => {
		const s = scripted({ keepAlives: every(15 * S, 20 * MIN) }, {});
		const holds: StallHold[] = [];
		const budget = new StallBudget(2, { held: (h) => holds.push(h), released: () => undefined });
		const g = guard(s.adapter, { stalls: budget });
		const a = attempt(g);
		await vi.advanceTimersByTimeAsync(10 * MIN);
		await a.result;
		budget.release("retry");
		const b = attempt(g);
		await vi.advanceTimersByTimeAsync(2 * MIN);
		await b.result;
		expect(holds.at(-1)).toEqual({ end: "silence", stalls: 1, boundMs: 2 * MIN });
	});

	it("kept alive for ever, nobody there: the turn ends after one request, and near the window's limit it is not read as an overflow", async () => {
		const s = scripted({ keepAlives: every(15 * S, 20 * MIN) });
		const g = overflowBelt(guard(s.adapter, { stalls: new StallBudget(3) }), () => ({ used: 10, limit: 5 }));
		const a = attempt(g);
		await vi.advanceTimersByTimeAsync(10 * MIN);
		const { err } = await a.result;
		expect(err).toEqual({ code: "timeout", retryable: false, message: "the model gave no output for 10m, though the connection stayed alive: retry or switch model" });
		expect(failureReason(err)).toBe("no output");
	});

	it("without a budget (a side query) the deadline ends the request for good", async () => {
		const s = scripted({ keepAlives: every(15 * S, 20 * MIN) });
		const a = attempt(idleGuard(s.adapter, 2 * MIN));
		await vi.advanceTimersByTimeAsync(10 * MIN);
		expect(await a.result).toEqual({ err: deadlineError(10 * MIN, false), at: 10 * MIN });
	});

	it("the first output at 8 minutes and work until 40: not touched", async () => {
		const steps: Step[] = every(MIN, 40 * MIN).filter((at) => at >= 8 * MIN).map((at) => ({ at, ev: text }));
		const s = scripted({ keepAlives: every(15 * S, 8 * MIN), steps: [...steps, { at: 40 * MIN + 1, end: true }] });
		const a = attempt(guard(s.adapter, { stalls: new StallBudget(2) }));
		await vi.advanceTimersByTimeAsync(40 * MIN + 1);
		expect(await a.result).toEqual({ err: null, at: 40 * MIN + 1 });
	});

	it("a first-event bound of 15 minutes and no keep-alive: not cut at 10, and its end is silence", async () => {
		const s = scripted({});
		const holds: StallHold[] = [];
		const a = attempt(guard(s.adapter, { firstEventMs: 15 * MIN, stalls: new StallBudget(1, { held: (h) => holds.push(h), released: () => undefined }) }));
		await vi.advanceTimersByTimeAsync(15 * MIN - 1);
		expect(a.done()).toBe(false);
		await vi.advanceTimersByTimeAsync(1);
		expect((await a.result).err).toEqual(stalledError(15 * MIN, 15 * MIN));
		expect(holds).toEqual([{ end: "silence", stalls: 1, boundMs: 15 * MIN }]);
	});

	it("after the first output a silent stream ends at the mid-stream bound, keep-alives or not", async () => {
		for (const keepAlives of [[], every(5 * S, 10 * MIN)]) {
			const s = scripted({ keepAlives, steps: [{ at: 10 * S, ev: text }] });
			const a = attempt(guard(s.adapter, { stalls: new StallBudget(2) }, 60 * S));
			await vi.advanceTimersByTimeAsync(70 * S);
			expect(await a.result).toEqual({ err: stalledError(60 * S, 70 * S), at: 70 * S });
		}
	});

	it("a usage event is not output: the deadline still stands", async () => {
		const s = scripted({ keepAlives: every(15 * S, 20 * MIN), steps: [{ at: 9 * MIN, ev: usage }] });
		const a = attempt(guard(s.adapter, { stalls: new StallBudget(3) }));
		await vi.advanceTimersByTimeAsync(10 * MIN);
		expect(await a.result).toEqual({ err: deadlineError(10 * MIN, false), at: 10 * MIN });
	});

	it("a stop ends the wait at once: while silent, while kept alive, and while held at the deadline", async () => {
		for (const keepAlives of [[], every(15 * S, 20 * MIN)]) {
			const ctl = new AbortController();
			const a = attempt(guard(scripted({ keepAlives }).adapter, { stalls: new StallBudget(2) }), ctl.signal);
			await vi.advanceTimersByTimeAsync(100 * S);
			ctl.abort();
			await vi.advanceTimersByTimeAsync(0);
			expect(await a.result).toMatchObject({ err: { name: "AbortError" }, at: 100 * S });
		}
		const s = scripted({ keepAlives: every(15 * S, 20 * MIN) });
		const g = guard(s.adapter, { stalls: new StallBudget(2, { held: () => undefined, released: () => undefined }) });
		const first = attempt(g);
		await vi.advanceTimersByTimeAsync(10 * MIN);
		await first.result;
		const ctl = new AbortController();
		const held = attempt(g, ctl.signal);
		await vi.advanceTimersByTimeAsync(5 * S);
		ctl.abort();
		await vi.advanceTimersByTimeAsync(0);
		expect(await held.result).toMatchObject({ err: { name: "AbortError" }, at: 5 * S });
		expect(s.sent()).toBe(1);
		expect(vi.getTimerCount(), "no clock is left running").toBe(0);
	});
});

describe("the guard passes every probe mark on", () => {
	it("the listener outside gets each mark, in order, before and after the first output", async () => {
		const sent: TransportMark[] = [{ kind: "sent" }, { kind: "headers", status: 200, requestId: "r" }, { kind: "first_byte" }, { kind: "keepalive" }, { kind: "keepalive" }];
		const adapter: Adapter = {
			async *stream(o) {
				const probe = (o as { [TRANSPORT_PROBE]?: (m: TransportMark) => void })[TRANSPORT_PROBE]!;
				for (const m of sent) probe(m);
				yield text;
				probe({ kind: "keepalive" });
				yield stop;
			},
		};
		const got: TransportMark[] = [];
		for await (const _ of guard(adapter).stream({ ...OPTS, [TRANSPORT_PROBE]: (m: TransportMark) => got.push(m) } as StreamOptions)) {
			// drain
		}
		expect(got).toEqual([...sent, { kind: "keepalive" }]);
	});

	it("the last silent attempt of an unattended turn is a stall in the trace, not an error", async () => {
		const root = mkdtempSync(join(tmpdir(), "kiso-keepalive-"));
		const tracer = new RequestTracer({ root, sessionId: "s1", runId: "run-1", provider: "openai-compat", model: "m", log: [{ seq: 1, type: "user_input", content: "hi" }] });
		tracer.init();
		const g = traceGuard(tracer, idleGuard(scripted().adapter, 50, { stalls: new StallBudget(1) }));
		expect((await attempt(g).result).err).toMatchObject({ code: "timeout", retryable: false });
		await new Promise<void>((r) => setImmediate(r));
		const rec = JSON.parse(readFileSync(join(root, "traces", "s1.jsonl"), "utf8").trim().split("\n").at(-1)!) as { timing: Record<string, unknown> };
		expect(rec.timing.endedBy).toBe("stall");
	});

	it("the trace through the guard tells the first and last keep-alive, the count, and the deadline", async () => {
		const root = mkdtempSync(join(tmpdir(), "kiso-keepalive-"));
		const tracer = new RequestTracer({ root, sessionId: "s1", runId: "run-1", provider: "openai-compat", model: "m", log: [{ seq: 1, type: "user_input", content: "hi" }] });
		tracer.init();
		const g = traceGuard(tracer, idleGuard(scripted({ keepAlives: [20, 60, 100, 140] }).adapter, 200, { deadlineMs: 250, stalls: new StallBudget(3) }));
		expect((await attempt(g).result).err).toEqual(deadlineError(250, false));
		await new Promise<void>((r) => setImmediate(r));
		const rec = JSON.parse(readFileSync(join(root, "traces", "s1.jsonl"), "utf8").trim().split("\n").at(-1)!) as { timing: Record<string, number> };
		expect(validateTraceRecord(rec)).toBe(true);
		expect(rec.timing).toMatchObject({ status: 200, keepAliveCount: 4, endedBy: "deadline" });
		expect(rec.timing.firstKeepAliveMs!).toBeLessThan(rec.timing.lastKeepAliveMs!);
		expect(rec.timing.lastKeepAliveMs!).toBeGreaterThanOrEqual(130);
	});
});

describe("a whole session over a real connection", () => {
	let server: Server | undefined;
	afterEach(async () => {
		server?.closeAllConnections();
		if (server !== undefined) await new Promise<void>((r) => server!.close(() => r()));
		server = undefined;
	});

	/** Comments every 50 ms; a word after `answerAt` ms, or never. */
	async function world(answerAt: number | null, extra: { attended?: boolean; firstOutputDeadlineMs?: number }) {
		let hits = 0;
		server = createServer((req, res) => {
			req.resume();
			hits += 1;
			res.writeHead(200, { "content-type": "text/event-stream" });
			const beat = setInterval(() => res.write(": keep-alive\n\n"), 50);
			res.on("close", () => clearInterval(beat));
			if (answerAt === null) return;
			setTimeout(() => {
				const chunk = (delta: unknown, finish: string | null): string => `data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", model: "m", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
				res.end(`${chunk({ content: "here" }, null)}${chunk({}, "stop")}data: [DONE]\n\n`);
			}, answerAt);
		});
		await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
		const dir = mkdtempSync(join(tmpdir(), "kiso-keepalive-run-"));
		const store = new SessionStore(dir);
		const waits: RequestWait[] = [];
		const adapter = createOpenAICompatProvider({ apiKey: "rig", baseUrl: `http://127.0.0.1:${(server.address() as { port: number }).port}/v1` });
		const agent = createAgent({ model: "m", store, tools: [], adapter, systemPrompt: "s", firstEventIdleMs: 400, holdOnStall: true, onWait: (w) => waits.push(w), ...extra });
		const session = await agent.session({ id: "s" });
		const run = session.run("hello");
		for await (const _ of run) if (waits.at(-1)?.phase === "held") run.abort();
		await new Promise<void>((r) => setImmediate(r));
		const traces = readFileSync(join(dir, "traces", "s.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as { kind: string; timing: Record<string, unknown> }).filter((r) => r.kind === "request");
		const terminal = store.load("s").map((r) => r.event).find((e) => e.type === "terminal") as { outcome: { kind: string; error?: { message: string } } };
		return { hits, waits, traces, terminal };
	}

	it("an answer long after the silence bound arrives on the one request, and the trace counts its keep-alives", async () => {
		const w = await world(1500, {});
		expect(w.terminal.outcome.kind).toBe("completed");
		expect(w.hits).toBe(1);
		expect(w.traces).toHaveLength(1);
		expect(w.traces[0]!.timing.endedBy).toBe("done");
		expect(w.traces[0]!.timing.keepAliveCount as number).toBeGreaterThan(5);
		expect(w.traces[0]!.timing.lastKeepAliveMs as number).toBeGreaterThan(1000);
	}, 20_000);

	it("unattended, kept alive to the deadline: one request, and the turn ends saying so", async () => {
		const w = await world(null, { attended: false, firstOutputDeadlineMs: 1000 });
		expect(w.hits).toBe(1);
		expect(w.terminal.outcome.error?.message).toContain("the model gave no output for 1s, though the connection stayed alive");
		expect(w.traces.map((t) => t.timing.endedBy)).toEqual(["deadline"]);
	}, 20_000);
});
