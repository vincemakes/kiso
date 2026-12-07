/**
 * Recoverable History v1 (docs/recoverable-history.md): working context can
 * forget; session history does not disappear. Two end-to-end checks through
 * a real `createAgent` session and the real `recall` tool, with no
 * synthetic log builder:
 *
 * - an in-run compaction covers an early user line, and `recall` returns
 *   it with authority=user and `covered by #<the live checkpoint>`;
 * - a new agent on the same SessionStore root reopens the session, and
 *   `recall` finds a line written before the restart.
 */

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createFauxProvider, type FauxTurn } from "@vincemakes/kiso-evals";
import { defineTool, type Event } from "@vincemakes/kiso-core";
import { createAgent, SessionStore } from "../src/index.js";

const BIG = "line of source text\n".repeat(2_000); // 40k chars, ~10k tokens a read

const readFile = defineTool({
	name: "read_file",
	description: "read",
	parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
	execute: async () => ({ content: BIG, isError: false }),
});

/** A complete checkpoint (it passes validation) that does not restate the early line. */
const CHECKPOINT = ["## Goal", "g", "## Constraints", "c", "## User requests", "u", "## Files and changes", "f", "## Errors and fixes", "none", "## Current work", "w", "## Next steps", "n"].join("\n");

const say = (text: string): FauxTurn => ({ events: [{ type: "text_delta", text }, { type: "stop", reason: "end_turn" }] });
const read = (callId: string, billed?: number): FauxTurn =>
	({
		events: [
			{ type: "tool_call_end", callId, name: "read_file", input: { path: `${callId}.ts` } },
			...(billed !== undefined ? [{ type: "usage", inputTokens: billed, outputTokens: 200, cacheRead: billed - 100, cacheWrite: null, known: true }] : []),
			{ type: "stop", reason: "tool_use" },
		],
	}) as FauxTurn;
const recallCall = (callId: string, input: unknown): FauxTurn => ({ events: [{ type: "tool_call_end", callId, name: "recall", input }, { type: "stop", reason: "tool_use" }] }) as FauxTurn;

const recallResults = (events: readonly Event[]) =>
	events.filter((e): e is Extract<Event, { type: "tool_result" }> => e.type === "tool_result").filter((r) => r.callId.startsWith("rc")) as { callId: string; content: string; isError: boolean }[];

describe("Recoverable History v1: recall end to end", () => {
	it("after an in-run compaction, recall returns the covered early user line with covered by the live checkpoint", async () => {
		const store = new SessionStore(mkdtempSync(join(tmpdir(), "kiso-rh-compact-")));
		const early = "Use the brand colour K-17 for every banner";
		const agent = createAgent({
			model: "faux",
			store,
			tools: [readFile],
			recall: true,
			systemPrompt: "you are a test agent",
			contextPolicy: { tiers: { windowTokens: 200_000 } },
			adapter: createFauxProvider([
				// turn 1: the early line, then four reads of ~10k tokens each (more than the 20k tail keeps)
				read("s0"),
				read("s1"),
				read("s2"),
				read("s3"),
				say("read them all"),
				// turn 2: a round billed past hard (160k on a 200k window) fires; the checkpoint; then recall
				read("c1", 170_000),
				say(CHECKPOINT),
				recallCall("rc1", { query: "K-17" }),
				say("found it"),
			]),
		});
		const session = await agent.session({ id: "s" });
		for await (const _ of session.run(early)) void _;
		for await (const _ of session.run("continue with the banners")) void _;

		const events = session.log.all;
		const checkpoints = events.filter((e) => e.type === "summarized") as { seq: number; coversToSeq: number }[];
		expect(checkpoints).toHaveLength(1);
		const live = checkpoints[0]!;
		const userLine = events.find((e) => e.type === "user_input" && (e as { content: unknown }).content === early)!;
		// the compaction fired in the run and its checkpoint covers the early line
		expect(live.coversToSeq).toBeGreaterThanOrEqual(userLine.seq);
		// recall ran after the checkpoint
		const [result, ...rest] = recallResults(events);
		expect(rest).toHaveLength(0);
		expect(result!.isError).toBe(false);
		const resultSeq = events.find((e) => e.type === "tool_result" && (e as { callId: string }).callId === "rc1")!.seq;
		expect(resultSeq).toBeGreaterThan(live.seq);
		expect(result!.content).toContain(`#${userLine.seq} · user · authority=user · covered by #${live.seq} · matched 1/1\n${early}`);
		expect(events.some((e) => e.type === "terminal" && (e as { outcome: { kind: string } }).outcome.kind === "completed")).toBe(true);
		await agent.close();
	}, 30_000);

	it("after a cold resume on the same store root, recall finds a line written before the restart", async () => {
		const root = mkdtempSync(join(tmpdir(), "kiso-rh-resume-"));
		const before = "The staging deploy key is named harbour-9 and rotates every Tuesday";

		// process A: one turn, then the agent closes
		const agentA = createAgent({ model: "faux", store: new SessionStore(root), tools: [], recall: true, adapter: createFauxProvider([say("noted")]) });
		const sessionA = await agentA.session({ id: "s" });
		for await (const _ of sessionA.run(before)) void _;
		await agentA.close();

		// process B: a new agent and a new store on the same root reopen the session
		const agentB = createAgent({
			model: "faux",
			store: new SessionStore(root),
			tools: [],
			recall: true,
			adapter: createFauxProvider([recallCall("rc1", { query: "harbour-9" }), say("found it")]),
		});
		const sessionB = await agentB.session({ id: "s" });
		// the reopened session carries the pre-restart line before anything new runs
		const restored = sessionB.log.all.find((e) => e.type === "user_input" && (e as { content: unknown }).content === before);
		expect(restored).toBeDefined();
		for await (const _ of sessionB.run("which key did I mention earlier?")) void _;

		const [result, ...rest] = recallResults(sessionB.log.all);
		expect(rest).toHaveLength(0);
		expect(result!.isError).toBe(false);
		expect(result!.content).toContain("1 record contains at least one term;");
		expect(result!.content).toContain(`#${restored!.seq} · user · authority=user · matched 1/1\n${before}`);
		await agentB.close();
	});
});
