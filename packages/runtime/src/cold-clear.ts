/**
 * ADR-0055 Amendment 6 — the clear at a cold start, as data and pure
 * decisions.
 *
 * A conversation left alone for long has lost its prompt cache, and the
 * provider reads all of it again before the first word. When a new message
 * or a wake starts a run then, the old tool results and the old thinking are
 * cleared before the first request: one `microcompacted` event, no model
 * call. The session decides it at the run's first compaction point
 * (session.ts), and a host that wants to know beforehand asks the same
 * function, so the two cannot disagree.
 */
import { projectMessages, type Adapter, type AssistantMessage, type Event, type EventInput, type Message } from "@vincemakes/kiso-core";
import { microcompactBoundarySeq } from "./compaction-policy.js";
import { estimateTokens } from "./estimate-tokens.js";

/** The pause after which the cache is taken as gone. A default of the first
 *  version, from one route's records (Amendment 6), not a provider's property. */
export const COLD_CLEAR_AFTER_MS = 60 * 60_000;
/** The context has to be larger than this. */
export const COLD_CLEAR_OVER_TOKENS = 200_000;
/** The least share of the context a clear has to drop. */
export const COLD_CLEAR_MIN_SHARE = 0.2;

/** A clear, as decided or as read back from the log. Sizes are tokens: the last bill and what came after it, scaled by the estimated share. */
export interface ColdClear {
	readonly beforeSeq: number;
	/** thinking goes too: only where the adapter sends plain thinking back */
	readonly clearThinking: boolean;
	readonly idleMs: number;
	readonly before: number;
	readonly after: number;
}

/** The thinking of one message as the adapter would send it back to `model`; "" when it would not. */
export type ReplayedThinking = (message: AssistantMessage, model: string) => string;

/** What the adapter itself says it sends back (the OpenAI-compatible one has the method, and builds its requests with it).
 *  An adapter without it sends no plain thinking back as far as the runtime knows, so only tool results are cleared there. */
export function replayedThinkingOf(adapter: Adapter): ReplayedThinking | undefined {
	const own = (adapter as { readonly replayedThinking?: unknown }).replayedThinking;
	return typeof own === "function" ? (message, model) => String(own.call(adapter, message, model)) : undefined;
}

const thinkingTokens = (messages: readonly Message[], replayed: (m: AssistantMessage) => string): number =>
	messages.reduce((sum, m) => sum + (m.role === "assistant" ? estimateTokens([{ role: "user", content: replayed(m) }]) : 0), 0);

/**
 * The estimated size of a request over these events, thinking included.
 *
 * `estimateTokens` counts no thinking, and is left as it is on purpose: the
 * compaction trigger, the growth step and the shrink check all compare its
 * figures with each other, and a change there would move every one of them.
 */
export function sizeWithThinking(events: readonly Event[], replayed: (m: AssistantMessage) => string): number {
	const messages = projectMessages(events);
	return estimateTokens(messages) + thinkingTokens(messages, replayed);
}

/** The clear as the event the kernel appends. */
export const clearEvent = (c: Pick<ColdClear, "beforeSeq" | "clearThinking">): EventInput => ({ type: "microcompacted", beforeSeq: c.beforeSeq, ...(c.clearThinking ? { clearThinking: true as const } : {}) });

/** `events` with `added` at their end, as the log will hold it. */
export const withEvent = (events: readonly Event[], added: EventInput): readonly Event[] => [...events, { ...added, seq: (events.at(-1)?.seq ?? -1) + 1 } as Event];

/** What a clear leaves of the estimated context (0 to 1), and whether it drops any thinking the adapter sends. */
export function shareLeft(events: readonly Event[], clear: Pick<ColdClear, "beforeSeq" | "clearThinking">, replayed: (m: AssistantMessage) => string): { readonly share: number; readonly thinking: boolean } {
	const was = projectMessages(events);
	const is = projectMessages(withEvent(events, clearEvent(clear)));
	const [thought, left] = [thinkingTokens(was, replayed), thinkingTokens(is, replayed)];
	const whole = estimateTokens(was) + thought;
	return { share: whole === 0 ? 1 : (estimateTokens(is) + left) / whole, thinking: left < thought };
}

/**
 * The rule. Null when the last bill is not old enough (or there is none), the
 * context is not over the size, nothing is left to clear, or too little would
 * go. `used` is asked for last, because it may project the whole log.
 */
export function decideColdClear(events: readonly Event[], facts: { readonly idleMs: number | undefined; readonly used: () => number; readonly replayed: (m: AssistantMessage) => string }): ColdClear | null {
	if (facts.idleMs === undefined || facts.idleMs <= COLD_CLEAR_AFTER_MS) return null;
	const beforeSeq = microcompactBoundarySeq(events);
	if (beforeSeq === undefined) return null;
	const before = facts.used();
	if (before <= COLD_CLEAR_OVER_TOKENS) return null;
	const { share, thinking } = shareLeft(events, { beforeSeq, clearThinking: true }, facts.replayed);
	if (1 - share < COLD_CLEAR_MIN_SHARE) return null;
	return { beforeSeq, clearThinking: thinking, idleMs: facts.idleMs, before, after: Math.round(before * share) };
}
