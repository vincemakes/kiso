/**
 * L1 — the event sum type.
 *
 * The kernel emits a stream of these. Adapters translate provider-specific
 * wire events INTO these. Surfaces (TUI, web, logs) consume these.
 *
 * WHY a discriminated union instead of `{type: string, ...unknown}`:
 * every consumer gets exhaustiveness checking for free. Add a variant and
 * TypeScript breaks every `switch` that forgot it — which is exactly the
 * moment you want to be interrupted. A loose record defers that failure
 * to production.
 *
 * See ADR-0003. Read it before changing anything in this file.
 *
 * `seq` — every event carries a monotonically increasing sequence number,
 * assigned by the kernel's EventLog at append time. Consumers (surfaces,
 * persistence, eval) sync by `seq`; a trajectory is the complete replay of
 * `seq` 0..N. Without `seq`, "what happened" can only be reconstructed by
 * array-shape heuristics — the exact failure the reference implementation's
 * transcript sync lives in. See ADR-0002.
 *
 * This module is almost types-only: the only runtime value it emits is
 * `isKisoEvent`, the type guard the session store validates records with.
 */

/**
 * Why the model stopped producing. Provider-specific reasons are mapped at
 * the ADAPTER boundary into this closed union (Area 6) — `refusal`,
 * `pause_turn`, `content_filter`, and `context_window` are never allowed
 * to degrade into a normal `end_turn`. A new SDK enum that lacks a mapping
 * is a compile error in the adapters' exhaustive switches.
 */
import { ERROR_CODES } from "./error-codes.js";

export type StopReason =
	| "end_turn"
	| "tool_use"
	| "max_tokens"
	| "stop_sequence"
	| "abort"
	| "error"
	| "refusal"
	| "pause_turn"
	| "content_filter"
	| "context_window"
	| "function_call";

/**
 * Structured failure classification, layered ON TOP OF `isError: boolean`.
 * It carries WHY a tool failed, not merely THAT it failed.
 * Only meaningful when `isError` is true.
 *
 * - `invalid_input` — arguments are malformed or fail the schema.
 * - `precondition`  — the tool REFUSED to run because a gate was not met.
 *                     It never attempted the work. This is the slot that
 *                     separates "refused" from "ran and produced nothing" —
 *                     a distinction most harnesses collapse, and then cannot
 *                     tell a blocked agent from an unproductive one.
 * - `transient`     — retriable (network blip, rate limit).
 * - `fatal`         — unrecoverable (handler threw, invariant broken).
 *
 * The kernel never branches on this value. It is a pass-through signal for
 * the harness above; retry and re-route policy stay product-side.
 *
 * See ADR-0020.
 */
export type ToolErrorKind = "invalid_input" | "precondition" | "transient" | "fatal";

/**
 * A new assistant text block begins.
 * Surfaces should open a new paragraph. Subsequent `TextDelta` events with no
 * intervening `TextStart` belong to the same block.
 */
export interface TextStart {
	readonly seq: number;
	readonly type: "text_start";
	/** Provenance of the assistant message this block belongs to (Area 6). */
	readonly source?: import("./messages.js").MessageSource;
}

/**
 * The explicit boundary of an assistant message (D group). Adapters never emit
 * these (their implicit boundaries — tool_result/user_input/terminal — are
 * enough); the seed encoder uses them so ADJACENT assistant messages and
 * EMPTY assistant messages round-trip losslessly.
 */
export interface AssistantStart {
	readonly seq: number;
	readonly type: "assistant_start";
	readonly source?: import("./messages.js").MessageSource;
}

export interface AssistantEnd {
	readonly seq: number;
	readonly type: "assistant_end";
}

export interface TextDelta {
	readonly seq: number;
	readonly type: "text_delta";
	readonly text: string;
}

/**
 * The assistant text block closes. Surfaces flush the paragraph here; a
 * block without an explicit end is closed by the next `TextStart` or the
 * terminal. Adapters may omit it; the union admits it so fixtures and
 * replayable trajectories can carry the boundary explicitly (design v3 §4.1).
 */
export interface TextEnd {
	readonly seq: number;
	readonly type: "text_end";
}

export interface ToolCallStart {
	readonly seq: number;
	readonly type: "tool_call_start";
	readonly callId: string;
	readonly name: string;
	/** Provenance of the assistant message this call belongs to (Area 6). */
	readonly source?: import("./messages.js").MessageSource;
}

/**
 * Incremental JSON characters for one call's arguments.
 *
 * Concatenating every delta for the same `callId` yields the JSON document the
 * model emitted. It is NOT valid JSON until `ToolCallEnd` — consumers that
 * parse mid-stream must tolerate failure, or wait.
 */
export interface ToolCallInputDelta {
	readonly seq: number;
	readonly type: "tool_call_input_delta";
	readonly callId: string;
	readonly inputJsonDelta: string;
}

/**
 * The model finished describing this call.
 * `input` is the parsed document, or `null` when parsing failed — the kernel
 * then decides whether to repair or reject. Adapters never repair silently:
 * a null here is a fact about the model's output, not a defect to hide.
 */
export interface ToolCallEnd {
	readonly seq: number;
	readonly type: "tool_call_end";
	readonly callId: string;
	/** The tool being called — the registry lookup key. */
	readonly name: string;
	readonly input: Readonly<Record<string, unknown>> | null;
}

/**
 * Emitted by the KERNEL (never by an adapter) once a handler returns.
 * The next `adapter.stream()` call translates it back into a provider message.
 */
export interface ToolResultEvent {
	readonly seq: number;
	readonly type: "tool_result";
	readonly callId: string;
	readonly invocationSeq?: number;
	/** Full content — blocks preserved losslessly (D group). */
	readonly content: string | readonly import("./messages.js").ContentBlock[];
	readonly isError: boolean;
	/** Present only when `isError` is true and the handler classified it. */
	readonly errorKind?: ToolErrorKind;
	/** The execution that produced this result (B group) — receipt pairing key. */
	readonly executionId?: string;
	/** Provenance + product tags — preserved losslessly (Area 6). */
	readonly source?: import("./messages.js").MessageSource;
	readonly tags?: readonly string[];
}

/**
 * A human/user input entered the run. Emitted by the harness (session layer)
 * or by the loop's seed encoder — never by a provider. This is what makes a
 * trajectory self-contained: ADR-0002's replay of `seq` 0..N must include the
 * prompts, or the run cannot be rebuilt from its own log.
 */
export interface UserInputEvent {
	readonly seq: number;
	readonly type: "user_input";
	readonly content: string | readonly import("./messages.js").ContentBlock[];
	/** Provenance of the prompt (Area 6) — preserved losslessly. */
	readonly source?: import("./messages.js").MessageSource;
	/** How the input entered the trajectory — a PERSON's skill invocation
	 *  (0.40.0, ADR-0051 Amendment 7), or a runtime delivery of task
	 *  transitions (ADR-0051 Amendment 8, the delivery's durable receipt).
	 *  Display and receipt provenance only: `content` is what the model
	 *  receives and the projection never reads this, so no byte of it
	 *  reaches a request. */
	readonly via?: UserInputVia;
}

export type UserInputVia =
	| { readonly kind: "skill"; readonly name: string; readonly line: string }
	| { readonly kind: "tasks"; readonly items: readonly TaskDeliveryItem[] }
	| { readonly kind: "peer"; readonly event: "message" | "completion"; readonly from: string; readonly messageId: string; readonly rootId: string }
	| { readonly kind: "wake"; readonly wakeId: string; readonly workId: string; readonly cause: string };

export interface TaskDeliveryItem {
	readonly taskId: string;
	readonly transition: "ready" | "exited" | "failed" | "stopped" | "unknown";
}

/** An input the runtime owes the model (a task notice; ADR-0062: a message
 *  or a completion notice from another session; ADR-0064 A3a: a work's wake) —
 *  never a person's, so it never passes onUserMessage (ADR-0057 §4, a wake run
 *  included). */
export const isRuntimeInput = (e: { readonly via?: UserInputVia } | undefined): boolean => e?.via?.kind === "tasks" || e?.via?.kind === "peer" || e?.via?.kind === "wake";

/**
 * Compaction happened at this point in the trajectory. The EXACT
 * replacements are persisted; the projection applies them verbatim — it
 * never re-runs a future version of the compaction algorithm (A group/D group).
 * The replay therefore equals the live run byte for byte, independent of
 * algorithm drift.
 *
 * round 5: `eventSeq` is the STABLE identity — the seq of the specific
 * `tool_result` event that was replaced. The provider callId may repeat
 * across runs and is correlation-only; `callId` is kept for traceability.
 * Only THIS turn's NEWLY cleared results are listed, never a cumulative
 * set of already-cleared markers (round 5).
 *
 * round 4: `eventSeq` is OPTIONAL because sessions written by round three
 * (v1) carry `{callId, content}` entries without it. Those are legal and
 * replay with v1 semantics (replace every tool result with that callId,
 * exactly as the old framework did); records written from now on always
 * carry the eventSeq and replace exactly one result.
 */
export interface CompactedEvent {
	readonly seq: number;
	readonly type: "compacted";
	readonly cleared: readonly { readonly eventSeq?: number; readonly callId: string; readonly content: string }[];
}

/**
 * A tool execution is about to run — the durable START of the side effect
 * (Phase D / Area 3). `executionId` is the framework-generated, persistent
 * identity of THIS logical execution; the provider's `callId` only
 * correlates messages and may repeat across runs. Written BEFORE the
 * handler is invoked, so an interruption between this event and its result
 * leaves an auditably UNCERTAIN state that requires a human decision.
 */
export interface ToolExecutionStarted {
	readonly seq: number;
	readonly type: "tool_execution_started";
	readonly executionId: string;
	readonly callId: string;
	readonly invocationSeq?: number;
	readonly name: string;
	readonly input: Readonly<Record<string, unknown>>;
}

/** The side effect completed successfully. A confirmed success never re-runs. */
export interface ToolExecutionSucceeded {
	readonly seq: number;
	readonly type: "tool_execution_succeeded";
	readonly executionId: string;
	readonly callId: string;
	readonly invocationSeq?: number;
	readonly result: { readonly content: string; readonly isError: false };
	/** round 8: the tags ride on the durable RECEIPT so a crash-window repair
	 *  of the tool_result can reproduce the normal path losslessly. */
	readonly tags?: readonly string[];
}

/**
 * The side effect ran and FAILED. A complete receipt IS the outcome, so this
 * execution is "failed" — NEVER "uncertain", whatever `safeToRetry` says
 * (ADR-0038 superseding ADR-0025 decision #3: uncertainty belongs to the
 * crash window alone — started, no receipt). The run does not pause here;
 * siblings continue and the model retries with the error in hand, and that
 * retry is a NEW call that re-passes the approval chain.
 *
 * `safeToRetry` is the tool's own `idempotent: true` declaration, carried
 * for HISTORY: since ADR-0038 it no longer feeds the ledger's status
 * derivation (runtime/ledger.ts). Its one live consequence is the honest
 * note appended to a non-idempotent failure's result (ADR-0038 Amendment 1).
 */
export interface ToolExecutionFailed {
	readonly seq: number;
	readonly type: "tool_execution_failed";
	readonly executionId: string;
	readonly callId: string;
	readonly invocationSeq?: number;
	readonly error: string;
	readonly errorKind?: ToolErrorKind;
	readonly safeToRetry: boolean;
	/** round 8: tags on the durable receipt, preserved across crash-window repair. */
	readonly tags?: readonly string[];
}

/**
 * A human resolved an execution: "rerun" (the human takes responsibility —
 * the side effect may run again) or "abandoned" (the attempt is treated as
 * failed; the trajectory continues with a recorded denial).
 */
export interface ToolExecutionResolved {
	readonly seq: number;
	readonly type: "tool_execution_resolved";
	readonly executionId: string;
	readonly callId: string;
	readonly invocationSeq?: number;
	readonly resolution: "rerun" | "abandoned";
}

/**
 * A permission `defer` became a real pause (Phase D): the run yields this
 * event, persists the request, and waits for the human decision. The
 * decision id is the durable handle `session.approve(decisionId, ...)`
 * resolves.
 */
export interface PermissionRequested {
	readonly seq: number;
	readonly type: "permission_requested";
	readonly decisionId: string;
	readonly callId: string;
	readonly invocationSeq?: number;
	readonly name: string;
	readonly input: Readonly<Record<string, unknown>>;
	/** W21: the first non-abstain extension's name — the panel's why-asked
	 *  line. Absent on static-hook asks and old logs. */
	readonly speaker?: string;
}

/** The durable answer to a PermissionRequested. */
export interface PermissionDecided {
	readonly seq: number;
	readonly type: "permission_decided";
	readonly decisionId: string;
	/** The invocation this decision binds to (B group). */
	readonly callId?: string;
	readonly invocationSeq?: number;
	readonly decision: "approved" | "denied";
	readonly reason?: string;
	/** E1: the deciding extension's name — present ONLY on policy decisions;
	 *  absent = the human decided (old logs stay compatible). */
	readonly decidedBy?: string;
}

/**
 * A permission request was CLOSED because its run terminated first (B group):
 * an aborted/completed/error run's dangling approval is dead — it is never
 * re-presented and a late approve() cannot resurrect the run.
 */
export interface PermissionExpired {
	readonly seq: number;
	readonly type: "permission_expired";
	readonly decisionId: string;
	readonly reason: string;
}

/**
 * HISTORICAL — the current kernel NEVER emits this event.
 *
 * It marked the C group's failed-receipt pause: a non-idempotent execution
 * that FAILED paused the run until a human ruled. ADR-0038 removed that
 * pause (a complete receipt IS the outcome), so nothing appends this any
 * more — pinned by `packages/core/tests/execution-gate.test.ts` and
 * `packages/runtime/tests/execution.test.ts`, which assert its ABSENCE.
 *
 * The variant stays because the durable contract is frozen (ADR-0051) and
 * old logs replay theirs verbatim (ADR-0038, Consequences): the projection
 * renders nothing for it, and the ledger reports those receipted executions
 * as "failed". The crash window — started, no receipt — is now the only
 * source of uncertainty, and it is resolved through
 * `uncertainExecutions()` / `resolveUncertain()`, not through this event.
 */
export interface UncertainPending {
	readonly seq: number;
	readonly type: "uncertain_pending";
	readonly executionId: string;
	readonly callId: string;
	readonly name: string;
	readonly error: string;
}

/**
 * A user input was VETOED or REWRITTEN by the harness (C group). `replaces`
 * is the seq of the original user_input; the projection skips the original
 * and, when `content` is non-null, produces the replacement instead — the
 * rewritten fact is the ONLY fact every later turn sees. null content = a
 * true veto (the model never receives the message).
 */
export interface UserInputReplaced {
	readonly seq: number;
	readonly type: "user_input_replaced";
	readonly replaces: number;
	readonly content: string | readonly import("./messages.js").ContentBlock[] | null;
	/** Provenance of the replacement — preserved from the hook (round 3). */
	readonly source?: import("./messages.js").MessageSource;
}

/**
 * C area: a MICROCOMPACT boundary — the durable record of a context-clearing
 * decision. `beforeSeq` is the event seq up to which eligible tool results
 * are cleared: the projection replaces every tool_result with seq <=
 * beforeSeq (whose tool is in the compactable whitelist and carries no
 * do-not-compact tag) with a fixed placeholder derived from the stream
 * itself. The decision is a PERSISTED FACT — replaying the same events
 * derives the same messages, byte for byte, after a crash or resume.
 */
export interface MicroCompactEvent {
	readonly seq: number;
	readonly type: "microcompacted";
	readonly beforeSeq: number;
}

/**
 * ADR-0044 — a model-generated summary replaced the covered conversation
 * range. `coversToSeq` is the seq of the LAST covered event. ADR-0055
 * Amendment 2: a checkpoint REPLACES every earlier one — the covered range
 * is (−1, coversToSeq], ranges nest, and only the summarized event with the
 * greatest coversToSeq renders; superseded ones stay durable and render
 * nothing. The projection replaces the covered events with ONE USER
 * message carrying the summary behind a fixed framing line (E6's boundary
 * honesty: the model reads compressed history as CONTEXT, never as a reply
 * it produced — see SUMMARY_FRAMING in kernel/project.ts). Byte-stable: a
 * summarized event is a persisted fact, so the same events derive the
 * same messages on every replay.
 *
 * The summary is generated OFF-LOOP through the session's own adapter —
 * the summary request itself never enters the log, and a failed summary
 * never leaves a record ("nothing happened"). The ORIGINAL events stay on
 * disk forever: /last, /think, and the raw log still reach them.
 */
export interface SummarizedEvent {
	readonly seq: number;
	readonly type: "summarized";
	/** The last covered event's seq; the range is (−1, coversToSeq] — the latest checkpoint replaces the earlier ones. */
	readonly coversToSeq: number;
	/** The model's compression — replaces the covered range in the projection. */
	readonly summary: string;
}

/**
 * ADR-0063 M2 — a committed batch of session records. Core validates,
 * persists and replays it; the records are OPAQUE (the runtime's
 * vocabulary). The batch covers (coversFromSeq, coversToSeq], a non-empty
 * range: coversFromSeq is a cursor (−1 = from the start) and is strictly
 * below coversToSeq. Core guarantees only the shape and coversToSeq < seq;
 * every record's evidence (owner, seq within the range, provenance) is a
 * RUNTIME invariant. An empty batch (`records: []`) means nothing was
 * extracted from that range. `projection`, when present (M3), is the exact
 * bytes the model sees; absent, it renders nothing.
 */
export interface ContextRecordsEvent {
	readonly seq: number;
	readonly type: "context_records";
	readonly batchKey: string;
	readonly coversFromSeq: number;
	readonly coversToSeq: number;
	readonly records: readonly unknown[];
	readonly projection?: string;
	/** The runtime's records semantics that produced `projection`; absent = 0 (legacy). The kernel renders the highest. */
	readonly semanticsVersion?: number;
}

/** Records integrity: the projection re-derived under a newer semantics version, appended; old batches keep their bytes. */
export interface ContextReprojectedEvent {
	readonly seq: number;
	readonly type: "context_reprojected";
	readonly semanticsVersion: number;
	readonly projection: string;
	readonly reason: "migration" | "revalidation";
	readonly stateDigest: string;
}

/**
 * ADR-0064 A2: the starting state of an actor-lease session. Core holds it
 * to seq 0, so a log has at most one and, if present, it is the first event;
 * core does not know which sessions are lease sessions, so "every lease
 * session has exactly one" is kiso-actor's contract, kept by its lease door.
 * A fact, not a request: it carries no human authority, and it is never
 * covered by a checkpoint, so it renders at the head of the projection
 * whatever a summary covers. `meta` (the lease, the work, the source
 * revisions, a digest) is opaque to core.
 */
export interface ContextBootstrapEvent {
	readonly seq: number;
	readonly type: "context_bootstrap";
	readonly meta: Readonly<Record<string, unknown>>;
	/** The exact bytes the model reads. */
	readonly projection: string;
}

/**
 * R-E 0.1.43 / ADR-0047 (Gap B) — an uncommitted model attempt (a suffix
 * WITHOUT a committed stop, or a refused request with no suffix) was abandoned. `voidFromSeq` is the last committed-boundary
 * event's seq (stop / user_input / terminal / compaction / summarized); the
 * voided range is (voidFromSeq, this.seq]. The projection skips the range and
 * the marker itself renders nothing — "a model output suffix without a
 * committed stop is an incomplete draft and must never become committed
 * provider history." Kernel-owned: the AdapterEvent whitelist excludes it, so
 * adapter/extension forgery is invalid_request by construction.
 */
export interface ModelOutputAbandoned {
	readonly seq: number;
	readonly type: "model_output_abandoned";
	readonly voidFromSeq: number;
	readonly reason: string;
	/** #38: the attempt was a refused model request (a thrown context_overflow with a compactor), voided with or without a draft: the durable fact the overflow recovery reads. Optional, so a reader that predates it validates the marker unchanged. */
	readonly cause?: "context_overflow";
}

/** Extended-thinking content. Providers without it emit nothing here. */
export interface Thinking {
	readonly seq: number;
	readonly type: "thinking";
	readonly text: string;
}

/**
 * Token accounting.
 * INVARIANT: at least one `Usage` MUST precede each `Stop`. A turn that cannot
 * report its cost is a turn you cannot bill, cap, or trust.
 *
 * `known: false` means the provider reported NO usage — the token fields
 * are null, never faked as zero (Area 6).
 */
export interface Usage {
	readonly seq: number;
	readonly type: "usage";
	readonly inputTokens: number | null;
	readonly outputTokens: number | null;
	readonly cacheRead: number | null;
	readonly cacheWrite: number | null;
	readonly known: boolean;
	/**
	 * RSN-1: how many of `outputTokens` the model spent THINKING, when the
	 * provider says. It is a SPLIT of the output, not a fifth quantity —
	 * the bill has always counted it, because completion tokens include
	 * reasoning ones (measured: 39 reasoning inside 76 completion, with the
	 * remaining 37 accounting for the answer exactly).
	 *
	 * What was missing is the SPLIT, and the split is what the effort knob
	 * controls. Without it, an arm that costs more cannot be told from an
	 * arm that thought longer — and a cost regression traced to reasoning
	 * length once already had to be found by other means.
	 *
	 * ABSENT means the provider did not report one: the field is missing
	 * entirely from the vendor's response when thinking is off, and missing
	 * on every route whose usage carries no breakdown at all. Absent is not
	 * zero, and a zero here is a provider that measured no thinking.
	 */
	readonly reasoningTokens?: number;
	/**
	 * TRACE-F1: the model id the SERVER says it served, when it says one.
	 *
	 * Every adapter until now spoke only of `options.model` — the id we
	 * ASKED for. A vendor is free to serve something else: a retired name
	 * that is now an alias, a migration id, a silently upgraded tier. The
	 * bench read `deepseek-v4-flash` off its own config for four days while
	 * the server served `deepseek-flash`, and the specified-vs-observed
	 * reconciliation built exactly to catch that never fired, because
	 * nothing produced the observed half.
	 *
	 * Optional because it is the SERVER's statement, not ours: a provider
	 * that reports no model leaves this undefined, and undefined means
	 * "not stated", never "same as requested" (Area 6 — unknown is not a
	 * default).
	 *
	 * It rides the usage event because that is where the adapter holds the
	 * response. NOT because usage arrives once: the contract is AT LEAST
	 * once, and the openai-compat adapter has three exits that can emit it
	 * — believing otherwise is what W22-R1 was, where a second report for
	 * one call was added to the first and put a wrong number on screen. A
	 * consumer of this field must therefore expect repeats, and they are
	 * the same statement rather than two: the adapters capture the served
	 * id ONCE per call and every exit reports that one value.
	 */
	readonly servedModel?: string;
}

/** MG-1 (ADR-0051 Amendment 5): the continuation envelope's scope — WHO
 *  may replay it. Kernel-stamped at the Turn Commit append from the run's
 *  configured binding; an adapter-supplied scope is always overwritten
 *  (adapters are not trusted), and a run with no configured scope has
 *  adapter-emitted continuation stripped at the same boundary. */
export interface ContinuationScope {
	readonly providerId: string;
	readonly apiId: string;
	readonly modelId: string;
	/** Origin only; REQUIRED when providerId === "custom". */
	readonly endpoint?: string;
}

/** One opaque provider block. `data` is bytes to the kernel — serialized
 *  verbatim by the emitting adapter, replayed verbatim by the scope-matched
 *  one, never reconstructed from projected text. */
export interface ContinuationEntry {
	readonly kind: string;
	/** true = the next request is INVALID without it (never dropped; a
	 *  required set over the hard cap voids the turn before commit).
	 *  false = quality-degradable (droppable under the soft cap). */
	readonly required: boolean;
	readonly data: string;
}

export interface Continuation {
	readonly scope: ContinuationScope;
	/** EMISSION ORDER, preserved end to end. */
	readonly entries: readonly ContinuationEntry[];
	/** Present only when OPTIONAL entries were dropped at the soft cap. */
	readonly truncated?: true;
}

export interface Stop {
	readonly seq: number;
	readonly type: "stop";
	readonly reason: StopReason;
	/** MG-1 (Amendment 5): absent on every pre-A5 log — rule 1's truly
	 *  optional field; old logs project byte-identically. */
	readonly continuation?: Continuation;
}

/**
 * Structured failure classification for MODEL / TRANSPORT errors.
 *
 * Distinct from `ToolErrorKind` (which classifies a tool's own failure and
 * which the kernel never branches on): a `StructuredError` is an error the
 * LOOP itself may branch on — `retryable: true` means the loop may retry
 * (backoff, max attempts, state entirely inside the loop — see ADR-0005).
 * Adapters translate provider wire errors into this shape. No regex over
 * error strings anywhere: classification happens at the adapter boundary.
 */
export type ErrorCode =
	| "rate_limit"
	| "overloaded"
	| "network"
	| "timeout"
	| "quota"
	| "api_5xx"
	| "context_overflow"
	| "invalid_request"
	| "unknown";

export interface StructuredError {
	readonly code: ErrorCode;
	readonly status?: number;
	readonly retryable: boolean;
	readonly message: string;
	/** CX-1 F8: the provider's `Retry-After`, normalized to milliseconds
	 *  (finite, >= 0) — the kernel owns retries and honors it; absent when
	 *  the header was missing, unparseable, or a date already past. */
	readonly retryAfterMs?: number;
}

/**
 * Why the whole run ended. The ONE terminal shape every run converges to.
 *
 * Every consumer switches on `kind`; with `exactOptionalPropertyTypes` and
 * `strictNullChecks` on, a terminal that nobody handles is a compile error,
 * not a production mystery. The reference implementation's query() returns 11 different reasons that
 * every consumer discards — here the terminal is an event like any other,
 * so it cannot be lost. See ADR-0004.
 *
 * - `completed`      — the loop ended on its own terms (no tool call, or the
 *                      mode's stop predicate fired).
 * - `max_tokens`     — the provider stopped on its output budget; the model's
 *                      turn is truncated, NOT a clean completion (Phase B).
 * - `max_turns`      — the round budget was consumed.
 * - `error`          — a `StructuredError` the loop could not retry past.
 * - `aborted`        — a human (user) or the parent agent stopped it.
 * - `hook_stopped`   — a Stop-hook prevented continuation.
 */
export type Terminal =
	| { kind: "completed" }
	| { kind: "max_tokens" }
	| { kind: "max_turns"; turns: number }
	| { kind: "error"; error: StructuredError }
	| { kind: "aborted"; by: "user" | "parent" }
	| { kind: "hook_stopped"; hook: string };

/** The kernel yields exactly one of these per run, as its last event. */
export interface TerminalEvent {
	readonly seq: number;
	readonly type: "terminal";
	readonly outcome: Terminal;
}

/**
 * IDENTITY (the three-identity model, R-E 0.1.43 / ADR-0047): an invocation
 * carries THREE ids — `callId` (provider correlation only, may repeat across
 * runs), `invocationSeq` (the framework identity = the call's tool_call_end
 * .seq; OPTIONAL — absent on old logs, present on everything written from
 * 0.1.43), and `executionId` (a specific execution of that invocation, one
 * per started event). Absence is accepted for historical readability and
 * effect evidence; permission authority requires invocationSeq (the owner's
 * ruling, 2026-11-27).
 *
 * The union. Consume it with a `switch (event.type)`; with
 * `strictNullChecks` on, an unhandled variant is a compile error.
 */
export type Event =
	| AssistantStart
	| AssistantEnd
	| TextStart
	| TextDelta
	| TextEnd
	| ToolCallStart
	| ToolCallInputDelta
	| ToolCallEnd
	| ToolResultEvent
	| Thinking
	| Usage
	| Stop
	| UserInputEvent
	| CompactedEvent
	| ToolExecutionStarted
	| ToolExecutionSucceeded
	| ToolExecutionFailed
	| ToolExecutionResolved
	| PermissionRequested
	| PermissionDecided
	| PermissionExpired
	| UncertainPending
	| UserInputReplaced
	| MicroCompactEvent
	| SummarizedEvent
	| ContextRecordsEvent
	| ContextReprojectedEvent
	| ContextBootstrapEvent
	| ModelOutputAbandoned
	| TerminalEvent;

// ── deep-shape helpers (round 5): every variant is validated field by field —
// legal enums, Terminal union members, Usage known/token combos, content
// blocks, plain-object inputs, optional fields when present. A record that
// parses as JSON but violates its variant's shape is corruption, never
// history.

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
	typeof v === "object" && v !== null && !Array.isArray(v);

/** round 9: counts (seq, tokens, turns, status) are non-negative SAFE integers —
 *  negative values, NaN, Infinity, and fractional values are rejected. */
const isNonNegativeInt = (v: unknown): v is number =>
	typeof v === "number" && Number.isSafeInteger(v) && v >= 0;

const STOP_REASONS = new Set<StopReason>([
	"end_turn",
	"tool_use",
	"max_tokens",
	"stop_sequence",
	"abort",
	"error",
	"refusal",
	"pause_turn",
	"content_filter",
	"context_window",
	"function_call",
]);

const TOOL_ERROR_KINDS = new Set<ToolErrorKind>(["invalid_input", "precondition", "transient", "fatal"]);


const MESSAGE_SOURCES = new Set<import("./messages.js").MessageSource>([
	"user",
	"suggestion",
	"tool_result",
	"subagent",
	"system",
	"model",
]);

const MEDIA_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);

/**
 * A ContentBlock: text (text: string) or image (sourceType with the
 * documented payload — url for "url", data + mediaType for "base64").
 * round 9: the two payload kinds are STRICTLY EXCLUSIVE — a url block must not
 * carry data, a base64 block must not carry url.
 */
function isContentBlock(v: unknown): boolean {
	if (!isPlainObject(v)) return false;
	if (v.type === "text") return typeof v.text === "string";
	if (v.type !== "image") return false;
	if (v.sourceType === "url") {
		return typeof v.url === "string" && v.data === undefined;
	}
	if (v.sourceType === "base64") {
		return typeof v.data === "string" && typeof v.mediaType === "string" && MEDIA_TYPES.has(v.mediaType) && v.url === undefined;
	}
	return false;
}

/** string content, or an array whose EVERY element is a legal ContentBlock. */
function isContent(v: unknown): boolean {
	return typeof v === "string" || (Array.isArray(v) && v.every(isContentBlock));
}

function isSource(v: Record<string, unknown>): boolean {
	return v.source === undefined || MESSAGE_SOURCES.has(v.source as import("./messages.js").MessageSource);
}

const TASK_TRANSITIONS = new Set(["ready", "exited", "failed", "stopped", "unknown"]);
function isVia(v: Record<string, unknown>): boolean {
	if (v.via === undefined) return true;
	const via = v.via as Record<string, unknown>;
	if (!isPlainObject(via)) return false;
	if (via.kind === "skill") return typeof via.name === "string" && via.name !== "" && typeof via.line === "string" && via.line !== "";
	if (via.kind === "wake") return [via.wakeId, via.workId, via.cause].every((x) => typeof x === "string" && x !== "");
	if (via.kind === "peer") return (via.event === "message" || via.event === "completion") && [via.from, via.messageId, via.rootId].every((x) => typeof x === "string" && x !== "");
	const items = via.items;
	return via.kind === "tasks" && Array.isArray(items) && items.length > 0 && items.every((i) => isPlainObject(i) && typeof i.taskId === "string" && i.taskId !== "" && TASK_TRANSITIONS.has(i.transition as string));
}

function isTags(v: Record<string, unknown>): boolean {
	return v.tags === undefined || (Array.isArray(v.tags) && v.tags.every((t) => typeof t === "string"));
}

function isErrorKind(v: Record<string, unknown>): boolean {
	return v.errorKind === undefined || TOOL_ERROR_KINDS.has(v.errorKind as ToolErrorKind);
}

function isExecutionId(v: Record<string, unknown>): boolean {
	return v.executionId === undefined || typeof v.executionId === "string";
}

/** R-E 0.1.43: the optional framework invocation identity — absent on old
 *  logs, otherwise a non-negative safe integer (the tool_call_end.seq). */
const isInvocationSeq = (v: Record<string, unknown>): boolean => v.invocationSeq === undefined || isNonNegativeInt(v.invocationSeq);

/** A StructuredError — the shape the `error` terminal carries. round 9: a
 *  status, when present, is a non-negative safe integer (no negatives,
 *  NaN, Infinity, or fractions). */
function isStructuredError(v: unknown): boolean {
	if (!isPlainObject(v)) return false;
	return (
		ERROR_CODES.has(v.code as ErrorCode) &&
		typeof v.retryable === "boolean" &&
		typeof v.message === "string" &&
		(v.status === undefined || isNonNegativeInt(v.status))
	);
}

/** Terminal union members validated by their own required fields. */
function isTerminal(v: unknown): boolean {
	if (!isPlainObject(v)) return false;
	switch (v.kind) {
		case "completed":
		case "max_tokens":
			return true;
		case "max_turns":
			return isNonNegativeInt(v.turns); // round 9: a turn count is a safe integer
		case "error":
			return isStructuredError(v.error);
		case "aborted":
			return v.by === "user" || v.by === "parent";
		case "hook_stopped":
			return typeof v.hook === "string";
		default:
			return false;
	}
}

/**
 * Usage invariant (Area 6/round 9): `known: false` means the provider reported
 * NO usage — every token field is null, never faked as zero. `known: true`
 * means SOME usage was reported — AT LEAST ONE field is a non-negative
 * safe integer; the others are null when the provider did not report
 * them.
 */
/** A5: shape-checked ONLY when present — rule 1's truly-optional clause.
 *  The key set stays open, so older bins load newer logs unchanged. */
function isContinuation(v: unknown): boolean {
	if (v === undefined) return true;
	if (typeof v !== "object" || v === null) return false;
	const c = v as Record<string, unknown>;
	const s = c.scope;
	if (typeof s !== "object" || s === null) return false;
	const sc = s as Record<string, unknown>;
	if (typeof sc.providerId !== "string" || typeof sc.apiId !== "string" || typeof sc.modelId !== "string") return false;
	if (sc.endpoint !== undefined && typeof sc.endpoint !== "string") return false;
	if (!Array.isArray(c.entries)) return false;
	for (const e of c.entries) {
		if (typeof e !== "object" || e === null) return false;
		const r = e as Record<string, unknown>;
		if (typeof r.kind !== "string" || typeof r.required !== "boolean" || typeof r.data !== "string") return false;
	}
	return c.truncated === undefined || c.truncated === true;
}

function isUsage(v: Record<string, unknown>): boolean {
	if (typeof v.known !== "boolean") return false;
	// TRACE-F1: a stated served model is a NON-EMPTY string. An empty one is
	// a provider field we failed to read, and it would reconcile as a
	// contradiction against every requested id — absent says "not stated".
	if (v.servedModel !== undefined && (typeof v.servedModel !== "string" || v.servedModel === "")) return false;
	// RSN-1: a reported split is a non-negative integer, and it CANNOT ride
	// a `known: false` event — that says the provider reported nothing, and
	// a number here would be reporting something.
	if (v.reasoningTokens !== undefined) {
		if (!isNonNegativeInt(v.reasoningTokens) || v.known === false) return false;
	}
	const tokens = [v.inputTokens, v.outputTokens, v.cacheRead, v.cacheWrite];
	if (v.known === false) return tokens.every((t) => t === null);
	return tokens.some((t) => isNonNegativeInt(t)) && tokens.every((t) => t === null || isNonNegativeInt(t));
}

/**
 * Per-variant runtime validation (round 5): the table is
 * `satisfies Record<Event["type"], ...>` — adding a variant without a
 * validator here is a compile error (ADR-0003).
 */
const EVENT_VALIDATORS = {
	assistant_start: (v: Record<string, unknown>) => isSource(v),
	assistant_end: () => true,
	text_start: (v: Record<string, unknown>) => isSource(v),
	text_delta: (v: Record<string, unknown>) => typeof v.text === "string",
	text_end: () => true,
	tool_call_start: (v: Record<string, unknown>) =>
		typeof v.callId === "string" && typeof v.name === "string" && isSource(v),
	tool_call_input_delta: (v: Record<string, unknown>) =>
		typeof v.callId === "string" && typeof v.inputJsonDelta === "string",
	tool_call_end: (v: Record<string, unknown>) =>
		typeof v.callId === "string" && typeof v.name === "string" && (v.input === null || isPlainObject(v.input)),
	tool_result: (v: Record<string, unknown>) =>
		typeof v.callId === "string" &&
		isContent(v.content) &&
		typeof v.isError === "boolean" &&
		// round 9: an errorKind is only meaningful on an ERROR result.
		(v.isError === true || v.errorKind === undefined) &&
		isErrorKind(v) &&
		isExecutionId(v) &&
		isSource(v) &&
		isTags(v) && isInvocationSeq(v),
	thinking: (v: Record<string, unknown>) => typeof v.text === "string",
	usage: isUsage,
	stop: (v: Record<string, unknown>) => STOP_REASONS.has(v.reason as StopReason) && isContinuation(v.continuation),
	user_input: (v: Record<string, unknown>) => isContent(v.content) && isSource(v) && isVia(v),
	compacted: (v: Record<string, unknown>) =>
		Array.isArray(v.cleared) &&
		v.cleared.every(
			(c) =>
				isPlainObject(c) &&
				// round 4: eventSeq is optional — v1 (round three) entries are
				// {callId, content} and remain legal; v2 entries must carry a
				// valid eventSeq.
				(c.eventSeq === undefined || isNonNegativeInt(c.eventSeq)) &&
				typeof c.callId === "string" &&
				typeof c.content === "string",
		),
	tool_execution_started: (v: Record<string, unknown>) =>
		typeof v.executionId === "string" &&
		typeof v.callId === "string" &&
		typeof v.name === "string" &&
		isPlainObject(v.input) && isInvocationSeq(v),
	tool_execution_succeeded: (v: Record<string, unknown>) =>
		typeof v.executionId === "string" &&
		typeof v.callId === "string" &&
		isPlainObject(v.result) &&
		typeof (v.result as Record<string, unknown>).content === "string" &&
		(v.result as Record<string, unknown>).isError === false &&
		isTags(v) && isInvocationSeq(v),
	tool_execution_failed: (v: Record<string, unknown>) =>
		typeof v.executionId === "string" &&
		typeof v.callId === "string" &&
		typeof v.error === "string" &&
		typeof v.safeToRetry === "boolean" &&
		isErrorKind(v) &&
		isTags(v) && isInvocationSeq(v),
	tool_execution_resolved: (v: Record<string, unknown>) =>
		typeof v.executionId === "string" &&
		typeof v.callId === "string" &&
		(v.resolution === "rerun" || v.resolution === "abandoned") && isInvocationSeq(v),
	permission_requested: (v: Record<string, unknown>) =>
		typeof v.decisionId === "string" &&
		typeof v.callId === "string" &&
		typeof v.name === "string" &&
		isPlainObject(v.input) &&
		(v.speaker === undefined || typeof v.speaker === "string") && isInvocationSeq(v),
	permission_decided: (v: Record<string, unknown>) =>
		typeof v.decisionId === "string" &&
		(v.decision === "approved" || v.decision === "denied") &&
		(v.callId === undefined || typeof v.callId === "string") &&
		(v.reason === undefined || typeof v.reason === "string") &&
		(v.decidedBy === undefined || typeof v.decidedBy === "string") && isInvocationSeq(v),
	permission_expired: (v: Record<string, unknown>) => typeof v.decisionId === "string" && typeof v.reason === "string",
	uncertain_pending: (v: Record<string, unknown>) =>
		typeof v.executionId === "string" && typeof v.callId === "string" && typeof v.name === "string" && typeof v.error === "string",
	microcompacted: (v: Record<string, unknown>) => isNonNegativeInt(v.beforeSeq),
	// ADR-0064 A2: at most one, at seq 0 (not "exactly one": that is the lease door's); a non-empty projection.
	context_bootstrap: (v: Record<string, unknown>) => v.seq === 0 && isPlainObject(v.meta) && typeof v.projection === "string" && v.projection.length > 0,
	// ADR-0044: coversToSeq is a seq boundary BEFORE this event (a summary
	// covers only what preceded it), and the summary is non-empty text.
	summarized: (v: Record<string, unknown>) =>
		isNonNegativeInt(v.coversToSeq) &&
		typeof v.summary === "string" &&
		v.summary.length > 0 &&
		(v.coversToSeq as number) < (v.seq as number),
	// ADR-0063 M2: the batch covers (from, to], a non-empty range before this event (from may be the −1 cursor); records are opaque.
	context_records: (v: Record<string, unknown>) =>
		typeof v.batchKey === "string" && v.batchKey !== "" && Number.isSafeInteger(v.coversFromSeq) && (v.coversFromSeq as number) >= -1 && isNonNegativeInt(v.coversToSeq) &&
		(v.coversFromSeq as number) < (v.coversToSeq as number) && (v.coversToSeq as number) < (v.seq as number) && Array.isArray(v.records) && (v.projection === undefined || typeof v.projection === "string") &&
		(v.semanticsVersion === undefined || isNonNegativeInt(v.semanticsVersion)),
	context_reprojected: (v: Record<string, unknown>) =>
		isNonNegativeInt(v.semanticsVersion) && typeof v.projection === "string" && (v.reason === "migration" || v.reason === "revalidation") && typeof v.stateDigest === "string" && v.stateDigest !== "",
	// R-E 0.1.43: the void starts at a committed boundary BEFORE the marker, never at or after it. An empty range
	// (voidFromSeq = seq - 1) is legal: a refused attempt with no draft (#38 cause).
	model_output_abandoned: (v: Record<string, unknown>) => isNonNegativeInt(v.voidFromSeq) && typeof v.reason === "string" && (v.voidFromSeq as number) < (v.seq as number) && (v.cause === undefined || v.cause === "context_overflow"),
	user_input_replaced: (v: Record<string, unknown>) =>
		isNonNegativeInt(v.replaces) && (v.content === null || isContent(v.content)) && isSource(v),
	terminal: (v: Record<string, unknown>) => isTerminal(v.outcome),
} satisfies Record<Event["type"], (v: Record<string, unknown>) => boolean>;

/**
 * Runtime type guard for the union. The store validates every JSONL record
 * with it: valid JSON that is not a kiso event is corruption, not history.
 */
export function isKisoEvent(value: unknown): value is Event {
	if (typeof value !== "object" || value === null) return false;
	const v = value as Record<string, unknown>;
	if (typeof v.type !== "string" || !isNonNegativeInt(v.seq)) return false;
	const validate = EVENT_VALIDATORS[v.type as Event["type"]];
	return validate !== undefined && validate(v);
}
