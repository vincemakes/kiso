/**
 * round 6 — adapter wire-shape honesty: what actually leaves the adapter.
 *
 * 1. OpenAI base64 image blocks become REAL data URLs — never an empty
 *    string URL.
 * 2. OpenAI tool-result images reach the model: in the tool message on
 *    DeepSeek's API, else in one user message after the batch.
 * 3. A tool call whose id arrives late keeps ONE identity from start
 *    through delta to end; a call whose id never arrives gets the index
 *    fallback exactly once, at its end.
 * 4. OpenAI cached tokens are read from prompt_tokens_details — an absent
 *    value is null, never faked as 0.
 * 5. Anthropic emits an honest usage (known:false, nulls) before EVERY
 *    stop — including a degenerate message_stop with no delta.
 */

import { describe, expect, it } from "vitest";
import Anthropic from "@anthropic-ai/sdk";
import OpenAI from "openai";
import type { Adapter, Message, StreamOptions } from "@vincemakes/kiso-core";
import { createAnthropicAdapter } from "@vincemakes/kiso-provider-anthropic";
import { createOpenAICompatAdapter } from "@vincemakes/kiso-provider-openai";

async function drain(adapter: Adapter, opts: StreamOptions = OPTS): Promise<unknown[]> {
	const events: unknown[] = [];
	for await (const ev of adapter.stream(opts)) events.push(ev);
	return events;
}

function fakeOpenAI(params: { chunks?: unknown[]; onCreate?: (p: unknown) => void }) {
	return {
		chat: {
			completions: {
				create: async (p: unknown) => {
					params.onCreate?.(p);
					return {
						async *[Symbol.asyncIterator]() {
							for (const c of params.chunks ?? []) yield c;
						},
					};
				},
			},
		},
	} as unknown as OpenAI;
}

const CHUNK = (finish: string | null, delta: Record<string, unknown> = {}) => ({
	id: "x",
	object: "chat.completion.chunk",
	created: 0,
	model: "m",
	choices: [{ index: 0, delta, finish_reason: finish }],
});

const OPTS: StreamOptions = { model: "m", messages: [{ role: "user", content: "hi" }] };

describe("round 6: OpenAI images", () => {
	it("a base64 image becomes a REAL data URL — never an empty string URL", async () => {
		let seen: unknown;
		const adapter = createOpenAICompatAdapter(
			fakeOpenAI({
				chunks: [CHUNK("stop")],
				onCreate: (p) => {
					seen = p;
				},
			}),
		);
		await drain(adapter, {
			model: "m",
			messages: [
				{
					role: "user",
					content: [
						{ type: "text", text: "what is this" },
						{ type: "image", sourceType: "base64", data: "cG5nZGF0YQ==", mediaType: "image/png" },
					],
				},
			],
		});
		const messages = (seen as { messages: { content: { image_url?: { url?: string } }[] }[] }).messages;
		const urls = messages[0]!.content.filter((c) => c.image_url !== undefined).map((c) => c.image_url!.url);
		expect(urls).toEqual(["data:image/png;base64,cG5nZGF0YQ=="]);
		expect(urls.some((u) => u === "")).toBe(false);
	});

	it("a URL image passes the provider URL through", async () => {
		let seen: unknown;
		const adapter = createOpenAICompatAdapter(
			fakeOpenAI({
				chunks: [CHUNK("stop")],
				onCreate: (p) => {
					seen = p;
				},
			}),
		);
		await drain(adapter, {
			model: "m",
			messages: [
				{
					role: "user",
					content: [{ type: "image", sourceType: "url", url: "https://x/y.png" }],
				},
			],
		});
		const messages = (seen as { messages: { content: { image_url?: { url?: string } }[] }[] }).messages;
		const urls = messages[0]!.content.filter((c) => c.image_url !== undefined).map((c) => c.image_url!.url);
		expect(urls).toEqual(["https://x/y.png"]);
	});

	const BATCH: Message[] = [
		{ role: "assistant", blocks: [{ type: "tool_use", callId: "c1", name: "render", input: {} }, { type: "tool_use", callId: "c2", name: "note", input: {} }] },
		{ role: "tool", callId: "c1", isError: false, content: [{ type: "text", text: "chart:" }, { type: "image", sourceType: "base64", data: "cG5n", mediaType: "image/png" }] },
		{ role: "tool", callId: "c2", isError: false, content: "noted" },
		{ role: "user", content: "and?" },
	];
	const sent = async (baseURL: string | undefined): Promise<{ role: string; content: unknown }[]> => {
		let seen: unknown;
		const client = fakeOpenAI({ chunks: [CHUNK("stop")], onCreate: (p) => (seen = p) });
		await drain(createOpenAICompatAdapter(Object.assign(client, { baseURL })), { model: "m", messages: BATCH });
		return (seen as { messages: { role: string; content: unknown }[] }).messages;
	};
	const image = { type: "image_url", image_url: { url: "data:image/png;base64,cG5n" } };

	it("DeepSeek's own API takes a picture in the tool message", async () => {
		const messages = await sent("https://api.deepseek.com/v1");
		expect(messages.map((m) => m.role)).toEqual(["assistant", "tool", "tool", "user"]);
		expect(messages[1]!.content).toEqual([{ type: "text", text: "chart:" }, image]);
		expect(messages[2]!.content).toBe("noted");
	});

	it("every other route gets the pictures in one user message after the batch, naming the call", async () => {
		for (const baseURL of [undefined, "https://api.openai.com/v1", "https://api.commandcode.ai/provider/v1"]) {
			const messages = await sent(baseURL);
			expect(messages.map((m) => m.role)).toEqual(["assistant", "tool", "tool", "user", "user"]);
			expect(messages[1]!.content).toBe("chart:");
			expect(messages[3]!.content).toEqual([{ type: "text", text: "Picture from tool call c1:" }, image]);
			expect(messages[4]!.content).toEqual([{ type: "text", text: "and?" }]);
		}
	});
});

describe("round 6: late tool-call id keeps one identity", () => {
	it("start/delta/end all carry the REAL id when it arrives late", async () => {
		const adapter = createOpenAICompatAdapter(
			fakeOpenAI({
				chunks: [
					// First delta: arguments but NO id (compat behavior).
					CHUNK(null, { tool_calls: [{ index: 0, id: null, type: "function", function: { name: "web_search", arguments: '{"q":' } }] }),
					// Second delta: the id finally arrives, with more args.
					CHUNK(null, { tool_calls: [{ index: 0, id: "call_real_1", type: "function", function: { name: "web_search", arguments: '"kiso"}' } }] }),
					CHUNK("tool_calls"),
				],
			}),
		);
		const events = (await drain(adapter)) as { type: string; callId?: string }[];
		const start = events.find((e) => e.type === "tool_call_start");
		const deltas = events.filter((e) => e.type === "tool_call_input_delta");
		const end = events.find((e) => e.type === "tool_call_end");
		// ONE identity everywhere — never the index fallback.
		expect(start?.callId).toBe("call_real_1");
		expect(deltas.map((d) => d.callId)).toEqual(["call_real_1", "call_real_1"]);
		expect(end?.callId).toBe("call_real_1");
		// The buffered delta is NOT lost — the end parses the full JSON.
		const input = (end as unknown as { input: Record<string, unknown> }).input;
		expect(input).toEqual({ q: "kiso" });
	});

	it("a call whose id NEVER arrives adopts the fallback exactly once, at its end", async () => {
		const adapter = createOpenAICompatAdapter(
			fakeOpenAI({
				chunks: [
					CHUNK(null, { tool_calls: [{ index: 0, id: null, type: "function", function: { name: "web_search", arguments: "{}" } }] }),
					CHUNK("tool_calls"),
				],
			}),
		);
		const events = (await drain(adapter)) as { type: string; callId?: string }[];
		// No start/delta was ever emitted under a fallback identity.
		expect(events.some((e) => e.type === "tool_call_start")).toBe(false);
		expect(events.some((e) => e.type === "tool_call_input_delta")).toBe(false);
		const end = events.find((e) => e.type === "tool_call_end");
		expect(end?.callId).toBe("call_0");
	});
});

describe("round 6: real OpenAI cached tokens", () => {
	it("cacheRead reads prompt_tokens_details.cached_tokens — never faked as 0", async () => {
		const adapter = createOpenAICompatAdapter(
			fakeOpenAI({
				chunks: [
					{
						id: "x",
						object: "chat.completion.chunk",
						created: 0,
						model: "m",
						choices: [],
						usage: {
							prompt_tokens: 100,
							completion_tokens: 5,
							prompt_tokens_details: { cached_tokens: 80 },
						},
					},
					CHUNK("stop"),
				],
			}),
		);
		const events = (await drain(adapter)) as { type: string; cacheRead?: number | null; known?: boolean }[];
		const usage = events.find((e) => e.type === "usage");
		expect(usage).toMatchObject({ cacheRead: 80, inputTokens: 100, outputTokens: 5, known: true });
	});

	it("an absent cached-token report is null — not 0, not a lie", async () => {
		const adapter = createOpenAICompatAdapter(
			fakeOpenAI({
				chunks: [
					{
						id: "x",
						object: "chat.completion.chunk",
						created: 0,
						model: "m",
						choices: [],
						usage: { prompt_tokens: 10, completion_tokens: 2 },
					},
					CHUNK("stop"),
				],
			}),
		);
		const events = (await drain(adapter)) as { type: string; cacheRead?: number | null }[];
		const usage = events.find((e) => e.type === "usage");
		expect(usage?.cacheRead).toBeNull();
	});
});

describe("round 6: every Anthropic stop path is preceded by an honest usage", () => {
	it("a degenerate message_stop with no delta yields known:false usage BEFORE the error stop", async () => {
		const events = await drain(
			createAnthropicAdapter(
				{
					messages: {
						stream: () => ({
							async *[Symbol.asyncIterator]() {
								yield { type: "message_stop" }; // no delta, no usage
							},
						}),
					},
				} as unknown as Anthropic,
			),
		);
		const usage = events.find((e) => (e as { type?: string }).type === "usage") as {
			known?: boolean;
			inputTokens?: number | null;
		};
		expect(usage).toBeDefined();
		expect(usage.known).toBe(false);
		expect(usage.inputTokens).toBeNull();
		const stop = events.at(-1) as { type?: string; reason?: string };
		expect(stop).toMatchObject({ type: "stop", reason: "error" });
		// The usage strictly precedes the stop.
		expect(events.indexOf(usage)).toBeLessThan(events.indexOf(stop));
	});
});

describe("round 9: Anthropic usage-yielded vs usage-seen", () => {
	it("message_start with usage, then bare message_stop: an honest KNOWN usage precedes the stop", async () => {
		const events = (await drain(
			createAnthropicAdapter(
				{
					messages: {
						stream: () => ({
							async *[Symbol.asyncIterator]() {
								yield {
									type: "message_start",
									message: { usage: { input_tokens: 12, cache_read_input_tokens: 5, cache_creation_input_tokens: 7 } },
								};
								yield { type: "message_stop" }; // no delta
							},
						}),
					},
				} as unknown as Anthropic,
			),
		)) as { type: string; known?: boolean; inputTokens?: number | null; cacheRead?: number | null }[];
		const usage = events.filter((e) => e.type === "usage");
		expect(usage).toHaveLength(1);
		expect(usage[0]).toMatchObject({ known: true, inputTokens: 12, cacheRead: 5, cacheWrite: 7 });
		const stop = events.at(-1);
		expect(stop).toMatchObject({ type: "stop" });
		expect(events.indexOf(usage[0]!)).toBeLessThan(events.indexOf(stop!));
	});

	it("a normal message_delta yields the usage ONCE (received data is not re-emitted at the stop)", async () => {
		const events = (await drain(
			createAnthropicAdapter(
				{
					messages: {
						stream: () => ({
							async *[Symbol.asyncIterator]() {
								yield { type: "message_start", message: { usage: { input_tokens: 12 } } };
								yield { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "hi" } };
								yield { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 3 } };
								yield { type: "message_stop" };
							},
						}),
					},
				} as unknown as Anthropic,
			),
		)) as { type: string; known?: boolean }[];
		expect(events.filter((e) => e.type === "usage")).toHaveLength(1);
		const stop = events.at(-1);
		expect(stop).toMatchObject({ type: "stop", reason: "end_turn" });
	});
});

describe("round 9: OpenAI tool-call id conflicts are loud, never silent", () => {
	it("a SECOND different id for the same call is a STRUCTURED error — no silent switch", async () => {
		const adapter = createOpenAICompatAdapter(
			fakeOpenAI({
				chunks: [
					CHUNK(null, { tool_calls: [{ index: 0, id: "call_A", type: "function", function: { name: "f", arguments: "{}" } }] }),
					CHUNK(null, { tool_calls: [{ index: 0, id: "call_B", type: "function", function: { name: "f", arguments: "" } }] }),
				],
			}),
		);
		await expect(async () => {
			for await (const _ev of adapter.stream(OPTS)) {
				// drain
			}
		}).rejects.toMatchObject({ code: "invalid_request", retryable: false });
	});

	it("the SAME id repeated is fine — one identity from start to end", async () => {
		const adapter = createOpenAICompatAdapter(
			fakeOpenAI({
				chunks: [
					CHUNK(null, { tool_calls: [{ index: 0, id: "call_A", type: "function", function: { name: "f", arguments: "{}" } }] }),
					CHUNK(null, { tool_calls: [{ index: 0, id: "call_A", type: "function", function: { name: "f", arguments: "" } }] }),
					CHUNK("tool_calls"),
				],
			}),
		);
		const events = (await drain(adapter)) as { type: string; callId?: string }[];
		const ids = events.filter((e) => e.type === "tool_call_start" || e.type === "tool_call_end").map((e) => e.callId);
		expect(ids).toEqual(["call_A", "call_A"]);
	});
});

describe("P1-10: the first OpenAI finish reason is FINAL", () => {
	it("content_filter then text+stop: the stop stays content_filter and the later text never mixes in", async () => {
		const adapter = createOpenAICompatAdapter(
			fakeOpenAI({
				chunks: [
					CHUNK("content_filter"),
					CHUNK(null, { content: "after the filter" }),
					CHUNK("stop", { content: "more after" }),
				],
			}),
		);
		const events = (await drain(adapter)) as { type: string; reason?: string; text?: string }[];
		const stop = events.find((e) => e.type === "stop");
		expect(stop?.reason).toBe("content_filter"); // the FIRST finish is final
		// The post-finish content never entered the stream.
		expect(events.filter((e) => e.type === "text_delta" && (e.text === "after the filter" || e.text === "more after"))).toHaveLength(0);
	});

	it("a usage chunk AFTER the finish is still accepted (compat providers send it late)", async () => {
		const adapter = createOpenAICompatAdapter(
			fakeOpenAI({
				chunks: [
					CHUNK("stop"),
					{ id: "x", object: "chat.completion.chunk", created: 0, model: "m", choices: [], usage: { prompt_tokens: 10, completion_tokens: 2 } },
				],
			}),
		);
		const events = (await drain(adapter)) as { type: string; known?: boolean }[];
		expect(events.filter((e) => e.type === "usage")).toHaveLength(1);
		expect(events.find((e) => e.type === "usage")).toMatchObject({ known: true });
	});
});
