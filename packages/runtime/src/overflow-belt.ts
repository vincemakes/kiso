/**
 * ADR-0055 Amendment 2 (decision 3), narrowed by Amendment 4: the overflow
 * belt, a runtime adapter wrapper beside the idle and truncation guards.
 *
 * WHY: d7aa's last request carried an anchored 1,047,981 tokens to a model
 * whose window is 1,048,576. The gateway answered `500 Internal server
 * error`, with no text a classifier could read, and the kernel, told a 5xx
 * is retryable, re-sent a request that could not fit ten times: the twelve-
 * minute freeze. kiso already KNEW the request was at the limit.
 *
 * Length alone decides nothing, though: a passing 503 past the same line is
 * only a passing 503. So a server or network failure there is first retried
 * like any other, at most twice, and only the next one in a row is read as
 * `context_overflow`, not retryable: the kernel's one compaction and one
 * retry take over.
 *
 * Never read as overflow: a rate limit or an overloaded server (each says
 * what it is), a refused sign-in, an unknown model, a host name that does
 * not exist, and any failure after the model began to answer, because that
 * request did fit.
 *
 * The limit is Max (compaction-policy.ts), measured ONCE, at send time, from
 * a STATED window only; `measure` returns null when no window is stated (the
 * 200K fallback never arms it) or when no bill anchors the context. A
 * caller's abort passes through untouched: it is not the provider's error.
 */
import type { Adapter, AdapterEvent, StreamOptions, StructuredError } from "@vincemakes/kiso-core";
import { isDeadlineError } from "./idle-guard.js";

export interface OverflowMeasure {
	/** The anchored context the request carries (the last bill + what was appended since). */
	readonly used: number;
	/** Max: past it a failing request may not have fitted. */
	readonly limit: number;
}

/** The retries a failure near the limit gets before it is read as overflow. */
export const RETRIES_NEAR_LIMIT = 2;

const PLAIN_STATUS: ReadonlySet<number> = new Set([401, 402, 403, 404, 429, 529]);

/** Whether a failure could be a request that did not fit, said badly. */
function ambiguous(err: StructuredError): boolean {
	if (err.code === "rate_limit" || err.code === "overloaded" || err.code === "context_overflow") return false;
	if (isDeadlineError(err)) return false; // the connection was kept alive to the end: nothing refused the request
	if (err.status !== undefined && PLAIN_STATUS.has(err.status)) return false;
	return err.code !== "network" || err.retryable; // a host name that does not exist is not retryable
}

/** One belt serves one caller's requests in order: it counts the failures in a row. */
export function overflowBelt(adapter: Adapter, measure: () => OverflowMeasure | null, maxRetries: number = RETRIES_NEAR_LIMIT): Adapter {
	const allowed = Math.min(RETRIES_NEAR_LIMIT, maxRetries);
	let failed = 0;
	return {
		stream: (options: StreamOptions) => {
			const m = measure();
			if (m !== null && m.used >= m.limit) return belted(options, m);
			failed = 0;
			return adapter.stream(options);
		},
	};

	async function* belted(options: StreamOptions, m: OverflowMeasure): AsyncIterable<AdapterEvent> {
		let answering = false;
		try {
			for await (const ev of adapter.stream(options)) {
				if (ev.type !== "text_start" && ev.type !== "usage") answering = true;
				yield ev;
			}
			failed = 0;
		} catch (err) {
			if (answering) failed = 0;
			if (answering || options.signal?.aborted === true || !isStructured(err) || !ambiguous(err)) throw err;
			if (err.retryable && failed < allowed) {
				failed += 1;
				throw err;
			}
			const times = failed + 1;
			failed = 0;
			throw {
				...err,
				code: "context_overflow",
				retryable: false,
				message: `${err.message} — the request carried ~${m.used} tokens, past the ${m.limit} this model's window leaves for one, and failed ${times === 1 ? "once" : `${times} times`}; it is read as a context overflow and not sent again`,
			} satisfies StructuredError;
		}
	}
}

function isStructured(err: unknown): err is StructuredError {
	return err !== null && typeof err === "object" && typeof (err as { code?: unknown }).code === "string" && typeof (err as { message?: unknown }).message === "string";
}
