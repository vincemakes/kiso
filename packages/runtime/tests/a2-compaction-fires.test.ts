/**
 * ADR-0055 Amendment 2, decision 2 — the SHRINK INVARIANT. A fire is kept
 * only if it removes at least what it writes (post ≤ pre − summary, all
 * chars/4 estimates). A checkpoint that fails it is discarded: nothing is
 * appended, the run continues on the pre-compaction context, the failure
 * counts toward the rest after three (Amendment 4), and the notice
 * carries sizes only, never the checkpoint's text.
 *
 * The healthy side is the existing a1b-tiers suite: every fire there must
 * still land, so a margin that rejected a real replacing fire goes red
 * there.
 */

import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createFauxProvider, type FauxScript } from "@vincemakes/kiso-evals";
import { defineTool, SUMMARY_FRAMING, type Adapter, type Message, type StreamOptions } from "@vincemakes/kiso-core";
import { createAgent, SessionStore } from "../src/index.js";
import { SUMMARY_IN_BAND } from "../src/summarize.js";
import { outputReserve, UNKNOWN_MAX_OUTPUT } from "../src/compaction-policy.js";
import { lookupModelMetadata } from "../src/provider/metadata.js";

const VALID_SUMMARY = ["## Goal", "g", "## Constraints", "c", "## User requests", "u", "## Files and changes", "f", "## Errors and fixes", "none", "## Current work", "w", "## Next steps", "n"].join("\n");
/** A complete checkpoint (it passes validation) that is far larger than
 *  anything it could cover: ~60k tokens by chars/4. */
const BLOATED = `${VALID_SUMMARY}\n${"restated detail ".repeat(15_000)}`;
const BIG = "line of source text\n".repeat(2_000); // 40k chars, ~10k tokens

const readFile = defineTool({
	name: "read_file",
	description: "read",
	parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
	execute: async () => ({ content: BIG, isError: false }),
});

/** Settled read rounds of ~10k tokens each (five by default), inside one user turn. */
async function seed(store: SessionStore, rounds = 5): Promise<void> {
	let seq = 0;
	await store.append("s", "r1", { seq: seq++, type: "user_input", content: "work through the repo" });
	for (let i = 0; i < rounds; i++) {
		await store.append("s", "r1", { seq: seq++, type: "tool_call_end", callId: `s${i}`, name: "read_file", input: { path: `f${i}.ts` } });
		await store.append("s", "r1", { seq: seq++, type: "stop", reason: "tool_use" });
		await store.append("s", "r1", { seq: seq++, type: "tool_result", callId: `s${i}`, content: BIG, isError: false });
	}
	await store.append("s", "r1", { seq: seq++, type: "text_delta", text: "read them all" });
	await store.append("s", "r1", { seq: seq++, type: "stop", reason: "end_turn" });
	await store.append("s", "r1", { seq: seq++, type: "terminal", outcome: { kind: "completed" } });
}

const usage = (inputTokens: number) => ({ type: "usage" as const, inputTokens, outputTokens: 200, cacheRead: inputTokens - 100, cacheWrite: null, known: true });
const call = (callId: string, billed: number) => ({
	events: [{ type: "tool_call_end" as const, callId, name: "read_file", input: { path: `${callId}.ts` } }, usage(billed), { type: "stop" as const, reason: "tool_use" as const }],
});
const say = (text: string) => ({ events: [{ type: "text_delta" as const, text }, { type: "stop" as const, reason: "end_turn" as const }] });

interface Discard { readonly reason: string; readonly pre: number; readonly post: number; readonly summary: number }

interface RunOptions {
	readonly windowTokens?: number;
	/** Sets the output reserve explicitly (the faux model has no registry row). */
	readonly maxTokens?: number;
	readonly seedRounds?: number;
	readonly maxRetries?: number;
	/** The CLI's statedWindow: null = the tiers run on a fallback. Absent = windowTokens is stated. */
	readonly statedWindow?: number | null;
}

async function runWith(script: FauxScript, options: RunOptions = {}) {
	const dir = mkdtempSync(join(tmpdir(), "kiso-a2-fires-"));
	const store = new SessionStore(dir);
	await seed(store, options.seedRounds);
	const faux = createFauxProvider(script);
	const requests: StreamOptions[] = [];
	const adapter = { stream: (opts: StreamOptions) => (requests.push(opts), faux.stream(opts)) } as Adapter;
	const discards: Discard[] = [];
	const agent = createAgent({
		model: "faux",
		store,
		tools: [readFile],
		adapter,
		systemPrompt: "you are a test agent",
		...(options.maxTokens !== undefined ? { maxTokens: options.maxTokens } : {}),
		...(options.maxRetries !== undefined ? { maxRetries: options.maxRetries } : {}),
		contextPolicy: {
			tiers: {
				windowTokens: options.windowTokens ?? 200_000,
				onDiscard: (info) => discards.push(info),
				...(options.statedWindow !== undefined ? { statedWindow: () => options.statedWindow ?? null } : {}),
			},
		},
	});
	const session = await agent.session({ id: "s" });
	for await (const _ of session.run("continue")) {
		// the run lands in the log and the store
	}
	const ledger = readFileSync(join(dir, "traces", "s.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>);
	return { requests, discards, ledger, events: store.load("s").map((r) => r.event) };
}

const isSummaryCall = (r: StreamOptions): boolean => {
	const last = r.messages.at(-1) as Message | undefined;
	return last?.role === "user" && last.content === SUMMARY_IN_BAND;
};
const carriesSummary = (r: StreamOptions): boolean => r.messages.some((m) => m.role === "user" && typeof m.content === "string" && m.content.startsWith(SUMMARY_FRAMING));

describe("A2 — a checkpoint that does not shrink the context is discarded", () => {
	it("nothing appended, the run continues on the pre-fire context, the notice carries sizes only", async () => {
		const { requests, discards, ledger, events } = await runWith([call("c1", 155_000), say(BLOATED), say("done")]);
		// the summary call happened (it was paid) — request #2
		expect(requests.filter(isSummaryCall)).toHaveLength(1);
		// …and nothing it wrote reached the log or the next request
		expect(events.filter((e) => e.type === "summarized")).toHaveLength(0);
		const [first, , next] = requests;
		expect(carriesSummary(next!)).toBe(false);
		expect(JSON.stringify(next!.messages.slice(0, first!.messages.length))).toBe(JSON.stringify(first!.messages));
		expect(next!.messages).toHaveLength(first!.messages.length + 2); // the call and its result
		// the notice: one discard, numbers only, the margin violated
		expect(discards).toHaveLength(1);
		const d = discards[0]!;
		expect(d.reason).toBe("trigger");
		expect(Object.values(d).every((v) => typeof v === "number" || v === "trigger")).toBe(true);
		expect(d.pre - d.post).toBeLessThan(d.summary);
		// the ledger still records the paid call, marked discarded
		expect(ledger.filter((l) => l.kind === "summary")).toEqual([expect.objectContaining({ reason: "trigger", path: "in-band", discarded: "no-shrink" })]);
		expect(events.some((e) => e.type === "terminal" && (e.outcome as { kind: string }).kind === "completed")).toBe(true);
	});

	it("no-shrink failures rest compaction too — after three, no fourth summary is paid for", async () => {
		// window 200K with a stated 32K reserve: the trigger is 100K, Max 158K.
		// Each round is billed past the trigger, under Max; every checkpoint is bloated.
		const { requests, discards, events } = await runWith(
			[call("c1", 125_000), say(BLOATED), call("c2", 126_000), say(BLOATED), call("c3", 127_000), say(BLOATED), call("c4", 128_000), say("done")],
			{ maxTokens: 32_000 },
		);
		expect(events.filter((e) => e.type === "summarized")).toHaveLength(0);
		expect(discards.map((d) => d.reason)).toEqual(["trigger", "trigger", "trigger"]);
		// three summary calls, not four: the fourth was resting
		expect(requests.filter(isSummaryCall)).toHaveLength(3);
		expect(events.some((e) => e.type === "terminal" && (e.outcome as { kind: string }).kind === "completed")).toBe(true);
	});
});

describe("A2 decision 4 — the output reserve is what the endpoint may grant", () => {
	const of = (maxOutputTokens: number | null) => ({ maxOutputTokens });
	it("maxTokens when kiso sends one, else the registry's max output, else 131,072 — never below the floor", () => {
		expect(outputReserve(undefined, undefined, 32_000)).toBe(UNKNOWN_MAX_OUTPUT);
		expect(outputReserve(undefined, of(null), 32_000)).toBe(131_072);
		expect(outputReserve(undefined, of(384_000), 32_000)).toBe(384_000);
		expect(outputReserve(64_000, of(384_000), 32_000)).toBe(64_000);
		expect(outputReserve(8_000, of(384_000), 32_000)).toBe(32_000);
	});

	it("a reserve measured at the endpoint comes before the registered output, and after maxTokens", () => {
		const measured = { maxOutputTokens: 384_000, outputReserve: { tokens: 131_072, asOf: "2026-12-16", source: "a probe" } };
		expect(outputReserve(undefined, measured, 32_000)).toBe(131_072);
		expect(outputReserve(200_000, measured, 32_000)).toBe(200_000);
	});

	it("DeepSeek's own endpoint reserves nothing (measured 2026-12-16): Max is 836K on V4.1 Flash, under its retired name too, and no other row moves", async () => {
		const DS = "https://api.deepseek.com";
		const maxOf = async (model: string, baseUrl: string, maxTokens?: number) => {
			const agent = createAgent({ model, baseUrl, store: new SessionStore(mkdtempSync(join(tmpdir(), "kiso-reserve-"))), tools: [], adapter: createFauxProvider([]), ...(maxTokens !== undefined ? { maxTokens } : {}), contextPolicy: { tiers: { windowTokens: 1_000_000 } } });
			return (await agent.session({ id: "s" })).compaction()!.max;
		};
		expect(await maxOf("deepseek-flash", DS)).toBe(836_928);
		expect(await maxOf("deepseek-v4-flash", DS)).toBe(836_928);
		expect(await maxOf("deepseek-flash", DS, 300_000)).toBe(668_000);
		expect(await maxOf("deepseek-v4-pro", DS)).toBe(584_000);
		expect(lookupModelMetadata("deepseek-flash", DS)?.capabilities.maxOutputTokens).toBe(384_000); // the vendor's figure stays
	});
});

/** d7aa's last failure, verbatim: a 500 with no text anyone could classify. */
const FAIL_500 = { events: [{ type: "fail" as const, code: "api_5xx", status: 500, retryable: true, message: "[deepseek] request failed: 500 Internal server error" }] };
const terminalError = (events: readonly { type: string }[]) =>
	(events.filter((e) => e.type === "terminal").at(-1) as { outcome: { kind: string; error?: { code: string; message: string } } } | undefined)?.outcome;

describe("A2 decision 3, as Amendment 4 narrows it: a server error near the limit is retried twice, then read as overflow", () => {
	// 1,048,576 with a 131,072 reserve and the 32,000 margin: Max is 885,504
	const WIDE = { windowTokens: 1_048_576, seedRounds: 0 } as const;

	it("d7aa's shape: a bare 500 on a request past Max is sent three times, never ten, and ends as context_overflow", async () => {
		const { requests, events } = await runWith([call("c1", 1_040_000), FAIL_500, FAIL_500, FAIL_500, say("never asked")], { ...WIDE });
		const outcome = terminalError(events);
		expect(outcome?.error?.code).toBe("context_overflow");
		expect(requests).toHaveLength(4); // the turn, then one send and two retries
	});

	it("one passing 500 past Max is only retried: no overflow, no compaction, the run completes", async () => {
		const { requests, events } = await runWith([call("c1", 1_040_000), FAIL_500, say("done")], { ...WIDE });
		expect(terminalError(events)?.kind).toBe("completed");
		expect(requests).toHaveLength(3);
		expect(events.filter((e) => e.type === "summarized")).toHaveLength(0);
	});

	it("a smaller retry budget is respected: with one retry the second failure is the overflow", async () => {
		const { requests, events } = await runWith([call("c1", 1_040_000), FAIL_500, FAIL_500, FAIL_500], { ...WIDE, maxRetries: 1 });
		expect(terminalError(events)?.error?.code).toBe("context_overflow");
		expect(requests).toHaveLength(3);
	});

	it("a small window with no stated output: a 500 at 1,000 tokens keeps its retries (the belt was always armed there)", async () => {
		const { requests, events } = await runWith([call("c1", 1_000), FAIL_500, say("done")], { windowTokens: 128_000, seedRounds: 0 });
		expect(terminalError(events)?.kind).toBe("completed");
		expect(requests).toHaveLength(3);
	});

	it("a refused sign-in or a rate limit past Max stays what it is", async () => {
		const unauthorised = { events: [{ type: "fail" as const, code: "invalid_request", status: 401, retryable: false, message: "bad key" }] };
		const { requests, events } = await runWith([call("c1", 1_040_000), unauthorised], WIDE);
		expect(terminalError(events)?.error?.code).toBe("invalid_request");
		expect(requests).toHaveLength(2);
	});

	it("the 200K fallback never arms it: with no stated window the same 500 keeps its retries", async () => {
		const { requests, events } = await runWith([call("c1", 1_040_000), FAIL_500, FAIL_500, FAIL_500], { ...WIDE, statedWindow: null, maxRetries: 2 });
		expect(terminalError(events)?.error?.code).toBe("api_5xx");
		expect(requests).toHaveLength(4);
	});

	it("below Max a bare 5xx keeps its retries", async () => {
		const { requests, events } = await runWith([call("c1", 300_000), FAIL_500, FAIL_500, FAIL_500], { ...WIDE, maxRetries: 2 });
		expect(terminalError(events)?.error?.code).toBe("api_5xx");
		expect(requests).toHaveLength(4);
	});
});
