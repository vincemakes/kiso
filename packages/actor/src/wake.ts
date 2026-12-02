/**
 * ADR-0064 A3a — the pure parts of reasoned wake: what counts as progress,
 * how a signal matches a subscription, the dedupe key, the schedule's slots,
 * and the budget and backoff facts read from a work log. No clock, no I/O:
 * the router passes `now` in, and every number is derived from the log, so a
 * restart decides the same way.
 */
import type { WakeCause, WakeMatch, WorkEvent } from "./events.js";
import type { LogLine } from "./log.js";
import type { WakeSubscription } from "./reducer.js";

export type WakeConfig = {
	/** At most this many `wake_fired` per work in a rolling window. */
	readonly maxWakes: number;
	readonly budgetWindowMs: number;
	/** After n consecutive fires without progress a subscription waits min(base * 2^(n-1), cap). */
	readonly backoffBaseMs: number;
	readonly backoffCapMs: number;
};

export const WAKE_DEFAULTS: WakeConfig = { maxWakes: 20, budgetWindowMs: 24 * 60 * 60 * 1000, backoffBaseMs: 60_000, backoffCapMs: 60 * 60 * 1000 };

/**
 * Progress, mechanically (A3a spec § 5.4): an event that moves the work, never
 * bookkeeping about waking or leasing and never model text. Exhaustive over the
 * vocabulary, so a new event type does not compile until it is classified. An
 * external fact counts when it is recorded as `evidence_added`; the
 * `wake_fired` that announced it never does.
 */
const PROGRESS: Readonly<Record<WorkEvent["type"], boolean>> = {
	work_created: false,
	acceptance_added: true,
	evidence_added: true,
	effect_prepared: false,
	effect_dispatching: false,
	effect_resolved: true,
	state_changed: true,
	session_lease_opened: false,
	session_lease_attached: false,
	session_lease_released: false,
	wake_subscribed: false,
	wake_unsubscribed: false,
	wake_fired: false,
	wake_consumed: false,
	wake_suppressed: false,
	completed: true,
	failed: true,
	cancelled: true,
};

export const isProgressEvent = (event: WorkEvent): boolean => PROGRESS[event.type];

/** What the host reports (A3a spec § 5.1). */
export type WakeSignal =
	| { readonly cause: "task-terminal"; readonly taskId: string; readonly transition: string }
	| { readonly cause: "external-event"; readonly key: string; readonly source?: string }
	| { readonly cause: "approval-resolved"; readonly approvalId: string; readonly outcome: "approved" | "denied" }
	| { readonly cause: "human-message"; readonly messageId: string }
	| { readonly cause: "peer-message"; readonly messageId: string; readonly from: string };

const TERMINAL_TASK = new Set(["exited", "failed", "stopped"]);

/** Exact, deterministic equality only: no model call, no pattern language. */
export function matches(sub: Pick<WakeSubscription, "cause" | "match">, s: WakeSignal): boolean {
	if (sub.cause !== s.cause) return false;
	const m = sub.match as Record<string, unknown>;
	switch (s.cause) {
		case "task-terminal":
			return m.taskId === s.taskId && TERMINAL_TASK.has(s.transition);
		case "external-event":
			return m.key === s.key;
		case "approval-resolved":
			return m.approvalId === s.approvalId;
		case "human-message":
			return true;
		case "peer-message":
			return m.from === undefined || m.from === s.from;
	}
}

/** Derived, never chosen by a caller: the same fact delivered twice gives the same key. */
export function dedupeKeyFor(subscriptionId: string, s: WakeSignal): string {
	switch (s.cause) {
		case "task-terminal":
			return `${subscriptionId}:${s.taskId}:${s.transition}`;
		case "external-event":
			return `${subscriptionId}:${s.key}:${s.source ?? ""}`;
		case "approval-resolved":
			return `${subscriptionId}:${s.approvalId}`;
		case "human-message":
		case "peer-message":
			return `${subscriptionId}:${s.messageId}`;
	}
}

/** A schedule's slot: `at`, or `anchor + k * everyMs`. The latest slot at or before `now`, or null before the first. */
export function latestSlot(match: WakeMatch, now: number): number | null {
	if (typeof match.at === "number") return match.at <= now ? match.at : null;
	const anchor = match.anchor as number;
	const every = match.everyMs as number;
	return now < anchor ? null : anchor + Math.floor((now - anchor) / every) * every;
}

export type WakeFacts = {
	/** `ts` of every wake_fired, oldest first. */
	readonly firedTs: readonly number[];
	readonly bySubscription: ReadonlyMap<string, { readonly lastFireTs: number; readonly lastObserved?: string; readonly noProgressFires: number; readonly lastKey: string }>;
	readonly firedKeys: ReadonlySet<string>;
};

/** Everything the budget, the backoff and the schedule need, from the log alone. */
export function wakeFacts(lines: readonly LogLine<WorkEvent>[]): WakeFacts {
	const firedTs: number[] = [];
	const firedKeys = new Set<string>();
	const by = new Map<string, { lastFireTs: number; lastObserved?: string; noProgressFires: number; lastKey: string }>();
	for (const { ts, event } of lines) {
		if (event.type === "wake_fired") {
			firedTs.push(ts);
			firedKeys.add(event.dedupeKey);
			const prev = by.get(event.subscriptionId);
			by.set(event.subscriptionId, {
				lastFireTs: ts,
				...(event.observed !== undefined ? { lastObserved: event.observed } : prev?.lastObserved !== undefined ? { lastObserved: prev.lastObserved } : {}),
				noProgressFires: (prev?.noProgressFires ?? 0) + 1,
				lastKey: event.dedupeKey,
			});
		} else if (isProgressEvent(event)) {
			for (const [id, v] of by) by.set(id, { ...v, noProgressFires: 0 });
		}
	}
	return { firedTs, bySubscription: by, firedKeys };
}

/** Why a wake may not fire now, or null: the budget first, then the subscription's backoff. */
export function holdBack(facts: WakeFacts, subscriptionId: string, now: number, cfg: WakeConfig): "budget" | "backoff" | null {
	if (facts.firedTs.filter((t) => t > now - cfg.budgetWindowMs).length >= cfg.maxWakes) return "budget";
	const s = facts.bySubscription.get(subscriptionId);
	if (s !== undefined && s.noProgressFires >= 1) {
		const wait = Math.min(cfg.backoffBaseMs * 2 ** (s.noProgressFires - 1), cfg.backoffCapMs);
		if (now < s.lastFireTs + wait) return "backoff";
	}
	return null;
}

export type DueSource = { readonly subscriptionId: string; readonly cause: WakeCause; readonly match: WakeMatch };

/**
 * The next instant a schedule or probe is due, so the host can sleep exactly
 * that long; null when nothing is time-driven. A probe is due `everyMs` after
 * it last ran (`probedAt`, the router's memory; a probe that never ran is due
 * now, and so is every probe after a restart: it is cheap by contract).
 */
export function nextDue(subs: readonly DueSource[], facts: WakeFacts, probedAt: ReadonlyMap<string, number>, now: number): number | null {
	let next: number | null = null;
	const take = (t: number): void => {
		if (next === null || t < next) next = t;
	};
	for (const sub of subs) {
		const m = sub.match;
		if (sub.cause === "schedule-due") {
			const slot = latestSlot(m, now);
			const fired = facts.bySubscription.get(sub.subscriptionId)?.lastObserved === `slot:${slot}`;
			if (slot !== null && !fired) take(now);
			else if (typeof m.at === "number") {
				if (m.at > now) take(m.at);
			} else {
				const anchor = m.anchor as number;
				const every = m.everyMs as number;
				take(now < anchor ? anchor : anchor + (Math.floor((now - anchor) / every) + 1) * every);
			}
		} else if (sub.cause === "monitor-changed") {
			const last = probedAt.get(sub.subscriptionId);
			take(last === undefined ? now : Math.max(now, last + (m.everyMs as number)));
		}
	}
	return next;
}
