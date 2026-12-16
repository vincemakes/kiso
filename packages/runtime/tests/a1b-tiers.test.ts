/**
 * ADR-0055 (A1b, Amendment 4) — the numbers for a window, the in-band
 * summary with its one fallback, the guarded prune, and overflow.
 *
 * The session gates run on a 200k window: one trigger at 100k, tail 20k. The context size is the §1a figure, so a
 * scripted usage event moves it; the seeded rounds give the boundary room
 * to keep a 20k tail.
 */

import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createFauxProvider, type FauxScript } from "@vincemakes/kiso-evals";
import { defineTool, projectMessages, type Adapter, type Message, type StreamOptions } from "@vincemakes/kiso-core";
import { createAgent, SessionStore } from "../src/index.js";
import { SUMMARY_IN_BAND, SUMMARY_PROMPT } from "../src/summarize.js";
import { breakEvenFactor, compactionFor, guardedPruneSeq, outputReserve, pruneBreaksEven, runsACheck } from "../src/compaction-policy.js";

describe("Amendment 4 — the numbers for a window", () => {
	const at = (window: number, output: number | null, choice?: "auto" | "max" | number) => compactionFor(window, outputReserve(undefined, { maxOutputTokens: output }, 32_000), choice);

	it("Auto is the smaller of 400K and half the window", () => {
		expect(at(1_000_000, 128_000)).toMatchObject({ trigger: 400_000, auto: 400_000 });
		expect(at(200_000, 64_000)).toMatchObject({ trigger: 100_000, auto: 100_000 });
		expect(at(128_000, null).trigger).toBe(64_000);
		expect(at(32_000, null).trigger).toBe(16_000);
	});
	it("Max is the window less the endpoint's reserve and the margin, never below half", () => {
		expect(at(1_000_000, 128_000, "max").trigger).toBe(840_000);
		expect(at(1_000_000, 384_000, "max").trigger).toBe(584_000);
		expect(at(1_048_576, null, "max").trigger).toBe(885_504); // the gateway that refused at 917,504 keeps 32,000 under it
		expect(at(200_000, 64_000, "max").trigger).toBe(126_000); // a small window's margin is 5%
		expect(at(200_000, null, "max").trigger).toBe(100_000); // half: there Auto and Max are one number
		expect(at(128_000, null, "max").trigger).toBe(64_000);
	});
	it("a number of one's own is held between the least and Max", () => {
		expect(at(1_000_000, 128_000, 300_000).trigger).toBe(300_000);
		expect(at(1_000_000, 128_000, 900_000).trigger).toBe(840_000);
		expect(at(1_000_000, 128_000, 20_000).trigger).toBe(100_000);
		expect(at(128_000, 16_000, 70_000).trigger).toBe(70_000);
		expect(at(128_000, 16_000, 10_000).trigger).toBe(64_000); // the least is half the window when that is less
	});
	it("one step is 5% of the window, and the tail is what it was", () => {
		expect(at(1_000_000, 128_000)).toMatchObject({ step: 50_000, tail: 100_000 });
		expect(at(200_000, 64_000)).toMatchObject({ step: 10_000, tail: 20_000 });
	});
});

describe("runsACheck (published; nothing in kiso asks it since Amendment 4)", () => {
	it.each(["npm test", "npm run test -- --watch=false", "NODE_ENV=test npx vitest run", "cd app && pytest -q", "timeout 60 go test ./...", "env CI=1 cargo test"])("%s is a check", (cmd) => {
		expect(runsACheck(cmd)).toBe(true);
	});
	it.each(["npm install", "ls -la", "npm testify", "cat pytest.ini", "git commit -m test"])("%s is not", (cmd) => {
		expect(runsACheck(cmd)).toBe(false);
	});
	it("the user's configured checks come first", () => {
		expect(runsACheck("npm run check", ["npm run check"])).toBe(true);
		expect(runsACheck("npm run check")).toBe(false);
	});
});

describe("A4(c) — a prune pays only if enough requests follow", () => {
	it("the factor comes from the price table: 49 at 0.15 / 0.003", () => {
		expect(breakEvenFactor(0.15, 0.003)).toBeCloseTo(49, 6);
		expect(breakEvenFactor(undefined, undefined)).toBe(49);
	});
	it("dropping 60k and re-sending 180k cold needs 147 requests", () => {
		expect(pruneBreaksEven(60_000, 180_000, 49, 150)).toBe(true);
		expect(pruneBreaksEven(60_000, 180_000, 49, 26)).toBe(false);
	});
	it("the guarded prune refuses when too few requests remain", () => {
		let seq = 0;
		const events: unknown[] = [];
		for (let i = 0; i < 8; i++) {
			events.push({ seq: seq++, type: "tool_call_end", callId: `r${i}`, name: "read_file", input: { path: `f${i}` } });
			events.push({ seq: seq++, type: "tool_result", callId: `r${i}`, content: "x".repeat(4_000), isError: false });
		}
		expect(guardedPruneSeq(events as never, 49, 1_000)).toBeDefined();
		expect(guardedPruneSeq(events as never, 49, 1)).toBeUndefined();
	});
});

// ── the session: the compaction point in a real run ────────────────────

const VALID_SUMMARY = ["## Goal", "g", "## Constraints", "c", "## User requests", "u", "## Files and changes", "f", "## Errors and fixes", "none", "## Current work", "w", "## Next steps", "n"].join("\n");
const BIG = "line of source text\n".repeat(2_000); // 40k chars, ~10k tokens

const readFile = defineTool({
	name: "read_file",
	description: "read",
	parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
	execute: async () => ({ content: BIG, isError: false }),
});
const shell = defineTool({
	name: "shell",
	description: "shell",
	parameters: { type: "object", properties: { command: { type: "string" } }, required: ["command"] },
	execute: async () => ({ content: "ok", isError: false }),
});

/** Five settled read rounds of ~10k tokens each, inside one user turn. */
async function seed(store: SessionStore): Promise<void> {
	let seq = 0;
	await store.append("s", "r1", { seq: seq++, type: "user_input", content: "work through the repo" });
	for (let i = 0; i < 5; i++) {
		await store.append("s", "r1", { seq: seq++, type: "tool_call_end", callId: `s${i}`, name: "read_file", input: { path: `f${i}.ts` } });
		await store.append("s", "r1", { seq: seq++, type: "stop", reason: "tool_use" });
		await store.append("s", "r1", { seq: seq++, type: "tool_result", callId: `s${i}`, content: BIG, isError: false });
	}
	await store.append("s", "r1", { seq: seq++, type: "text_delta", text: "read them all" });
	await store.append("s", "r1", { seq: seq++, type: "stop", reason: "end_turn" });
	await store.append("s", "r1", { seq: seq++, type: "terminal", outcome: { kind: "completed" } });
}

const usage = (inputTokens: number) => ({ type: "usage" as const, inputTokens, outputTokens: 200, cacheRead: inputTokens - 100, cacheWrite: null, known: true });
const call = (callId: string, name: string, input: Record<string, unknown>, billed: number) => ({
	events: [{ type: "tool_call_end" as const, callId, name, input }, usage(billed), { type: "stop" as const, reason: "tool_use" as const }],
});
const say = (text: string) => ({ events: [{ type: "text_delta" as const, text }, { type: "stop" as const, reason: "end_turn" as const }] });

/** Records every request the session sends — the summary calls included. */
function recording(script: FauxScript): { adapter: Adapter; requests: StreamOptions[] } {
	const faux = createFauxProvider(script);
	const requests: StreamOptions[] = [];
	return { adapter: { stream: (opts: StreamOptions) => (requests.push(opts), faux.stream(opts)) } as Adapter, requests };
}

async function runWith(script: FauxScript, prompt = "continue") {
	const dir = mkdtempSync(join(tmpdir(), "kiso-a1b-"));
	const store = new SessionStore(dir);
	await seed(store);
	const { adapter, requests } = recording(script);
	const agent = createAgent({ model: "faux", store, tools: [readFile, shell], adapter, systemPrompt: "you are a test agent", contextPolicy: { tiers: { windowTokens: 200_000 } } });
	const session = await agent.session({ id: "s" });
	for await (const _ of session.run(prompt)) {
		// the run lands in the log and the store
	}
	const ledger = (() => {
		try {
			return readFileSync(join(dir, "traces", "s.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>);
		} catch {
			return [];
		}
	})();
	return { store, requests, ledger, events: store.load("s").map((r) => r.event) };
}

const summaries = (ledger: Record<string, unknown>[]) => ledger.filter((l) => l.kind === "summary");

describe("A1b in a run — past the trigger, in-band", () => {
	it("at a settled round: ONE summary mid-run, in-band on the run's own prefix, then the run goes on", async () => {
		const { requests, ledger, events } = await runWith([call("c1", "read_file", { path: "x.ts" }, 155_000), say(VALID_SUMMARY), say("done")]);
		expect(events.filter((e) => e.type === "summarized")).toHaveLength(1);
		expect(summaries(ledger)).toEqual([expect.objectContaining({ reason: "trigger", path: "in-band" })]);
		// the summary call is request #2: the run's system prompt and tool
		// table, request #1's messages as a PREFIX, and the instruction last
		const [first, summary] = requests;
		expect(summary!.systemPrompt).toBe(first!.systemPrompt);
		expect(JSON.stringify(summary!.tools)).toBe(JSON.stringify(first!.tools));
		expect(JSON.stringify(summary!.messages.slice(0, first!.messages.length))).toBe(JSON.stringify(first!.messages));
		const last = summary!.messages.at(-1) as Message;
		expect(last.role === "user" && last.content).toBe(SUMMARY_IN_BAND);
		// the projection after it is well-formed: the summary opens, and
		// every tool call is followed by its own result
		const projected = projectMessages(events);
		expect(projected[0]!.role).toBe("user");
		for (let i = 0; i < projected.length; i++) {
			const m = projected[i]!;
			if (m.role !== "assistant") continue;
			const ids = m.blocks.filter((b) => b.type === "tool_use").map((b) => (b as { callId: string }).callId);
			ids.forEach((id, k) => expect((projected[i + 1 + k] as { callId?: string }).callId).toBe(id));
		}
		expect(events.some((e) => e.type === "terminal" && (e.outcome as { kind: string }).kind === "completed")).toBe(true);
	});
});

describe("A1b in a run — the E6 guard and its one fallback", () => {
	it("an in-band reply that calls a tool is rejected; the serialised form runs once and its checkpoint lands", async () => {
		const { requests, ledger, events } = await runWith([
			call("c1", "read_file", { path: "x.ts" }, 155_000),
			{ events: [{ type: "tool_call_end", callId: "bad", name: "read_file", input: { path: "y" } }, { type: "stop", reason: "tool_use" }] },
			say(VALID_SUMMARY),
			say("done"),
		]);
		expect(events.filter((e) => e.type === "summarized")).toHaveLength(1);
		expect(summaries(ledger)).toEqual([expect.objectContaining({ reason: "trigger", path: "serialized" })]);
		expect(requests[2]!.systemPrompt).toBe(SUMMARY_PROMPT);
	});
});

describe("A1b in a run — overflow recovers once", () => {
	it("the provider refuses the context: one summary, one retry, the run completes", async () => {
		const { events, ledger } = await runWith([
			{ events: [{ type: "fail", code: "context_overflow", status: 400, retryable: false, message: "maximum context length exceeded" }] },
			say(VALID_SUMMARY),
			say("done"),
		]);
		expect(summaries(ledger)).toEqual([expect.objectContaining({ reason: "overflow" })]);
		expect(events.some((e) => e.type === "terminal" && (e.outcome as { kind: string }).kind === "completed")).toBe(true);
	});
});
