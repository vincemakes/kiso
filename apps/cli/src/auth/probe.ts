/**
 * The in-app model setup (plan 2026-12-20, section 4 and decision 4) — "Test
 * and save": ONE tiny request to a candidate profile with a candidate key,
 * answered as one of a few outcomes the person can act on.
 *
 * The request is one user word with the smallest output cap the dialect
 * takes (1 token; the Responses API refuses fewer than 16), and it is
 * abandoned at the FIRST streamed event: a 200 with a first event already
 * proves the key, the credit and the model, so nothing more is read. Well
 * under a hundred tokens either way, paid by the person's own key.
 *
 * It goes through the runtime's own adapter factory with the terminal's own
 * wire options (`adapterOptionsFor`), so the request tested is the request a
 * run would send: the same endpoint, the same headers, the same SDK.
 *
 * NO KEY TEXT LEAVES HERE. The outcome carries a status number at most —
 * never the provider's message, which may quote the key it refused — and
 * nothing is logged.
 */
import { buildAdapter } from "@vincemakes/kiso-runtime/internal";
import type { Adapter } from "@vincemakes/kiso-core";
import type { ModelProfile } from "../config.js";
import { adapterOptionsFor, type AdapterAuth } from "./adapter-options.js";

export type ProbeOutcome =
	| { readonly outcome: "works"; readonly model: string; readonly latencyMs: number }
	/** 401 / 403, or a provider's invalid-key wording */
	| { readonly outcome: "key-refused"; readonly status?: number }
	/** 402, or a provider's spent-credit wording (some answer 400 or 429 for it) */
	| { readonly outcome: "no-credit"; readonly status?: number }
	/** 404, or a provider's unknown-model wording (DeepSeek answers 400) */
	| { readonly outcome: "model-not-found"; readonly status?: number }
	/** no answer: the connection failed, or nothing came back in time */
	| { readonly outcome: "unreachable"; readonly reason: "network" | "timeout" }
	/** anything else the endpoint answered (a rate limit, a 5xx, a 400 about something else): the save may still go ahead */
	| { readonly outcome: "failed"; readonly status?: number };

/**
 * 20 seconds for the first event. A reachable API answers a one-word request
 * in a second or two; a busy gateway or a model that thinks before its first
 * token can take several more, and a "can't reach" for a server that was
 * only slow would send the person to check a URL that is right. The run's
 * own first-event watch (120 s) is a wait inside work the person started; this
 * one is a person looking at a sheet.
 */
export const PROBE_TIMEOUT_MS = 20_000;

/** The Responses API's output floor (provider-openai-responses MIN_OUTPUT_TOKENS). */
const RESPONSES_FLOOR = 16;

/** Spent credit, as the providers word it — the same wording provider-openai's
 *  SPENT recognizes (Anthropic: "credit balance is too low", 400; DeepSeek:
 *  "Insufficient Balance", 402; OpenAI: "insufficient_quota" / "exceeded your
 *  current quota", 429; Z.ai: code 1113, "Insufficient balance or no resource
 *  package", 429). */
const SPENT = /insufficient[ _](credits?|balance|quota|funds)|out of credits?|credit balance is too low|exceeded your current quota|\b1113\b/i;
/** A refused key in words, for an endpoint that answers it with another status. */
const BAD_KEY = /invalid[ _.-]?(api[ _.-]?)?key|incorrect api key|authentication[ _](error|fails?)|unauthori[sz]ed/i;
/** An unknown model in words (OpenAI "model_not_found" / "does not exist", Anthropic not_found_error "model: x", DeepSeek "Model Not Exist"). */
const NO_MODEL = /model[_ ]not[_ ]found|model not exist|model\b[^.]{0,80}\b(does not exist|not found|is not supported|unknown)|unknown model|not_found_error/i;

export async function probeProfile(
	profile: ModelProfile,
	auth: AdapterAuth,
	options: { readonly timeoutMs?: number; readonly adapter?: Adapter } = {},
): Promise<ProbeOutcome> {
	const abort = new AbortController();
	const started = Date.now();
	let timer: ReturnType<typeof setTimeout> | undefined;
	const late = new Promise<"late">((resolve) => (timer = setTimeout(() => resolve("late"), options.timeoutMs ?? PROBE_TIMEOUT_MS)));
	let events: AsyncIterator<unknown> | undefined;
	try {
		const adapter = options.adapter ?? (await buildAdapter(profile.kind, adapterOptionsFor(profile, auth)));
		events = adapter
			.stream({
				model: profile.model,
				messages: [{ role: "user", content: "Hi" }],
				maxTokens: profile.kind === "openai-responses" ? RESPONSES_FLOOR : 1,
				signal: abort.signal,
			})
			[Symbol.asyncIterator]();
		// "first event": the first one the adapter YIELDS — text_start, thinking, a text or tool delta, or the closing usage / stop. None of
		// the three adapters yields on a bare 200 or on the provider's message_start; an error frame before any content throws instead.
		// the race, not the signal alone, keeps the deadline: an adapter that ignores its signal still answers in time
		const first = await Promise.race([events.next(), late]);
		if (first === "late") return { outcome: "unreachable", reason: "timeout" };
		return first.done === true ? { outcome: "failed" } : { outcome: "works", model: profile.model, latencyMs: Date.now() - started };
	} catch (error) {
		return outcomeOf(error);
	} finally {
		clearTimeout(timer);
		abort.abort();
		events?.return?.().catch(() => undefined);
	}
}

/** A thrown adapter error (the runtime's StructuredError shape) as an outcome; its message is read, never returned. */
export function outcomeOf(error: unknown): ProbeOutcome {
	const e = (error !== null && typeof error === "object" ? error : {}) as { readonly code?: unknown; readonly status?: unknown; readonly message?: unknown };
	const status = typeof e.status === "number" ? e.status : undefined;
	const words = typeof e.message === "string" ? e.message : "";
	const at = status === undefined ? {} : { status };
	// the words first: an error frame inside a 200 stream has no status and is mapped to `network` (core streamFailure), yet may say why
	if (status === 402 || SPENT.test(words)) return { outcome: "no-credit", ...at };
	if (status === 401 || status === 403 || BAD_KEY.test(words)) return { outcome: "key-refused", ...at };
	if (status === 404 || NO_MODEL.test(words)) return { outcome: "model-not-found", ...at };
	if (status === undefined && (e.code === "timeout" || e.code === "network")) return { outcome: "unreachable", reason: e.code };
	return { outcome: "failed", ...at };
}
