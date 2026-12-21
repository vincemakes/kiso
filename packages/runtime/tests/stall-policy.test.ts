/**
 * The stall policy (owner 2026-12-20), at the guard: a pre-output stall (the
 * model said nothing) is resent once when attended, twice unattended. With
 * nobody to ask, the next one ends the turn with a non-retryable error; with
 * a host that asks the person, the run is HELD before its next attempt until
 * the person answers (retry, or a 5-minute first-event bound for that attempt
 * only) or stops. Output or a completed attempt gives the budget back; a
 * mid-stream stall is today's error exactly.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Adapter, AdapterEvent, StreamOptions } from "@vincemakes/kiso-core";
import { EXTENDED_FIRST_EVENT_MS, StallBudget, idleGuard, noResponseError, stalledError, type StallHold } from "../src/idle-guard.js";

const OPTS: StreamOptions = { model: "m", messages: [{ role: "user", content: "x" }] };
const delta = (text: string): AdapterEvent => ({ seq: 0, type: "text_delta", text });
const usage = (): AdapterEvent => ({ seq: 0, type: "usage", inputTokens: 1, outputTokens: 1, cacheRead: 0, cacheWrite: null, known: true }) as unknown as AdapterEvent;
const stop = (): AdapterEvent => ({ seq: 0, type: "stop", reason: "end_turn" });

/** Each call plays the next script: events at offsets (ms), then silence (`hang`) or the end. */
function scripted(calls: { events: { at: number; ev: AdapterEvent }[]; hang: boolean }[]): Adapter {
	let n = 0;
	return {
		stream() {
			const { events, hang } = calls[n++] ?? { events: [], hang: true };
			const queue = [...events];
			const t0 = Date.now();
			return {
				[Symbol.asyncIterator]() {
					return {
						async next(): Promise<IteratorResult<AdapterEvent>> {
							const head = queue.shift();
							if (head === undefined) return hang ? new Promise(() => undefined) : { done: true, value: undefined as never };
							await new Promise((r) => setTimeout(r, Math.max(0, head.at - (Date.now() - t0))));
							return { done: false, value: head.ev };
						},
						async return(): Promise<IteratorResult<AdapterEvent>> {
							return { done: true, value: undefined as never };
						},
					};
				},
			};
		},
	};
}

async function attempt(adapter: Adapter, advance: number): Promise<unknown> {
	const p = (async () => {
		try {
			for await (const _ of adapter.stream(OPTS)) {
				// drain
			}
			return null;
		} catch (err) {
			return err;
		}
	})();
	await vi.advanceTimersByTimeAsync(advance);
	return p;
}

const silent = { events: [], hang: true };

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("the stall policy", () => {
	it("attended: a pre-output stall is resent once; the second in a row ends the turn, not retryable, saying why", async () => {
		const guarded = idleGuard(scripted([silent, silent]), 1000, { firstEventMs: 120_000, stalls: new StallBudget(2) });
		const first = await attempt(guarded, 120_001);
		expect(first).toEqual(stalledError(120_000, 120_000));
		const second = await attempt(guarded, 120_001);
		expect(second).toEqual(noResponseError(120_000, 2));
		expect(second).toMatchObject({ code: "timeout", retryable: false, message: "the model sent nothing for 2m, twice in a row: retry, give it longer, or switch model" });
	});

	it("unattended: three attempts, the third stall ends it", async () => {
		const guarded = idleGuard(scripted([silent, silent, silent]), 1000, { firstEventMs: 2000, stalls: new StallBudget(3) });
		expect(await attempt(guarded, 2001)).toMatchObject({ retryable: true });
		expect(await attempt(guarded, 2001)).toMatchObject({ retryable: true });
		expect(await attempt(guarded, 2001)).toMatchObject({ code: "timeout", retryable: false });
	});

	it("model output gives the budget back: stall, output then a mid-stream stall, stall again: all retryable", async () => {
		const budget = new StallBudget(2);
		const guarded = idleGuard(scripted([silent, { events: [{ at: 10, ev: delta("a") }], hang: true }, silent]), 1000, { firstEventMs: 2000, stalls: budget });
		expect(await attempt(guarded, 2001)).toMatchObject({ retryable: true });
		const mid = await attempt(guarded, 1011);
		expect(mid, "a mid-stream stall is today's error, on the mid-stream bound").toEqual(stalledError(1000, 1010));
		expect(budget.stalls).toBe(0);
		expect(await attempt(guarded, 2001), "the count started over").toMatchObject({ retryable: true });
	});

	it("a completed attempt gives the budget back; a usage event alone is not output", async () => {
		const budget = new StallBudget(2);
		const guarded = idleGuard(scripted([silent, { events: [{ at: 5, ev: usage() }, { at: 6, ev: stop() }], hang: false }, silent, { events: [{ at: 10, ev: usage() }], hang: true }]), 1000, { firstEventMs: 2000, stalls: budget });
		await attempt(guarded, 2001);
		expect(await attempt(guarded, 10)).toBeNull();
		expect(budget.stalls).toBe(0);
		expect(await attempt(guarded, 2001)).toMatchObject({ retryable: true });
		// usage arrived but the model said nothing: still a pre-output stall, and the second in a row
		expect(await attempt(guarded, 2011)).toMatchObject({ retryable: false });
	});

	it("a 429, a 5xx or a dropped connection passes through as the same object and spends nothing of the budget", async () => {
		const budget = new StallBudget(2);
		const errors = [
			{ code: "rate_limit", retryable: true, status: 429, message: "slow down", retryAfterMs: 2000 },
			{ code: "api_5xx", retryable: true, status: 503, message: "busy" },
			{ code: "network", retryable: true, message: "socket hang up" },
		];
		for (const e of errors) {
			const throwing: Adapter = {
				async *stream(): AsyncIterable<AdapterEvent> {
					throw e;
				},
			};
			expect(await attempt(idleGuard(throwing, 1000, { firstEventMs: 2000, stalls: budget }), 1)).toBe(e);
		}
		expect(budget.stalls).toBe(0);
	});

	it("without a budget (side queries) the guard is exactly as before: every stall retryable, one bound", async () => {
		const guarded = idleGuard(scripted([silent, silent, silent]), 1000);
		for (let i = 0; i < 3; i++) expect(await attempt(guarded, 1001)).toEqual(stalledError(1000, 1000));
	});

	it("held: the spent budget still throws the retryable stall, and the next attempt waits at the door until the person answers", async () => {
		const holds: StallHold[] = [];
		let releases = 0;
		const budget = new StallBudget(2, { held: (h) => holds.push(h), released: () => (releases += 1) });
		let calls = 0;
		const inner = scripted([silent, silent, { events: [{ at: 10, ev: delta("hi") }, { at: 11, ev: stop() }], hang: false }]);
		const counted: Adapter = { stream: (o) => (calls++, inner.stream(o)) };
		const guarded = idleGuard(counted, 1000, { firstEventMs: 120_000, stalls: budget });
		expect(await attempt(guarded, 120_001)).toEqual(stalledError(120_000, 120_000));
		expect(await attempt(guarded, 120_001), "still the retryable stall: the kernel schedules its retry").toEqual(stalledError(120_000, 120_000));
		expect(budget.held).toBe(true);
		expect(holds).toEqual([{ end: "silence", stalls: 2, boundMs: 120_000 }]);
		// the kernel's retry arrives: nothing goes out while held, however long
		const third = attempt(guarded, 600_000);
		expect(await Promise.race([third, Promise.resolve("held")])).toBe("held");
		expect(calls, "no request while held").toBe(2);
		expect(budget.release("retry")).toBe(true);
		expect(budget.release("retry"), "nothing held any more").toBe(false);
		await vi.advanceTimersByTimeAsync(20);
		expect(await third).toBeNull();
		expect(calls).toBe(3);
		expect(releases).toBe(1);
		expect(budget.stalls).toBe(0);
	});

	it("after the person's retry, the next pre-output stall holds again at once (no silent resend)", async () => {
		const holds: StallHold[] = [];
		const budget = new StallBudget(2, { held: (h) => holds.push(h), released: () => undefined });
		const guarded = idleGuard(scripted([silent, silent, silent, silent]), 1000, { firstEventMs: 2000, stalls: budget });
		await attempt(guarded, 2001);
		await attempt(guarded, 2001);
		budget.release("retry");
		expect(await attempt(guarded, 2001)).toMatchObject({ retryable: true });
		expect(budget.held).toBe(true);
		expect(holds.map((h) => h.stalls)).toEqual([2, 2]);
	});

	it("extend: the released attempt waits 5 minutes for its first event, the one after is back to the profile's bound", async () => {
		const budget = new StallBudget(2, { held: () => undefined, released: () => undefined });
		const guarded = idleGuard(scripted([silent, silent, silent, silent]), 1000, { firstEventMs: 120_000, stalls: budget });
		await attempt(guarded, 120_001);
		await attempt(guarded, 120_001);
		budget.release("extend");
		const p = attempt(guarded, 120_001);
		expect(await Promise.race([p, Promise.resolve("still waiting")]), "120 s is not the bound of the extended attempt").toBe("still waiting");
		await vi.advanceTimersByTimeAsync(EXTENDED_FIRST_EVENT_MS - 120_001 + 1);
		expect(await p).toEqual(stalledError(EXTENDED_FIRST_EVENT_MS, EXTENDED_FIRST_EVENT_MS));
		budget.release("retry");
		expect(await attempt(guarded, 120_001), "the next attempt is back to 120 s").toEqual(stalledError(120_000, 120_000));
	});

	it("a stop while held ends the wait as the caller's abort; nothing goes out", async () => {
		const budget = new StallBudget(2, { held: () => undefined, released: () => undefined });
		let calls = 0;
		const inner = scripted([silent, silent, silent]);
		const guarded = idleGuard({ stream: (o) => (calls++, inner.stream(o)) }, 1000, { firstEventMs: 2000, stalls: budget });
		await attempt(guarded, 2001);
		await attempt(guarded, 2001);
		const stop = new AbortController();
		const p = (async () => {
			try {
				for await (const _ of guarded.stream({ ...OPTS, signal: stop.signal })) {
					// drain
				}
				return null;
			} catch (err) {
				return err;
			}
		})();
		await vi.advanceTimersByTimeAsync(10);
		stop.abort();
		expect(await p).toMatchObject({ name: "AbortError" });
		expect(calls).toBe(2);
	});

});
