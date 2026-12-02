/**
 * ADR-0064 § 3 — the work-log events (the A1 subset of the actor RFC § 5.1)
 * and their strict reader. An unknown type, a missing field or an unknown
 * `format` is corruption, never something to skip: a later stage adds events
 * and fields by bumping WORK_LOG_FORMAT, and an older reader refuses.
 */
import type { EvidenceOwner, EvidenceRef } from "@vincemakes/kiso-runtime/evidence";

export type { EvidenceOwner, EvidenceRef };

export const WORK_LOG_FORMAT = 1;

/** A released lease's note to the next one: written by the host, never by a model call (A2 spec § 5.1). */
export const HANDOFF_MAX_BYTES = 4096;

/** A work waits on these causes (RFC § 8; A3a spec § 5). */
export const WAKE_CAUSES = ["task-terminal", "schedule-due", "external-event", "monitor-changed", "approval-resolved", "human-message", "peer-message"] as const;
export type WakeCause = (typeof WAKE_CAUSES)[number];

/** Strict per cause (`matchShape`): data, never code. */
export type WakeMatch = Readonly<Record<string, unknown>>;

/** A schedule or probe period below this is refused at subscribe time: a schedule is never a busy loop by another name. */
export const MIN_PERIOD_MS = 60_000;

export type Authority = "user" | "system" | "agent";
export type WorkQuote = { readonly owner: EvidenceOwner; readonly seq: number; readonly span: string };

export type WorkEvidence =
	| { readonly log: EvidenceRef }
	| { readonly effect: { readonly effectId: string } }
	| { readonly external: { readonly source: string; readonly observedAt: number; readonly digest?: string } };

export type WorkEvent =
	| { readonly type: "work_created"; readonly format: number; readonly workId: string; readonly actorId: string; readonly objective: string }
	| {
			readonly type: "acceptance_added";
			readonly criterionId: string;
			readonly text: string;
			readonly authority: Authority;
			readonly quote?: WorkQuote;
			readonly required: boolean;
			readonly supersedes?: readonly string[];
	  }
	| { readonly type: "evidence_added"; readonly evidenceId: string; readonly criterionIds: readonly string[]; readonly ref: WorkEvidence; readonly note?: string }
	| {
			readonly type: "effect_prepared";
			readonly effectId: string;
			readonly workId: string;
			readonly actionDigest: string;
			readonly workRevision: number;
			readonly approvalId?: string;
			readonly label: string;
	  }
	| { readonly type: "effect_dispatching"; readonly effectId: string; readonly attempt: number; readonly execution?: { readonly sessionId: string; readonly executionId: string } }
	| {
			readonly type: "effect_resolved";
			readonly effectId: string;
			readonly attempt: number;
			readonly outcome: "succeeded" | "failed" | "rerun" | "abandoned";
			readonly by: "receipt" | "human" | "host";
			readonly receipt?: string;
	  }
	| { readonly type: "state_changed"; readonly to: "active" | "waiting" | "needs-human" | "verifying"; readonly reason: string }
	| { readonly type: "session_lease_opened"; readonly leaseId: string; readonly sessionId: string; readonly sourceWorkRevision: number }
	| { readonly type: "session_lease_attached"; readonly leaseId: string; readonly bootstrapSeq: number; readonly bootstrapDigest: string }
	| {
			readonly type: "session_lease_released";
			readonly leaseId: string;
			readonly sessionId: string;
			readonly result: "completed-turn" | "waiting" | "handoff" | "abandoned" | "failed";
			readonly finalSessionSeq: number;
			readonly handoff?: string;
	  }
	| { readonly type: "wake_subscribed"; readonly subscriptionId: string; readonly cause: WakeCause; readonly match: WakeMatch }
	| { readonly type: "wake_unsubscribed"; readonly subscriptionId: string; readonly reason: string }
	| {
			readonly type: "wake_fired";
			readonly wakeId: string;
			readonly subscriptionId: string;
			readonly cause: WakeCause;
			readonly dedupeKey: string;
			readonly observed?: string;
			readonly source?: string;
	  }
	| { readonly type: "wake_consumed"; readonly wakeId: string; readonly leaseId: string; readonly permission?: string }
	| {
			readonly type: "wake_suppressed";
			readonly subscriptionId: string;
			readonly why: "budget" | "backoff";
			readonly count: number;
			readonly firstTs: number;
			readonly lastDedupeKey: string;
	  }
	| { readonly type: "completed"; readonly summary?: string }
	| { readonly type: "failed"; readonly reason: string }
	| { readonly type: "cancelled"; readonly reason: string };

export class WorkLogCorruptionError extends Error {
	constructor(seq: number, message: string) {
		super(`work log corrupt at seq ${seq}: ${message}`);
		this.name = "WorkLogCorruptionError";
	}
}

type Raw = Record<string, unknown>;
const str = (v: unknown): boolean => typeof v === "string";
const int = (v: unknown): boolean => Number.isInteger(v);
const opt = (v: unknown, check: (v: unknown) => boolean): boolean => v === undefined || check(v);
const strs = (v: unknown): boolean => Array.isArray(v) && v.every(str);
const oneOf =
	(...xs: string[]) =>
	(v: unknown): boolean =>
		typeof v === "string" && xs.includes(v);
const owner = (v: unknown): boolean => typeof v === "string" && /^(session|work)\/[A-Za-z0-9._-]+$/.test(v);
const ref = (v: unknown): boolean => typeof v === "object" && v !== null && owner((v as Raw).owner) && int((v as Raw).seq);
const quote = (v: unknown): boolean => ref(v) && str((v as Raw).span);

function evidence(v: unknown): boolean {
	if (typeof v !== "object" || v === null) return false;
	const r = v as Raw;
	const keys = Object.keys(r);
	if (keys.length !== 1) return false;
	if (keys[0] === "log") return ref(r.log);
	if (keys[0] === "effect") return typeof r.effect === "object" && r.effect !== null && str((r.effect as Raw).effectId);
	if (keys[0] === "external") {
		const x = r.external as Raw | null;
		return typeof x === "object" && x !== null && str(x.source) && typeof x.observedAt === "number" && opt(x.digest, str);
	}
	return false;
}

const onlyKeys = (r: Raw, ...keys: string[]): boolean => Object.keys(r).every((k) => keys.includes(k)) && keys.every((k) => k in r);
const period = (v: unknown): boolean => typeof v === "number" && Number.isSafeInteger(v) && v >= MIN_PERIOD_MS;
const instant = (v: unknown): boolean => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;

/** The exact keys each cause's match may carry; anything else is corruption. */
export function matchShape(cause: WakeCause, m: unknown): boolean {
	if (typeof m !== "object" || m === null || Array.isArray(m)) return false;
	const r = m as Raw;
	switch (cause) {
		case "task-terminal":
			return onlyKeys(r, "taskId") && str(r.taskId);
		case "external-event":
			return onlyKeys(r, "key") && str(r.key);
		case "approval-resolved":
			return onlyKeys(r, "approvalId") && str(r.approvalId);
		case "human-message":
			return Object.keys(r).length === 0;
		case "peer-message":
			return Object.keys(r).every((k) => k === "from") && opt(r.from, str);
		case "schedule-due":
			return ("at" in r && onlyKeys(r, "at") && instant(r.at)) || (onlyKeys(r, "everyMs", "anchor") && period(r.everyMs) && instant(r.anchor));
		case "monitor-changed":
			return onlyKeys(r, "probe", "args", "everyMs") && str(r.probe) && period(r.everyMs);
	}
}

const SHAPES: Record<WorkEvent["type"], (e: Raw) => boolean> = {
	work_created: (e) => e.format === WORK_LOG_FORMAT && str(e.workId) && str(e.actorId) && str(e.objective),
	acceptance_added: (e) =>
		str(e.criterionId) && str(e.text) && oneOf("user", "system", "agent")(e.authority) && opt(e.quote, quote) && typeof e.required === "boolean" && opt(e.supersedes, strs),
	evidence_added: (e) => str(e.evidenceId) && strs(e.criterionIds) && evidence(e.ref) && opt(e.note, str),
	effect_prepared: (e) => str(e.effectId) && str(e.workId) && str(e.actionDigest) && int(e.workRevision) && opt(e.approvalId, str) && str(e.label),
	effect_dispatching: (e) =>
		str(e.effectId) && int(e.attempt) && opt(e.execution, (x) => typeof x === "object" && x !== null && str((x as Raw).sessionId) && str((x as Raw).executionId)),
	effect_resolved: (e) =>
		str(e.effectId) && int(e.attempt) && oneOf("succeeded", "failed", "rerun", "abandoned")(e.outcome) && oneOf("receipt", "human", "host")(e.by) && opt(e.receipt, str),
	state_changed: (e) => oneOf("active", "waiting", "needs-human", "verifying")(e.to) && str(e.reason),
	session_lease_opened: (e) => str(e.leaseId) && str(e.sessionId) && int(e.sourceWorkRevision),
	session_lease_attached: (e) => str(e.leaseId) && int(e.bootstrapSeq) && str(e.bootstrapDigest),
	session_lease_released: (e) =>
		str(e.leaseId) &&
		str(e.sessionId) &&
		oneOf("completed-turn", "waiting", "handoff", "abandoned", "failed")(e.result) &&
		int(e.finalSessionSeq) &&
		opt(e.handoff, (h) => str(h) && Buffer.byteLength(h as string) <= HANDOFF_MAX_BYTES),
	wake_subscribed: (e) => str(e.subscriptionId) && oneOf(...WAKE_CAUSES)(e.cause) && matchShape(e.cause as WakeCause, e.match),
	wake_unsubscribed: (e) => str(e.subscriptionId) && str(e.reason),
	wake_fired: (e) => str(e.wakeId) && str(e.subscriptionId) && oneOf(...WAKE_CAUSES)(e.cause) && str(e.dedupeKey) && opt(e.observed, str) && opt(e.source, str),
	wake_consumed: (e) => str(e.wakeId) && str(e.leaseId) && opt(e.permission, str),
	wake_suppressed: (e) => str(e.subscriptionId) && oneOf("budget", "backoff")(e.why) && int(e.count) && (e.count as number) >= 1 && instant(e.firstTs) && str(e.lastDedupeKey),
	completed: (e) => opt(e.summary, str),
	failed: (e) => str(e.reason),
	cancelled: (e) => str(e.reason),
};

/** Every event type in the vocabulary: a classification (progress, for one) must cover all of them. */
export const WORK_EVENT_TYPES = Object.keys(SHAPES) as WorkEvent["type"][];

/** Read one stored event strictly. */
export function parseWorkEvent(raw: unknown, seq: number): WorkEvent {
	const e = raw as Raw;
	const shape = SHAPES[e.type as WorkEvent["type"]];
	if (shape === undefined) throw new WorkLogCorruptionError(seq, `unknown event type ${JSON.stringify(e.type)}`);
	if (!shape(e)) throw new WorkLogCorruptionError(seq, `malformed ${String(e.type)}`);
	return e as unknown as WorkEvent;
}
