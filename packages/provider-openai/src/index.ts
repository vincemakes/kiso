/**
 * OpenAI-compat adapter — built on the official SDK, covering OpenAI and the
 * compat family (GLM, Kimi, DeepSeek, OpenRouter, ...) via base_url swap.
 *
 * Dialect digestion happens HERE, never in the union (ADR-0003):
 * - reasoning_content / reasoning deltas (DeepSeek, GLM, Qwen) → `thinking`;
 * - streaming tool calls: arguments arrive as fragmented deltas, keyed by
 *   index; the first delta of an index carries the call id + name. The
 *   adapter accumulates each call and emits `tool_call_end` with the parsed
 *   JSON (or null — never a silent repair) at the end of the stream.
 *
 * Invariants: at least one `usage` precedes the final `stop` when the
 * provider reports usage (not all compat providers do); `stop` reason maps
 * from finish_reason.
 */

import { AsyncLocalStorage } from "node:async_hooks";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import OpenAI from "openai";
import type { ChatCompletionChunk } from "openai/resources/chat/completions";
import type { Adapter, StreamOptions } from "@vincemakes/kiso-core";
import type { AdapterEvent, Event, StopReason } from "@vincemakes/kiso-core";
import type { AssistantBlock, ContentBlock, Message } from "@vincemakes/kiso-core";
import type { ToolSpec } from "@vincemakes/kiso-core";
import { connectionFailure, mapApiError, parseRetryAfter, streamFailure } from "@vincemakes/kiso-core";
import { probeOf, probedFetch, type TransportProbe } from "./transport-probe.js";

export { TRANSPORT_PROBE, type TransportMark, type TransportProbe } from "./transport-probe.js";

/** The probe of the stream() call whose request is in flight: the SDK's fetch runs inside that call's async context. */
const callProbe = new AsyncLocalStorage<TransportProbe | undefined>();

interface PendingToolCall {
	readonly index: number;
	/**
	 * round 6: the call's id is only adopted once the provider actually sent it.
	 * The fallback (`call_<index>`) is reserved for calls whose id NEVER
	 * arrives — then no start/delta was ever emitted under that name, so the
	 * identity stays consistent from start to end.
	 */
	id: string;
	name: string;
	json: string;
	emittedStart: boolean;
	/** Argument deltas that arrived BEFORE the id: buffered, flushed under
	 *  the REAL id once it arrives (identity consistency, round 6). */
	pendingDeltas: string[];
}

/** Config accepted by the high-level factory (round 7: the provider owns its SDK). */
export interface OpenAICompatProviderConfig {
	readonly apiKey?: string;
	readonly baseUrl?: string;
	/** Headers the endpoint needs on every request, as the profile names
	 *  them (a gateway's session header, say). Sent as the SDK's default
	 *  headers; the credential stays in `apiKey`, never here. */
	readonly headers?: Readonly<Record<string, string>>;
	/** MG-1 (A5): the adapter's replay identity — providerId as the runtime
	 *  resolved it (deepseek / zai / openai / custom). Absent = "custom"
	 *  with the baseUrl origin as the endpoint term. */
	readonly scope?: OpenAICompatScope;
}

/** MG-1 (A5): the compat adapter's own half of the continuation scope.
 *  apiId is constant ("openai-chat") and modelId is per-request; only the
 *  provider identity and (for custom) the endpoint origin need injecting —
 *  the generic compat wire cannot know WHICH provider it is. */
export interface OpenAICompatScope {
	readonly providerId: string;
	readonly endpoint?: string;
}

/**
 * High-level factory (round 7): builds the adapter FROM CONFIG, owning the SDK
 * inside this package. Consumers (and the runtime's lazy provider path)
 * import ONLY @vincemakes/kiso-provider-openai — the SDK stays a private dependency
 * of this package, so nested installs resolve it next to here, never
 * through a hoisted root.
 */
export function createOpenAICompatProvider(config: OpenAICompatProviderConfig = {}): Adapter & ReplaysThinking {
	const client = new OpenAI({
		...(config.apiKey !== undefined ? { apiKey: config.apiKey } : {}),
		...(config.baseUrl !== undefined ? { baseURL: config.baseUrl } : {}),
		...(config.headers !== undefined ? { defaultHeaders: { ...config.headers } } : {}),
		// CX-1 F8: ONE retry authority — the kernel. The SDK's implicit two
		// retries used to run beneath the kernel's budget (maxRetries = 0
		// still made three requests) and beneath the request trace.
		maxRetries: 0,
		// observation only: the request tracer's transport marks (sent, headers, first byte, keep-alive)
		fetch: probedFetch((input, init) => fetch(input, init), () => callProbe.getStore()),
	});
	const origin = ((): string | undefined => {
		if (config.baseUrl === undefined) return undefined;
		try {
			return new URL(config.baseUrl).origin;
		} catch {
			return undefined;
		}
	})();
	const scope: OpenAICompatScope | undefined =
		config.scope ?? (origin !== undefined ? { providerId: "custom", endpoint: origin } : undefined);
	return createOpenAICompatAdapter(client, { ...(scope !== undefined ? { scope } : {}) });
}

export interface OpenAICompatAdapterOptions {
	readonly scope?: OpenAICompatScope;
}

/** The thinking of one assistant message as a request to `model` carries it ("" when it is withheld). The request is built
 *  with the same rule, so a caller that measures or clears thinking (ADR-0055 Amendment 6) reads it here, not from a provider's name. */
export interface ReplaysThinking {
	replayedThinking(message: Message & { role: "assistant" }, model: string): string;
}

export function createOpenAICompatAdapter(client: OpenAI, adapterOpts: OpenAICompatAdapterOptions = {}): Adapter & ReplaysThinking {
	const ownScope = adapterOpts.scope;
	return {
		replayedThinking: (message, model) => reasoningFor(message, model, ownScope),
		async *stream(options: StreamOptions): AsyncIterable<AdapterEvent> {
			// The explicit streaming params type keeps the `stream: true`
			// literal overload — a widened `stream: boolean` would type the
			// create() call as the NON-streaming variant (TS2504).
			const body: OpenAI.Chat.ChatCompletionCreateParamsStreaming = {
				model: options.model,
				messages: toOpenAIMessages(options.messages, options.systemPrompt, options.model, ownScope, toolMessagesTakePictures(client.baseURL)),
				// XP-1: the resolved setting, DeepSeek V4 shape (the
				// thinking-mode guide, read 2026-08-26): top-level
				// thinking:{type} + reasoning_effort. Absent adds NO key.
				// The `thinking` extension is absent from the SDK's param
				// type; the spread rides a cast — the reasoning_content
				// precedent, one object over.
				...(({
					...(options.reasoning?.thinking !== undefined ? { thinking: { type: options.reasoning.thinking } } : {}),
					...(options.reasoning?.effort !== undefined ? { reasoning_effort: options.reasoning.effort } : {}),
				}) as Partial<OpenAI.Chat.ChatCompletionCreateParamsStreaming>),
				stream: true,
				// D5: request real streaming usage — without this the
				// provider never sends a usage chunk and we would
				// report known:false forever.
				stream_options: { include_usage: true },
				...(options.tools?.length ? { tools: options.tools.map(toOpenAITool) } : {}),
				...(options.maxTokens !== undefined ? { max_tokens: options.maxTokens } : {}),
				...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
			};
			maybeDumpRequest(body);
			// Area 6: the stream CREATION is inside the error normalization —
			// a 429/5xx/connection failure before the first byte is a mapped,
			// retryable StructuredError, so the loop's pre-stream retry works.
			let stream;
			try {
				stream = await callProbe.run(probeOf(options), () =>
					client.chat.completions.create(
						body,
						// Phase B: cancellation reaches the SDK; the system prompt is a
						// first-class message, not a dropped option.
						options.signal !== undefined ? { signal: options.signal as AbortSignal } : undefined,
					),
				);
			} catch (err) {
				throw toOpenAIError(err, options.model, ownScope);
			}

			const pending = new Map<number, PendingToolCall>();
			let finishReason: string | null = null;
			let usageSent = false;
			// One request, one usage event. A compat channel may report usage
			// more than once in one stream (two identical chunks after the
			// finish, or the cumulative figure on every chunk); usage here is
			// cumulative, so the LAST report is the request's. It is held and
			// yielded once, after the stream ends and before the stop — a host
			// adding usage events up bills the request exactly once.
			let lastUsage: AdapterEvent | null = null;
			let stopReason: StopReason = "end_turn";
			// P1-10: the FIRST finish reason is FINAL — later content and
			// finish reasons are ignored (a provider that emits text after a
			// content_filter must not be reported as a clean end_turn). The
			// usage chunk is still accepted after the finish: some compat
			// providers send it late.
			let finishSeen = false;
			// #20: whether THIS attempt streamed any non-blank text. Declared
			// per stream() call, so a retry starts clean.
			let sawSubstantiveText = false;
			// TRACE-F1: the model the SERVER says it served. Every chunk of an
			// OpenAI-shaped stream carries `model`; we never read it, so an id
			// the vendor silently aliases (a retired name, a migration id)
			// looked identical to the one we asked for. ONE variable, read by
			// every usage exit below — this adapter has three of them, and two
			// places computing the same thing is what W22-R1 was.
			let served: string | null = null;

			try {
				for await (const chunk of stream) {
					// before the finishSeen branch below, which continues early.
					// FIRST statement wins: a provider that changes the id
					// mid-stream is telling us something is wrong, and the first
					// answer is the one the request was routed by.
					if (served === null && typeof chunk.model === "string" && chunk.model !== "") served = chunk.model;
					if (finishSeen) {
						if (chunk.usage) {
							usageSent = true;
							const u = chunk.usage as {
								prompt_tokens_details?: { cached_tokens?: number; cache_write_tokens?: number };
								completion_tokens_details?: { reasoning_tokens?: number };
							};
							const details = u.prompt_tokens_details;
							const reasoning = u.completion_tokens_details?.reasoning_tokens;
							lastUsage = {
								seq: 0,
								type: "usage",
								inputTokens: chunk.usage.prompt_tokens ?? null,
								outputTokens: chunk.usage.completion_tokens ?? null,
								cacheRead: details?.cached_tokens ?? null,
								cacheWrite: details?.cache_write_tokens ?? null, // 0.42.2 (#17): a gateway may report the write
								known: true,
								...(typeof reasoning === "number" ? { reasoningTokens: reasoning } : {}),
								...(served !== null ? { servedModel: served } : {}),
							};
						}
						continue; // content and finish reasons after the first finish: ignored
					}
					// Reasoning dialect → thinking (digested here, not in the union).
					// Two spellings of one thing: DeepSeek's own API says
					// `reasoning_content`; OpenRouter normalises every vendor it
					// fronts (GLM, Qwen, …) into `reasoning`. GLM-F1 (2026-09-09):
					// z-ai/glm-5.3-flash through openrouter.ai streamed its whole
					// think under `reasoning` and the adapter showed none of it.
					const d = chunk.choices?.[0]?.delta as { reasoning_content?: string; reasoning?: string } | undefined;
					const reasoning = d?.reasoning_content || d?.reasoning;
					if (reasoning) {
						yield { seq: 0, type: "thinking", text: reasoning };
					}

					const delta = chunk.choices?.[0]?.delta;
					if (delta?.content) {
						if (delta.content.trim().length > 0) sawSubstantiveText = true;
						yield { seq: 0, type: "text_delta", text: delta.content };
					}

					for (const tc of delta?.tool_calls ?? []) {
						const buffered = pending.get(tc.index);
						if (!buffered) {
							// round 6: no fallback id is adopted yet — the id must
							// arrive from the provider to become the identity.
							pending.set(tc.index, {
								index: tc.index,
								id: "",
								name: tc.function?.name ?? "",
								json: "",
								emittedStart: false,
								pendingDeltas: [],
							});
						}
						const call = pending.get(tc.index)!;
						// Some compat providers stream the name/id in a LATER
						// delta; update on every delta so tool_call_end never
						// carries an empty name (review finding 10).
						if (tc.function?.name) call.name = tc.function.name;
						if (tc.id) {
							// round 9: the FIRST non-empty id is the call's identity,
							// forever. A DIFFERENT id later is a protocol
							// violation — a structured error, never a silent
							// switch (start/delta/end must share one identity).
							if (call.id !== "" && tc.id !== call.id) {
								throw {
									code: "invalid_request",
									retryable: false,
									message: `tool call ${call.index} changed id mid-stream: ${call.id} → ${tc.id}`,
								};
							}
							call.id = tc.id;
							// The identity is now known: emit the start, then
							// flush the argument deltas that arrived before it
							// under the SAME id (round 6: start → delta → end all
							// share one identity, never the fallback).
							if (!call.emittedStart) {
								call.emittedStart = true;
								yield {
									seq: 0,
									type: "tool_call_start",
									callId: call.id,
									name: call.name,
								};
								for (const d of call.pendingDeltas) {
									yield {
										seq: 0,
										type: "tool_call_input_delta",
										callId: call.id,
										inputJsonDelta: d,
									};
								}
								call.pendingDeltas = [];
							}
						}
						if (tc.function?.arguments) {
							call.json += tc.function.arguments;
							if (call.emittedStart) {
								yield {
									seq: 0,
									type: "tool_call_input_delta",
									callId: call.id,
									inputJsonDelta: tc.function.arguments,
								};
							} else {
								call.pendingDeltas.push(tc.function.arguments);
							}
						}
					}

					if (chunk.usage) {
						usageSent = true;
						// round 6: REAL cached-token data is read from the provider's
						// prompt_tokens_details — an absent value is null, NEVER
						// faked as a zero-cache turn. 0.42.2 (the products' request
						// #17): the first-party API reports no cache write, but a
						// gateway on this route does (`cache_write_tokens`, beside
						// `cached_tokens`) — read when present, null otherwise. The
						// accounting boundary subtracts it from the fresh count.
						const u = chunk.usage as {
							prompt_tokens_details?: { cached_tokens?: number; cache_write_tokens?: number };
							completion_tokens_details?: { reasoning_tokens?: number };
						};
						const details = u.prompt_tokens_details;
						// RSN-1: the completion side of the SAME object. We have
						// always read the prompt side for cache and never looked
						// here, so `canonical.reasoning` sat hardcoded null under a
						// comment saying no provider reports a split — true when
						// written, false since this vendor shipped one.
						const reasoning = u.completion_tokens_details?.reasoning_tokens;
						lastUsage = {
							seq: 0,
							type: "usage",
							inputTokens: chunk.usage.prompt_tokens ?? null,
							outputTokens: chunk.usage.completion_tokens ?? null,
							cacheRead: details?.cached_tokens ?? null,
							cacheWrite: details?.cache_write_tokens ?? null,
							known: true,
							...(typeof reasoning === "number" ? { reasoningTokens: reasoning } : {}),
							...(served !== null ? { servedModel: served } : {}),
						};
					}

					const fr = chunk.choices?.[0]?.finish_reason;
					if (fr) {
						// P1-10: the FIRST finish is the terminal one.
						finishReason = fr;
						stopReason = mapFinishReason(fr);
						finishSeen = true;
					}
				}
			} catch (err) {
				throw toOpenAIError(err, options.model, ownScope);
			}

			// 0.39.1 — the verdict is read BEFORE anything is emitted. A
			// stream that ended with NO finish_reason produced none: the
			// protocol mandates one, so its absence is a failure somewhere
			// in the path (a gateway ending a response its upstream
			// abandoned is how a long session dies), never the provider's
			// answer. It used to become `stop { reason: "error" }` — which
			// the kernel reads as `unknown / provider stopped with an
			// error`, non-retryable — so the run ended and a human had to
			// restart it. `streamFailure` states the rule and the kernel's
			// mid-stream recovery takes it from there.
			//
			// Placed ABOVE the close-out on purpose: the pending calls at
			// this point are TRUNCATED. Emitting them launches them (the
			// kernel starts an execution on `tool_call_end`), which would
			// both run a tool on a half-arrived argument list and, once
			// something has started, block the very retry this throw exists
			// to reach (`unsafeStartedInDraft`).
			//
			// An abort keeps its existing path below: COMPAT-F1's early end
			// is the caller's act, classified by the kernel from the throw
			// with the signal set, and nothing here changes it. An
			// UNRECOGNIZED finish_reason is the other non-case — the
			// provider answered, we just do not know the word, and it still
			// stops.
			if (finishReason === null && !options.signal?.aborted) {
				// The pending CALLS are withheld (above); a usage the stream
				// already reported is not a call — a gateway that puts the
				// cumulative usage on every chunk has billed this attempt, and
				// that bill is known. It goes out once, before the failure.
				if (lastUsage !== null) yield lastUsage;
				throw streamFailure(`[${vendorOf(options.model)}] request failed: the stream ended with no finish reason`);
			}

			// Close out any streamed tool calls.
			for (const call of [...pending.values()].sort((a, b) => a.index - b.index)) {
				let input: Record<string, unknown> | null = null;
				try {
					input = call.json ? JSON.parse(call.json) : {};
				} catch {
					input = null; // never a silent repair
				}
				// round 6: a call whose id NEVER arrived adopts the index fallback
				// here — no start/delta was emitted under any other identity,
				// so this end is the call's first and only identity.
				yield {
					seq: 0,
					type: "tool_call_end",
					callId: call.id || `call_${call.index}`,
					name: call.name,
					input,
				};
			}

			if (lastUsage !== null) yield lastUsage;
			if (!usageSent) {
				// Area 6: no usage reported is expressed as UNKNOWN — nulls
				// and known:false — never faked as a zero-cost turn.
				// known:false and a served model are not in tension: the server
				// stated what it ran, it just never reported what it cost.
				yield { seq: 0, type: "usage", inputTokens: null, outputTokens: null, cacheRead: null, cacheWrite: null, known: false, ...(served !== null ? { servedModel: served } : {}) };
			}
			// Area 6 hardening (review finding 4): a stream that ended with
			// NO finish_reason is a TRUNCATED turn — never a default
			// end_turn/completed.
			// COMPAT-F1 (2026-09-09, the GLM leg): the SDK closes an ABORTED
			// stream quietly — the iterator just ends, no finish_reason — and
			// that used to read as the provider's failure below, so esc on a
			// DeepSeek or OpenRouter turn recorded an error terminal and no
			// durable void. The kernel classifies an abort only when the
			// adapter THROWS while the signal is set (its catch asks
			// `aborted()` first), which is what the Responses adapter does.
			// An early end WITHOUT an abort is the transport's failure.
			if (options.signal?.aborted) {
				const err = new Error("stream aborted by the caller");
				err.name = "AbortError";
				throw err;
			}
			// #20: a compat route may label a prose answer "tool_calls" and send
			// no call. The label alone must not decide: with NO pending call
			// (this adapter's own wire state — a call whose id never arrived
			// is pending too, though it has no start) and some non-blank text
			// in this attempt, the provider answered, and the turn ends. An
			// empty reply keeps tool_use, so the kernel's Area-6 rule still
			// refuses it: an empty answer is never laundered into a success.
			if (finishReason === "tool_calls" && pending.size === 0 && sawSubstantiveText) stopReason = "end_turn";
			yield { seq: 0, type: "stop", reason: stopReason };
		},
	};
}

// ── Request dump (debug tool) ───────────────────────────────────────────

let dumpSeq = 0;

/**
 * KISO_DUMP_REQUESTS=<dir> — DEBUG TOOL: writes the FULL request body (the
 * exact JSON the SDK will send) to `<dir>/req-<pid>-<n>.json` before it is
 * sent, numbered per request in process order. Built for the fresh-mystery
 * diagnosis (byte-diff consecutive requests' common prefix); kept as a
 * permanent debug sink. ⚠ The bodies are REAL conversation data (the model
 * may have seen repo contents) — never share a dump dir. A dump failure
 * never breaks the request.
 */
function maybeDumpRequest(body: unknown): void {
	const dir = process.env.KISO_DUMP_REQUESTS;
	if (dir === undefined || dir === "") return;
	dumpSeq += 1;
	try {
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, `req-${process.pid}-${dumpSeq}.json`), JSON.stringify(body));
	} catch {
		// debug tool: silent on failure
	}
}

// ── Mapping helpers ────────────────────────────────────────────────────

/**
 * Exhaustive over the SDK's CLOSED finish_reason union (Area 6): a new SDK
 * enum is a compile error here; `content_filter` and `function_call` are
 * explicit non-completions, never degraded into `end_turn`.
 */
function mapFinishReason(reason: OpenAI.Chat.ChatCompletionChunk.Choice["finish_reason"]): StopReason {
	switch (reason) {
		case "stop":
			return "end_turn";
		case "length":
			return "max_tokens";
		case "tool_calls":
			return "tool_use";
		case "function_call":
			return "function_call";
		case "content_filter":
			return "content_filter";
		case null:
			// D3: a chunk with NO finish reason is not a stop — the caller
			// decides; the trailing stop is only emitted when one was seen.
			return "error";
		default: {
			// D3: an unknown finish reason is an error, never completed.
			return "error";
		}
	}
}

function toOpenAIContent(
	content: string | readonly ContentBlock[],
): OpenAI.Chat.ChatCompletionContentPart[] {
	if (typeof content === "string") {
		return [{ type: "text", text: content }];
	}
	return content.map((block) =>
		block.type === "text"
			? ({ type: "text", text: block.text } as const)
			: ({
					type: "image_url",
					// round 6: a base64 block becomes a REAL data URL —
					// `data:<media>;base64,<data>` — never an empty string URL.
					// URL-sourced blocks pass the provider URL through.
					image_url: {
						url:
							block.sourceType === "base64"
								? `data:${block.mediaType ?? "image/png"};base64,${block.data ?? ""}`
								: (block.url ?? ""),
					},
				} as const),
	);
}

/** The routes whose `tool` messages take pictures (DeepSeek documents it). Every other route gets them in one user message
 *  after the batch of results: where a picture goes depends only on the route and its place in the history, so a past request
 *  keeps its bytes (ADR-0025 Amendment 2 of the runtime). */
function toolMessagesTakePictures(baseUrl: string | undefined): boolean {
	try {
		return baseUrl !== undefined && new URL(baseUrl).origin === "https://api.deepseek.com";
	} catch {
		return false;
	}
}

/** A tool result's text: all a `tool` message holds on a route that takes no pictures there. */
function toolText(content: string | readonly ContentBlock[]): string {
	return typeof content === "string" ? content : content.map((b) => (b.type === "text" ? b.text : "")).join("");
}

/** A5: the reasoning text replays ONLY when the turn's envelope matches
 *  THIS binding — provider AND api AND model AND (for custom) the endpoint
 *  origin. Foreign content is withheld as "" so the monotone PRESENCE
 *  discipline (below) holds byte-stably. A turn with NO envelope is the
 *  grandfather: pre-A5 logs replay under the pre-existing rule verbatim. */
function reasoningFor(
	msg: Message & { role: "assistant" },
	model: string,
	ownScope: OpenAICompatScope | undefined,
): string {
	const c = msg.continuation;
	if (c === undefined) return msg.reasoning ?? "";
	const s = c.scope;
	const providerId = ownScope?.providerId ?? "custom";
	const matches =
		s.apiId === "openai-chat" &&
		s.providerId === providerId &&
		s.modelId === model &&
		(s.providerId !== "custom" || s.endpoint === ownScope?.endpoint);
	return matches ? (msg.reasoning ?? "") : "";
}

function toOpenAIMessages(
	messages: readonly Message[],
	systemPrompt?: string,
	model = "",
	ownScope?: OpenAICompatScope,
	picturesInTool = false,
): OpenAI.Chat.ChatCompletionMessageParam[] {
	const out: OpenAI.Chat.ChatCompletionMessageParam[] = [];
	// The OpenAI API takes the system prompt as a system-role message; compat
	// providers (GLM/Kimi/DeepSeek/OpenRouter) follow the same shape. It was
	// silently dropped before Phase B.
	if (systemPrompt !== undefined) {
		out.push({ role: "system", content: systemPrompt });
	}
	// the merge round (0.1.23) C7 revision: `reasoning_content`'s PRESENCE follows the whole projection's
	// monotone state — any reasoning in the projection → every assistant message
	// carries it (its own reasoning, or ""); otherwise none do. Rationale: the D-area request-level
	// byte stability. The old implementation keyed on the "current round" (the ergonomics batch C7); once a round boundary passed,
	// the old rounds' assistant-message fields were stripped and the serialization rewritten — requests N and N+1's common
	// prefix broke at the old message; the provider's prefix cache broke at every round boundary (the fresh-mystery
	// empirical proof: in a 14-request session both cache breaks sat at round boundaries; after the fix the same session had 0 breaks,
	// per-request cached 82-98%). Monotonicity guarantees the field's presence flips at most once per session
	// (when the first thinking appears, usually in the first round — before it there are almost no old assistant
	// messages); after it, never flips for the session's life; real OpenAI never produces reasoning → the field
	// never appears, and its request path is byte-for-byte the old behavior. Old-round messages carrying reasoning
	// pass their reasoning back — DeepSeek's officially recommended cache-stable shape; old content hitting the prefix
	// cache bills at 0.1× only — the "repassing wastes tokens" premise does not hold under cache economics.
	// the "" field is accepted on old rounds too (real API verification: 200 + 2560 cached tokens).
	const hasReasoning = messages.some((m) => m.role === "assistant" && m.reasoning !== undefined);
	// the pictures of the current batch of results, waiting for the batch to end
	let pending: OpenAI.Chat.ChatCompletionContentPart[] = [];
	const flush = (): void => {
		if (pending.length > 0) out.push({ role: "user", content: pending });
		pending = [];
	};
	for (const msg of messages) {
		if (msg.role !== "tool") flush();
		if (msg.role === "user") {
			out.push({ role: "user", content: toOpenAIContent(msg.content) });
		} else if (msg.role === "assistant") {
			// OpenAI-compat APIs reject an EMPTY tool_calls array with 400
			// ("expected an array with minimum length 1") — when the turn
			// made no tool calls, the field is omitted entirely.
			const toolCalls = msg.blocks
				.filter((b) => b.type === "tool_use")
				.map((b) => {
					const t = b as { callId: string; name: string; input: unknown; rawInput?: string };
					return {
						id: t.callId,
						type: "function" as const,
						// 0430-B1: the CANONICAL form, not the model's own text. The
						// raw text stays on the block and the tool context; replaying
						// it changed every call's bytes for the coding agent (the
						// provider streams spaces after colons and commas) and the
						// paired bench read more requests on that arm. Withdrawn
						// before 0.43.0 shipped; the record is the release report.
						function: { name: t.name, arguments: JSON.stringify(t.input) },
					};
				});
			out.push({
				role: "assistant",
				content: msg.blocks.filter((b) => b.type === "text").map((b) => (b as { text: string }).text).join(""),
				...(toolCalls.length ? { tool_calls: toolCalls } : {}),
				// DeepSeek extension field — absent from the SDK's param type,
				// added via spread so the literal stays assignable (the union
				// type carries the extra key). Presence follows hasReasoning
				// (the monotone rule above — the field never flips mid-history).
				...(hasReasoning ? { reasoning_content: reasoningFor(msg, model, ownScope) } : {}),
			});
		} else {
			const images = typeof msg.content === "string" ? [] : msg.content.filter((b) => b.type === "image");
			if (picturesInTool && images.length > 0) {
				// the SDK types a tool message's parts as text only; this route takes pictures there
				out.push({ role: "tool", tool_call_id: msg.callId, content: toOpenAIContent(msg.content) as OpenAI.Chat.ChatCompletionContentPartText[] });
				continue;
			}
			out.push({ role: "tool", tool_call_id: msg.callId, content: toolText(msg.content) });
			if (images.length > 0) pending.push({ type: "text", text: `Picture from tool call ${msg.callId}:` }, ...toOpenAIContent(images));
		}
	}
	flush();
	return out;
}

function toOpenAITool(tool: ToolSpec): OpenAI.Chat.ChatCompletionTool {
	return {
		type: "function",
		function: { name: tool.name, description: tool.description, parameters: tool.inputSchema },
	};
}

/**
 * P3 (0.1.42) — the honest vendor label: an openai-compat SDK error's raw
 * message is OpenAI-branded ("Incorrect API key provided") even when the
 * backend is a compat provider (DeepSeek, GLM, Kimi, ...). The label names
 * the endpoint the user ACTUALLY configured — the model id's vendor
 * prefix: the part after the last "/" (provider/model forms), then before
 * the first "-" (deepseek-v4-flash → deepseek). A model without a hyphen
 * prefix keeps its own name — never a fabricated vendor.
 */
function vendorOf(model: string): string {
	const id = model.split("/").at(-1) ?? model;
	return (id.split("-")[0] ?? id).toLowerCase();
}

function retryAfterOf(headers: unknown): number | undefined {
	if (headers === null || typeof headers !== "object") return undefined;
	const h = headers as { get?: (k: string) => string | null } & Record<string, unknown>;
	const raw = typeof h.get === "function" ? h.get("retry-after") : (h["retry-after"] ?? h["Retry-After"]);
	return parseRetryAfter(typeof raw === "string" ? raw : undefined);
}

/** A gateway (a custom endpoint) is named by its host, the model's vendor beside it: "[deepseek]" on a gateway's refusal sent
 *  the person to the wrong key. A vendor's own endpoint keeps the vendor's label. */
function hostOf(scope: OpenAICompatScope | undefined): string | undefined {
	if (scope?.providerId !== "custom" || scope.endpoint === undefined) return undefined;
	try {
		return new URL(scope.endpoint).host;
	} catch {
		return scope.endpoint;
	}
}

const SPENT = /insufficient (credits?|balance|quota|funds)|out of credits?|credit balance is too low|exceeded your current quota/i;

/** A refusal for spent credit says which key it is and where a new one is stored (the provider's words alone named neither). */
function creditNote(status: number | undefined, message: string, scope: OpenAICompatScope | undefined): string {
	if (status === undefined || status < 400 || status >= 500 || !SPENT.test(message)) return "";
	const host = hostOf(scope);
	if (host !== undefined) return ` — the key for ${host} has no credit left: store a new one (kiso web: Settings; the terminal: \`kiso login --endpoint ${scope!.endpoint}\`)`;
	const id = scope?.providerId;
	return id === undefined ? " — the key has no credit left: store a new one" : ` — the ${id} key has no credit left: store a new one (kiso web: Settings; the terminal: \`kiso login ${id}\`)`;
}

function toOpenAIError(err: unknown, model: string, scope?: OpenAICompatScope): unknown {
	const host = hostOf(scope);
	const label = `[${host !== undefined ? `${host} · ` : ""}${vendorOf(model)}] request failed: `;
	// D4: connection-level failures are recognized, not lumped into unknown.
	if (err instanceof OpenAI.APIConnectionTimeoutError) {
		return { code: "timeout", retryable: true, message: label + err.message };
	}
	if (err instanceof OpenAI.APIConnectionError) {
		return connectionFailure(err, label + err.message);
	}
	if (err instanceof OpenAI.APIError) {
		// 0.40.7 (finding-stream-error-frame-2026-09-17): an `{"error": …}`
		// frame INSIDE a 200 stream reaches here with NO status — a gateway
		// that lost its upstream mid-answer ("Upstream stream ended before
		// terminal chunk"). It used to fall to `unknown`, non-retryable, and
		// the run ended where the mid-stream retry belongs. What the frame's
		// WORDS identify (a context overflow) keeps its own verdict; the rest
		// is the transport failing after the headers, as COMPAT-F2 below.
		if (err.status === undefined) {
			const mapped = mapApiError(undefined, label + err.message);
			return mapped.code === "unknown" ? streamFailure(label + err.message) : mapped;
		}
		// CX-1 F8: the kernel owns retries — Retry-After travels with the error
		return mapApiError(err.status, label + err.message + creditNote(err.status, err.message, scope), retryAfterOf(err.headers));
	}
	// COMPAT-F2 (2026-09-09, the GLM leg): a response BODY cut by the
	// transport after the headers — the upstream dropped a long answer 14 s
	// in — reaches here as Node's own `TypeError: terminated` (undici), not
	// as any OpenAI error class, and used to pass through as `unknown`,
	// non-retryable: an error terminal where the mid-stream retry belongs.
	// The name is fetch's, not the vendor's, so it is a transport failure by
	// construction — the same class as APIConnectionError above.
	if (err instanceof TypeError && err.message === "terminated") return streamFailure(label + err.message);
	if (err instanceof TypeError && err.message === "fetch failed") return connectionFailure(err, label + err.message);
	return err;
}

export type { ChatCompletionChunk };
