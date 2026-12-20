/**
 * LT-1 — the stream watchdog (kiso-doc/kiso-lt1-mini-spec-2026-09-09.md).
 *
 * The third guard beside `truncationGuard` and `traceGuard`: it wraps the
 * adapter's `stream()` so that a request whose events STOP ARRIVING is
 * ended rather than waited on forever. Before this, a model stream that
 * went silent — a hung socket, an upstream that stopped writing without
 * closing — held the run open until a human pressed esc; the 0.31.0
 * review filed it as the one long-task hazard nothing handled.
 *
 * The rule is per EVENT, not per request: a long think that keeps
 * streaming is never tripped, a socket that stops is tripped `idleMs`
 * after its last byte. On a trip the guard aborts the UNDERLYING request
 * through a controller it owns (combined with the caller's signal, so
 * esc still wins) and throws a retryable `network` StructuredError. From
 * there the kernel's existing mid-stream retry does the rest: the
 * attempt is voided (`model_output_abandoned` with this reason), the
 * request is retried with backoff, and when the budget is spent the run
 * ends in the error terminal the CLI prints (OR-5). Nothing new is
 * written to the log; the kernel is untouched.
 *
 * `idleMs` ≤ 0 (or absent) returns the adapter itself: the guard is
 * declared off, not silently ignored.
 */

import type { Adapter, AdapterEvent, StreamOptions, StructuredError } from "@vincemakes/kiso-core";

/** The default: 120 s between events. The ChatGPT backend at a high effort
 *  can think without writing (no reasoning summaries are requested), and
 *  no measured bound exists for an `ultra` turn — 120 s is the order of
 *  magnitude the reference implementation allows a whole request, applied
 *  here per event: stricter where it matters, looser where it should be.
 *  A knob (`streamIdleMs` on the profile) because the first dogfood may
 *  move it. */
export const DEFAULT_STREAM_IDLE_MS = 120_000;

/** The bound before an attempt's first model output (the profile's `firstEventIdleMs`), apart from the mid-stream one: a model
 *  that thinks long without writing can be given longer here without loosening the watch on a stream that stopped. */
export const DEFAULT_FIRST_EVENT_MS = 120_000;

/** What "extend timeout and retry" gives the next attempt's first event, once. */
export const EXTENDED_FIRST_EVENT_MS = 300_000;

/**
 * The stall policy (owner 2026-12-20): a request the model has said NOTHING
 * on (no thinking, text or tool call) that trips the guard is a pre-output
 * stall; one that trips after output began is a mid-stream stall and keeps
 * today's path exactly. The run owns one StallBudget: the first pre-output
 * stalls of a turn stay retryable. When the budget is spent:
 *
 * - with a person to ask (a host that answers `release`), the stall is still
 *   thrown retryable and the run is HELD: the kernel schedules its retry as
 *   always, and the next attempt waits at the guard's door until the person
 *   chooses (retry, retry with a longer first-event bound) or stops the run.
 *   Nothing is logged and nothing enters the context; the kernel's own retry
 *   budget still caps the total.
 * - with nobody to ask, the stall is thrown NOT retryable, so the kernel ends
 *   the turn on it instead of resending into the same silence.
 *
 * Any model output, or an attempt that completes, gives the budget back.
 */
export type StallChoice = "retry" | "extend";

/** What a held run tells its host (live only). */
export interface StallHold {
	/** pre-output stalls in a row so far */
	readonly stalls: number;
	/** the first-event bound the last of them waited (ms) */
	readonly boundMs: number;
}

export interface StallHoldHooks {
	readonly held: (hold: StallHold) => void;
	readonly released: () => void;
}

export type StallVerdict = "retry" | "hold" | "end";

export class StallBudget {
	#stalls = 0;
	readonly #attempts: number;
	readonly #hooks: StallHoldHooks | undefined;
	#extendOnce: number | null = null;
	#gate: { readonly promise: Promise<void>; readonly open: () => void } | null = null;

	/** `attempts`: how many pre-output stalls in a row a turn takes before the budget is spent (2 attended, 3 unattended).
	 *  `hooks`: present when a person can answer a hold; absent, a spent budget ends the turn. */
	constructor(attempts: number, hooks?: StallHoldHooks) {
		this.#attempts = Math.max(1, Math.floor(attempts));
		this.#hooks = hooks;
	}

	/** A pre-output stall that waited `boundMs`: retry as usual, hold the next attempt for the person, or end the turn. */
	tripped(boundMs: number): StallVerdict {
		this.#stalls += 1;
		if (this.#stalls < this.#attempts) return "retry";
		if (this.#hooks === undefined) return "end";
		if (this.#gate === null) {
			let open: () => void = () => undefined;
			const promise = new Promise<void>((resolve) => {
				open = resolve;
			});
			this.#gate = { promise, open };
		}
		this.#hooks.held({ stalls: this.#stalls, boundMs });
		return "hold";
	}

	/** How many pre-output stalls in a row so far. */
	get stalls(): number {
		return this.#stalls;
	}

	/** True while the next attempt waits for the person. */
	get held(): boolean {
		return this.#gate !== null;
	}

	/** The model said something, or an attempt completed. */
	reset(): void {
		this.#stalls = 0;
	}

	/** The person's answer to a hold. "extend" gives the next attempt EXTENDED_FIRST_EVENT_MS for its first event, once. A
	 *  pre-output stall on the released attempt holds again at once: the person asked for that one attempt, not for more
	 *  unattended resends. False when nothing is held. */
	release(choice: StallChoice): boolean {
		const gate = this.#gate;
		if (gate === null) return false;
		if (choice === "extend") this.#extendOnce = EXTENDED_FIRST_EVENT_MS;
		this.#stalls = this.#attempts - 1;
		this.#gate = null;
		gate.open();
		this.#hooks?.released();
		return true;
	}

	/** The run is over: a hold nobody answered is dropped (the person's stop, or the kernel's budget spent). */
	cancel(): void {
		const gate = this.#gate;
		this.#gate = null;
		gate?.open();
	}

	/** Before an attempt goes out: wait while held. The caller's abort ends the wait with the AbortError the kernel reads as
	 *  the person's stop. */
	async door(signal: StreamOptions["signal"]): Promise<void> {
		const gate = this.#gate;
		if (gate === null) return;
		if (signal?.aborted === true) throw abortError();
		await new Promise<void>((resolve, reject) => {
			const onAbort = (): void => reject(abortError());
			signal?.addEventListener("abort", onAbort, { once: true });
			void gate.promise.then(() => {
				signal?.removeEventListener("abort", onAbort);
				resolve();
			});
		});
	}

	/** The first-event bound for the attempt going out now: a pending extension is used up by it. */
	takeFirstEventMs(fallback: number): number {
		const ms = this.#extendOnce ?? fallback;
		this.#extendOnce = null;
		return ms;
	}
}

/** The terminal-side message of a turn the stall budget ended. The code is core's `timeout`; the message says what happened. */
export const NO_RESPONSE_PREFIX = "the model sent nothing";

export function noResponseError(firstEventMs: number, stalls: number): StructuredError {
	const span = firstEventMs % 60_000 === 0 ? `${firstEventMs / 60_000}m` : `${Math.round(firstEventMs / 1000)}s`;
	const times = stalls === 2 ? "twice" : `${stalls} times`;
	return { code: "timeout", retryable: false, message: `${NO_RESPONSE_PREFIX} for ${span}, ${stalls === 1 ? "once" : times} in a row: retry, give it longer, or switch model` };
}

export interface IdleGuardOptions {
	/** The bound before the FIRST model output of an attempt (default: idleMs). */
	readonly firstEventMs?: number;
	/** The run's stall budget; absent, a pre-output stall is retryable as before. */
	readonly stalls?: StallBudget;
}

export function idleGuard(adapter: Adapter, idleMs: number | undefined, opts: IdleGuardOptions = {}): Adapter {
	if (idleMs === undefined || !(idleMs > 0)) return adapter;
	return {
		stream: (options) => guardStream(adapter, options, idleMs, opts),
	};
}

const isModelOutput = (ev: AdapterEvent): boolean => ev.type === "thinking" || ev.type === "text_start" || ev.type === "text_delta" || ev.type === "tool_call_start";

/** The error the kernel receives on a trip — the same shape the adapters
 *  produce for a connection failure, so the retry authority (ADR-0005)
 *  treats a stall exactly like a dropped socket. */
export function stalledError(idleMs: number, elapsedMs: number): StructuredError {
	return {
		code: "network",
		retryable: true,
		message: `stream stalled: no event for ${Math.round(idleMs / 1000)}s (${Math.round(elapsedMs / 1000)}s into the request)`,
	};
}

/** The caller's abort, as the kernel's catch reads it: an error NAMED
 *  AbortError with the signal set — `aborted by user`, never a stall. */
function abortError(): Error {
	const err = new Error("stream aborted by the caller");
	err.name = "AbortError";
	return err;
}

async function* guardStream(adapter: Adapter, options: StreamOptions, idleMs: number, opts: IdleGuardOptions): AsyncIterable<AdapterEvent> {
	// a held run: this attempt waits for the person before anything goes out (the kernel's backoff has already run)
	await opts.stalls?.door(options.signal);
	const firstEventMs = opts.stalls !== undefined ? opts.stalls.takeFirstEventMs(opts.firstEventMs ?? idleMs) : (opts.firstEventMs ?? idleMs);
	let output = false;
	const own = new AbortController();
	const caller = options.signal;
	// the caller's abort (esc) reaches the adapter through OUR controller —
	// one signal goes down — and it also settles OUR wait at once: an
	// adapter that ignores its signal (a stub, a transport that only
	// notices on the next write) must not turn the caller's abort into a
	// stall by keeping the guard waiting until the idle timer fires.
	let rejectOnCallerAbort: (err: unknown) => void = () => undefined;
	const callerAborted = new Promise<never>((_, reject) => {
		rejectOnCallerAbort = reject;
	});
	callerAborted.catch(() => undefined); // settled only when raced; never an unhandled rejection
	const onCallerAbort = (): void => {
		own.abort();
		rejectOnCallerAbort(abortError());
	};
	if (caller?.aborted === true) onCallerAbort();
	else caller?.addEventListener("abort", onCallerAbort, { once: true });

	const iterator = adapter.stream({ ...options, signal: own.signal })[Symbol.asyncIterator]();
	// a mid-stream stall is today's retryable network error, untouched; a pre-output one asks the budget (once per trip: the
	// rejection and the adapter's own abort error both land here)
	let verdict: StructuredError | null = null;
	const tripError = (bound: number, elapsed: number): StructuredError => {
		if (verdict !== null) return verdict;
		if (output || opts.stalls === undefined) return (verdict = stalledError(bound, elapsed));
		return (verdict = opts.stalls.tripped(bound) === "end" ? noResponseError(bound, opts.stalls.stalls) : stalledError(bound, elapsed));
	};
	const started = Date.now();
	let tripped = false;
	try {
		for (;;) {
			let timer: ReturnType<typeof setTimeout> | undefined;
			const bound = output ? idleMs : firstEventMs;
			const stall = new Promise<never>((_, reject) => {
				timer = setTimeout(() => {
					if (caller?.aborted === true) {
						// the caller gave up first; the silence is theirs, not a stall
						reject(abortError());
						return;
					}
					tripped = true;
					own.abort();
					reject(tripError(bound, Date.now() - started));
				}, bound);
			});
			let next: IteratorResult<AdapterEvent>;
			try {
				next = await Promise.race([iterator.next(), stall, callerAborted]);
			} catch (err) {
				// an abort the CALLER asked for is theirs (the kernel reads its
				// own signal and records `aborted by user`); an abort WE caused
				// is the stall, whatever shape the adapter turned it into
				if (tripped && caller?.aborted !== true) throw tripError(bound, Date.now() - started);
				throw err;
			} finally {
				clearTimeout(timer);
			}
			if (next.done) {
				opts.stalls?.reset();
				return;
			}
			if (!output && isModelOutput(next.value)) {
				output = true;
				opts.stalls?.reset();
			}
			yield next.value;
		}
	} finally {
		caller?.removeEventListener("abort", onCallerAbort);
		// release the underlying generator whichever way this one ends
		// (a trip, the caller's abort, or the consumer walking away)
		await iterator.return?.().catch(() => undefined);
	}
}
