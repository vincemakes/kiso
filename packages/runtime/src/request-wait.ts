/**
 * The wait a person sees: how long the model has been asked for its next
 * response without answering, across every attempt of that response.
 *
 * Live only — nothing here is written to the log. The kernel emits no
 * event for an attempt that failed before any model output (a stall before
 * the first byte voids nothing, so there is no `model_output_abandoned`),
 * and `onRetry` carries a code but not what happened. This guard sits
 * outermost on a run's adapter and sees every attempt: when it was sent,
 * whether the model said anything yet, and how it ended.
 *
 * The clock starts with the first attempt of a response and keeps running
 * through failed attempts; only an attempt that ends cleanly closes it. It
 * claims nothing about what the server is doing while it waits — only that
 * no thinking, text or tool call has arrived.
 */

import type { Adapter, AdapterEvent, StreamOptions } from "@vincemakes/kiso-core";
import { estimateTokens } from "./estimate-tokens.js";
import { isDeadlineError, type StallHold } from "./idle-guard.js";

export interface RequestWait {
	/** waiting: an attempt is out and the model has said nothing yet (or the
	 *  next attempt is about to go out); streaming: it is answering; idle:
	 *  no request is open; held: the model sent nothing, again, and the next
	 *  attempt waits for the person (session.answerStall, or a stop). */
	readonly phase: "waiting" | "streaming" | "idle" | "held";
	/** when the first attempt of this response was sent (ms since the epoch) */
	readonly since: number;
	/** 1 for the first attempt, 2 for the first retry, … */
	readonly attempt: number;
	/** why the previous attempt ended, in a few words; null on the first */
	readonly reason: string | null;
	/** the context this request carries, as the session measures it; null when unknown */
	readonly contextTokens: number | null;
	/** when this attempt's transport last sent a keep-alive (ms since the epoch); absent while none came. It says the request is
	 *  alive and nothing about the model: a gateway sends them too. */
	readonly aliveAt?: number;
	/** phase "held" only: which end it was, how many times in a row, and for how long */
	readonly hold?: StallHold;
}

/** What a request carries, estimated the way the trace manifest estimates its segments: the system prompt, the tool specs
 *  and the messages. An estimate (chars/4), which is why a status line writes it with a "~". */
export function requestTokens(request: StreamOptions | undefined): number | null {
	if (request === undefined) return null;
	return (
		estimateTokens([{ role: "user", content: request.systemPrompt ?? "" }]) +
		estimateTokens([{ role: "tool", callId: "", content: JSON.stringify(request.tools ?? []), isError: false }]) +
		estimateTokens(request.messages)
	);
}

/** The first event that is the model saying something. */
export const isModelOutput = (ev: AdapterEvent): boolean => ev.type === "thinking" || ev.type === "text_start" || ev.type === "text_delta" || ev.type === "tool_call_start";

/** What ended an attempt, in a few words a status line can carry. */
export function failureReason(err: unknown): string {
	const e = (typeof err === "object" && err !== null ? err : {}) as { code?: unknown; message?: unknown; name?: unknown; status?: unknown };
	const message = typeof e.message === "string" ? e.message : "";
	if (message.startsWith("stream stalled")) return "no response";
	if (isDeadlineError(err)) return "no output";
	if (e.name === "AbortError") return "cancelled";
	switch (e.code) {
		case "rate_limit":
			return "rate limited";
		case "overloaded":
			return "overloaded";
		case "api_5xx":
			return typeof e.status === "number" ? `server error ${e.status}` : "server error";
		case "network":
			return "connection lost";
		case "context_overflow":
			return "context too long";
		default:
			return typeof e.code === "string" && e.code !== "" ? e.code.replace(/_/g, " ") : "error";
	}
}

/** A viewer is told of a keep-alive at most this often. */
const ALIVE_EVERY_MS = 5_000;

/** One response's wait, shared by the guard below and the request tracer. */
export class WaitClock {
	#since: number | null = null;
	#attempt = 0;
	#reason: string | null = null;
	readonly #emit: (w: RequestWait) => void;
	readonly #context: (request: StreamOptions | undefined) => number | null;
	#state: RequestWait | null = null;
	#hold: StallHold | null = null;

	constructor(emit: (w: RequestWait) => void = () => undefined, context: (request: StreamOptions | undefined) => number | null = requestTokens) {
		this.#emit = emit;
		this.#context = context;
	}

	/** The latest state, for a viewer that arrives in the middle. */
	get state(): RequestWait | null {
		return this.#state;
	}

	/** An attempt goes out. */
	begin(now = Date.now(), request?: StreamOptions): { readonly attempt: number; readonly reason: string | null; readonly since: number } {
		this.#since ??= now;
		this.#attempt += 1;
		let contextTokens: number | null = null;
		try {
			contextTokens = this.#context(request);
		} catch {
			contextTokens = null;
		}
		this.#set({ phase: "waiting", since: this.#since, attempt: this.#attempt, reason: this.#reason, contextTokens });
		return { attempt: this.#attempt, reason: this.#reason, since: this.#since };
	}

	/** The attempt's transport sent a keep-alive. */
	keptAlive(now = Date.now()): void {
		const w = this.#state;
		if (w?.phase === "waiting" && now - (w.aliveAt ?? 0) >= ALIVE_EVERY_MS) this.#set({ ...w, aliveAt: now });
	}

	/** The model said its first thing on this attempt. */
	answering(): void {
		if (this.#state?.phase === "waiting") this.#set({ ...this.#state, phase: "streaming" });
	}

	/** The attempt failed: the next one (if the kernel makes it) keeps the clock. */
	failed(err: unknown): void {
		this.#reason = failureReason(err);
		if (this.#state !== null) {
			const { aliveAt: _, ...rest } = this.#state; // that request is gone
			this.#set({ ...rest, phase: "waiting", reason: this.#reason });
		}
	}

	/** The run is held for the person: every state shown until `released` says so. */
	held(hold: StallHold): void {
		this.#hold = hold;
		if (this.#state !== null) this.#set(this.#state);
	}

	/** The person answered: the wait goes on as before (the clock keeps running). */
	released(): void {
		this.#hold = null;
		if (this.#state !== null) {
			const { hold: _, ...rest } = this.#state;
			this.#set({ ...rest, phase: "waiting" });
		}
	}

	/** The response is in, or the run gave up: the next request starts a new wait. */
	close(): void {
		this.#hold = null;
		const was = this.#state;
		this.#since = null;
		this.#attempt = 0;
		this.#reason = null;
		if (was !== null && was.phase !== "idle") {
			const { hold: _, ...rest } = was;
			this.#set({ ...rest, phase: "idle" });
		}
	}

	/** ms since the first attempt of this response, or null when none is open */
	waitedMs(now = Date.now()): number | null {
		return this.#since === null ? null : now - this.#since;
	}

	#set(next: RequestWait): void {
		const w: RequestWait = this.#hold !== null && next.phase !== "idle" ? { ...next, phase: "held", hold: this.#hold } : next;
		this.#state = w;
		try {
			this.#emit(w);
		} catch {
			// a viewer that throws never breaks the stream
		}
	}
}

/** Wrap a run's adapter so every attempt moves the clock. Outermost: it sees what the kernel sees. */
export function waitGuard(clock: WaitClock, adapter: Adapter): Adapter {
	return {
		async *stream(options: StreamOptions): AsyncIterable<AdapterEvent> {
			clock.begin(Date.now(), options);
			let failed = false;
			try {
				for await (const ev of adapter.stream(options)) {
					if (isModelOutput(ev)) clock.answering();
					yield ev;
				}
			} catch (err) {
				// a failure the kernel may retry keeps the clock; the person's own stop does not
				failed = options.signal?.aborted !== true;
				if (failed) clock.failed(err);
				throw err;
			} finally {
				// a clean end, a stop, or a consumer that walked away closes the wait
				if (!failed) clock.close();
			}
		},
	};
}
