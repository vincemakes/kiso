/**
 * ADR-0064 A3a — the wake events and their reducer rules (A3a spec § 4), the
 * autonomy gate (§ 7) and progress (§ 5.4), all on bare logs, no router.
 */
import { describe, expect, it } from "vitest";
import { matchShape, MIN_PERIOD_MS, WORK_EVENT_TYPES, type WorkEvent } from "../src/events.js";
import { reduceWork } from "../src/reducer.js";
import { isProgressEvent } from "../src/wake.js";
import { DIGEST, ev, lines, prep } from "./helpers.js";

const sub = (subscriptionId = "s1", cause = "task-terminal", match: unknown = { taskId: "t1" }) => ({ type: "wake_subscribed", subscriptionId, cause, match });
const fired = (wakeId = "w1", subscriptionId = "s1", dedupeKey = "k1", cause = "task-terminal") => ({ type: "wake_fired", wakeId, subscriptionId, cause, dedupeKey });
const opened = (leaseId = "L1") => ({ type: "session_lease_opened", leaseId, sessionId: "s-1", sourceWorkRevision: 0 });
const attached = (leaseId = "L1") => ({ type: "session_lease_attached", leaseId, bootstrapSeq: 0, bootstrapDigest: DIGEST });
const consumed = (wakeId = "w1", leaseId = "L1") => ({ type: "wake_consumed", wakeId, leaseId });
const rules = (l: ReturnType<typeof lines>) => reduceWork(l).problems.map((p) => p.rule);

describe("a subscription's match is strict per cause", () => {
	it("accepts exactly the keys each cause carries", () => {
		expect(matchShape("task-terminal", { taskId: "t" })).toBe(true);
		expect(matchShape("external-event", { key: "k" })).toBe(true);
		expect(matchShape("approval-resolved", { approvalId: "a" })).toBe(true);
		expect(matchShape("human-message", {})).toBe(true);
		expect(matchShape("peer-message", {})).toBe(true);
		expect(matchShape("peer-message", { from: "k/s" })).toBe(true);
	});

	it("refuses an extra key, a missing key, a wrong type, a non-object", () => {
		expect(matchShape("task-terminal", { taskId: "t", more: 1 })).toBe(false);
		expect(matchShape("task-terminal", {})).toBe(false);
		expect(matchShape("task-terminal", { taskId: 7 })).toBe(false);
		expect(matchShape("human-message", { from: "x" })).toBe(false);
		expect(matchShape("external-event", null)).toBe(false);
		expect(matchShape("external-event", ["k"])).toBe(false);
	});

	it("a schedule is an instant or a period at or above the floor; a probe has a floor too", () => {
		expect(matchShape("schedule-due", { at: 1_000 })).toBe(true);
		expect(matchShape("schedule-due", { everyMs: MIN_PERIOD_MS, anchor: 0 })).toBe(true);
		expect(matchShape("schedule-due", { everyMs: MIN_PERIOD_MS - 1, anchor: 0 })).toBe(false);
		expect(matchShape("schedule-due", { at: 1, everyMs: MIN_PERIOD_MS })).toBe(false);
		expect(matchShape("schedule-due", { at: -1 })).toBe(false);
		expect(matchShape("monitor-changed", { probe: "ci", args: { pr: 7 }, everyMs: MIN_PERIOD_MS })).toBe(true);
		expect(matchShape("monitor-changed", { probe: "ci", args: {}, everyMs: 10_000 })).toBe(false);
	});

	it("the strict reader refuses a malformed subscription instead of skipping it", () => {
		expect(() => reduceWork(lines(sub("s1", "schedule-due", { everyMs: 10_000, anchor: 0 })))).toThrow(/malformed wake_subscribed/);
		expect(() => reduceWork(lines(sub("s1", "nonsense", {})))).toThrow(/malformed wake_subscribed/);
	});
});

describe("wake rules in the work log", () => {
	it("subscribe, fire and consume by a lease; the commitment shows live subscriptions and pending wakes", () => {
		const c = reduceWork(lines(sub(), fired())).commitment;
		expect(c.wakeSubscriptions.map((s) => s.subscriptionId)).toEqual(["s1"]);
		expect(c.pendingWakes.map((w) => w.wakeId)).toEqual(["w1"]);
		const after = reduceWork(lines(sub(), fired(), opened(), attached(), consumed())).commitment;
		expect(after.pendingWakes).toEqual([]);
		expect(after.lease?.wakes).toEqual(["w1"]);
	});

	it("a duplicate subscription, a fire with no live subscription, a cause that differs, a duplicate wake id", () => {
		expect(rules(lines(sub(), sub()))).toEqual(["duplicate subscriptionId"]);
		expect(rules(lines(fired()))).toEqual(["wake of s1: no live subscription"]);
		expect(rules(lines(sub(), fired("w1", "s1", "k1", "external-event")))).toEqual(["wake cause differs from its subscription's"]);
		expect(rules(lines(sub(), fired("w1", "s1", "k1"), fired("w1", "s1", "k2")))).toEqual(["duplicate wakeId"]);
	});

	it("a dedupe key fires at most once per work", () => {
		expect(rules(lines(sub(), fired("w1", "s1", "k1"), fired("w2", "s1", "k1")))).toEqual(["dedupeKey already fired"]);
		expect(rules(lines(sub(), fired("w1", "s1", "k1"), fired("w2", "s1", "k2")))).toEqual([]);
	});

	it("unsubscribe names a live subscription; a fired `at` ends", () => {
		expect(rules(lines({ type: "wake_unsubscribed", subscriptionId: "nope", reason: "x" }))).toEqual(["unsubscribe of nope: no live subscription"]);
		expect(reduceWork(lines(sub(), { type: "wake_unsubscribed", subscriptionId: "s1", reason: "fired" })).commitment.wakeSubscriptions).toEqual([]);
	});

	it("consume needs a pending wake and the open lease, once", () => {
		expect(rules(lines(sub(), opened(), consumed()))).toEqual(["consume of w1: not a pending wake"]);
		expect(rules(lines(sub(), fired(), consumed()))).toEqual(["consume by L1, not the open lease"]);
		expect(rules(lines(sub(), fired(), opened("L1"), consumed("w1", "L2")))).toEqual(["consume by L2, not the open lease"]);
		expect(rules(lines(sub(), fired(), opened(), attached(), consumed(), consumed()))).toEqual(["consume of w1: not a pending wake"]);
	});

	it("the terminal event ends every subscription; nothing wake-shaped follows it", () => {
		const done = reduceWork(lines(sub(), { type: "cancelled", reason: "x" }));
		expect(done.commitment.wakeSubscriptions).toEqual([]);
		expect(rules(lines({ type: "cancelled", reason: "x" }, sub()))).toEqual(["event after cancelled"]);
	});
});

describe("the autonomy gate: a wake lease may prepare but not dispatch (spec § 7)", () => {
	const woken = [sub(), fired(), opened(), attached(), consumed()];

	it("dispatch inside a wake lease is a problem; prepare is not", () => {
		expect(rules(lines(...woken, prep("f", 0)))).toEqual([]);
		expect(rules(lines(...woken, prep("f", 0), { type: "effect_dispatching", effectId: "f", attempt: 1 }))).toEqual(["a wake lease may prepare but not dispatch a work-owned effect (until A4)"]);
	});

	it("the same effect dispatches in a lease no wake opened, and after the wake lease is released", () => {
		const dispatch = { type: "effect_dispatching", effectId: "f", attempt: 1 };
		expect(rules(lines(opened(), attached(), prep("f", 0), dispatch))).toEqual([]);
		const released = { type: "session_lease_released", leaseId: "L1", sessionId: "s-1", result: "handoff", finalSessionSeq: 3 };
		expect(rules(lines(...woken, prep("f", 0), released, opened("L2"), attached("L2"), dispatch))).toEqual([]);
	});
});

describe("isProgressEvent: mechanical, over the whole vocabulary", () => {
	const PROGRESS = ["acceptance_added", "evidence_added", "effect_resolved", "state_changed", "completed", "failed", "cancelled"];
	const NEVER = ["work_created", "effect_prepared", "effect_dispatching", "session_lease_opened", "session_lease_attached", "session_lease_released", "wake_subscribed", "wake_unsubscribed", "wake_fired", "wake_consumed", "wake_suppressed"];

	it("every event type is classified, and each class is the table's", () => {
		expect([...PROGRESS, ...NEVER].sort()).toEqual([...WORK_EVENT_TYPES].sort());
		for (const type of PROGRESS) expect(isProgressEvent({ type } as WorkEvent), type).toBe(true);
		for (const type of NEVER) expect(isProgressEvent({ type } as WorkEvent), type).toBe(false);
	});

	it("never counts a lease's handoff text or a wake's bookkeeping", () => {
		expect(isProgressEvent({ type: "session_lease_released", leaseId: "L", sessionId: "s", result: "handoff", finalSessionSeq: 1, handoff: "made great progress" })).toBe(false);
		expect(isProgressEvent(fired() as WorkEvent)).toBe(false);
	});

	it("an external fact counts when it is recorded as evidence, not when it wakes", () => {
		expect(isProgressEvent({ ...ev("e1", "c1"), ref: { external: { source: "ci", observedAt: 1 } } } as WorkEvent)).toBe(true);
	});
});
