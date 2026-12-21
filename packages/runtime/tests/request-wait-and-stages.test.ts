import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Adapter, AdapterEvent, StreamOptions } from "@vincemakes/kiso-core";
import { RequestTracer, TRANSPORT_PROBE, traceGuard, type TransportMark } from "../src/trace/guard.js";
import { validateTraceRecord } from "../src/trace/record.js";
import { WaitClock, failureReason, waitGuard, type RequestWait } from "../src/request-wait.js";
import { stalledError } from "../src/idle-guard.js";

/**
 * The wait a person sees (live) and the stages a trace records (durable),
 * both driven through the real guards: an adapter that reports transport
 * marks, waits, stalls once, then answers.
 */

const options: StreamOptions = { model: "m", messages: [{ role: "user", content: "hi" }], systemPrompt: "s" };
const usage = { seq: 0, type: "usage", inputTokens: 10, outputTokens: 2, cacheRead: 0, cacheWrite: null, known: true } as unknown as AdapterEvent;
const text = { seq: 0, type: "text_delta", text: "hello" } as AdapterEvent;
const stop = { seq: 0, type: "stop", reason: "end_turn" } as AdapterEvent;
const tick = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** First call: sent, headers, a keep-alive, then the stall. Second call: answers. */
function scripted(): Adapter {
	let call = 0;
	return {
		async *stream(o: StreamOptions): AsyncIterable<AdapterEvent> {
			call += 1;
			const probe = (o as unknown as Record<symbol, ((m: TransportMark) => void) | undefined>)[TRANSPORT_PROBE];
			probe?.({ kind: "sent" });
			await tick(5);
			probe?.({ kind: "headers", status: 200, requestId: `req-${call}` });
			probe?.({ kind: "first_byte" });
			probe?.({ kind: "keepalive" });
			if (call === 1) {
				await tick(5);
				throw stalledError(120_000, 120_000);
			}
			await tick(5);
			yield text;
			yield usage;
			yield stop;
		},
	};
}

async function drive(adapter: Adapter, wait: WaitClock): Promise<Record<string, unknown>[]> {
	const root = mkdtempSync(join(tmpdir(), "kiso-stages-"));
	const tracer = new RequestTracer({ root, sessionId: "s1", runId: "run-1", provider: "openai-compat", model: "m", log: [{ seq: 1, type: "user_input", content: "hi" }], wait });
	tracer.init();
	const guarded = waitGuard(wait, traceGuard(tracer, adapter));
	// the kernel's retry, by hand: one failed attempt, then the next
	for (let i = 0; i < 2; i++) {
		try {
			for await (const _ of guarded.stream(options)) {
				// drain
			}
		} catch {
			// retried below
		}
	}
	await new Promise<void>((r) => setImmediate(r));
	return readFileSync(join(root, "traces", "s1.jsonl"), "utf8")
		.split("\n")
		.filter(Boolean)
		.map((l) => JSON.parse(l) as Record<string, unknown>)
		.filter((r) => r.kind === "request");
}

describe("the wait clock: cumulative across the attempts of one response", () => {
	it("waits, keeps its start through a stall, says why, streams on the first output, and closes", async () => {
		const seen: RequestWait[] = [];
		const wait = new WaitClock((w) => seen.push(w), (request) => (request === undefined ? null : 287_000));
		await drive(scripted(), wait);
		// each attempt is told twice while it waits: sent, then its keep-alive
		const phases = seen.map((w) => `${w.phase}:${w.attempt}:${w.reason ?? "-"}`);
		expect(phases).toEqual(["waiting:1:-", "waiting:1:-", "waiting:1:no response", "waiting:2:no response", "waiting:2:no response", "streaming:2:no response", "idle:2:no response"]);
		expect(new Set(seen.map((w) => w.since)).size, "one start for the whole response").toBe(1);
		expect(seen[0]!.contextTokens).toBe(287_000);
		expect(wait.waitedMs(), "closed").toBeNull();
	});

	it("a keep-alive marks this attempt alive, told at most every 5 s; the next attempt starts without it", () => {
		const seen: RequestWait[] = [];
		const wait = new WaitClock((w) => seen.push(w), () => null);
		wait.keptAlive(1_000);
		expect(seen, "nothing is open").toEqual([]);
		wait.begin(100_000);
		for (const at of [115_000, 116_000, 119_999, 120_000]) wait.keptAlive(at);
		expect(seen.map((w) => w.aliveAt)).toEqual([undefined, 115_000, 120_000]);
		wait.failed(stalledError(120_000, 120_000));
		expect("aliveAt" in wait.state!, "that request is gone").toBe(false);
		wait.begin(240_000);
		wait.keptAlive(255_000);
		wait.answering();
		wait.keptAlive(270_000);
		expect(wait.state, "after the first output a keep-alive says nothing new").toMatchObject({ phase: "streaming", aliveAt: 255_000 });
	});

	it("through the tracer, the transport's keep-alive reaches the clock", async () => {
		const seen: RequestWait[] = [];
		await drive(scripted(), new WaitClock((w) => seen.push(w)));
		expect(seen.filter((w) => w.phase === "waiting" && w.aliveAt !== undefined).map((w) => w.attempt)).toEqual([1, 2]);
	});

	it("the caller's stop closes the wait instead of keeping it for a retry", async () => {
		const seen: RequestWait[] = [];
		const wait = new WaitClock((w) => seen.push(w));
		const ctl = new AbortController();
		const hangs: Adapter = {
			async *stream(): AsyncIterable<AdapterEvent> {
				ctl.abort();
				throw Object.assign(new Error("aborted"), { name: "AbortError" });
			},
		};
		await expect(async () => {
			for await (const _ of waitGuard(wait, hangs).stream({ ...options, signal: ctl.signal })) {
				// drain
			}
		}).rejects.toThrow();
		expect(seen.at(-1)?.phase).toBe("idle");
	});

	it("names what ended an attempt in a few words", () => {
		expect(failureReason(stalledError(120_000, 130_000))).toBe("no response");
		expect(failureReason({ code: "rate_limit", retryable: true, message: "429" })).toBe("rate limited");
		expect(failureReason({ code: "api_5xx", retryable: true, status: 503, message: "x" })).toBe("server error 503");
		expect(failureReason({ code: "network", retryable: true, message: "socket hang up" })).toBe("connection lost");
	});
});

describe("v8 trace stages: what the transport and the stream said, and when", () => {
	it("records sent, headers (status, request id), first byte, keep-alive and first model event, the end, and the wait note", async () => {
		const [stalled, answered] = await drive(scripted(), new WaitClock());
		expect(validateTraceRecord(stalled), "the stalled attempt validates").toBe(true);
		expect(validateTraceRecord(answered), "the answered attempt validates").toBe(true);
		const t1 = stalled!.timing as Record<string, number | string>;
		expect(t1.endedBy).toBe("stall");
		expect(t1.status).toBe(200);
		expect(typeof t1.sentMs).toBe("number");
		expect(t1.headersMs as number).toBeGreaterThanOrEqual(t1.sentMs as number);
		expect(typeof t1.firstKeepAliveMs).toBe("number");
		expect("firstModelEventMs" in t1, "the model never said anything").toBe(false);
		expect(stalled!.usageKnown, "a timed-out attempt's usage is unknown").toBe(false);
		expect(stalled!.providerRequestId).toBe("req-1");
		expect(stalled!.wait).toMatchObject({ attempt: 1 });
		expect("retryReason" in (stalled!.wait as object)).toBe(false);
		const t2 = answered!.timing as Record<string, number | string>;
		expect(t2.endedBy).toBe("done");
		expect(t2.firstModelEventMs as number).toBeGreaterThanOrEqual(t2.firstByteMs as number);
		expect(answered!.wait).toMatchObject({ attempt: 2, retryReason: "no response" });
		expect((answered!.wait as { waitedMs: number }).waitedMs, "cumulative across both attempts").toBeGreaterThanOrEqual((stalled!.wait as { waitedMs: number }).waitedMs + 5);
		expect(answered!.ttftMs, "ttftMs keeps its meaning: the first adapter event").toBeGreaterThan(0);
	});

	it("a cancelled attempt ends as cancel; an adapter with no probe records only what the stream showed", async () => {
		const root = mkdtempSync(join(tmpdir(), "kiso-stages-"));
		const tracer = new RequestTracer({ root, sessionId: "s1", runId: "run-1", provider: "openai-compat", model: "m", log: [{ seq: 1, type: "user_input", content: "hi" }] });
		tracer.init();
		const ctl = new AbortController();
		const plain = async function* (): AsyncIterable<AdapterEvent> {
			yield text;
			ctl.abort();
			throw Object.assign(new Error("aborted"), { name: "AbortError" });
		};
		await expect(async () => {
			for await (const _ of tracer.wrap({ ...options, signal: ctl.signal }, plain())) {
				// drain
			}
		}).rejects.toThrow();
		await new Promise<void>((r) => setImmediate(r));
		const rec = JSON.parse(readFileSync(join(root, "traces", "s1.jsonl"), "utf8").split("\n").filter(Boolean).at(-1)!) as Record<string, unknown>;
		expect(rec.timing).toEqual({ firstModelEventMs: expect.any(Number), endedBy: "cancel" });
		expect("wait" in rec, "no wait clock, no note").toBe(false);
		expect(validateTraceRecord(rec)).toBe(true);
	});
});
