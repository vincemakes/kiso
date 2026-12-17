/**
 * ADR-0055 Amendment 4: one trigger, where the person put it, read at each
 * request; no second compaction without growth; a rest after three failures
 * instead of an end; and a conversation too long for the model it moved to.
 *
 * A 200K window with no stated output: Auto and Max are both 100K, one step
 * of growth is 10K. Bills move the context, so a script decides every fire.
 */
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createFauxProvider, type FauxScript } from "@vincemakes/kiso-evals";
import { defineTool, type Adapter, type Event, type Message, type StreamOptions } from "@vincemakes/kiso-core";
import { createAgent, SessionStore } from "../src/index.js";
import { SUMMARY_IN_BAND, SUMMARY_PROMPT } from "../src/summarize.js";

const VALID = ["## Goal", "g", "## Constraints", "c", "## User requests", "u", "## Files and changes", "f", "## Errors and fixes", "none", "## Current work", "w", "## Next steps", "n"].join("\n");
const BLOATED = `${VALID}\n${"restated detail ".repeat(15_000)}`;
const BIG = "line of source text\n".repeat(2_000); // ~10k tokens

const readFile = defineTool({
	name: "read_file",
	description: "read",
	parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
	execute: async ({ path }: { path: string }) => ({ content: path.startsWith("half") ? BIG.slice(0, 20_000) : BIG, isError: false }),
});

type Unnumbered<E> = E extends Event ? Omit<E, "seq"> : never;
/** The log of a finished conversation, as the store writes it, put down in one write: one append an event is one disk flush each, which on a slow machine took most of a test's time. */
function seed(dir: string, rounds: number, text = BIG): void {
	const events: Event[] = [{ seq: 0, type: "user_input", content: "work through the repo" }];
	const add = (event: Unnumbered<Event>): void => void events.push({ seq: events.length, ...event } as Event);
	for (let i = 0; i < rounds; i++) {
		add({ type: "tool_call_end", callId: `s${i}`, name: "read_file", input: { path: `f${i}.ts` } });
		add({ type: "stop", reason: "tool_use" });
		add({ type: "tool_result", callId: `s${i}`, content: text, isError: false });
	}
	add({ type: "text_delta", text: "read them all" });
	add({ type: "stop", reason: "end_turn" });
	add({ type: "terminal", outcome: { kind: "completed" } });
	writeFileSync(join(dir, "s.jsonl"), events.map((event) => `${JSON.stringify({ runId: "r1", ts: 1, event })}\n`).join(""));
}

const usage = (inputTokens: number) => ({ type: "usage" as const, inputTokens, outputTokens: 0, cacheRead: inputTokens, cacheWrite: null, known: true });
/** One turn that reads a file; `billed` is the context it is billed for (its result adds ~10k). */
const turn = (callId: string, billed: number) => ({
	events: [{ type: "tool_call_end" as const, callId, name: "read_file", input: { path: `${callId}.ts` } }, usage(billed), { type: "stop" as const, reason: "tool_use" as const }],
});
const say = (text: string) => ({ events: [{ type: "text_delta" as const, text }, { type: "stop" as const, reason: "end_turn" as const }] });
const REFUSED = { events: [{ type: "fail" as const, code: "context_overflow", status: 400, retryable: false, message: "maximum context length exceeded" }] };

interface Options {
	readonly windowTokens?: number;
	readonly rounds?: number;
	readonly compactAt?: () => "auto" | "max" | number;
	readonly text?: string;
	readonly onDiscard?: () => void;
}

function recording(script: FauxScript): { adapter: Adapter; requests: StreamOptions[] } {
	const faux = createFauxProvider(script);
	const requests: StreamOptions[] = [];
	return { adapter: { stream: (opts: StreamOptions) => (requests.push(opts), faux.stream(opts)) } as Adapter, requests };
}

async function open(script: FauxScript, o: Options = {}) {
	const dir = mkdtempSync(join(tmpdir(), "kiso-one-trigger-"));
	seed(dir, o.rounds ?? 6, o.text);
	const store = new SessionStore(dir);
	const { adapter, requests } = recording(script);
	const tiers = { windowTokens: o.windowTokens ?? 200_000, ...(o.compactAt !== undefined ? { compactAt: o.compactAt } : {}), ...(o.onDiscard !== undefined ? { onDiscard: o.onDiscard } : {}) };
	const agent = createAgent({ model: "faux", store, tools: [readFile], adapter, systemPrompt: "you are a test agent", contextPolicy: { tiers } });
	const session = await agent.session({ id: "s" });
	const run = async (prompt = "continue") => {
		for await (const _ of session.run(prompt)) {
			// the run lands in the log and the store
		}
	};
	const ledger = () => {
		try {
			return readFileSync(join(dir, "traces", "s.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>).filter((l) => l.kind === "summary");
		} catch {
			return [];
		}
	};
	return { session, store, requests, run, ledger, events: () => store.load("s").map((r) => r.event) };
}

const lastText = (r: StreamOptions): string => {
	const last = r.messages.at(-1) as Message | undefined;
	return last?.role === "user" && typeof last.content === "string" ? last.content : "";
};
const inBand = (r: StreamOptions): boolean => lastText(r) === SUMMARY_IN_BAND;
const asText = (r: StreamOptions): boolean => r.systemPrompt === SUMMARY_PROMPT;
const outcome = (events: readonly { type: string }[]) => (events.filter((e) => e.type === "terminal").at(-1) as { outcome: { kind: string; error?: { code: string } } } | undefined)?.outcome;

describe("one trigger", () => {
	it("past it the next settled round compacts, whatever the round was", async () => {
		const s = await open([turn("c1", 95_000), say(VALID), say("done")]); // reading on after reading: no phase ends here
		await s.run();
		expect(s.ledger()).toEqual([expect.objectContaining({ reason: "trigger", path: "in-band" })]);
		expect(s.events().filter((e) => e.type === "summarized")).toHaveLength(1);
	});

	it("below it nothing happens", async () => {
		const s = await open([turn("c1", 80_000), say("done")]);
		await s.run();
		expect(s.ledger()).toEqual([]);
	});

	it("the choice is read at each request: lowered in the middle of a run, it applies to the next one", async () => {
		let at: "auto" | number = "auto";
		const s = await open([turn("c1", 250_000), turn("c2", 270_000), say(VALID), say("done")], { windowTokens: 1_000_000, rounds: 14, compactAt: () => at });
		const asked = s.requests;
		const push = asked.push.bind(asked);
		asked.push = (...r) => {
			if (asked.length === 1) at = 200_000; // the person picks it while the second request is out
			return push(...r);
		};
		await s.run();
		expect(asked.map(inBand)).toEqual([false, false, true, false]);
	});

	it("a number past the model's Max runs at Max, one below the least at the least", async () => {
		const high = await open([], { compactAt: () => 900_000 });
		expect(high.session.compaction()).toMatchObject({ at: 900_000, trigger: 100_000, max: 100_000 });
		const low = await open([], { windowTokens: 1_000_000, compactAt: () => 5 });
		expect(low.session.compaction()).toMatchObject({ trigger: 100_000, min: 100_000 });
	});
});

describe("no second compaction without progress", () => {
	it("still past the trigger after one: it waits until the context has grown by 5% of the window", async () => {
		const s = await open([
			turn("half0", 155_000), // 160k: past the trigger
			say(VALID),
			turn("half1", 161_000), // the first bill after it; with its result 166k, under one step of 10k
			turn("half2", 166_000), // 171k: one step is reached
			say(VALID),
			say("done"),
		], { rounds: 12, text: BIG.slice(0, 20_000) }); // rounds of 5k, so there is always one to cover
		await s.run();
		const kinds = s.requests.map((r) => (inBand(r) || asText(r) ? "summary" : "turn"));
		expect(kinds).toEqual(["turn", "summary", "turn", "turn", "summary", "turn"]);
		expect(s.events().filter((e) => e.type === "summarized")).toHaveLength(2);
	});

	it("a session opened again still knows it: the growth is read from the log", async () => {
		const s = await open([turn("half0", 155_000), say(VALID), { events: [{ type: "text_delta" as const, text: "ok" }, usage(161_000), { type: "stop" as const, reason: "end_turn" as const }] }], { rounds: 12, text: BIG.slice(0, 20_000) });
		await s.run();
		const { adapter, requests } = recording([turn("half1", 162_000), say("done")]);
		const again = await createAgent({ model: "faux", store: s.store, tools: [readFile], adapter, systemPrompt: "you are a test agent", contextPolicy: { tiers: { windowTokens: 200_000 } } }).session({ id: "s" });
		for await (const _ of again.run("go on")) {
			// the run lands in the log
		}
		expect(requests).toHaveLength(2);
	});
});

describe("past Max the one try wins over the wait for growth", () => {
	// a 1M window: Max is 836,928, one step is 50,000
	const wide = { windowTokens: 1_000_000, rounds: 30, compactAt: () => 780_000 };

	it("one compaction below Max, then past Max with less than a step of growth: it compacts once more, and only once", async () => {
		const s = await open(
			[
				turn("a", 780_000), // 790k: past the trigger, under Max
				say(VALID),
				turn("b", 800_000), // the first bill after it, 810k
				turn("c", 830_000), // 840k: past Max, 30k of growth
				say(VALID),
				turn("d", 831_000), // 841k: past Max still, no growth
				turn("e", 832_000),
				say("done"),
			],
			wide,
		);
		await s.run();
		expect(s.requests.map((r) => (inBand(r) ? "summary" : "turn"))).toEqual(["turn", "summary", "turn", "turn", "summary", "turn", "turn", "turn"]);
	});

	it("when that one frees too little the person is told, and it is not tried again", async () => {
		let told = 0;
		const s = await open([turn("a", 780_000), say(VALID), turn("b", 800_000), turn("c", 830_000), say(BLOATED), turn("d", 831_000), turn("e", 832_000), say("done")], { ...wide, onDiscard: () => (told += 1) });
		await s.run();
		expect(s.requests.filter(inBand)).toHaveLength(2);
		expect(told).toBe(1);
		expect(s.events().filter((e) => e.type === "summarized")).toHaveLength(1);
	});

	it("a refusal is still answered after that", async () => {
		const s = await open([turn("a", 780_000), say(VALID), turn("b", 800_000), turn("c", 830_000), say(BLOATED), REFUSED, say(VALID), say("done")], wide);
		await s.run();
		expect(s.ledger().map((l) => l.reason)).toEqual(["trigger", "trigger", "overflow"]);
		expect(outcome(s.events())?.kind).toBe("completed");
	});
});

describe("three failed summaries rest compaction, they do not end it", () => {
	const failing = (from: number, step: number, n: number): FauxScript => Array.from({ length: n }, (_, i) => [turn(`f${i}`, from + i * step), say(BLOATED)]).flat();

	it("after three, not at the next request; after 5% of growth, once more, and a good one is kept", async () => {
		const s = await open(
			[
				...failing(710_000, 1_000, 3), // 720k, 721k, 722k: three paid failures
				turn("r1", 713_000), // 723k: resting
				turn("r2", 714_000), // 724k: resting
				turn("r3", 765_000), // 775k: 50k past the last failure
				say(VALID),
				say("done"),
			],
			{ windowTokens: 1_000_000, rounds: 14 },
		);
		await s.run();
		expect(s.requests.filter(inBand)).toHaveLength(4);
		expect(s.events().filter((e) => e.type === "summarized")).toHaveLength(1);
		expect(outcome(s.events())?.kind).toBe("completed");
	});

	it("past Max it gets one last try at once, and only one", async () => {
		// Max is 1,000,000 - 131,072 - 32,000 = 836,928
		const s = await open(
			[
				...failing(800_000, 1_000, 3),
				turn("r1", 803_000), // 813k: resting
				turn("m1", 830_000), // 840k: past Max, 28k of growth only
				say(BLOATED), // the last try fails too
				turn("m2", 831_000), // past Max still: no more
				say("done"),
			],
			{ windowTokens: 1_000_000, rounds: 14 },
		);
		await s.run();
		expect(s.requests.filter(inBand)).toHaveLength(4);
		expect(outcome(s.events())?.kind).toBe("completed");
	});
});

describe("a conversation longer than the model it moved to", () => {
	const answer = (billed: number) => ({ events: [{ type: "text_delta" as const, text: "ok" }, usage(billed), { type: "stop" as const, reason: "end_turn" as const }] });

	it("the new model is never asked to read it whole: the summary is asked on text, in parts, before the first request", async () => {
		const big = await open([answer(900_000)], { windowTokens: 1_000_000, rounds: 60, text: "a line of plain source text here\n".repeat(400), compactAt: () => "max" });
		await big.run();
		const small = recording([say(VALID), say(VALID.replace("g\n", "the second part\n")), say(VALID), say(VALID), say("done"), say("done")]);
		big.session.setModelBinding({ adapter: small.adapter, model: "small", contextWindow: 32_000 });
		await big.run("go on");
		const asked = small.requests;
		expect(asked.filter(inBand)).toEqual([]);
		const parts = asked.filter(asText);
		expect(parts.length).toBeGreaterThan(1);
		for (const p of parts) expect(lastText(p).length / 4).toBeLessThan(24_000); // each leaves the window room for its answer
		expect(lastText(parts[0]!)).not.toContain("[previous checkpoint");
		expect(lastText(parts[1]!)).toContain("[previous checkpoint");
		// every covered round is in one part or another, its result cut short
		const all = parts.map(lastText).join("\n");
		for (let i = 0; i < 50; i++) expect(all).toContain(`"f${i}.ts"`);
		expect(all).toContain("more chars truncated");
		// one checkpoint, and then the person's turn on a context that fits
		expect(big.events().filter((e) => e.type === "summarized")).toHaveLength(1);
		expect(outcome(big.events())?.kind).toBe("completed");
		// each part was paid for, and each is in the ledger
		const lines = big.ledger();
		expect(lines).toHaveLength(parts.length);
		expect(lines.map((l) => l.part)).toEqual([...parts.slice(1).map((_, i) => i + 1), undefined]);
	});

	/** The long conversation, moved to a 32K model that answers by `answerTo` (the n-th text request). */
	const moved = async (answerTo: (n: number) => FauxScript[number]) => {
		const big = await open([answer(900_000)], { windowTokens: 1_000_000, rounds: 60, text: "a line of plain source text here\n".repeat(400), compactAt: () => "max" });
		await big.run();
		const requests: StreamOptions[] = [];
		const adapter = {
			stream: (opts: StreamOptions) => {
				requests.push(opts);
				return createFauxProvider([asText(opts) ? answerTo(requests.filter(asText).length) : say("done")]).stream(opts);
			},
		} as Adapter;
		big.session.setModelBinding({ adapter, model: "small", contextWindow: 32_000 });
		return { ...big, old: big.requests, requests };
	};
	const paid = { events: [{ type: "text_delta" as const, text: VALID }, usage(20_000), { type: "stop" as const, reason: "end_turn" as const }] };
	const broken = { events: [{ type: "text_delta" as const, text: "no headings" }, { type: "stop" as const, reason: "end_turn" as const }] };

	it("a part that fails leaves the log as it was, and the parts already paid for are in the ledger", async () => {
		const s = await moved((n) => (n === 2 ? broken : paid));
		await s.run("go on");
		expect(s.events().filter((e) => e.type === "summarized")).toEqual([]);
		expect(s.ledger()[0]).toMatchObject({ part: 1, unfinished: "failed", path: "serialized" });
		expect(s.ledger()[0]!.canonical).not.toBeNull();
	});

	it("an abort between two parts asks for no more of them, writes no checkpoint, and keeps the bill", async () => {
		const s = await moved(() => paid);
		const run = s.session.run("go on");
		const push = s.requests.push.bind(s.requests);
		s.requests.push = (...r) => {
			run.abort(); // while the first part is out; this adapter does not look at the signal
			return push(...r);
		};
		for await (const _ of run) {
			// the run lands in the log
		}
		expect(s.requests.filter(asText)).toHaveLength(1);
		expect(s.events().filter((e) => e.type === "summarized")).toEqual([]);
		expect(s.ledger()).toEqual([expect.objectContaining({ part: 1, unfinished: "aborted" })]);
		expect(outcome(s.events())?.kind).toBe("aborted");
	});

	it("the model it left is never asked again", async () => {
		const s = await moved(() => paid);
		const before = s.old.length;
		await s.run("go on");
		expect(s.old).toHaveLength(before);
		expect(s.requests.filter(asText).length).toBeGreaterThan(1);
		expect(s.requests.every((r) => r.model === "small")).toBe(true);
		expect(s.events().filter((e) => e.type === "summarized")).toHaveLength(1);
	});

	it("an endpoint that refuses the in-band summary as too long is asked again on text", async () => {
		const s = await open([turn("c1", 95_000), REFUSED, say(VALID), say("done")]);
		await s.run();
		expect(s.requests.filter(inBand)).toHaveLength(1);
		expect(s.requests.filter(asText)).toHaveLength(1);
		expect(s.ledger()).toEqual([expect.objectContaining({ path: "serialized" })]);
		expect(outcome(s.events())?.kind).toBe("completed");
	});
});
