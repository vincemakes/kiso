import { fmt, t, thousands, tokens } from "../i18n/index.js";

/** `event: wait` — the host's live wait for the model's next response (the runtime's RequestWait, stamped `at` with the host's
 *  clock). Not durable: a stream opened mid-wait is sent the open one. */
export interface WaitFrame {
	readonly phase: "waiting" | "streaming" | "idle" | "held";
	readonly since: number;
	readonly attempt: number;
	readonly reason: string | null;
	readonly contextTokens: number | null;
	readonly at: number;
	/** when the request's transport last sent a keep-alive; absent while none came */
	readonly aliveAt?: number;
	readonly hold?: Held;
}

/** Why a run is held. silence: the model sent nothing `stalls` times in a row, `boundMs` each; deadline: the request stayed active
 *  for `boundMs` and the model said nothing. */
export interface Held { readonly end: "silence" | "deadline"; readonly stalls: number; readonly boundMs: number }

/** A route sends a keep-alive about every 15 s: after three missed ones the line no longer says the request is active. */
const ACTIVE_MS = 45_000;

/** The context's size and who said it: the last bill (the Context section's figure), or a clear since then (the figure its own line gives). */
export interface Size { readonly tokens: number; readonly from: "bill" | "clear" }

/** A wait the page shows: `since` and `aliveAt` on the page's own clock. */
export interface Wait {
	readonly since: number;
	readonly attempt: number;
	readonly reason: string | null;
	readonly contextTokens: number | null;
	/** whose figure contextTokens is; "estimate": the runtime's, when nothing told describes the context */
	readonly from: Size["from"] | "estimate";
	readonly aliveAt: number | null;
	/** the run waits for the person's choice (retry, longer, another model); null otherwise */
	readonly held: Held | null;
}

/** The wait on this page's clock, or null once the model is answering or nothing is asked. */
export const waitOf = (f: WaitFrame, size: Size | null = null, now = Date.now()): Wait | null =>
	f.phase === "waiting" || f.phase === "held"
		? {
				since: now - Math.max(0, f.at - f.since),
				attempt: f.attempt,
				reason: f.reason,
				contextTokens: size?.tokens ?? f.contextTokens,
				from: size?.from ?? "estimate",
				aliveAt: f.aliveAt === undefined ? null : now - Math.max(0, f.at - f.aliveAt),
				held: f.phase === "held" ? (f.hold ?? { end: "silence", stalls: 2, boundMs: 0 }) : null,
			}
		: null;

/** 2m, 90s: how long each silent attempt was given */
export const spanOf = (ms: number): string => (ms % 60_000 === 0 ? `${ms / 60_000}m` : `${Math.round(ms / 1000)}s`);

/** 8s, 2m 08s, 1h 02m 19s */
const elapsed = (ms: number): string => {
	const s = Math.max(0, Math.floor(ms / 1000));
	const [h, m, ss] = [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60];
	const p = (n: number): string => String(n).padStart(2, "0");
	return h > 0 ? `${h}h ${p(m)}m ${p(ss)}s` : m > 0 ? `${m}m ${p(ss)}s` : `${ss}s`;
};

/** `Waiting for model · 287.0k context · 8s` (`~` before an estimate), on a later attempt `Retrying · no response · attempt 2 · 2m 08s
 *  total`; while keep-alives arrive `Still waiting · request active · 2m 40s`: the request is alive, which says nothing about the model. */
export function waitLine(w: Wait, now: number): string {
	const time = elapsed(now - w.since);
	if (w.held !== null) return fmt(w.held.end === "deadline" ? t.waitHeldDeadline : t.waitHeld, { time });
	if (w.aliveAt !== null && now - w.aliveAt < ACTIVE_MS) return fmt(w.attempt > 1 ? t.waitActiveAgain : t.waitActive, { n: w.attempt, time });
	if (w.attempt > 1) return fmt(t.waitRetry, { reason: w.reason ?? t.waitError, n: w.attempt, time });
	return [t.waitModel, ...(w.contextTokens !== null && w.contextTokens > 0 ? [fmt(w.from === "bill" ? t.waitContext : t.waitContextAbout, { n: (w.from === "clear" ? thousands : tokens)(w.contextTokens) })] : []), time].join(" · ");
}
