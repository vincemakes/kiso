/**
 * ADR-0064 A1 + A2 + A3a, end to end through the public package API (the
 * consumer smoke C0 will depend on, A3a spec § 9 test 12): a work subscribes to
 * a task's end; the task ends; the router fires; a lease opens for the wake;
 * a real session runs with the wake as its first input; evidence lands; the
 * work completes. Core and the runtime see the wake as the runtime's input.
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isRuntimeInput, type Event } from "@vincemakes/kiso-core";
import { createFauxProvider } from "@vincemakes/kiso-evals";
import { createAgent, SessionStore } from "@vincemakes/kiso-runtime";
import { describe, expect, it } from "vitest";
import { MemoryLogBackend, WakeRouter, WorkLedger, type WorkEvent } from "../src/index.js";

describe("wake → lease → run → evidence → completed", () => {
	it("a work waits on a task and finishes after it", async () => {
		const clock = { t: 5_000_000 };
		const ledger = await WorkLedger.create(new MemoryLogBackend<WorkEvent>({ now: () => clock.t }), { actorId: "act", objective: "ship the release", workId: "w1" });
		await ledger.addAcceptance({ text: "the release build is green", authority: "agent", required: true, criterionId: "green" });
		await ledger.subscribeWake({ cause: "task-terminal", match: { taskId: "build-7" }, subscriptionId: "on-build" });
		await ledger.setState("waiting", "waiting for build-7");
		const router = new WakeRouter({ now: () => clock.t });
		router.watch(ledger);

		// the world changes: the task ends
		const fired = await router.signal({ cause: "task-terminal", taskId: "build-7", transition: "exited" });
		expect(fired).toHaveLength(1);
		expect(ledger.view().commitment.pendingWakes).toHaveLength(1);

		// a lease opens for the wake, in a real session store
		const store = new SessionStore(mkdtempSync(join(tmpdir(), "kiso-wake-e2e-")));
		const lease = await ledger.openLease({ store, sessionId: "wake-run", sources: [{ kind: "work-state" }, { kind: "handoff" }], wake: { permission: "default" } });
		expect(lease.wakeInput).toBeDefined();

		// the session runs with the wake as the runtime's first input
		const faux = createFauxProvider([{ events: [{ type: "text_delta", text: "The build is green." }, { type: "stop", reason: "end_turn" }] }] as never);
		const requests: { messages: readonly unknown[] }[] = [];
		const adapter = { stream: (o: { messages: readonly unknown[] }) => (requests.push(o), faux.stream(o as never)) };
		const agent = createAgent({ model: "faux", store, tools: [], adapter: adapter as never, systemPrompt: "you are a test agent" });
		const session = await agent.session({ id: "wake-run" });
		const { content, source, via } = lease.wakeInput!;
		for await (const _ of session.run(content, { source, via })) void _;

		const events: Event[] = store.load("wake-run").map((r) => r.event);
		expect(events[0]!.type).toBe("context_bootstrap");
		const input = events[1]!;
		expect(input).toMatchObject({ type: "user_input", source: "system", via: { kind: "wake", workId: "w1", cause: "task-terminal" } });
		expect(isRuntimeInput(input as never), "core reads it as the runtime's").toBe(true);
		const first = requests[0]!.messages as { role: string; content: string }[];
		expect(first[0]!.content).toContain("Why this session woke");
		expect(first[1]!.content).toMatch(/^Wake: task-terminal/);

		// evidence from the run, then the work completes
		const answer = events.find((e) => e.type === "text_delta")!;
		await ledger.addEvidence({ criterionIds: ["green"], ref: { log: { owner: "session/wake-run", seq: answer.seq } } });
		await ledger.releaseLease({ result: "completed-turn", finalSessionSeq: events.at(-1)!.seq });
		await ledger.complete("build-7 passed");

		const { commitment, problems } = ledger.view();
		expect(problems).toEqual([]);
		expect(commitment.status).toBe("completed");
		expect(commitment.pendingWakes).toEqual([]);
		expect(commitment.completion.agent).toEqual({ met: 1, required: 1 });
	});
});
