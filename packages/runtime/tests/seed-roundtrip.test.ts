/**
 * The seed encoding (`messagesToEvents`) lives in the runtime: the kernel takes
 * an already-seeded log. These are the lossless round-trip tests — runtime
 * encoder → core projection → the original messages — moved here from core's
 * tests, plus the migration proof for a host that used `loop({ messages })`.
 *
 * Everything is imported from the package's public root.
 */

import { describe, expect, it } from "vitest";
import { EventLog, ToolRegistry, loop, projectMessages, type Event, type Message } from "@vincemakes/kiso-core";
import { createFauxProvider } from "@vincemakes/kiso-evals";
import { messagesToEvents } from "../src/index.js";

describe("messagesToEvents / projectMessages round-trip", () => {
	const seed: readonly Message[] = [
		{ role: "user", content: "hello" },
		{
			role: "assistant",
			blocks: [
				{ type: "text", text: "let me look" },
				{ type: "tool_use", callId: "c1", name: "web_search", input: { query: "kiso" } },
			],
		},
		{ role: "tool", callId: "c1", content: "results", isError: false },
	];

	it("decodes exactly what it encoded (user / assistant / tool)", () => {
		expect(projectMessages(messagesToEvents(seed))).toEqual(seed);
	});

	it("is LOSSLESS: source, tags, image blocks, and text-block boundaries survive (Area 6)", () => {
		const rich: readonly Message[] = [
			{
				role: "user",
				content: [
					{ type: "text", text: "describe this" },
					{ type: "image", sourceType: "base64", data: "aGVsbG8=", mediaType: "image/png" },
				],
				source: "suggestion",
			},
			{
				role: "assistant",
				blocks: [
					{ type: "text", text: "first block" },
					{ type: "text", text: "second block" },
					{ type: "tool_use", callId: "c1", name: "web_search", input: { query: "k" } },
				],
				source: "model",
			},
			{ role: "tool", callId: "c1", content: "results", isError: false, source: "tool_result", tags: ["do-not-compact"] },
		];
		expect(projectMessages(messagesToEvents(rich))).toEqual(rich);
	});

	it("user input has an explicit event — reconstructable without the seed array", () => {
		const events = messagesToEvents([{ role: "user", content: "hi" }]);
		expect(events.some((e) => e.type === "user_input")).toBe(true);
		expect(projectMessages(events)).toEqual([{ role: "user", content: "hi" }]);
	});

	it("tool calls whose args failed to parse are dropped, not forged", () => {
		const events = messagesToEvents([{ role: "assistant", blocks: [{ type: "tool_use", callId: "c1", name: "x", input: {} }] }]);
		// The assistant message survives; a tool message with no result must not appear.
		expect(projectMessages(events)).toEqual([{ role: "assistant", blocks: [{ type: "tool_use", callId: "c1", name: "x", input: {} }] }]);
	});

	it("reasoning and rawInput survive: the original thinking event and the one input delta come back", () => {
		const withBoth: readonly Message[] = [
			{ role: "user", content: "go" },
			{
				role: "assistant",
				reasoning: "weighing it",
				blocks: [{ type: "tool_use", callId: "c1", name: "web_search", input: { query: "k" }, rawInput: '{"query":"k"}' }],
			},
			{ role: "tool", callId: "c1", content: "results", isError: false },
		];
		const events = messagesToEvents(withBoth);
		expect(events.some((e) => e.type === "thinking")).toBe(true);
		expect(events.filter((e) => e.type === "tool_call_input_delta")).toHaveLength(1);
		expect(projectMessages(events)).toEqual(withBoth);
	});
});

describe("D1: tool results carry full content blocks and tags", () => {
	it("a tool message with image blocks round-trips", () => {
		const seed: readonly Message[] = [
			{ role: "user", content: "look" },
			{ role: "assistant", blocks: [{ type: "tool_use", callId: "c1", name: "render", input: {} }] },
			{
				role: "tool",
				callId: "c1",
				content: [
					{ type: "text", text: "here is the chart:" },
					{ type: "image", sourceType: "base64", data: "cG5n", mediaType: "image/png" },
				],
				isError: false,
				tags: ["do-not-compact", "artifact"],
			},
		];
		expect(projectMessages(messagesToEvents(seed))).toEqual(seed);
	});
});

describe("D2: explicit assistant-message boundaries", () => {
	it("two ADJACENT assistant messages keep their boundary", () => {
		const seed: readonly Message[] = [
			{ role: "user", content: "go" },
			{ role: "assistant", blocks: [{ type: "text", text: "first reply" }], source: "model" },
			{ role: "assistant", blocks: [{ type: "text", text: "second reply" }], source: "model" },
			{ role: "user", content: "more" },
		];
		expect(projectMessages(messagesToEvents(seed))).toEqual(seed);
	});

	it("an EMPTY assistant message round-trips", () => {
		const seed: readonly Message[] = [
			{ role: "user", content: "go" },
			{ role: "assistant", blocks: [] },
			{ role: "user", content: "next" },
		];
		expect(projectMessages(messagesToEvents(seed))).toEqual(seed);
	});

	it("tool calls and text interleave across adjacent assistants", () => {
		const seed: readonly Message[] = [
			{ role: "user", content: "go" },
			{
				role: "assistant",
				blocks: [
					{ type: "text", text: "calling" },
					{ type: "tool_use", callId: "c1", name: "web_search", input: { query: "k" } },
				],
			},
			{ role: "tool", callId: "c1", content: "results", isError: false },
			{ role: "assistant", blocks: [{ type: "text", text: "done" }] },
		];
		expect(projectMessages(messagesToEvents(seed))).toEqual(seed);
	});

	it("a summarized projection re-encodes losslessly (the summary is an ordinary message to every consumer)", () => {
		const log = new EventLog();
		for (const [i, input] of ["r1", "r2", "r3"].entries()) {
			log.append({ type: "user_input", content: input });
			log.append({ type: "text_delta", text: `a${i + 1}` });
			log.append({ type: "text_end" });
		}
		log.append({ type: "summarized", coversToSeq: 5, summary: "S: rounds 1-2" });
		const projected = projectMessages(log.all);
		expect(projected.some((m) => JSON.stringify(m).includes("S: rounds 1-2"))).toBe(true);
		expect(projectMessages(messagesToEvents(projected))).toEqual(projected);
	});
});

describe("the migration from loop({ messages }): seed an EventLog, then loop", () => {
	it("a log seeded with messagesToEvents runs to a completed terminal and the model sees the seed", async () => {
		const seen: Message[][] = [];
		const inner = createFauxProvider([{ events: [{ type: "text_delta", text: "ok" }, { type: "stop", reason: "end_turn" }] }]);
		const adapter = {
			stream: (opts: Parameters<typeof inner.stream>[0]) => {
				seen.push([...opts.messages]);
				return inner.stream(opts);
			},
		};
		const log = new EventLog();
		for (const ev of messagesToEvents([{ role: "user", content: "What is 2+3?" }])) log.append(ev);
		const events: Event[] = [];
		for await (const ev of loop({ adapter, model: "faux", registry: new ToolRegistry(), log })) events.push(ev);
		expect(events.at(-1)).toMatchObject({ type: "terminal", outcome: { kind: "completed" } });
		expect(seen[0]).toEqual([{ role: "user", content: "What is 2+3?" }]);
	});
});
