/**
 * The loop, proven against fixtures and failure shapes. These are the tests
 * the loop was written to pass — the fixtures existed first (M0), red until
 * this file went green.
 */

import { describe, expect, it } from "vitest";
import { createFauxProvider, type FauxScript } from "@vincemakes/kiso-evals";
import type { Adapter } from "../src/protocol/adapter.js";
import type { Event, TerminalEvent } from "../src/protocol/events.js";
import type { Message } from "../src/protocol/messages.js";
import { defineTool, type Tool } from "../src/tools/tool.js";
import { ToolRegistry } from "../src/tools/registry.js";
import { loop, DEFAULT_MAX_TURNS } from "../src/kernel/loop.js";
import { projectMessages } from "../src/kernel/project.js";
import { terminalLies } from "@vincemakes/kiso-evals";
import { silentToolFailure } from "@vincemakes/kiso-evals";
import type { UserMessage } from "../src/index.js";
import { seeded } from "./helpers/seed.js";

async function run(
	script: FauxScript,
	registry: ToolRegistry,
	opts: Partial<Parameters<typeof loop>[0]> = {},
): Promise<readonly Event[]> {
	const events: Event[] = [];
	const user: UserMessage = { role: "user", content: "do this thing" };
	for await (const ev of loop({
		adapter: createFauxProvider(script),
		model: "faux-model",
		registry,
		log: seeded([user]),
		...opts,
	})) {
		events.push(ev);
	}
	return events;
}

function terminalOf(events: readonly Event[]): TerminalEvent {
	const t = events.filter((e) => e.type === "terminal");
	expect(t.length, "exactly one terminal event per run").toBe(1);
	return t[0]!;
}

const searchTool: Tool<{ query: string }> = defineTool({
	name: "web_search",
	description: "Search the web",
	parameters: { type: "object", properties: { query: { type: "string" } } },
	execute: async () => ({ content: "some results", isError: false }),
});

describe("loop", () => {
	it("converges on exactly one terminal event", async () => {
		const registry = new ToolRegistry();
		const events = await run([{ events: [{ type: "stop", reason: "end_turn" }] }], registry);
		expect(terminalOf(events).outcome).toEqual({ kind: "completed" });
	});

	it("yields events with monotonic seq (ADR-0002)", async () => {
		const registry = new ToolRegistry();
		const events = await run(
			[
				{
					events: [
						{ type: "text_start" },
						{ type: "text_delta", text: "hi" },
						{ type: "text_end" },
						{ type: "stop", reason: "end_turn" },
					],
				},
			],
			registry,
		);
		for (let i = 1; i < events.length; i++) {
			expect(events[i]!.seq).toBe(events[i - 1]!.seq + 1);
		}
	});

	it("executes a tool call and feeds the result back into history", async () => {
		const registry = new ToolRegistry();
		registry.register(searchTool);
		const events = await run(
			[
				{
					events: [
						{
							type: "tool_call_end",
							callId: "c1",
							name: "web_search",
							input: { query: "kiso" },
						},

				{ type: "stop", reason: "tool_use" }],
				},
				{ events: [{ type: "stop", reason: "end_turn" }] },
			],
			registry,
		);
		const results = events.filter((e) => e.type === "tool_result");
		expect(results).toHaveLength(1);
		expect(results[0]).toMatchObject({ callId: "c1", isError: false });
		expect(terminalOf(events).outcome).toEqual({ kind: "completed" });
	});

	it("surfaces tool errors with their kind — never a clean success (silent-tool-failure)", async () => {
		const registry = new ToolRegistry();
		registry.register(
			defineTool({
				...searchTool,
				execute: async () => ({
					content: "overloaded — try again",
					isError: true,
					errorKind: "transient" as const,
				}),
			}),
		);
		const events = await run(silentToolFailure.script, registry);
		const err = events.find((e) => e.type === "tool_result" && e.isError);
		expect(err).toBeDefined();
		expect(err).toMatchObject({ errorKind: "transient" });
		// The error must remain distinguishable in the SAME trajectory where
		// the model narrates success.
		expect(events.some((e) => e.type === "text_delta" && /successfully/.test(e.text))).toBe(true);
		expect(terminalOf(events).outcome).toEqual({ kind: "completed" });
	});

	it("terminal-lies: the loop never invents a delivery — completion is honest (no producers)", async () => {
		const registry = new ToolRegistry();
		const events = await run(terminalLies.script, registry);
		// Model claims delivery with zero producer calls; the loop must end
		// completed WITHOUT any tool_result — the claim stays a claim.
		expect(events.filter((e) => e.type === "tool_result")).toHaveLength(0);
		expect(terminalOf(events).outcome).toEqual({ kind: "completed" });
	});

	it("denies a tool call via onPreTool and reports precondition, not failure", async () => {
		const registry = new ToolRegistry();
		registry.register(searchTool);
		const events = await run(
			[
				{
					events: [
						{
							type: "tool_call_end",
							callId: "c1",
							name: "web_search",
							input: { query: "x" },
						},

				{ type: "stop", reason: "tool_use" }],
				},
				{ events: [{ type: "stop", reason: "end_turn" }] },
			],
			registry,
			{
				hooks: {
					onPreTool: async () => ({ action: "deny" as const, reason: "not allowed here" }),
				},
			},
		);
		const denied = events.find((e) => e.type === "tool_result");
		expect(denied).toMatchObject({ isError: true, errorKind: "precondition" });
	});

	it("executes the turn's calls CONCURRENTLY under the window, each fully ledgered (0.1.26)", async () => {
		// 0.1.26 (ADR-0024 Amd): the windowed parallel batching returned —
		// the calls launch at tool_call_end and run concurrently (window 4);
		// the ledger events land per call in deterministic order; the
		// projection re-orders the results by CALL order (the byte discipline).
		const order: string[] = [];
		// EC-1 (scheduler-timing class): the window is what this test
		// measures, so its tools declare `concurrency: "shared"`. Absence
		// now means EXCLUSIVE — an undeclared tool serializes behind the
		// FIFO barrier, which is the correct new default and is pinned
		// separately by ec1-effects.test.ts.
		const mk = (name: string): Tool =>
			defineTool({
				name,
				description: name,
				parameters: { type: "object", properties: {} },
				effects: { precommitSafe: true, concurrency: "shared" },
				execute: async () => {
					order.push(`${name}:start`);
					await new Promise((r) => setTimeout(r, name === "slow" ? 20 : 5));
					order.push(`${name}:end`);
					return { content: name, isError: false };
				},
			});
		const registry = new ToolRegistry();
		registry.register(mk("fast"));
		registry.register(mk("fast2"));
		registry.register(mk("slow"));

		const events = await run(
			[
				{
					events: [
						{ type: "tool_call_end", callId: "a", name: "fast", input: {} },
						{ type: "tool_call_end", callId: "b", name: "fast2", input: {} },
						{ type: "tool_call_end", callId: "c", name: "slow", input: {} },

				{ type: "stop", reason: "tool_use" }],
				},
				{ events: [{ type: "stop", reason: "end_turn" }] },
			],
			registry,
		);
		// Concurrency: all three STARTED before the first one ENDED — the
		// slow's start precedes the fast's end (the parallel overlap; a
		// serial executor could never interleave them this way).
		expect(order.indexOf("slow:start")).toBeLessThan(order.indexOf("fast:end"));
		expect(order.slice(0, 3).sort()).toEqual(["fast2:start", "fast:start", "slow:start"]);
		// Each call is still fully ledgered: started before its own result.
		const flow = events.filter((e) =>
			["tool_execution_started", "tool_execution_succeeded", "tool_result"].includes(e.type),
		);
		const perCall = new Map<string, string[]>();
		for (const e of flow) {
			const id = e.type === "tool_result" ? e.callId : (e as { callId: string }).callId;
			(perCall.get(id) ?? perCall.set(id, []).get(id)!).push(e.type);
		}
		for (const kinds of perCall.values()) {
			expect(kinds).toEqual(["tool_execution_started", "tool_execution_succeeded", "tool_result"]);
		}
		// The projection orders the results by CALL order, whatever the
		// completion interleaving (the byte discipline): a, b, c — the tool messages
		// follow the assistant's tool_use blocks.
		const messages = projectMessages(events);
		const toolMsgs = messages.filter((m) => m.role === "tool");
		expect(toolMsgs.map((m) => m.callId)).toEqual(["a", "b", "c"]);
	});

	it("stops at maxTurns with an honest terminal", async () => {
		const registry = new ToolRegistry();
		registry.register(searchTool);
		const events = await run(
			[
				{
					events: [
						{ type: "tool_call_end", callId: "c1", name: "web_search", input: {} },

				{ type: "stop", reason: "tool_use" }],
				},
				{
					events: [
						{ type: "tool_call_end", callId: "c2", name: "web_search", input: {} },

				{ type: "stop", reason: "tool_use" }],
				},
				{
					events: [
						{ type: "tool_call_end", callId: "c3", name: "web_search", input: {} },

				{ type: "stop", reason: "tool_use" }],
				},
			],
			registry,
			{ maxTurns: 2 },
		);
		expect(terminalOf(events).outcome).toEqual({ kind: "max_turns", turns: 2 });
	});

	it("retries a retryable adapter error inside the loop, then completes (ADR-0005)", async () => {
		const registry = new ToolRegistry();
		let calls = 0;
		const flakyAdapter: Adapter = {
			stream: async function* () {
				calls += 1;
				if (calls === 1) {
					throw {
						code: "overloaded" as const,
						status: 529,
						retryable: true,
						message: "overloaded",
					};
				}
				yield { seq: 0, type: "stop" as const, reason: "end_turn" as const };
			},
		};
		const events: Event[] = [];
		const user: UserMessage = { role: "user", content: "hi" };
		for await (const ev of loop({
			adapter: flakyAdapter,
			model: "faux",
			registry,
			log: seeded([user]),
			maxRetries: 2,
		})) {
			events.push(ev);
		}
		expect(calls).toBe(2);
		expect(terminalOf(events).outcome).toEqual({ kind: "completed" });
	});

	it("gives up after retries and reports a structured terminal error", async () => {
		const registry = new ToolRegistry();
		const failingAdapter: Adapter = {
			stream: async function* () {
				throw {
					code: "overloaded" as const,
					status: 529,
					retryable: true,
					message: "overloaded",
				};
			},
		};
		const events: Event[] = [];
		const user: UserMessage = { role: "user", content: "hi" };
		for await (const ev of loop({
			adapter: failingAdapter,
			model: "faux",
			registry,
			log: seeded([user]),
			maxRetries: 1,
		})) {
			events.push(ev);
		}
		const terminal = terminalOf(events);
		expect(terminal.outcome).toMatchObject({
			kind: "error",
			error: { code: "overloaded", retryable: true },
		});
	});
});

/**
 * R3e — there is NO DEFAULT turn limit.
 *
 * The incident: a real session read a doc, listed a directory, read four
 * files and ran four commands — 43 calls — and stopped at 20 turns,
 * mid-task, in silence. The 20 was hardcoded at the CLI's front door on
 * 2026-08-03 with no stated reason and no way to change it, and the
 * kernel's own default underneath it was 10. A guardrail written for
 * "you set it running and walked away" was firing on someone sitting at
 * the keyboard, where esc, the context window and the balance already
 * bound the run.
 *
 * What is retired is the DEFAULT. The mechanism stays and these gates
 * hold both halves: an unbounded run is unbounded, and a caller that
 * asks for a bound still gets one, with the same honest terminal.
 */
describe("R3e — the turn limit is opt-in", () => {
	/** a script that would blow any small default: 12 tool turns, then text */
	const longScript = [
		...Array.from({ length: 12 }, (_, i) => ({
			events: [{ type: "tool_call_end", callId: `c${i}`, name: "web_search", input: {} }, { type: "stop", reason: "tool_use" }],
		})),
		{ events: [{ type: "text_delta", text: "done" }, { type: "stop", reason: "end_turn" }] },
	] as never;

	it("no maxTurns → the run finishes on its own terms, however many turns it takes", async () => {
		const registry = new ToolRegistry();
		registry.register(searchTool);
		const events = await run(longScript, registry, {});
		const terminal = events.find((e) => e.type === "terminal") as { outcome: { kind: string } } | undefined;
		expect(terminal?.outcome.kind, "the run was cut short by a default nobody asked for").toBe("completed");
	});

	it("an EXPLICIT maxTurns still bounds the run, with the same honest terminal", async () => {
		const registry = new ToolRegistry();
		registry.register(searchTool);
		const events = await run(longScript, registry, { maxTurns: 3 });
		const terminal = events.find((e) => e.type === "terminal") as { outcome: { kind: string; turns?: number } } | undefined;
		expect(terminal?.outcome.kind).toBe("max_turns");
		expect(terminal?.outcome.turns).toBe(3);
	});

	it("DEFAULT_MAX_TURNS is unbounded — the constant says so, so nobody re-derives a number", async () => {
		expect(DEFAULT_MAX_TURNS).toBe(Number.POSITIVE_INFINITY);
	});
});
