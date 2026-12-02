/**
 * ADR-0064 A3a — a wake and the lease it opens, killed after each durable step
 * (`wake_fired`, `opened`, the bootstrap, `attached`, `wake_consumed`): the
 * wake is never lost and never run twice (A3a spec § 6.1, test 10). A real
 * SIGKILL of a child writer, so this file runs in the pty pool.
 */
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionStore } from "@vincemakes/kiso-runtime";
import { describe, expect, it } from "vitest";
import { FileLogBackend } from "../src/file-log.js";
import { reconcileLease } from "../src/lease.js";
import { WorkLedger } from "../src/ledger.js";

const DIST = JSON.stringify(new URL("../dist/index.js", import.meta.url).href);
const RUNTIME = JSON.stringify(new URL("../../runtime/dist/index.js", import.meta.url).href);

/** Kill the child right after its `step`-th durable write: 1 wake_fired, 2 opened, 3 the bootstrap, 4 attached, 5 wake_consumed. */
async function killedAfter(step: 1 | 2 | 3 | 4 | 5) {
	const root = mkdtempSync(join(tmpdir(), "kiso-wake-kill-"));
	const script = `
import { FileLogBackend, WorkLedger } from ${DIST};
import { SessionStore } from ${RUNTIME};
const backend = new FileLogBackend(${JSON.stringify(join(root, "work"))});
const store = new SessionStore(${JSON.stringify(join(root, "sessions"))});
const w = await WorkLedger.create(backend, { actorId: "act", objective: "ship", workId: "w1" });
await w.subscribeWake({ cause: "external-event", match: { key: "k" }, subscriptionId: "s1" });
let writes = 0;
const after = () => { if (++writes === ${step}) process.kill(process.pid, "SIGKILL"); };
const log = w.log;
const append = log.append.bind(log);
log.append = async (r, e) => { const n = await append(r, e); after(); return n; };
const storeAppend = store.append.bind(store);
store.append = async (...a) => { await storeAppend(...a); after(); };
await w.fireWake({ subscriptionId: "s1", cause: "external-event", dedupeKey: "s1:k:", wakeId: "wk1" });
await w.openLease({ store, sessionId: "s1", sources: [{ kind: "work-state" }], leaseId: "L1", wake: {} });
process.exit(0);
`;
	const child = spawn(process.execPath, ["--input-type=module", "-e", script], { stdio: "ignore" });
	const signal = await new Promise<NodeJS.Signals | null>((done) => child.on("exit", (_c, sig) => done(sig)));
	expect(signal).toBe("SIGKILL");
	const w = await WorkLedger.open(new FileLogBackend(join(root, "work")), "act", "w1");
	const store = new SessionStore(join(root, "sessions"));
	const sessionEvents = store.load("s1").map((r) => r.event);
	return { w, root, decision: reconcileLease({ commitment: w.view().commitment, sessionEvents, liveOwner: false, recoverableRun: false }) };
}

/** The recovery a host performs: settle any lease (release it), then open the next one for what is still pending. */
async function recover(w: WorkLedger, root: string) {
	if (w.view().commitment.lease !== undefined) await w.releaseLease({ result: "abandoned", finalSessionSeq: 0 });
	const store = new SessionStore(join(root, "sessions"));
	return w.openLease({ store, sessionId: "s2", sources: [{ kind: "work-state" }], wake: {} });
}

describe("a wake killed at each durable step is never lost and never run twice", () => {
	it("after `wake_fired`: the wake is pending; the next lease consumes it", async () => {
		const { w, root } = await killedAfter(1);
		expect(w.view().commitment.pendingWakes.map((p) => p.wakeId)).toEqual(["wk1"]);
		const next = await recover(w, root);
		expect(next.wakeInput?.via.wakeId).toBe("wk1");
		await w.close();
	}, 30_000);

	it("after `opened`, and after the bootstrap: the wake is still pending, the half-open lease is the table's to settle", async () => {
		for (const step of [2, 3] as const) {
			const { w, root, decision } = await killedAfter(step);
			expect(w.view().commitment.pendingWakes.map((p) => p.wakeId), `step ${step}`).toEqual(["wk1"]);
			expect(["retry-bootstrap", "attach"]).toContain(decision.decision);
			const next = await recover(w, root);
			expect(next.wakeInput?.via.wakeId).toBe("wk1");
			await w.close();
		}
	}, 30_000);

	it("after `attached`: still pending (the lease never reached `wake_consumed`); the next lease consumes it once", async () => {
		const { w, root, decision } = await killedAfter(4);
		expect(decision).toEqual({ decision: "release-stale" });
		expect(w.view().commitment.pendingWakes.map((p) => p.wakeId)).toEqual(["wk1"]);
		const next = await recover(w, root);
		expect(next.wakeInput?.via.wakeId).toBe("wk1");
		expect(w.view().commitment.pendingWakes).toEqual([]);
		await w.close();
	}, 30_000);

	it("after `wake_consumed`: consumed by the dead lease and not offered again", async () => {
		const { w, root, decision } = await killedAfter(5);
		expect(decision).toEqual({ decision: "release-stale" });
		expect(w.view().commitment.pendingWakes).toEqual([]);
		expect(w.view().commitment.lease?.wakes).toEqual(["wk1"]);
		const next = await recover(w, root);
		expect(next.wakeInput, "run once, by the lease that died: nothing left to run again").toBeUndefined();
		await w.close();
	}, 30_000);
});
