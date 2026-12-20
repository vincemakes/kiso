import { fmt, t, tokens } from "../i18n/index.js";

/** `event: wait` — the host's live wait for the model's next response (the runtime's RequestWait, stamped `at` with the host's
 *  clock). Not durable: a stream opened mid-wait is sent the open one. */
export interface WaitFrame {
	readonly phase: "waiting" | "streaming" | "idle" | "held";
	readonly since: number;
	readonly attempt: number;
	readonly reason: string | null;
	readonly contextTokens: number | null;
	readonly at: number;
	/** phase "held": the model sent nothing `stalls` times in a row, `boundMs` each */
	readonly hold?: { readonly stalls: number; readonly boundMs: number };
}

/** A wait the page shows: `since` on the page's own clock. */
export interface Wait {
	readonly since: number;
	readonly attempt: number;
	readonly reason: string | null;
	readonly contextTokens: number | null;
	/** the run waits for the person's choice (retry, longer, another model); null otherwise */
	readonly held: { readonly stalls: number; readonly boundMs: number } | null;
}

/** The wait on this page's clock, or null once the model is answering or nothing is asked. */
export const waitOf = (f: WaitFrame, now = Date.now()): Wait | null =>
	f.phase === "waiting" || f.phase === "held" ? { since: now - Math.max(0, f.at - f.since), attempt: f.attempt, reason: f.reason, contextTokens: f.contextTokens, held: f.phase === "held" ? (f.hold ?? { stalls: 2, boundMs: 0 }) : null } : null;

/** 2m, 90s: how long each silent attempt was given */
export const spanOf = (ms: number): string => (ms % 60_000 === 0 ? `${ms / 60_000}m` : `${Math.round(ms / 1000)}s`);

/** 8s, 2m 08s, 1h 02m 19s */
const elapsed = (ms: number): string => {
	const s = Math.max(0, Math.floor(ms / 1000));
	const [h, m, ss] = [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60];
	const p = (n: number): string => String(n).padStart(2, "0");
	return h > 0 ? `${h}h ${p(m)}m ${p(ss)}s` : m > 0 ? `${m}m ${p(ss)}s` : `${ss}s`;
};

/** `Waiting for model · ~287.0k context · 8s`, or on a later attempt `Retrying · no response · attempt 2 · 2m 08s total`. */
export function waitLine(w: Wait, now: number): string {
	const time = elapsed(now - w.since);
	if (w.held !== null) return fmt(t.waitHeld, { time });
	if (w.attempt > 1) return fmt(t.waitRetry, { reason: w.reason ?? t.waitError, n: w.attempt, time });
	return [t.waitModel, ...(w.contextTokens !== null && w.contextTokens > 0 ? [fmt(t.waitContext, { n: tokens(w.contextTokens) })] : []), time].join(" · ");
}
