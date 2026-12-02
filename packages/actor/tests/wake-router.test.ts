/**
 * ADR-0064 A3a — the router: dedupe, budget, backoff, schedule, probes and
 * the lease a wake opens (A3a spec § 5, § 6). A fake clock drives both the
 * log's timestamps and the router, so every time rule is deterministic.
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionStore } from "@vincemakes/kiso-runtime";
import { describe, expect, it } from "vitest";
import type { WorkEvent } from "../src/events.js";
import { WorkLedger } from "../src/ledger.js";
import { MemoryLogBackend } from "../src/memory-log.js";
import { WakeRouter, type Probe } from "../src/router.js";
import { WAKE_DEFAULTS } from "../src/wake.js";

const MIN = 60_000;
const DAY = WAKE_DEFAULTS.budgetWindowMs;

async function setup(opts: { probes?: Record<string, Probe>; config?: ConstructorParameters<typeof WakeRouter>[0] extends infer O ? (O extends { config?: infer C } ? C : never) : never } = {}) {
	const clock = { t: 1_000_000 };
	const now = () => clock.t;
	const backend = new MemoryLogBackend<WorkEvent>({ now });
	const ledger = await WorkLedger.create(backend, { actorId: "act", objective: "ship", workId: "w1" });
	const router = new WakeRouter({ now, ...(opts.probes ? { probes: opts.probes } : {}), ...(opts.config ? { config: opts.config } : {}) });
	router.watch(ledger);
	const types = () => ledger.log.lines().map((l) => l.event.type);
	const count = (type: string) => types().filter((t) => t === type).length;
	const suppressed = () => ledger.log.lines().flatMap((l) => (l.event.type === "wake_suppressed" ? [l.event] : []));
	return { clock, ledger, router, types, count, suppressed };
}

const task = (taskId: string, transition = "exited") => ({ cause: "task-terminal" as const, taskId, transition });

describe("dedupe", () => {
	it("the same fact twice fires once", async () => {
		const s = await setup({ config: { backoffBaseMs: 0 } }); // backoff is its own test: dedupe alone decides here
		await s.ledger.subscribeWake({ cause: "task-terminal", match: { taskId: "t1" } });
		expect(await s.router.signal(task("t1"))).toHaveLength(1);
		expect(await s.router.signal(task("t1"))).toHaveLength(0);
		expect(s.count("wake_fired")).toBe(1);
	});

	it("a different fact fires again; a non-terminal transition and another task never match", async () => {
		const s = await setup({ config: { backoffBaseMs: 0 } }); // backoff is its own test
		await s.ledger.subscribeWake({ cause: "task-terminal", match: { taskId: "t1" } });
		expect(await s.router.signal(task("t1", "ready"))).toHaveLength(0);
		expect(await s.router.signal(task("t2"))).toHaveLength(0);
		expect(await s.router.signal(task("t1", "failed"))).toHaveLength(1);
		expect(await s.router.signal(task("t1", "exited"))).toHaveLength(1);
	});

	it("across a restart: a new router on the same log fires nothing for a fact already fired", async () => {
		const s = await setup({ config: { backoffBaseMs: 0 } }); // backoff is its own test: dedupe alone decides here
		await s.ledger.subscribeWake({ cause: "external-event", match: { key: "ci" } });
		await s.router.signal({ cause: "external-event", key: "ci", source: "gh" });
		const again = new WakeRouter({ now: () => s.clock.t, config: { backoffBaseMs: 0 } });
		again.watch(s.ledger);
		expect(await again.signal({ cause: "external-event", key: "ci", source: "gh" })).toHaveLength(0);
		expect(s.count("wake_fired")).toBe(1);
	});

	it("two routers on one work, one signal: one wake_fired", async () => {
		const s = await setup({ config: { backoffBaseMs: 0 } }); // backoff is its own test: dedupe alone decides here
		await s.ledger.subscribeWake({ cause: "task-terminal", match: { taskId: "t1" } });
		const other = new WakeRouter({ now: () => s.clock.t, config: { backoffBaseMs: 0 } });
		other.watch(s.ledger);
		const results = await Promise.all([s.router.signal(task("t1")), other.signal(task("t1"))]);
		expect(results.flat()).toHaveLength(1);
		expect(s.count("wake_fired")).toBe(1);
	});
});

describe("budget (20 wakes per work per 24 h, read from the log)", () => {
	it("the 21st wake is held back; a hot signal writes ONE coalesced suppression with its count", async () => {
		// backoff is out of the way here: the subscription makes progress between wakes
		const s = await setup({ config: { backoffBaseMs: 1 } });
		await s.ledger.subscribeWake({ cause: "external-event", match: { key: "k" } });
		for (let i = 0; i < 20; i++) {
			await s.router.signal({ cause: "external-event", key: "k", source: `s${i}` });
			s.clock.t += 10;
			await s.ledger.setState("active", `step ${i}`); // progress resets the backoff
		}
		expect(s.count("wake_fired")).toBe(20);
		for (let i = 0; i < 100; i++) await s.router.signal({ cause: "external-event", key: "k", source: `hot${i}` });
		expect(s.count("wake_fired"), "still 20").toBe(20);
		expect(s.suppressed(), "nothing written while the window is open").toHaveLength(0);
		s.clock.t += DAY;
		await s.router.tick();
		expect(s.suppressed()).toHaveLength(1);
		expect(s.suppressed()[0]).toMatchObject({ why: "budget", count: 100 });
	});

	it("a restart does not refill the budget: a new router sees the same 20", async () => {
		const s = await setup({ config: { backoffBaseMs: 1 } });
		await s.ledger.subscribeWake({ cause: "external-event", match: { key: "k" } });
		for (let i = 0; i < 20; i++) {
			await s.router.signal({ cause: "external-event", key: "k", source: `s${i}` });
			s.clock.t += 10;
			await s.ledger.setState("active", `step ${i}`);
		}
		const fresh = new WakeRouter({ now: () => s.clock.t });
		fresh.watch(s.ledger);
		expect(await fresh.signal({ cause: "external-event", key: "k", source: "late" })).toHaveLength(0);
		s.clock.t += DAY; // the window rolls
		expect(await fresh.signal({ cause: "external-event", key: "k", source: "next-day" })).toHaveLength(1);
	});

	it("a suppression is written when the subscription next fires, so what it was owed is not lost", async () => {
		const s = await setup({ config: { maxWakes: 1, backoffBaseMs: 1 } });
		await s.ledger.subscribeWake({ cause: "external-event", match: { key: "k" } });
		await s.router.signal({ cause: "external-event", key: "k", source: "a" });
		await s.router.signal({ cause: "external-event", key: "k", source: "held1" });
		await s.router.signal({ cause: "external-event", key: "k", source: "held2" });
		s.clock.t += DAY + 1;
		await s.router.signal({ cause: "external-event", key: "k", source: "again" });
		expect(s.suppressed()).toHaveLength(1);
		expect(s.suppressed()[0]).toMatchObject({ why: "budget", count: 2 });
	});
});

describe("backoff (resets on progress only)", () => {
	const release = (s: Awaited<ReturnType<typeof setup>>, result: "waiting" | "handoff" | "completed-turn" | "failed" | "abandoned", n: number) =>
		s.ledger.releaseLease({ result, finalSessionSeq: n, handoff: "I made great progress" });

	async function cycle(s: Awaited<ReturnType<typeof setup>>, i: number, result: "waiting" | "handoff" | "completed-turn" | "failed" | "abandoned" = "waiting") {
		const fired = await s.router.signal({ cause: "external-event", key: "k", source: `f${i}` });
		if (fired.length === 1) {
			await s.ledger.openLease({ store: new SessionStore(mkdtempSync(join(tmpdir(), "kiso-wake-"))), sessionId: `sess-${i}`, sources: [{ kind: "work-state" }], wake: {} });
			await release(s, result, i);
		}
		return fired.length;
	}

	it("wake → lease → release (waiting) with no progress: the wait doubles each time", async () => {
		const s = await setup();
		await s.ledger.subscribeWake({ cause: "external-event", match: { key: "k" } });
		expect(await cycle(s, 0)).toBe(1);
		// n = 1: wait 1 min
		s.clock.t += MIN - 1;
		expect(await cycle(s, 1), "inside 1 min").toBe(0);
		s.clock.t += 1;
		expect(await cycle(s, 2), "at 1 min").toBe(1);
		// n = 2: wait 2 min
		s.clock.t += 2 * MIN - 1;
		expect(await cycle(s, 3), "inside 2 min").toBe(0);
		s.clock.t += 1;
		expect(await cycle(s, 4), "at 2 min").toBe(1);
		// n = 3: wait 4 min
		s.clock.t += 4 * MIN - 1;
		expect(await cycle(s, 5), "inside 4 min").toBe(0);
		s.clock.t += 1;
		expect(await cycle(s, 6), "at 4 min").toBe(1);
	});

	it("every release result, `waiting` and `handoff` included, resets nothing", async () => {
		for (const result of ["waiting", "handoff", "completed-turn", "failed", "abandoned"] as const) {
			const s = await setup();
			await s.ledger.subscribeWake({ cause: "external-event", match: { key: "k" } });
			expect(await cycle(s, 0, result)).toBe(1);
			s.clock.t += MIN;
			expect(await cycle(s, 1, result), `${result}: second`).toBe(1);
			s.clock.t += MIN; // would be enough if the first wait were still 1 min
			expect(await cycle(s, 2, result), `${result}: third waits 2 min`).toBe(0);
		}
	});

	it("one committed evidence resets it", async () => {
		const s = await setup();
		await s.ledger.addAcceptance({ text: "works", authority: "agent", required: true, criterionId: "c1" });
		await s.ledger.subscribeWake({ cause: "external-event", match: { key: "k" } });
		expect(await cycle(s, 0)).toBe(1);
		s.clock.t += MIN;
		expect(await cycle(s, 1)).toBe(1);
		await s.ledger.addEvidence({ criterionIds: ["c1"], ref: { external: { source: "ci", observedAt: s.clock.t } } });
		expect(await cycle(s, 2), "progress: no wait at all").toBe(1);
	});

	it("the wait is capped", async () => {
		const s = await setup({ config: { backoffCapMs: 3 * MIN, maxWakes: 1000 } });
		await s.ledger.subscribeWake({ cause: "external-event", match: { key: "k" } });
		let fired = 0;
		for (let i = 0; i < 6; i++) {
			s.clock.t += 3 * MIN; // never less than the cap: every cycle after the first n would otherwise wait longer
			fired += await cycle(s, i);
		}
		expect(fired, "with the cap at 3 min, a 3 min gap always fires").toBe(6);
	});
});

describe("the schedule primitive", () => {
	it("missed slots coalesce into ONE fire, the latest", async () => {
		const s = await setup();
		const anchor = s.clock.t;
		await s.ledger.subscribeWake({ cause: "schedule-due", match: { everyMs: 10 * MIN, anchor } });
		s.clock.t = anchor + 35 * MIN; // slots at +0, +10, +20, +30 all passed
		const fired = await s.router.tick();
		expect(fired).toHaveLength(1);
		expect(fired[0]!.dedupeKey).toMatch(new RegExp(`slot:${anchor + 30 * MIN}$`));
		expect(await s.router.tick(), "the same slot never fires twice").toHaveLength(0);
	});

	it("the next slot fires when it falls due", async () => {
		const s = await setup({ config: { backoffBaseMs: 1 } });
		const anchor = s.clock.t;
		await s.ledger.subscribeWake({ cause: "schedule-due", match: { everyMs: 10 * MIN, anchor } });
		await s.router.tick();
		s.clock.t = anchor + 10 * MIN;
		await s.ledger.setState("waiting", "progress");
		expect(await s.router.tick()).toHaveLength(1);
	});

	it("an `at` fires once and then ends its subscription", async () => {
		const s = await setup();
		await s.ledger.subscribeWake({ cause: "schedule-due", match: { at: s.clock.t + 5 * MIN } });
		expect(await s.router.tick()).toHaveLength(0);
		s.clock.t += 5 * MIN;
		expect(await s.router.tick()).toHaveLength(1);
		expect(s.ledger.view().commitment.wakeSubscriptions).toEqual([]);
		expect(await s.router.tick()).toHaveLength(0);
	});

	it("a period below the floor is refused at subscribe time", async () => {
		const s = await setup();
		await expect(s.ledger.subscribeWake({ cause: "schedule-due", match: { everyMs: 10_000, anchor: 0 } })).rejects.toThrow(/malformed wake_subscribed|work refused/);
	});

	it("nextDue says exactly how long the host may sleep", async () => {
		const s = await setup();
		const anchor = s.clock.t;
		await s.ledger.subscribeWake({ cause: "schedule-due", match: { everyMs: 10 * MIN, anchor } });
		await s.router.tick();
		expect(s.router.nextDue()).toBe(anchor + 10 * MIN);
		s.clock.t += 3 * MIN;
		expect(s.router.nextDue()).toBe(anchor + 10 * MIN);
	});
});

describe("probes (monitor-changed)", () => {
	const sub = { probe: "ci", args: { pr: 7 }, everyMs: MIN };

	it("unchanged writes nothing; changed fires; a throwing probe fires nothing", async () => {
		let observed = "green-0";
		let boom = false;
		const s = await setup({ probes: { ci: async () => (boom ? Promise.reject(new Error("net")) : { observed }) } });
		await s.ledger.subscribeWake({ cause: "monitor-changed", match: sub });
		expect(await s.router.tick(), "first sight is a change").toHaveLength(1);
		const before = s.ledger.log.revision;
		s.clock.t += MIN;
		expect(await s.router.tick()).toHaveLength(0);
		expect(s.ledger.log.revision, "unchanged: nothing written").toBe(before);
		observed = "red-1";
		s.clock.t += MIN;
		await s.ledger.setState("active", "progress"); // so backoff does not hold the second wake
		expect(await s.router.tick()).toHaveLength(1);
		boom = true;
		s.clock.t += MIN;
		const rev = s.ledger.log.revision;
		expect(await s.router.tick()).toHaveLength(0);
		expect(s.ledger.log.revision, "a throwing probe is a non-event").toBe(rev);
	});

	it("a probe runs no more often than its period", async () => {
		let runs = 0;
		const s = await setup({ probes: { ci: async () => ({ observed: String(++runs) }) } });
		await s.ledger.subscribeWake({ cause: "monitor-changed", match: sub });
		await s.router.tick();
		s.clock.t += MIN - 1;
		await s.router.tick();
		expect(runs).toBe(1);
		s.clock.t += 1;
		await s.router.tick();
		expect(runs).toBe(2);
	});
});

describe("a wake opens a lease (spec § 6)", () => {
	const store = () => new SessionStore(mkdtempSync(join(tmpdir(), "kiso-wake-")));

	it("the lease consumes every pending wake, names them in its bootstrap, and returns the runtime's first input", async () => {
		const s = await setup();
		await s.ledger.subscribeWake({ cause: "task-terminal", match: { taskId: "t1" } });
		await s.ledger.subscribeWake({ cause: "external-event", match: { key: "ci" } });
		await s.router.signal(task("t1"));
		await s.router.signal({ cause: "external-event", key: "ci", source: "gh" });
		const sessions = store();
		const lease = await s.ledger.openLease({ store: sessions, sessionId: "wake-1", sources: [{ kind: "work-state" }], wake: { permission: "default" } });
		expect(s.ledger.view().commitment.pendingWakes).toEqual([]);
		expect(s.count("wake_consumed")).toBe(2);
		const consumed = s.ledger.log.lines().filter((l) => l.event.type === "wake_consumed").map((l) => l.event);
		expect(consumed.every((e) => (e as { permission?: string }).permission === "default")).toBe(true);
		const boot = (sessions.load("wake-1")[0]!.event as { projection: string }).projection;
		expect(boot).toContain("Why this session woke");
		expect(boot).toContain("task-terminal");
		expect(boot).toContain("from gh");
		expect(lease.wakeInput).toMatchObject({ source: "system", via: { kind: "wake", workId: "w1", cause: "task-terminal" } });
		expect(lease.wakeInput!.content).toMatch(/revision \d+/);
	});

	it("a wake that fires while a lease is attached stays pending; the next lease consumes it, and each wake once", async () => {
		const s = await setup();
		await s.ledger.subscribeWake({ cause: "external-event", match: { key: "k" } });
		await s.ledger.openLease({ store: store(), sessionId: "plain", sources: [{ kind: "work-state" }] });
		await s.router.signal({ cause: "external-event", key: "k", source: "during" });
		expect(s.ledger.view().commitment.pendingWakes).toHaveLength(1);
		await expect(s.ledger.openLease({ store: store(), sessionId: "second", sources: [{ kind: "work-state" }], wake: {} })).rejects.toThrow(/still attached/);
		await s.ledger.releaseLease({ result: "handoff", finalSessionSeq: 0 });
		const next = await s.ledger.openLease({ store: store(), sessionId: "next", sources: [{ kind: "work-state" }], wake: {} });
		expect(next.wakeInput).toBeDefined();
		await s.ledger.releaseLease({ result: "handoff", finalSessionSeq: 0 });
		const third = await s.ledger.openLease({ store: store(), sessionId: "third", sources: [{ kind: "work-state" }], wake: {} });
		expect(third.wakeInput, "consumed once: nothing left for a third").toBeUndefined();
	});

	it("autonomy gate through the ledger: a wake lease prepares but cannot dispatch; a person's lease can", async () => {
		const s = await setup();
		await s.ledger.subscribeWake({ cause: "external-event", match: { key: "k" } });
		await s.router.signal({ cause: "external-event", key: "k" });
		await s.ledger.openLease({ store: store(), sessionId: "w", sources: [{ kind: "work-state" }], wake: {} });
		const fx = await s.ledger.prepareEffect({ action: { send: "email" }, label: "send the email" });
		await expect(s.ledger.dispatchEffect(fx)).rejects.toThrow(/wake lease may prepare but not dispatch/);
		await s.ledger.releaseLease({ result: "handoff", finalSessionSeq: 0 });
		await s.ledger.openLease({ store: store(), sessionId: "person", sources: [{ kind: "work-state" }] });
		await expect(s.ledger.dispatchEffect(fx)).resolves.toBeTypeOf("number");
	});
});
