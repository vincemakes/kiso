/**
 * #26 (design rev 1.6): a cold resume whose durable log ends in a no-call stop finishes that turn exactly as the fresh path
 * did, with no request the uncrashed run would not make: the same terminal, the same admit order (takeOrSeal, then seal)
 * and onStop. context_window follows the fresh overflow policy: compact once and retry once; the retry is spent only when a
 * context_window stop was followed by relief (a summarized or microcompacted boundary), and a resume after that relief is the
 * fresh retry iteration itself: no admission, no request-mode compaction, the same request bytes. Only the loop's behaviour
 * is tested: the mechanics are private to loop.ts.
 */
import { describe, expect, it } from "vitest";
import { createFauxProvider, type FauxScript } from "@vincemakes/kiso-evals";
import { ToolRegistry } from "../src/tools/registry.js";
import { defineTool } from "../src/tools/tool.js";
import { EventLog, loop, type AdmissionInput, type Event, type EventInput, type StopReason } from "../src/index.js";
import { seeded } from "./helpers/seed.js";

const stopTurn = (reason: StopReason) => ({ events: [{ type: "text_delta" as const, text: "t" }, { type: "stop" as const, reason }] });
const say = (text: string) => ({ events: [{ type: "text_delta" as const, text }, { type: "stop" as const, reason: "end_turn" as const }] });

interface Seen {
	readonly requests: number;
	readonly terminal: unknown;
	readonly whys: string[];
	readonly lifecycle: string[];
	readonly admits: string[]; // every admission the loop asked for, in order, "take" included
	readonly sent: string[]; // each request's messages, as JSON
	readonly admitsAt: number[]; // how many admissions had been asked for when each request went out
	readonly preLlm: number[]; // the `turns` onPreLlm was told before each request
	readonly events: readonly Event[]; // the durable log after the run
}

/** Run `loop` over a log: `prefix` is what is already durable; `script` is what the model answers; `inputs` waits in the ingress. */
async function run(prefix: readonly EventInput[], script: FauxScript, opts: { compact?: boolean; inputs?: readonly AdmissionInput[]; batch?: readonly EventInput[]; maxTurns?: number } = {}): Promise<Seen> {
	const log = new EventLog();
	for (const e of prefix) log.append(e);
	const registry = new ToolRegistry();
	registry.register(defineTool({ name: "read_file", description: "read", parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] }, execute: async () => ({ content: "contents", isError: false }) }));
	const inner = createFauxProvider(script);
	let requests = 0;
	const whys: string[] = [];
	const lifecycle: string[] = [];
	const admits: string[] = [];
	const sent: string[] = [];
	const admitsAt: number[] = [];
	const preLlm: number[] = [];
	let waiting = [...(opts.inputs ?? [])];
	const out: Event[] = [];
	for await (const ev of loop({
		adapter: { ...inner, stream: (o) => ((requests += 1), sent.push(JSON.stringify(o.messages)), admitsAt.push(admits.length), inner.stream(o)) },
		model: "faux",
		registry,
		log,
		...(opts.maxTurns !== undefined ? { maxTurns: opts.maxTurns } : {}),
		...(opts.compact === true
			? { compact: async (_e: readonly Event[], _m: unknown, why: "request" | "overflow") => (whys.push(why), why === "overflow" ? [...(opts.batch ?? [{ type: "microcompacted", beforeSeq: 0 } as EventInput])] : []) }
			: {}),
		admit: async (mode) => {
			admits.push(mode);
			if (mode === "takeOrSeal" || mode === "seal") lifecycle.push(mode);
			if (mode === "take") return [];
			const taken = waiting;
			if (mode === "takeOrSeal") waiting = [];
			return mode === "seal" ? [] : taken;
		},
		hooks: { onStop: async (kind: string) => void lifecycle.push(`onStop:${kind}`), onPreLlm: async (p: { turns: number }) => void preLlm.push(p.turns) },
	})) out.push(ev);
	return { requests, terminal: out.find((e) => e.type === "terminal"), whys, lifecycle, admits, sent, admitsAt, preLlm, events: log.all };
}

const USER: EventInput = { type: "user_input", content: "go" };
const text: EventInput = { type: "text_delta", text: "t" }; // the same text stopTurn() streams, so a resumed request can be compared byte for byte
const stop = (reason: StopReason): EventInput => ({ type: "stop", reason });
const relief: EventInput = { type: "microcompacted", beforeSeq: 0 };
const summary: EventInput = { type: "summarized", coversToSeq: 0, summary: "s" };
const records: EventInput = { type: "context_records", batchKey: "b", coversFromSeq: -1, coversToSeq: 1, records: [] };
const outcome = (s: Seen) => (s.terminal as { outcome: unknown } | undefined)?.outcome;

describe("#26 parity: every no-call stop reason, compaction off", () => {
	for (const reason of ["end_turn", "stop_sequence", "max_tokens", "refusal", "pause_turn", "content_filter", "error", "abort", "tool_use"] as const) {
		it(`${reason}: the resumed run makes no request, and its terminal, seal and onStop equal the uncrashed run's`, async () => {
			const uncrashed = await run([USER], [stopTurn(reason)]);
			const resumed = await run([USER, text, stop(reason)], [say("MUST NOT BE ASKED")]);
			expect(resumed.requests, "an extra model request").toBe(0);
			expect(outcome(resumed)).toEqual(outcome(uncrashed));
			expect(resumed.lifecycle).toEqual(uncrashed.lifecycle.slice(-resumed.lifecycle.length));
			expect(resumed.lifecycle.filter((x) => x.startsWith("onStop"))).toHaveLength(1);
		});
	}

	it("completed: the order is takeOrSeal, then onStop; input waiting is taken and the run continues (a legitimate request)", async () => {
		const sealed = await run([USER, text, stop("end_turn")], [say("x")]);
		expect(sealed.lifecycle).toEqual(["takeOrSeal", "seal", "onStop:completed"]);
		const taken = await run([USER, text, stop("end_turn")], [say("answered the steer")], { inputs: [{ kind: "human", content: "steer" }] });
		expect(taken.requests).toBe(1);
		expect(taken.lifecycle.slice(0, 1)).toEqual(["takeOrSeal"]);
		expect(outcome(taken)).toEqual({ kind: "completed" });
	});

	it("any other terminal: seal, then onStop, with no takeOrSeal", async () => {
		const r = await run([USER, text, stop("max_tokens")], [say("x")], { inputs: [{ kind: "human", content: "steer" }] });
		expect(r.lifecycle).toEqual(["seal", "onStop:max_tokens"]);
		expect(r.requests).toBe(0);
	});
});

const call: EventInput = { type: "tool_call_end", callId: "c1", name: "read_file", input: { path: "a" } };
const result: EventInput = { type: "tool_result", callId: "c1", content: "contents", isError: false };

describe("#26 the head scan is gated on the open turn having NO complete call", () => {
	it("a stop(tool_use) WITH a complete call as the tail is not terminalized: the loop does what it did before (no scan)", async () => {
		const r = await run([USER, call, stop("tool_use")], [say("the loop went on")]);
		expect(outcome(r)).not.toMatchObject({ kind: "error", error: { code: "invalid_request" } });
		expect(r.requests, "the scan did not fire, so the loop asked as before").toBe(1);
		expect(outcome(r)).toEqual({ kind: "completed" });
	});

	it("the same stop(tool_use) WITHOUT a call is the invalid terminal, with no request (a call-less turn)", async () => {
		const r = await run([USER, text, stop("tool_use")], [say("x")]);
		expect(r.requests).toBe(0);
		expect(outcome(r)).toMatchObject({ kind: "error", error: { code: "invalid_request" } });
	});

	it("an EARLIER turn's call does not gate the scan: the final answer after a tool turn finishes with no request", async () => {
		const r = await run([USER, call, stop("tool_use"), result, text, stop("end_turn")], [say("MUST NOT BE ASKED")]);
		expect(r.requests).toBe(0);
		expect(outcome(r)).toEqual({ kind: "completed" });
	});

	it("a VOIDED draft's call (before a model_output_abandoned) does not gate it either", async () => {
		const r = await run([USER, call, { type: "model_output_abandoned", voidFromSeq: 1, reason: "the provider stream failed before this turn committed" }, text, stop("end_turn")], [say("MUST NOT BE ASKED")]);
		expect(r.requests).toBe(0);
		expect(outcome(r)).toEqual({ kind: "completed" });
	});
});

describe("#26 parity: context_window follows the fresh overflow policy", () => {
	it("no compaction available: the terminal, with no request", async () => {
		const r = await run([USER, text, stop("context_window")], [say("x")]);
		expect(r.requests).toBe(0);
		expect(outcome(r)).toMatchObject({ kind: "error", error: { code: "context_overflow" } });
	});

	it("state A (stop, no relief): compact once with why=overflow, then the one retry, as the fresh path", async () => {
		const uncrashed = await run([USER], [stopTurn("context_window"), say("recovered")], { compact: true });
		const resumed = await run([USER, text, stop("context_window")], [say("recovered")], { compact: true });
		expect(uncrashed.whys).toEqual(["request", "overflow"]);
		expect(resumed.whys).toEqual(["overflow"]);
		expect(resumed.requests).toBe(1);
		expect(outcome(resumed)).toEqual(outcome(uncrashed));
	});

	it("state B (stop, relief, crash): the resumed retry IS the fresh retry iteration: no admission, no request-mode compaction, the same request bytes", async () => {
		const fresh = await run([USER], [stopTurn("context_window"), say("recovered")], { compact: true });
		const resumed = await run([USER, text, stop("context_window"), relief], [say("recovered")], { compact: true });
		expect(fresh.whys).toEqual(["request", "overflow"]);
		expect(fresh.sent).toHaveLength(2);
		expect(resumed.requests, "the retry request itself").toBe(1);
		// the admissions between the refused request and the retry, on the fresh path, and before the resumed retry: the same (none)
		expect(fresh.admits.slice(fresh.admitsAt[0], fresh.admitsAt[1])).toEqual([]);
		expect(resumed.admits.slice(0, resumed.admitsAt[0]), "no Site A and no Site C admission before the retry").toEqual([]);
		expect(resumed.whys, "no why=request compaction, and the relief is not asked for twice").toEqual([]);
		expect(resumed.sent[0], "byte-identical to the fresh retry request").toBe(fresh.sent[1]);
		expect(outcome(resumed)).toEqual(outcome(fresh));
	});

	it("state B: the retry is spent, so a second overflow ends the run with no second free retry", async () => {
		const resumed = await run([USER, text, stop("context_window"), relief], [stopTurn("context_window"), say("a second free retry would answer this")], { compact: true });
		expect(resumed.requests).toBe(1);
		expect(resumed.whys).toEqual([]);
		expect(outcome(resumed)).toMatchObject({ kind: "error", error: { code: "context_overflow" } });
	});

	it("state B, bookkeeping after the relief (context_records) is not the retry's output: still pending", async () => {
		const resumed = await run([USER, text, stop("context_window"), relief, records], [say("recovered")], { compact: true });
		expect(resumed.admits.slice(0, resumed.admitsAt[0])).toEqual([]);
		expect(resumed.whys).toEqual([]);
		expect(outcome(resumed)).toEqual({ kind: "completed" });
	});

	it("a crash after only the records of a compaction batch (stop, context_records, crash): the relief is still owed, so compact(overflow) runs again, with no admission before the retry", async () => {
		// the batch is emitted one event at a time, so the log can end between its events (records on: [context_records, summarized])
		const resumed = await run([USER, text, stop("context_window"), records], [say("recovered")], { compact: true });
		expect(resumed.whys, "the overflow compaction, not a request-mode one").toEqual(["overflow"]);
		expect(resumed.admits.slice(0, resumed.admitsAt[0]), "no Site A and no Site C admission").toEqual([]);
		expect(resumed.requests).toBe(1);
		expect(outcome(resumed)).toEqual({ kind: "completed" });
	});

	it("a crash between two relief events of ONE batch, and after the whole batch: both are retry_pending (no compaction, no admission, the retry alone)", async () => {
		for (const prefix of [[USER, text, stop("context_window"), records, relief], [USER, text, stop("context_window"), records, relief, summary]]) {
			const resumed = await run(prefix, [say("recovered")], { compact: true });
			expect(resumed.whys, `prefix of ${prefix.length} events`).toEqual([]);
			expect(resumed.admits.slice(0, resumed.admitsAt[0])).toEqual([]);
			expect(resumed.requests).toBe(1);
			expect(outcome(resumed)).toEqual({ kind: "completed" });
		}
	});

	it("state C (stop, relief, retry, stop again): the terminal context_overflow, with no request", async () => {
		const resumed = await run([USER, text, stop("context_window"), relief, text, stop("context_window")], [say("x")], { compact: true });
		expect(resumed.requests).toBe(0);
		expect(resumed.whys).toEqual([]);
		expect(outcome(resumed)).toMatchObject({ kind: "error", error: { code: "context_overflow" } });
	});

	it("proactive compaction before the first context_window does not spend the retry", async () => {
		const resumed = await run([USER, relief, text, stop("context_window")], [say("recovered")], { compact: true });
		expect(resumed.whys).toEqual(["overflow"]);
		expect(outcome(resumed)).toEqual({ kind: "completed" });
	});
});

describe("#26 turns are durable: the committed turns of the open run survive the crash", () => {
	const toolTurn = { events: [{ type: "tool_call_end" as const, callId: "c1", name: "read_file", input: { path: "a" } }, { type: "stop" as const, reason: "tool_use" as const }] };

	it("(a) maxTurns=1: the first request ends in stop(context_window), then a crash: fresh == resume == max_turns, with no overflow retry", async () => {
		const fresh = await run([USER], [stopTurn("context_window"), say("x")], { compact: true, maxTurns: 1 });
		const resumed = await run([USER, text, stop("context_window")], [say("x")], { compact: true, maxTurns: 1 });
		expect(outcome(fresh)).toEqual({ kind: "max_turns", turns: 1 });
		expect(fresh.whys, "the fresh path asked for no overflow compaction").toEqual(["request"]);
		expect(outcome(resumed)).toEqual(outcome(fresh));
		expect(resumed.requests, "no second request after the crash").toBe(0);
		expect(resumed.whys).toEqual([]);
	});

	it("(b) a tool turn, then a context_window turn, then a crash: onPreLlm.turns and the remaining budget match the fresh path", async () => {
		const prefix = [USER, call, stop("tool_use"), result, text, stop("context_window")];
		const fresh = await run([USER], [toolTurn, stopTurn("context_window"), say("recovered")], { compact: true, maxTurns: 4 });
		const resumed = await run(prefix, [say("recovered")], { compact: true, maxTurns: 4 });
		expect(fresh.preLlm).toEqual([1, 2, 3]);
		expect(resumed.preLlm, "the retry iteration's count, as fresh").toEqual([3]);
		expect(outcome(resumed)).toEqual(outcome(fresh));
		for (const maxTurns of [3, 2]) {
			const f = await run([USER], [toolTurn, stopTurn("context_window"), say("recovered")], { compact: true, maxTurns });
			const r = await run(prefix, [say("recovered")], { compact: true, maxTurns });
			expect(outcome(r), `maxTurns ${maxTurns}`).toEqual(outcome(f));
			expect(r.preLlm, `maxTurns ${maxTurns}`).toEqual(f.preLlm.slice(f.preLlm.length - r.preLlm.length));
		}
		expect(outcome(await run(prefix, [say("x")], { compact: true, maxTurns: 2 }))).toEqual({ kind: "max_turns", turns: 2 });
	});

	it("a tool turn, then a crash with a tool_result as the tail: the committed turn counts against maxTurns, as fresh", async () => {
		const fresh = await run([USER], [toolTurn, say("x")], { maxTurns: 1 });
		const resumed = await run([USER, call, stop("tool_use"), result], [say("x")], { maxTurns: 1 });
		expect(outcome(fresh)).toEqual({ kind: "max_turns", turns: 1 });
		expect(outcome(resumed)).toEqual(outcome(fresh));
		expect(resumed.requests).toBe(0);
	});

	it("a completed turn at the budget does not take waiting input and continue: the head scan keeps the fresh path's maxTurns guard", async () => {
		const r = await run([USER, text, stop("end_turn")], [say("MUST NOT BE ASKED")], { maxTurns: 1, inputs: [{ kind: "human", content: "steer" }] });
		expect(r.requests).toBe(0);
		expect(r.lifecycle).toEqual(["seal", "onStop:completed"]);
	});

	it("seed history (config.messages) holds no stop, so it is not counted: maxTurns=1 still allows the first request", async () => {
		const out: Event[] = [];
		const seed = new EventLog();
		for (const ev of [
			{ type: "user_input", content: "hi" },
			{ type: "assistant_start" },
			{ type: "text_start" },
			{ type: "text_delta", text: "hello" },
			{ type: "text_end" },
			{ type: "assistant_end" },
			{ type: "user_input", content: "again" },
		] satisfies EventInput[]) seed.append(ev);
		for await (const ev of loop({
			adapter: createFauxProvider([say("answered")]),
			model: "faux",
			registry: new ToolRegistry(),
			log: seed,
			maxTurns: 1,
		})) out.push(ev);
		expect(out.find((e) => e.type === "terminal")).toMatchObject({ outcome: { kind: "completed" } });
	});

	it("a NEW run after a terminal starts its budget at 0: an earlier run's stops are not counted", async () => {
		const term: EventInput = { type: "terminal", outcome: { kind: "completed" } };
		const r = await run([USER, text, stop("end_turn"), term, USER], [say("ok")], { maxTurns: 1 });
		expect(r.requests).toBe(1);
		expect(outcome(r)).toEqual({ kind: "completed" });
	});
});

describe("#26 onStop across the stop to terminal window is AT-LEAST-ONCE", () => {
	it("an observer that ran before the crash runs again on resume: it must not own correctness or a non-idempotent effect", async () => {
		const first = await run([USER], [stopTurn("end_turn")]); // the uncrashed run called onStop once
		const resumed = await run([USER, text, stop("end_turn")], [say("x")]); // the crash happened after the stop, so it may have run before too
		expect(first.lifecycle.filter((x) => x.startsWith("onStop"))).toHaveLength(1);
		expect(resumed.lifecycle.filter((x) => x.startsWith("onStop"))).toHaveLength(1);
	});
});

// ── #38: a thrown context_overflow leaves a durable marker, so a crash after it re-enters the one relief and the one retry ──
const overflowFail = { events: [{ type: "fail" as const, code: "context_overflow", status: 400, retryable: false, message: "too long" }] };
const draftThenFail = { events: [{ type: "text_delta" as const, text: "t" }, { type: "fail" as const, code: "context_overflow", status: 400, retryable: false, message: "too long" }] };
const marker = (voidFromSeq: number): EventInput => ({ type: "model_output_abandoned", voidFromSeq, reason: "the provider stream failed before this turn committed", cause: "context_overflow" }) as EventInput;
const errorOf = (s: Seen) => (outcome(s) as { kind: string; error?: { code: string; retryable: boolean } }) ?? {};
const causeMarkers = (s: Seen) => s.events.filter((e) => e.type === "model_output_abandoned" && (e as { cause?: string }).cause === "context_overflow");

describe("#38 the marker: a thrown overflow refusal with a compactor is durable", () => {
	it("an empty draft and a streamed draft both leave a marker with cause context_overflow", async () => {
		const empty = await run([USER], [overflowFail, say("ok")], { compact: true });
		const drafted = await run([USER], [draftThenFail, say("ok")], { compact: true });
		expect(causeMarkers(empty)).toHaveLength(1);
		expect(causeMarkers(drafted)).toHaveLength(1);
		expect(outcome(empty)).toEqual({ kind: "completed" });
		expect(outcome(drafted)).toEqual({ kind: "completed" });
	});

	it("a retryable context_overflow (the contract allows it) mid-stream takes the ordinary retry: a plain marker, no overflow relief, no extra durable turn", async () => {
		const retryable = { events: [{ type: "text_delta" as const, text: "t" }, { type: "fail" as const, code: "context_overflow", retryable: true, message: "x" }] };
		const r = await run([USER], [retryable, say("ok")], { compact: true, maxTurns: 4 });
		const markers = r.events.filter((e) => e.type === "model_output_abandoned");
		expect(markers).toHaveLength(1);
		expect((markers[0] as { cause?: string }).cause).toBeUndefined();
		expect(r.whys).not.toContain("overflow");
		expect(r.requests).toBe(2);
		expect(outcome(r)).toEqual({ kind: "completed" });
		// a plain marker followed by a crash does not read as needs_relief: the resume asks for no overflow relief
		const plain: EventInput = { type: "model_output_abandoned", voidFromSeq: 0, reason: "x" };
		const resumed = await run([USER, text, plain], [say("ok")], { compact: true, maxTurns: 4 });
		expect(resumed.whys).not.toContain("overflow");
		expect(resumed.preLlm).toEqual([1]);
	});

	it("without a compactor the refusal is terminal and writes no marker", async () => {
		const r = await run([USER], [overflowFail, say("MUST NOT BE ASKED")]);
		expect(causeMarkers(r)).toHaveLength(0);
		expect(errorOf(r).error?.code).toBe("context_overflow");
		expect(r.requests).toBe(1);
	});
});

describe("#38 the crash matrix: a resume re-enters where the marker left the run", () => {
	it("marker only (empty draft, and a non-empty draft): the relief is owed, then ONE retry", async () => {
		for (const prefix of [[USER, marker(0)], [USER, text, marker(0)]]) {
			const r = await run(prefix, [say("recovered")], { compact: true });
			expect(r.whys).toEqual(["overflow"]);
			expect(r.requests).toBe(1);
			expect(outcome(r)).toEqual({ kind: "completed" });
		}
	});

	it("marker + relief: the retry is pending, so no second relief and one fresh request", async () => {
		const r = await run([USER, marker(0), relief], [say("recovered")], { compact: true });
		expect(r.whys).toEqual([]);
		expect(r.requests).toBe(1);
		expect(outcome(r)).toEqual({ kind: "completed" });
	});

	it("marker + relief + output: the retry was taken, so a new thrown refusal ends the run with no second relief", async () => {
		const r = await run([USER, marker(0), relief, text], [overflowFail, say("MUST NOT BE ASKED")], { compact: true });
		expect(r.whys, "the proactive request-mode compaction may run; the overflow relief never does").not.toContain("overflow");
		expect(r.requests).toBe(1);
		expect(errorOf(r).error?.code).toBe("context_overflow");
	});

	it("marker, relief, marker: exhausted: zero requests and the context_overflow terminal (the clause-order test)", async () => {
		const r = await run([USER, marker(0), relief, marker(2)], [say("MUST NOT BE ASKED")], { compact: true });
		expect(r.requests).toBe(0);
		expect(r.whys).toEqual([]);
		expect(errorOf(r).error).toMatchObject({ code: "context_overflow", retryable: false });
	});

	it("marker, relief, partial retry output, marker: exhausted too", async () => {
		const r = await run([USER, marker(0), relief, text, marker(3)], [say("MUST NOT BE ASKED")], { compact: true });
		expect(r.requests).toBe(0);
		expect(errorOf(r).error?.code).toBe("context_overflow");
	});

	it("a context_window stop, relief, then a THROWN retry refusal: exhausted", async () => {
		const r = await run([USER, text, stop("context_window"), relief, marker(3)], [say("MUST NOT BE ASKED")], { compact: true });
		expect(r.requests).toBe(0);
		expect(errorOf(r).error?.code).toBe("context_overflow");
	});

	it("the retry succeeded, then a later turn throws overflow: exhausted (the budget was spent)", async () => {
		const r = await run([USER, marker(0), relief, call, stop("tool_use"), result, marker(5)], [say("MUST NOT BE ASKED")], { compact: true });
		expect(r.requests).toBe(0);
		expect(errorOf(r).error?.code).toBe("context_overflow");
	});

	it("fresh vs post-crash terminals preserve kind, error.code and error.retryable (the message is the canonical one post-crash)", async () => {
		const fresh = await run([USER, text, stop("context_window")], [overflowFail], { compact: true });
		const resumed = await run([USER, text, stop("context_window"), relief, marker(3)], [say("x")], { compact: true });
		const pick = (s: Seen) => { const o = errorOf(s) as { kind: string; error: { code: string; retryable: boolean } }; return { kind: o.kind, code: o.error.code, retryable: o.error.retryable }; };
		expect(pick(resumed)).toEqual(pick(fresh));
	});
});

describe("#38 fix 2: a marker with no compactor on resume never repeats the known refusal", () => {
	it("marker only, no compactor: zero requests and the context_overflow terminal", async () => {
		const r = await run([USER, marker(0)], [say("MUST NOT BE ASKED")]);
		expect(r.requests).toBe(0);
		expect(errorOf(r).error).toMatchObject({ code: "context_overflow", retryable: false });
		expect(r.lifecycle).toEqual(["seal", "onStop:error"]);
	});

	it("a no-compactor context_window stop is unchanged from 0.57: with a complete call a request still goes out; without one, the terminal and no request", async () => {
		const withCall = await run([USER, call, stop("context_window")], [say("x")]);
		expect(withCall.requests).toBe(1);
		const plain = await run([USER, text, stop("context_window")], [say("MUST NOT BE ASKED")]);
		expect(plain.requests).toBe(0);
		expect(errorOf(plain).error?.code).toBe("context_overflow");
	});
});

describe("#38 fix 1: the cause marker is a durable turn", () => {
	it("marker, crash: maxTurns, onPreLlm.turns and the remaining budget equal the fresh path", async () => {
		const fresh = await run([USER], [overflowFail, say("ok")], { compact: true, maxTurns: 4 });
		const resumed = await run([USER, marker(0)], [say("ok")], { compact: true, maxTurns: 4 });
		expect(fresh.preLlm).toEqual([1, 2]);
		expect(resumed.preLlm).toEqual([2]);
		const f1 = await run([USER], [overflowFail, say("ok")], { compact: true, maxTurns: 1 });
		const r1 = await run([USER, marker(0)], [say("ok")], { compact: true, maxTurns: 1 });
		expect(outcome(f1)).toEqual({ kind: "max_turns", turns: 1 });
		expect(outcome(r1)).toEqual(outcome(f1));
		expect(r1.requests).toBe(0);
	});

	it("marker, relief, crash: the same parity", async () => {
		const resumed = await run([USER, marker(0), relief], [say("ok")], { compact: true, maxTurns: 4 });
		expect(resumed.preLlm).toEqual([2]);
		const f1 = await run([USER], [overflowFail, say("ok")], { compact: true, maxTurns: 1 });
		const r1 = await run([USER, marker(0), relief], [say("ok")], { compact: true, maxTurns: 1 });
		expect(outcome(r1)).toEqual(outcome(f1));
		expect(r1.requests).toBe(0);
		expect(outcome(await run([USER, marker(0), relief], [say("ok")], { compact: true, maxTurns: 2 }))).toEqual({ kind: "completed" });
	});
});

// Records integrity (core diff rev 2, Q2): trailing context_records / context_reprojected are metadata. They never change the
// cold start's reading of the last model stop: the tail event, the backward scan for complete calls, and the overflow state that
// excludes the final stop all read ONE effective tail boundary, before the metadata.
describe("#26 + records integrity: trailing record metadata never changes recovery", () => {
	const reproj: EventInput = { type: "context_reprojected", semanticsVersion: 1, projection: "", reason: "migration", stateDigest: "d" } as EventInput;
	const tails: readonly (readonly EventInput[])[] = [[records], [reproj], [records, reproj, records]];
	const same = (a: Seen, b: Seen, why: string) => {
		expect(a.requests, `${why}: requests`).toBe(b.requests);
		expect(outcome(a), `${why}: terminal`).toEqual(outcome(b));
		expect(a.whys, `${why}: compactions`).toEqual(b.whys);
		expect(a.lifecycle, `${why}: lifecycle`).toEqual(b.lifecycle);
		expect(a.admits, `${why}: admissions`).toEqual(b.admits);
		expect(a.sent, `${why}: request bytes`).toEqual(b.sent);
		expect(a.preLlm, `${why}: turns told to onPreLlm (a re-projection is never a turn)`).toEqual(b.preLlm);
	};

	it("after end_turn: no request, the same terminal and lifecycle, with one or several metadata events", async () => {
		const bare = await run([USER, text, stop("end_turn")], [say("MUST NOT BE ASKED")]);
		for (const t of tails) same(await run([USER, text, stop("end_turn"), ...t], [say("MUST NOT BE ASKED")]), bare, `end_turn + ${t.map((e) => e.type)}`);
		expect(bare.requests).toBe(0);
	});

	it("after context_window: the same overflow handling, compactor or not", async () => {
		for (const compact of [true, false]) {
			const bare = await run([USER, text, stop("context_window")], [say("recovered")], { compact });
			for (const t of tails) same(await run([USER, text, stop("context_window"), ...t], [say("recovered")], { compact }), bare, `context_window (compact ${compact}) + ${t.map((e) => e.type)}`);
		}
	});

	it("after a tool_use stop with a complete call: the loop goes on exactly as without the metadata", async () => {
		const bare = await run([USER, call, stop("tool_use")], [say("went on")]);
		for (const t of tails) same(await run([USER, call, stop("tool_use"), ...t], [say("went on")]), bare, `tool_use + ${t.map((e) => e.type)}`);
	});

	it("a crash right after a re-projection was committed at a request head: the resume asks once, as without it", async () => {
		const bare = await run([USER], [say("answered")]);
		same(await run([USER, reproj], [say("answered")]), bare, "user_input + context_reprojected");
	});
});
