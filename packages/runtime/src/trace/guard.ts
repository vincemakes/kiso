/**
 * E1 (1.2.0) — slice 3, the request tracer (the guard).
 *
 * One TraceRecord per adapter call, settled when the stream ends. The
 * guard lives AT the adapter boundary (run.ts wires
 * truncationGuard(traceGuard(tracer, adapter))): the kernel, the log,
 * and the model-visible byte stream are untouched (I6 — pinned by
 * trace-bytes.test.ts). retryAttempt counts prior calls in this run
 * with an identical contextHash — the loop re-streams the SAME messages
 * array on retry (loop.ts), so an identical hash is exactly "same
 * request, retried" (§1.4).
 *
 * Soft-fail: any failure in trace assembly (never expected — hashes and
 * the manifest cannot throw today) marks the request ABSENT rather than
 * breaking the stream; the writer's own degradation covers I/O.
 *
 * Usage is provider-raw, never normalized (E2's job): openai-compat
 * reports input TOTAL (fresh = input − cacheRead); anthropic's
 * input_tokens is ALREADY fresh-only (the trace records it as-is).
 * A request that settles with NO usage data records the quartet as
 * zeros with cacheWrite null — "0 = unknown", documented at record.ts;
 * the honest nullable quartet is a schema bump, deferred.
 */

import { randomUUID } from "node:crypto";
import type { Adapter, AdapterEvent, Event, StreamOptions } from "@vincemakes/kiso-core";
import { buildContextManifest, segmentHashes } from "./manifest.js";
import { cacheableHashes } from "./analyze.js";
import { hashContext, hashSystemPrompt, hashToolSpecs, stablePrefixFingerprint } from "./hash.js";
import { PRICING_TABLE_V1, canonicalizeUsageForModel } from "../usage/canonical.js";
import { buildRentLedger, type RentParts } from "./rent.js";
import { PROVIDER_ERROR_MESSAGE_MAX, TRACE_SCHEMA_VERSION, type Outcome, type ProviderErrorNote, type RequestTiming, type TraceRecord } from "./record.js";
import { isModelOutput, type WaitClock } from "../request-wait.js";

/** The key an adapter reads its transport probe from (provider-openai's
 *  transport-probe.ts holds the other end): a symbol, so it never reaches
 *  a request body, a hash or the log. */
export const TRANSPORT_PROBE: unique symbol = Symbol.for("kiso.transport-probe") as never;

/** What an adapter's transport tells the probe. */
export type TransportMark =
	| { readonly kind: "sent" }
	| { readonly kind: "headers"; readonly status: number; readonly requestId?: string }
	| { readonly kind: "first_byte" }
	| { readonly kind: "keepalive" };

/** SMK0400-F1: what a provider error is allowed to leave in the ledger — a
 *  message capped, and with anything credential-shaped removed first: an
 *  `sk-`/`Bearer` token, an `api_key=`/`token:` value, and any unbroken run
 *  of 32+ key characters (a provider that echoes a masked or whole key
 *  back in its refusal must not get it written to disk). */
export function redactProviderMessage(message: string): string {
	return message
		.replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, "$1 <redacted>")
		.replace(/\b(api[_-]?key|access[_-]?token|token|secret|password|authorization)(["']?\s*[:=]\s*["']?)[^\s"',;]+/gi, "$1$2<redacted>")
		.replace(/\bsk-[A-Za-z0-9_-]{6,}/g, "sk-<redacted>")
		.replace(/[A-Za-z0-9_-]{32,}/g, "<redacted>")
		.slice(0, PROVIDER_ERROR_MESSAGE_MAX);
}

/** SMK0400-F1: the note a `provider_error` record carries. The adapters
 *  throw the structured error (code, message, status when there was one);
 *  anything else thrown is named by its error name. */
export function providerErrorNote(err: unknown): ProviderErrorNote {
	const e = (typeof err === "object" && err !== null ? err : {}) as { code?: unknown; status?: unknown; message?: unknown; name?: unknown };
	const code = typeof e.code === "string" && e.code !== "" ? e.code : typeof e.name === "string" && e.name !== "" ? e.name : "error";
	const message = typeof e.message === "string" ? e.message : String(err);
	return { code, ...(typeof e.status === "number" && Number.isInteger(e.status) ? { status: e.status } : {}), message: redactProviderMessage(message) };
}
import { TraceWriter } from "./writer.js";

export interface RequestTracerDeps {
	root: string;
	sessionId: string;
	runId: string;
	provider: string;
	model: string;
	/** OR-1: the adapter's endpoint — the registry row (and so the price)
	 *  for one model id can differ per endpoint; absent = endpoint-less. */
	endpoint?: string;
	/** The adapter contract's implementation version (the runtime's own),
	 *  resolved once at tracer init; null on failure (soft-fail). */
	adapterVersion?: string | null;
	/** The session log — the manifest's seqRange pointers derive from it. */
	log: readonly Event[];
	/** TUI2-R3v2 ③ — what these requests are FOR, when they are not a
	 *  run's own work. Omitted by every run (the tracer Run builds); set to
	 *  "safer-options" by session.sideQuery. It lands verbatim on each
	 *  record this tracer settles, which is what lets a rent audit tell an
	 *  on-demand request from an ambient one without guessing. */
	purpose?: string;
	/** E3 — the rent ledger's inputs: the base prompt as configured and
	 *  the per-extension appends in load order (the adapter's composed
	 *  systemPrompt is their RESULT — the parts are what the ledger
	 *  counts; the composed string itself is unchanged, I6). */
	rentParts?: RentParts;
	/** The run's wait clock: the record notes which attempt of the response it was, why the last one ended, and how long the
	 *  response had been waited for. Absent (a side query): no `wait` note. */
	wait?: WaitClock;
}

/** How an attempt ended, as `timing.endedBy` says it. */
function endedBy(outcome: Outcome, err: unknown): RequestTiming["endedBy"] {
	if (outcome === "ok") return "done";
	if (outcome === "aborted") return "cancel";
	const message = typeof err === "object" && err !== null && typeof (err as { message?: unknown }).message === "string" ? (err as { message: string }).message : "";
	return message.startsWith("stream stalled") ? "stall" : "error";
}

export class RequestTracer {
	readonly #writer: TraceWriter;
	readonly #log: readonly Event[];
	readonly #provider: string;
	readonly #endpoint: string | undefined;
	readonly #runId: string;
	readonly #adapterVersion: string | null;
	readonly #rentParts: RentParts | undefined;
	readonly #purpose: string | undefined;
	readonly #wait: WaitClock | undefined;
	#requestIndex = 0;
	#contextHashCounts = new Map<string, number>();

	constructor(deps: RequestTracerDeps) {
		this.#writer = new TraceWriter({ root: deps.root, sessionId: deps.sessionId });
		this.#log = deps.log;
		this.#provider = deps.provider;
		this.#endpoint = deps.endpoint;
		this.#runId = deps.runId;
		this.#adapterVersion = deps.adapterVersion ?? null;
		this.#rentParts = deps.rentParts;
		this.#purpose = deps.purpose;
		this.#wait = deps.wait;
	}

	init(): void {
		this.#writer.init();
	}

	/**
	 * `upstream`: the stream itself, or a function that opens it from the options it is given — then the options carry a
	 * transport probe (TRANSPORT_PROBE) an adapter may report the request's stages to.
	 */
	async *wrap(options: StreamOptions, upstream: AsyncIterable<AdapterEvent> | ((options: StreamOptions) => AsyncIterable<AdapterEvent>)): AsyncIterable<AdapterEvent> {
		const t0 = performance.now();
		const timing: Omit<RequestTiming, "endedBy"> = {};
		let providerRequestId: string | undefined;
		const since = (): number => Math.round(performance.now() - t0);
		const probe = (m: TransportMark): void => {
			if (m.kind === "sent") timing.sentMs ??= since();
			else if (m.kind === "headers" && timing.headersMs === undefined) {
				timing.headersMs = since();
				timing.status = m.status;
				if (typeof m.requestId === "string" && m.requestId !== "") providerRequestId = m.requestId.slice(0, 200);
			} else if (m.kind === "first_byte") timing.firstByteMs ??= since();
			else if (m.kind === "keepalive") timing.firstKeepAliveMs ??= since();
		};
		const attempt = this.#wait?.state;
		const stream = typeof upstream === "function" ? upstream({ ...options, [TRANSPORT_PROBE]: probe } as StreamOptions) : upstream;
		let record: TraceRecord | null = null;
		try {
			record = this.#startRecord(options);
		} catch {
			record = null; // trace absent; the stream is never affected
		}

		// null until the first event; settled to 0 (unknown) only when no
		// event ever came — a stream whose first event lands in the same
		// tick records 0, the resolution limit of the "0 = unknown" marker
		let ttftMs: number | null = null;
		let inputTokens: number | null = null;
		let cacheRead: number | null = null;
		let cacheWrite: number | null = null;
		let outputTokens: number | null = null;
		let usageKnown = false;
		// TRACE-F1: the server's own statement of what it ran. Null until a
		// usage event carries one; it stays null when the provider says
		// nothing, which is a different fact from "it matched".
		let servedModel: string | null = null;
		// RSN-1: the reported thinking split. Undefined until a usage event
		// carries one; it stays undefined when the provider reports none,
		// which is a different fact from a measured zero.
		let reasoningTokens: number | undefined;
		const toolCalls: string[] = [];
		let outcome: Outcome = "ok";
		// SMK0400-F1: what the provider said, when the outcome is its error
		let providerError: ProviderErrorNote | undefined;
		let thrown: unknown;

		try {
			for await (const ev of stream) {
				// the null check must be the ONLY guard — a 0-initialized
				// number never moves (the slice-3 dead-field finding)
				if (ttftMs === null) ttftMs = performance.now() - t0;
				if (timing.firstModelEventMs === undefined && isModelOutput(ev)) timing.firstModelEventMs = since();
				if (ev.type === "tool_call_start") toolCalls.push(ev.name);
				if (ev.type === "usage") {
					usageKnown = usageKnown || ev.known;
					if (ev.inputTokens !== null) inputTokens = ev.inputTokens;
					if (ev.cacheRead !== null) cacheRead = ev.cacheRead;
					if (ev.cacheWrite !== null) cacheWrite = ev.cacheWrite;
					if (ev.outputTokens !== null) outputTokens = ev.outputTokens;
					if (ev.servedModel !== undefined) servedModel = ev.servedModel;
					if (ev.reasoningTokens !== undefined) reasoningTokens = ev.reasoningTokens;
				}
				yield ev;
			}
		} catch (err) {
			thrown = err;
			outcome = this.#classifyOutcome(err, options);
			if (outcome === "provider_error") providerError = providerErrorNote(err);
			throw err;
		} finally {
			if (record !== null) {
				// v8: set before the settle, which hands the record to the writer
				record.timing = { ...timing, endedBy: endedBy(outcome, thrown) };
				if (providerRequestId !== undefined) record.providerRequestId = providerRequestId;
				const waited = this.#wait?.waitedMs();
				if (attempt != null && waited != null) record.wait = { attempt: attempt.attempt, ...(attempt.reason !== null ? { retryReason: attempt.reason } : {}), waitedMs: Math.round(waited) };
				this.#settle(record, {
					outcome,
					t0,
					ttftMs,
					toolCalls,
					inputTokens,
					cacheRead,
					cacheWrite,
					outputTokens,
					usageKnown,
					servedModel,
					reasoningTokens,
					providerError,
				});
			}
		}
	}

	/** Clean-settle marking for the whole run. */
	finishRun(): void {
		this.#writer.finishRun(this.#runId, this.#requestIndex - 1);
	}

	#startRecord(options: StreamOptions): TraceRecord {
		const { systemPrompt, tools, messages } = options;
		const contextHash = hashContext(systemPrompt, tools, messages);
		const retryAttempt = this.#contextHashCounts.get(contextHash) ?? 0;
		this.#contextHashCounts.set(contextHash, retryAttempt + 1);
		const manifest = buildContextManifest({ log: this.#log, systemPrompt, tools, messages });
		const hashes = segmentHashes(systemPrompt, tools, messages);
		// E3 — the static rent ledger, one line per surface; the envelope
		// derives from the request the guard already has (R5), the base and
		// the appends from the threaded parts (R3/R4 — observation only).
		// exactOptionalPropertyTypes: an absent surface is an absent key —
		// never an explicit undefined (R9).
		const rentParts = this.#rentParts;
		const rent = buildRentLedger({
			model: options.model,
			...(rentParts?.base !== undefined ? { base: rentParts.base } : {}),
			...(rentParts?.table !== undefined ? { table: rentParts.table } : {}),
			...(rentParts?.appends !== undefined ? { appends: rentParts.appends } : {}),
			...(tools !== undefined ? { tools } : {}),
		});
		return {
			schemaVersion: TRACE_SCHEMA_VERSION,
			kind: "request",
			requestId: randomUUID(),
			runId: this.#runId,
			// exactOptionalPropertyTypes: the key is ABSENT on a run request,
			// never `purpose: undefined` — a present-but-undefined key would
			// fail the closed-set gate and would read as a claim in the JSON.
			...(this.#purpose !== undefined ? { purpose: this.#purpose } : {}),
			requestIndex: this.#requestIndex++,
			retryAttempt,
			provider: this.#provider,
			model: options.model,
			adapterVersion: this.#adapterVersion,
			systemPromptHash: hashSystemPrompt(systemPrompt),
			toolSchemaHash: hashToolSpecs(tools),
			contextHash,
			contextManifest: manifest,
			// R4b: the per-segment hash LIST rides the record (the break
			// derivation is analysis-side but needs the list, not the
			// aggregated fingerprint — slice 5's data source); the
			// fingerprint covers the CACHEABLE prefix only — the current
			// turn (freshness fresh) is never part of it (slice 4)
			segmentHashes: hashes,
			stablePrefixFingerprint: stablePrefixFingerprint(cacheableHashes(manifest, hashes)),
			// F33-1: the convention below writes unknown as zero, so the
			// record says out loud which of the two it is. False until a
			// usage event settles it.
			usageKnown: false,
			freshInput: 0, // unknown until the usage event — "0 = unknown"
			cacheRead: 0,
			cacheWrite: null,
			output: 0,
			// the canonical block starts at the same "0 = unknown" convention
			// and is settled with the quartet (same raw, one derivation)
			canonical: {
				input: 0,
				output: 0,
				cacheRead: 0,
				cacheWrite: null,
				reasoning: null,
				costUsd: 0,
				pricingTableId: PRICING_TABLE_V1.id,
				pricingTableVersion: PRICING_TABLE_V1.version,
			},
			rent,
			latencyMs: 0,
			ttftMs: 0,
			toolCalls: [],
			outcome: "ok",
			ts: Date.now(),
		};
	}

	#settle(
		record: TraceRecord,
		p: {
			outcome: Outcome;
			t0: number;
			ttftMs: number | null;
			toolCalls: string[];
			inputTokens: number | null;
			cacheRead: number | null;
			cacheWrite: number | null;
			outputTokens: number | null;
			usageKnown: boolean;
			servedModel: string | null;
			reasoningTokens: number | undefined;
			providerError: ProviderErrorNote | undefined;
		},
	): void {
		record.outcome = p.outcome;
		record.latencyMs = performance.now() - p.t0;
		record.ttftMs = p.ttftMs ?? 0; // null = no event ever — the "0 = unknown" marker
		record.toolCalls = p.toolCalls;
		// F33-1: the settle path has always been TOLD whether the provider
		// reported usage; it just never wrote it down, and every consumer
		// downstream then had to guess from four zeros.
		//
		// F33-R3: but `known` is NOT completeness. Core states the contract
		// exactly — `known: true` means AT LEAST ONE field was reported and
		// the others may still be null (protocol/events.ts, Area 6 round 9)
		// — and canonicalization then fills the unreported ones with zero.
		// Copying the boolean therefore re-lost the distinction one level
		// down: a provider that reported input and cache but no output wrote
		// `usageKnown: true, canonical.output: 0`, and every consumer read a
		// measured zero.
		//
		// What a consumer needs is whether THE FIELDS THE COST IS MADE OF
		// were each reported. That is a property of the raw quartet, so it
		// is computed from the raw quartet rather than inherited from a flag
		// that answers a weaker question. A genuine reported zero stays
		// known: null is unreported, 0 is measured, and only null makes this
		// false.
		record.usageKnown =
			p.usageKnown &&
			p.inputTokens !== null &&
			p.cacheRead !== null &&
			p.outputTokens !== null;
		// TRACE-F1: written ONLY when the server stated one. The field is
		// absent otherwise — writing the requested id here would manufacture
		// the agreement the reconciliation exists to test.
		if (p.servedModel !== null) record.servedModel = p.servedModel;
		// SMK0400-F1: on a provider_error record only; absent otherwise
		if (p.providerError !== undefined) record.providerError = p.providerError;
		if (p.usageKnown) {
			record.freshInput =
				this.#provider === "anthropic"
					? p.inputTokens ?? 0
					: p.inputTokens !== null
						? Math.max(0, p.inputTokens - (p.cacheRead ?? 0) - (p.cacheWrite ?? 0)) // 0.42.2 (#17): the same arithmetic as canonical.ts
						: 0;
			record.cacheRead = p.cacheRead ?? 0;
			record.cacheWrite = p.cacheWrite ?? null;
			record.output = p.outputTokens ?? 0;
		}
		// E2 — the canonical block formalizes the same raw (the validator
		// pins block == quartet, so the two can never drift apart). Unknown
		// usage canonicalizes to the "0 = unknown" convention, consistent
		// with the quartet above. PH-1c: the PRICE keys on the record's own
		// MODEL via the metadata registry (route-keyed pricing priced an
		// Anthropic run at DeepSeek's rates); the convention still keys on
		// the route. An unpriced model costs null — never a fallback rate.
		// OR-1: and on the binding's ENDPOINT — the same id is priced at the
		// first-party API and unpriced at the subscription backend; an
		// endpoint-less lookup here priced a subscription run at $5/$30.
		record.canonical = canonicalizeUsageForModel(record.model, this.#endpoint, this.#provider, {
			inputTokens: p.inputTokens,
			outputTokens: p.outputTokens,
			cacheRead: p.cacheRead,
			cacheWrite: p.cacheWrite,
			...(p.reasoningTokens !== undefined ? { reasoningTokens: p.reasoningTokens } : {}),
		});
		this.#writer.enqueue(record);
	}

	#classifyOutcome(err: unknown, options: StreamOptions): Outcome {
		if (options.signal?.aborted === true) return "aborted";
		const name = err instanceof Error ? err.name : "";
		if (name === "AbortError" || name === "APIUserAbortError") return "aborted";
		return "provider_error";
	}
}

/** Wrap the adapter so every stream() call settles a trace record. */
export function traceGuard(tracer: RequestTracer, adapter: Adapter): Adapter {
	return {
		stream: (options) => tracer.wrap(options, (probed) => adapter.stream(probed)),
	};
}
