/**
 * AgentSession — the durable multi-turn conversation (Phase C/D).
 *
 * A session owns ONE EventLog, seeded from disk on load and continued in
 * memory. Each `run(input)`:
 *
 *   1. appends the user input to the log AND the store (durable first);
 *   2. drives the kernel loop against the session's log — every adapter
 *      call is a pure projection of that log (ADR-0002), so multi-turn
 *      context is free;
 *   3. writes every event to the store BEFORE yielding it (write-ahead);
 *   4. yields the stream; the run's `runId` and `abort()` ride on the Run
 *      handle, not on the event union.
 *
 * Phase D adds the human-in-the-loop surface:
 *   - `pendingApprovals()` — pauses that still await a decision
 *     (permission_requested without permission_decided);
 *   - `approve(decisionId, allow)` — resumes a paused run in-process, or
 *     persists the decision directly when the run is gone;
 *   - `uncertainExecutions()` / `resolveUncertain(...)` — the ledger of
 *     interrupted side effects and the human's rerun/abandon verdict.
 *
 * Restart recovery is the same code path as a second run: rebuild the log
 * from the JSONL, continue numbering where the file ended.
 *
 * the ergonomics batch B4 (pure move): the Run class lives in run.ts, the recovery
 * support in recovery.ts, the E1/E2 composition helpers in compose.ts —
 * same package, same exports (index.ts re-exports all four).
 */

import {
	EventLog,
	projectMessages,
	SUMMARY_FRAMING,
	type AbortSignalLike,
	type Adapter,
	type Event,
	type KisoExtension,
	type Message,
	type PermissionDecision,
	type Tool,
	type ToolSpec,
	type EventInput,
	type RetryInfo,
	type StreamOptions,
	type ContentBlock,
	type MessageSource,
} from "@vincemakes/kiso-core";
import { executionLedger } from "./ledger.js";
import { overflowBelt, type OverflowMeasure } from "./overflow-belt.js";
import { windowLearner } from "./window-learner.js";
import { denialResult, isRuntimeInput, type ContinuationScope } from "@vincemakes/kiso-core";
import { buildProfile, hasSessionsTools, readForkOrigin, readProfile, writeProfile, writeSessionsTools, writeSummary } from "./profile.js";
import { forkNote } from "./fork.js";
import { truncateTitle } from "./title.js";
import { summarizeEvents } from "./session-summary.js";
import { lookupModelMetadata, resolveReasoning, type ReasoningSetting } from "./provider/metadata.js";
import {
	DROP_PLACEHOLDER,
	estimateSummarySavings,
	DEFAULT_CONTEXT_WINDOW,
	KEEP_RECENT_ROUNDS,
	KEEP_TOKENS_DEFAULT,
	lastSummaryPoint,
	MAX_SUMMARY_FAILURES,
	policyTriggerFromWindow,
	serializeCovered,
	MANUAL_SUMMARY_BUDGET,
	SUMMARY_MAX_OUTPUT,
	resolveCheckpoint,
	snapshotCheckpointSections,
	summarizeConversation,
	SummaryBudgetExhausted,
	summaryBoundarySeq,
} from "./summarize.js";
import type { CheckpointSection, ResolvedCheckpoint } from "./summarize.js";
import { canonicalizeUsageForModel } from "./usage/canonical.js";
import { contextAnchor } from "./context-anchor.js";
import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { estimateTokens } from "./estimate-tokens.js";
import { StaleWriterError, type SessionStore, type StoreRecord } from "./store.js";
import { composeHooks, composeSystemPrompt, microcompactFor, runBasePrompt } from "./compose.js";
import { checkpointBoundarySeq } from "./checkpoint.js";
import { ABORTED_BEFORE_EXECUTION, unansweredAbortedCalls } from "./aborted-calls.js";
import { breakEvenFactor, guardedPruneSeq, KEEP_COMPACTABLE_RESULTS, microcompactBoundarySeq, outputReserve, phaseEnd, runsACheck, tierReason, tiersFor } from "./compaction-policy.js";
import { Run } from "./run.js";
import { TaskDelivery, type TaskDeliveryOptions } from "./tasks/delivery.js";
import { PeerDelivery, type PeerDeliveryOptions, type PeerOutcome } from "./peer-delivery.js";
import type { TaskManager } from "./tasks/manager.js";
// TUI2-R3v2 ③ — the side query rides the SAME tracer the runs ride; that
// sameness is the whole point (one ledger, one shape, no second path).
import { RequestTracer, traceGuard } from "./trace/guard.js";
import { EXTRACTOR_SYSTEM, extractRange, type ExtractionOutcome } from "./records-extract.js";
import { projectionCap, recordCoverage, recordsBatch } from "./session-records.js";
import { currentBatch, planReprojection, type RenderMemo } from "./records-integrity.js";
import { stripRecordProjections, withoutRecordProjections } from "./records-isolation.js";
import { DEFAULT_STREAM_IDLE_MS, idleGuard } from "./idle-guard.js";
import { runtimeVersion } from "./trace/writer.js";

/** TUI2-R3v2 ③ — one off-trajectory model request (session.sideQuery).
 *  Deliberately tiny: a purpose to mark it in the trace, its own short
 *  system prompt, one user message, and an abort. No tools — a side
 *  query answers, it never acts. */
export interface SideQueryOptions {
	/** what this request is FOR — lands in the trace as `purpose`. */
	readonly purpose: string;
	/** the side query's OWN system prompt; the session's is not sent. */
	readonly systemPrompt: string;
	/** the single user message. */
	readonly prompt: string;
	readonly maxTokens?: number;
	/** cancels the request — the CLI wires esc to it. */
	readonly signal?: AbortSignalLike;
}

export interface FollowUpOptions {
	/** what is asked after the run's last reply, as the person's next message; absent: the built-in ask for the line the
	 *  person may send next (FOLLOW_UP_ASK), and the answer comes back as that one line (cleaned as the apps show it) */
	readonly ask?: string;
	readonly maxTokens?: number;
	readonly signal?: AbortSignalLike;
}

/** A session whose disk write was rejected (stale handle) is PERMANENTLY
 * poisoned: its in-memory log no longer matches the disk, so no further
 * run may proceed — reload the session (round 1). */
export class PoisonedSessionError extends Error {
	constructor(reason: string) {
		super(`session is poisoned: ${reason} — reload it; the in-memory log no longer matches the disk`);
		this.name = "PoisonedSessionError";
	}
}

/** ADR-0038: a verdict asked for on a call this session is still running (only an interrupted one takes a verdict). */
export class ExecutionLiveError extends Error {
	readonly executionId: string;
	constructor(executionId: string) {
		super(`this action is still running: only an interrupted action takes a verdict (${executionId})`);
		this.name = "ExecutionLiveError";
		this.executionId = executionId;
	}
}

export class ResumeBlockedError extends Error {
	readonly uncertain: readonly { executionId: string; callId: string; name: string }[];
	constructor(uncertain: readonly { executionId: string; callId: string; name: string }[]) {
		super(
			`resume is blocked by ${uncertain.length} uncertain execution(s): ` +
				uncertain.map((u) => `${u.name}(${u.executionId})`).join(", ") +
				" — resolve each with resolveUncertain(executionId, 'rerun'|'abandoned') first",
		);
		this.name = "ResumeBlockedError";
		this.uncertain = uncertain;
	}
}

export interface ApprovalRequest {
	readonly decisionId: string;
	readonly callId: string;
	readonly name: string;
	readonly input: Readonly<Record<string, unknown>>;
}

/** The /compact result — what the NoticeCell shows (ADR-0044). */
export interface SummarizeResult {
	readonly coversToSeq: number;
	readonly summary: string;
	/** The estimated tokens the compression saved (chars/4 proxy). */
	readonly savedTokens: number;
}

/** W18: the knowable pre-call data, surfaced through onStart — everything
 *  the indicator's indeterminate row shows (rounds, the token estimate)
 *  is computed locally BEFORE the one adapter call; no fraction exists. */
export interface CompactInfo {
	readonly coversToSeq: number;
	/** The covered user rounds — the inputs in (previous summary point, boundary]. */
	readonly rounds: number;
	/** The covered content's estimated tokens (the chars/4 proxy). */
	readonly tokens: number;
}

/** @deprecated the canonical name is `Session` (root export, 1.1.0); this alias is removed in the next major. */
/**
 * 0.39.2 — thinking OFF for a manual summary, where it can be turned off.
 *
 * The summary call sent no reasoning at all, so it ran at the provider's
 * default, and for a model whose thinking defaults ON the reasoning tokens
 * came out of the same output budget as the checkpoint. Resolved through
 * `resolveReasoning` — the one authority the `/model` path uses — so it
 * only ever sends a NATIVE value for a model the registry knows. For a
 * model it does not know (66 of the 73 profiles on the machine this was
 * found on, the failing one among them) it sends nothing, exactly as
 * before: a raw field to an unknown model can be a 400. That is why this
 * is an optimisation and the scaled budget is the fix — the budget
 * reaches every model, this reaches the ones we can vouch for.
 */
/** ADR-0064 A2: a lease session skips the in-band checkpoint call (never thrown out of the session). */
class BootstrapSessionSummary extends Error {}

function summaryReasoning(model: string, baseUrl: string | undefined): { reasoning?: { readonly thinking?: "adaptive" | "enabled" | "disabled"; readonly effort?: string } } {
	const r = resolveReasoning(model, { thinking: "disabled", effort: "default" }, baseUrl);
	return r.ok && r.wire.thinking !== undefined ? { reasoning: r.wire } : {};
}

type WireSetting = { readonly thinking?: "adaptive" | "enabled" | "disabled"; readonly effort?: string };

/** The follow-up's built-in ask (Session.followUp with no `ask`): a prediction of the short message the person may
 *  send next, allowed to be empty. An ask for "the next message" restated the agent's open questions, approved risky
 *  steps and made up the person's decisions (finding #46, owner 2026-12-04). No language is named: "their own words
 *  and language" carries it. */
export const FOLLOW_UP_ASK = [
	"Predict the next message the person would most naturally type to you now, in their own words and language.",
	"Reply with only that message, or with nothing at all.",
	"- Keep it short: 1 to 12 words in English, or 2 to 30 characters in Chinese. One sentence, no quotes, no markdown.",
	"- It is the person speaking to you (\"run the tests\", \"hold off on the commit\"), never you speaking to them.",
	"- If you just recommended one option, predict the person taking it, briefly (\"go with B\").",
	"- If you asked several questions or offered options without a clear recommendation, reply with nothing. Never restate your questions.",
	"- Do not add a new idea, ask a question, praise or evaluate.",
	"- Do not approve spending, sending, publishing, pushing, merging or deleting on the person's behalf: reply with nothing instead.",
	"- If the work is done and nothing obvious follows, or your last turn failed or misread the request, reply with nothing.",
].join("\n");

/** The built-in follow-up's answer as a line: its one line, without quotes around it; "" (no suggestion) for none, and
 *  "" for anything that is not one short message of the person's: more than one line or sentence, markdown, over 12
 *  words (over 100 characters; in Chinese, outside 2 to 30 characters), a question, the assistant's voice, or praise or
 *  thanks. A rejected answer is dropped, not cut or repaired: a changed message is not one the person would send. */
export function followUpLine(text: string): string {
	const lines = text.split("\n").map((l) => l.trim()).filter((l) => l !== "");
	const bare = (lines[0] ?? "").replace(/^["'`\u201c\u2018\u300c]+|["'`\u201d\u2019\u300d]+$/g, "").trim();
	// the ways of saying "nothing" in words, with or without a closing stop
	if (bare === "" || /^(nothing|none|\(nothing\)|\u65e0|\uff08\u65e0\uff09|\u7a7a)[.!\u3002\uff01]?$/i.test(bare)) return "";
	if (lines.length > 1 || /[*#`]|^\s*[-\u2022]\s|^\d+[.)]\s/.test(bare) || [...bare].length > 100) return "";
	// length: characters without spaces for a line with Chinese in it, else words
	if (/[\u3400-\u9fff\uf900-\ufaff]/.test(bare)) {
		const n = [...bare.replace(/\s/g, "")].length;
		if (n < 2 || n > 30) return "";
	} else if (bare.split(/\s+/).length > 12) return "";
	// a second sentence (a sentence end followed by more text; a dot inside a name or path is not one), or a question
	if (/[.!?](?=\s+\S)|[\u3002\uff01\uff1f](?=.)/.test(bare) || /[?\uff1f]$/.test(bare)) return "";
	// the assistant speaking: "I'll", "let me", "I can", and the same openings in Chinese
	if (/^(i'll|i will|let me|i can|sure,|okay, i|\u597d\u7684[,\uff0c]?\u6211|\u6211\u6765|\u6211\u4f1a|\u6211\u53ef\u4ee5|\u6211\u5148)/i.test(bare)) return "";
	// praise or thanks
	if (/^(great|perfect|nice|awesome|thanks|thank you|\u592a\u597d\u4e86|\u5b8c\u7f8e|\u5f88\u597d|\u4e0d\u9519|\u8c22\u8c22)/i.test(bare)) return "";
	return bare;
}

/** The built-in follow-up's room when its thinking cannot be turned off: a one-line answer after the model's own thinking. */
const FOLLOW_UP_THINKING_ROOM = 600;

/** The session title's ask (Session.title). The language is named, unlike the follow-up's: the title sees one message
 *  and no history, and a short greeting under an English ask came back English (ds, a three-character Chinese
 *  greeting: 5 of 10 English titles without the clause, 0 of 10 with it; owner 2026-11-04). */
export const TITLE_PROMPT = "Write a short title (2 to 8 words) for a conversation that opens with the user's message, in the language of that message. Only the title: no quotes, no punctuation at the end.";

/** No thinking for a side answer, where the model table says how: thinking disabled, else effort `none`; null when the
 *  table knows neither (then nothing is sent: a raw field to an unknown model can be a 400). */
function quietReasoning(model: string, baseUrl: string | undefined): WireSetting | null {
	const off = resolveReasoning(model, { thinking: "disabled", effort: "default" }, baseUrl);
	if (off.ok && off.wire.thinking !== undefined) return off.wire;
	const none = resolveReasoning(model, { thinking: "default", effort: "none" }, baseUrl);
	return none.ok && none.wire.effort !== undefined ? none.wire : null;
}

/** A model's title as a name: its first non-empty line, without quotes around it or punctuation at its end, its spaces
 *  collapsed, at most 60 characters (finding #45: cut at a word boundary and ended with "…"); "" when no letter or
 *  digit is left. */
export function cleanTitle(text: string): string {
	const line = text.split("\n").map((l) => l.trim()).find((l) => l !== "") ?? "";
	// quotes and ending punctuation can wrap each other ("Title." / Title"."): strip both until neither is left
	let bare = line;
	for (let was = ""; was !== bare; ) (was = bare), (bare = bare.replace(/^["'`\u201c\u2018\u300c]+|["'`\u201d\u2019\u300d]+$/g, "").replace(/[.!?;:,\u3002\uff01\uff1f\uff1b\uff1a\uff0c]+$/u, "").trim());
	bare = bare.replace(/\s+/g, " ");
	// the same budget and the same cut as `sessionTitle` and a fork's inherited title
	const cut = truncateTitle(bare);
	return /[\p{L}\p{N}]/u.test(cut) ? cut : "";
}

/** The re-projection event a plan asks for, or nothing. */
const reprojected = (plan: ReturnType<typeof planReprojection>): EventInput[] =>
	plan.kind === "write" ? [{ type: "context_reprojected", semanticsVersion: plan.semanticsVersion, projection: plan.projection, reason: plan.reason, stateDigest: plan.stateDigest } as EventInput] : [];

/** ADR-0057 §5 (3e D1): a steer detaches a foreground command only once it
 *  is this old — a command about to end on its own is left to end. */
export const AUTO_DETACH_MIN_AGE_MS = 2_000;

/** First-party (`./internal`, never the root): the agent's live-session map hears each settled run of a session and asks
 *  whether one is in flight, to drop a closed session once nothing runs in it. Kept off the class so the public `Session`
 *  surface does not move. */
const runSettledListeners = new WeakMap<AgentSession, Set<() => void>>();
let activeRunCount: (session: AgentSession) => number;
export function sessionHasActiveRun(session: AgentSession): boolean {
	return activeRunCount(session) > 0;
}
export function onSessionRunSettled(session: AgentSession, listener: () => void): () => void {
	let listeners = runSettledListeners.get(session);
	if (listeners === undefined) runSettledListeners.set(session, (listeners = new Set()));
	listeners.add(listener);
	return () => void listeners.delete(listener);
}

export class AgentSession {
	readonly id: string;
	readonly log: EventLog;
	readonly #store: SessionStore;
	// NOT readonly since 0.1.23: /model replaces it between runs (the
	// constructor, setAdapter, and setModelBinding are the only writers).
	#adapter: Adapter;
	/** the unwrapped adapter off-trajectory requests use; absent: `#adapter` */
	#sideAdapter: Adapter | undefined;
	/** the last request a run sent, as the provider adapter got it (in memory only): what followUp sends again */
	#lastRequest: StreamOptions | null = null;
	readonly #config: SessionConfig;
	/** 0.51.0: the checkpoint every summary call is built from — resolved ONCE at construction from a snapshot of `contextPolicy.checkpointSections`; the raw host array is never read again. */
	readonly #checkpoint: ResolvedCheckpoint | undefined;
	// PH-1a (finding PH-F8, P0): the LIVE model binding. #config froze the
	// startup model/provider, so a /model switch replaced the adapter while
	// every later run kept sending the OLD model id and canonicalizing
	// usage under the OLD route. These two travel WITH the adapter now —
	// setModelBinding writes all three in one call; runs read them through
	// #effectiveConfig at run construction (next-turn semantics, same as
	// setAdapter always had).
	#model: string;
	#provider: "anthropic" | "openai-compat" | "openai-responses" | undefined;
	// OR-1: the fourth passenger — the endpoint moves with the adapter too.
	#baseUrl: string | undefined;
	// MG-1 (A5): travels WITH the adapter, same next-turn semantics.
	#continuationScope: ContinuationScope | undefined;
	// XP-1: the selected axes; resolved per request (next-turn semantics).
	#reasoning: ReasoningSetting;
	// CTX-1: the compaction threshold is derived from the LIVE model's window,
	// so it is a passenger on the binding like the four above. PH-F8 fixed
	// exactly this class — a frozen startup value still in use after a switch
	// — for the model id, the provider, the endpoint and the scope. The
	// threshold was one field over and was never asked.
	#microcompact: { readonly thresholdTokens: number } | undefined;
	// XP-1: a legacy session records revision 1 at the next explicit
	// selection or first request — never eagerly at open.
	#profilePending: boolean;
	/** DC-60: set until a NEW session's first durable event lands. */
	#newSession: { readonly workspace: string | null } | undefined;
	/** ADR-0062 Amendment 1: the host's table, to be followed once the first event is written (the lock is held) */
	#followHost: { readonly sessionsTools: boolean } | undefined;
	/** 0.40.0: the config profile name of the live binding (configuration:
	 *  each revision records the name in force when it is written). */
	#profileName: string | null;
	/** 0.40.0: what this open's drift acknowledgement replaced — the CLI
	 *  says so once. Null when the session opened without material drift. */
	readonly driftAcknowledgement: import("./agent.js").DriftAcknowledgement | null;
	readonly #pendingResolvers = new Map<string, (decision: PermissionDecision) => void>();
	readonly #answered = new Set<string>();
	/** round 4 (adversarial): verdicts the human GAVE, recorded when passed to a live
	 *  resolver. If an abort races the verdict, the loop / recovery queries
	 *  these and records the decision (exactly once) instead of losing it. */
	readonly #approvalVerdicts = new Map<string, boolean>();
	/** round 5(P1-5): verdicts submitted to a LIVE resolver but not yet known
	 *  durable. An async generator only advances on next(), so approve()
	 *  CANNOT wait for the loop to persist — that would deadlock (the
	 *  consumer waits while the generator needs a next()). Instead the
	 *  verdict is recorded here, and the Run's iterator FINALLY flushes
	 *  every not-yet-durable verdict to disk — an abandoned generator can
	 *  never lose a verdict the human gave. (CT-1: uncertainty verdicts no
	 *  longer have a live resolver — the loop never took one since
	 *  ADR-0038 — so they always take the direct-persist path below.) */
	readonly #pendingDurableApprovals = new Map<string, boolean>();
	#poisoned: string | null = null;
	/** E6 (h): the circuit-breaker counter — consecutive auto-policy
	 *  summary failures this session (a success resets it). */
	#summaryFailures = 0;
	/** M2b: the one extraction in flight (at most one per session) and, once settled, its outcome. */
	#recordsFlight: { outcome?: ExtractionOutcome } | undefined;
	/** 0.40.0: usage at or before this seq was billed under another model — never an anchor. */
	#anchorFloorSeq = -1;
	/** A1b: the window the tiers are drawn from — the live binding's, once a
	 *  switch states one (CTX-1: the threshold travels with the model). */
	#tiersWindow: number | undefined;
	#lastUsageAt: number | undefined;

	/** 0.40.0: when the provider last billed this session (epoch ms) — the
	 *  record's time on load, the write's time after. A provider's prompt
	 *  cache expires with time, so an old bill means a cold prefix. */
	get lastUsageAt(): number | undefined {
		return this.#lastUsageAt;
	}

	/** Permanently invalidate the session after a rejected disk write (round 1). */
	poison(reason: string): void {
		if (this.#poisoned === null) this.#poisoned = reason;
	}

	ensureHealthy(): void {
		if (this.#poisoned !== null) throw new PoisonedSessionError(this.#poisoned);
	}

	readonly #activeRuns = new Set<Run>();
	/** Executions this process started and has no receipt for yet: a call still running here (ADR-0038: never uncertain). */
	readonly #executing = new Set<string>();
	/** Executions with a verdict, and those whose verdict's result is written: kept as events are written (rebuilt from the log
	 *  once, when the session loads), so the commit point's look-up is constant time on a session of any length. */
	readonly #judged = new Set<string>();
	readonly #filled = new Set<string>();

	constructor(id: string, log: EventLog, store: SessionStore, adapter: Adapter, config: SessionConfig, lastUsageAt?: number) {
		this.#lastUsageAt = lastUsageAt;
		this.id = id;
		this.log = log;
		for (const e of log.all) this.#note(e);
		this.#store = store;
		this.#adapter = adapter;
		// E1: extension tools join the registry. The collision check already
		// happened at agent creation (loud startup error); the idempotent
		// skip keeps a second session on the same registry from re-registering.
		for (const ext of config.extensions ?? []) {
			for (const tool of ext.tools ?? []) {
				if (!config.registry.has(tool.name)) config.registry.register(tool);
			}
		}
		const composedHooks = composeHooks(config.hooks, config.extensions ?? []);
		this.#config = composedHooks === undefined ? config : { ...config, hooks: composedHooks };
		// 0.51.0: validate and snapshot the host's checkpoint sections here, at
		// construction (a direct `new AgentSession` included); an invalid list throws.
		const sections = snapshotCheckpointSections(config.contextPolicy?.checkpointSections);
		this.#checkpoint = sections === undefined ? undefined : resolveCheckpoint(sections);
		this.#model = config.model;
		this.#provider = config.provider;
		this.#baseUrl = config.baseUrl;
		this.#continuationScope = config.continuationScope;
		this.#reasoning = config.reasoning ?? { thinking: "default", effort: "default" };
		// CTX-1: starts as the startup policy, then follows the binding.
		this.#microcompact = config.microcompact;
		this.#profilePending = config.profilePending === true;
		this.#newSession = config.newSession;
		this.#followHost = config.followHost;
		this.#profileName = config.profileName ?? null;
		this.driftAcknowledgement = config.driftAcknowledgement ?? null;
	}

	/** The config a NEW run/resume/summary sees: the frozen startup config
	 *  with the LIVE binding fields (model, provider) substituted. Built
	 *  fresh per call so an in-flight run keeps the config it started with
	 *  — the same boundary setAdapter has always drawn. */
	#effectiveConfig(): SessionConfig {
		const { provider: _startup, baseUrl: _startupUrl, continuationScope: _startupScope, microcompact: _startupMicro, ...rest } = this.#config;
		return {
			...rest,
			...(this.#microcompact !== undefined ? { microcompact: this.#microcompact } : {}),
			model: this.#model,
			...(this.#provider !== undefined ? { provider: this.#provider } : {}),
			...(this.#baseUrl !== undefined ? { baseUrl: this.#baseUrl } : {}),
			...(this.#continuationScope !== undefined ? { continuationScope: this.#continuationScope } : {}),
			reasoning: this.#reasoning,
		};
	}

	/** Write-ahead through the store; a rejected write POISONS the session
	 *  (round 1/round 4): the in-memory log no longer matches the disk — whatever
	 *  the cause (stale handle, corruption, a live external writer, an I/O
	 *  fault) — so no further run, resume, or log mutation may proceed.
	 *  The health check runs BEFORE every write, on every path. */
	/**
	 * 0.40.2 — a committed call an aborted run left with no started and no
	 * result gets ONE durable result, "aborted before execution", riding the
	 * run that owns it (aborted-calls.ts). Every path that projects the
	 * session into a request calls this first — a run's start (fresh or
	 * resumed) and /compact — so no dangling tool_use reaches a provider,
	 * and the already-poisoned logs heal with no migration. Idempotent per
	 * invocation: a crash between two repairs leaves the rest for next time.
	 */
	async repairAbortedCalls(records: readonly StoreRecord[]): Promise<void> {
		for (const c of unansweredAbortedCalls(records)) {
			const ev = this.log.append({ type: "tool_result", callId: c.callId, invocationSeq: c.invocationSeq, content: ABORTED_BEFORE_EXECUTION, isError: true, errorKind: "precondition" });
			await this.persist(c.runId, ev);
		}
	}

	async persist(runId: string, event: Event): Promise<void> {
		this.ensureHealthy();
		try {
			// DC-60: a NEW session's revision 1 lands with its first durable
			// event and BEFORE it — a log line never exists without its profile.
			if (this.#newSession !== undefined) {
				const { workspace } = this.#newSession;
				this.#newSession = undefined;
				this.#writeProfileRevision(workspace);
			}
			if (event.type === "tool_execution_started") this.#executing.add(event.executionId);
			if (event.type === "tool_execution_succeeded" || event.type === "tool_execution_failed") this.#executing.delete(event.executionId);
			// the commit point: an execution that already has a verdict keeps it. A receipt that arrives after it, or a second result,
			// is not written (looked up and appended with nothing awaited between, so no verdict lands in the gap)
			const late = this.#afterVerdict(event);
			if (late !== null) {
				process.stderr.write(`kiso: ${late}\n`);
				return;
			}
			this.#note(event);
			await this.#store.append(this.id, runId, event);
			if (event.type === "usage" && event.known) this.#lastUsageAt = Date.now();
			this.#followTheHost();
		} catch (err) {
			// round 4: ANY rejected write poisons — not only the typed
			// stale/corruption errors. A live external writer's lock error
			// is the realistic case; the in-memory log is ahead of the disk
			// in all of them.
			this.poison((err as Error).message);
			throw err;
		}
	}

	/** ADR-0062 Amendment 1: after the first event is written (the Work's lock is held, so a refused open never gets here) the
	 *  sidecar's mark follows the host's table, and the next profile revision records the tool table when it differs from the
	 *  recorded one (a new Work's revision 1 already has it). Done once; a failed write is tried again with the next event. */
	#followTheHost(): void {
		const follow = this.#followHost;
		if (follow === undefined) return;
		try {
			if (hasSessionsTools(this.#store.root, this.id) !== follow.sessionsTools) writeSessionsTools(this.#store.root, this.id, follow.sessionsTools);
			const prior = readProfile(this.#store.root, this.id);
			if (prior.kind === "ok" && buildProfile({ revision: 0, modelId: this.#model, provider: null, registry: this.#config.registry }).toolManifestDigest !== prior.profile.toolManifestDigest) this.#writeProfileRevision(null);
			this.#followHost = undefined;
		} catch (err) {
			process.stderr.write(`kiso: the host's tool table was not recorded (${err instanceof Error ? err.message : String(err)}); it is tried again\n`);
		}
	}

	/** Why `event` must not be written, or null: a receipt for an execution that already has a verdict, or a result after its
	 *  verdict's own one (the person decided it; the call's own late outcome never adds a second tool_result for one call). */
	#afterVerdict(event: Event): string | null {
		if (event.type === "tool_execution_succeeded" || event.type === "tool_execution_failed") {
			return this.#judged.has(event.executionId) ? `${event.type} for ${event.executionId} (call ${event.callId}) not written: the execution already has a verdict` : null;
		}
		if (event.type === "tool_result" && event.executionId !== undefined && this.#filled.has(event.executionId)) {
			return `a second tool_result for ${event.executionId} (call ${event.callId}) not written: the execution already has one`;
		}
		return null;
	}

	/** Keeps the two sets as an event is written (or read back from the log): a verdict, then the one result that answers it. */
	#note(event: Event): void {
		if (event.type === "tool_execution_resolved") this.#judged.add(event.executionId);
		else if (event.type === "tool_result" && event.executionId !== undefined && this.#judged.has(event.executionId)) this.#filled.add(event.executionId);
	}

	/** ADR-0038: an execution belongs to the crash window only when nothing here is running it: not this process's executor,
	 *  not a live run of this session that owns it. A call in flight has started and not ended too, and is not uncertain. */
	#isLive(executionId: string): boolean {
		if (this.#executing.has(executionId)) return true;
		if (this.#activeRuns.size === 0) return false;
		const owner = this.#store.load(this.id).find((r) => r.event.type === "tool_execution_started" && (r.event as { executionId?: string }).executionId === executionId)?.runId;
		return [...this.#activeRuns].some((r) => owner === undefined || r.runId === owner);
	}

	// ── one active run per session (Area 1) ──────────────────────────────

	beginRun(run: Run): void {
		if (this.#activeRuns.size > 0) {
			throw new Error("this session already has an active run — one run at a time");
		}
		this.#activeRuns.add(run);
		this.#delivery?.takeForRun(run); // ADR-0058: pending task notices ride its first admission
		this.#peers?.takeForRun(run); // ADR-0062: and waiting messages
	}

	endRun(run: Run): void {
		this.#activeRuns.delete(run);
		this.#recordsAtRunEnd();
		this.#delivery?.onRunSettled(run); // the slot is free: a wake may follow
		this.#peers?.onRunSettled(run);
		for (const listener of runSettledListeners.get(this) ?? []) listener();
	}

	static {
		// the first-party probe below reads the private run set; a static block keeps it off the public class
		activeRunCount = (session) => session.#activeRuns.size;
	}

	// ── ADR-0058 (3c): the session's tasks reach the model ────────────────

	#delivery: TaskDelivery | undefined;
	#tasks: TaskManager | undefined;
	#autoDetachMinAgeMs = AUTO_DETACH_MIN_AGE_MS;

	/** Deliver this session's task transitions to the model: into a live
	 *  run at its next safe point, or — idle — held for the next run, or one
	 *  continuation run through `onWake` (off with `wake: false`). */
	useTasks(
		manager: TaskManager,
		// autoDetachMinAgeMs (3e D1): how old a foreground command must be
		// before a steer detaches it — default AUTO_DETACH_MIN_AGE_MS
		options: Pick<TaskDeliveryOptions, "wake" | "onWake" | "windowMs" | "maxWakes" | "onLost" | "onBudgetSpent"> & { readonly autoDetachMinAgeMs?: number } = {},
	): () => void {
		this.#delivery?.close();
		const { autoDetachMinAgeMs, ...deliveryOptions } = options;
		const delivery = new TaskDelivery({ ...deliveryOptions, manager, events: () => this.log.all, liveRun: () => [...this.#activeRuns][0] });
		this.#delivery = delivery;
		this.#tasks = manager;
		this.#autoDetachMinAgeMs = autoDetachMinAgeMs ?? AUTO_DETACH_MIN_AGE_MS;
		return () => {
			delivery.close();
			if (this.#delivery === delivery) this.#delivery = undefined;
			if (this.#tasks === manager) this.#tasks = undefined;
		};
	}

	// ── ADR-0062: messages from other sessions reach the model ─────────────

	#peers: PeerDelivery | undefined;

	/** Deliver the messages in this session's inbox (`root` is its store's directory): into a live run at its next safe
	 *  point, or — idle — one wake run through `onWake`. Reads the inbox at once. */
	usePeers(options: Pick<PeerDeliveryOptions, "root" | "onWake" | "mayWake" | "onAccepted">): () => void {
		this.#peers?.close();
		const peers = new PeerDelivery({ ...options, sessionId: this.id, events: () => this.log.all, liveRun: () => [...this.#activeRuns][0] });
		this.#peers = peers;
		peers.poke();
		return () => {
			peers.close();
			if (this.#peers === peers) this.#peers = undefined;
		};
	}

	/** A message was written to this session's inbox: look now. */
	pokePeers(): PeerOutcome {
		return this.#peers?.poke() ?? "waiting";
	}

	/** ADR-0057 §5 (3e D1) — a person's steer arrived: the foreground
	 *  commands running NOW stop holding it back. Each is detached once it is
	 *  `autoDetachMinAgeMs` old — at once if it already is — so a command
	 *  about to end anyway is not turned into a task. Commands started after
	 *  the steer are never touched; a command that ends first unregistered
	 *  itself, and its detach is a no-op. Called by the run. */
	detachForSteer(): void {
		const manager = this.#tasks;
		if (manager === undefined) return;
		const now = Date.now();
		for (const { executionId, startedAt } of manager.detachable()) {
			const wait = Math.max(0, this.#autoDetachMinAgeMs - (now - startedAt));
			if (wait === 0) manager.detach(executionId, "steer");
			else (setTimeout(() => manager.detach(executionId, "steer"), wait) as { unref?: () => void }).unref?.();
		}
	}

	/** A summary carries the tasks as the model was last told of them —
	 *  never the live journal (a compaction is not a delivery). */
	#withTasks(summary: string): string {
		const snapshot = this.#delivery?.snapshot(this.log.all) ?? "";
		return snapshot === "" ? summary : `${summary}\n\n${snapshot}`;
	}

	/** The conversation so far, as the model sees it. */
	projected(): readonly Message[] {
		// 0.58.0 release isolation: a stored record projection never reaches a request built from these messages
		return stripRecordProjections(projectMessages(this.log.all), this.log.all);
	}

	/** 0.40.0: the context as the last bill measured it, plus what the log
	 *  appended since — or undefined when no bill describes it any more
	 *  (context-anchor.ts). `events` defaults to the session's log. */
	contextAnchor(events: readonly Event[] = this.log.all): number | undefined {
		return contextAnchor(
			events,
			(u) => {
				const c = canonicalizeUsageForModel(this.#model, this.#baseUrl, this.#provider ?? "adapter", u);
				return c.input + c.cacheRead + (c.cacheWrite ?? 0) + c.output;
			},
			this.#anchorFloorSeq,
		);
	}

	/** 0.40.0: what the context holds — the anchored figure, or the estimate
	 *  over the projection when no bill describes it. The thresholds and the
	 *  ctx row read this, never the bare estimate. */
	contextUsed(): number {
		return this.contextAnchor() ?? estimateTokens(this.projected());
	}

	/**
	 * ADR-0055 Amendment 1 (A1b) — the kernel's compaction point for ONE run,
	 * or undefined when nothing in-run is armed (the kernel then never asks).
	 *
	 * With `contextPolicy.tiers`: the §1a figure against the tiers — soft
	 * waits for a phase end (A3), hard and emergency fire now, an overflow
	 * fires once. The summary is in-band (A2) with ONE fallback to the
	 * serialised form; if both fail, an emergency or an overflow may prune
	 * once (A4b), and otherwise nothing happens and the run goes on.
	 *
	 * Without tiers, an EXPLICITLY configured `microcompact` keeps its old
	 * standing prune here, for SDK callers — the kernel no longer has one.
	 */
	compactionPoint(run: {
		/** 0.42.0: a thunk — evaluated ONCE per in-band summary (the run's per-attempt snapshot). */
		readonly systemPrompt?: string | (() => string | undefined);
		readonly tools: () => readonly ToolSpec[];
		readonly reasoning?: { readonly thinking?: "adaptive" | "enabled" | "disabled"; readonly effort?: string };
		readonly signal?: AbortSignalLike;
		readonly maxRetries?: number;
	}): ((events: readonly Event[], messages: readonly Message[], why: "request" | "overflow") => Promise<readonly EventInput[]>) | undefined {
		const inner = this.#checkpointPoint(run);
		// M2b: records OFF (the default) leaves the compaction point exactly as it was
		if (this.#config.contextPolicy?.records?.enabled !== true) return inner;
		// ON: the point is armed even without tiers (a session that never
		// compacts still pays its debt at its next request); a settled batch
		// lands here, through the run's own writer, before whatever the
		// checkpoint logic returns; a committed checkpoint starts the next one.
		// On an overflow core reads a non-empty return as relief and retries,
		// and records relieve nothing: the batch rides along only when the
		// inner point actually shrank the context, else it stays held for a
		// later point and the overflow ends the run
		return async (events, messages, why) => {
			// records integrity: a projection of a NEWER semantics version is never overwritten, and no batch of ours may
			// sit under it unseen; records writes pause for this session (the conversation goes on)
			const plan = planReprojection(events, this.#recordsCap(), this.#recordsMemo);
			if (plan.kind === "newer") return inner === undefined ? [] : await inner(events, messages, why);
			const early = why === "overflow" ? null : this.#takeRecords(events);
			const out = inner === undefined ? [] : await inner(events, messages, why);
			const relief = out.some((e) => e.type === "summarized" || e.type === "microcompacted");
			const ready = why === "overflow" && relief ? this.#takeRecords(events) : early;
			const fired = out.find((e): e is EventInput & { type: "summarized" } => e.type === "summarized");
			if (fired !== undefined) this.#startRecords(events, fired.coversToSeq, ready?.coversToSeq ?? -1);
			// a new batch is current by construction (condition b); otherwise a legacy or stale projection is re-derived
			// HERE, through the run's writer at the request head, before the request. On an overflow a non-empty return
			// reads as relief, so it rides along only with real relief, like a batch.
			const batch = ready === null ? [] : [ready];
			if (fired === undefined) return [...batch, ...(ready === null && (why !== "overflow" || relief) ? reprojected(plan) : []), ...out];
			// a new checkpoint widens what the change channel reads: the plan is made over it, so the first request after the
			// summary already carries a change the summary hid
			const after = [...events, ...[...batch, ...out].map((e, i) => ({ ...e, seq: (events.at(-1)?.seq ?? -1) + 1 + i }) as Event)];
			return [...batch, ...out, ...reprojected(planReprojection(after, this.#recordsCap(), this.#recordsMemo))];
		};
	}

	/** The last records projection this session rendered, by digest. */
	readonly #recordsMemo: RenderMemo = {};

	/** The checkpoint logic of the compaction point (ADR-0055), unchanged by M2b. */
	#checkpointPoint(run: Parameters<AgentSession["compactionPoint"]>[0]): ((events: readonly Event[], messages: readonly Message[], why: "request" | "overflow") => Promise<readonly EventInput[]>) | undefined {
		const tiersPolicy = this.#config.contextPolicy?.tiers;
		const legacy = tiersPolicy === undefined ? microcompactFor(this.#effectiveConfig(), this.log.all) : undefined;
		if (tiersPolicy === undefined && legacy === undefined) return undefined;
		return async (events, messages, why) => {
			const used = this.contextAnchor(events) ?? estimateTokens(messages);
			if (tiersPolicy === undefined) {
				if (legacy === undefined || used <= legacy.thresholdTokens) return [];
				const beforeSeq = microcompactBoundarySeq(events, legacy.keepResults ?? KEEP_COMPACTABLE_RESULTS);
				return beforeSeq === undefined ? [] : [{ type: "microcompacted", beforeSeq }];
			}
			const window = this.#tiersWindow ?? tiersPolicy.windowTokens;
			const t = tiersFor(window, this.#outputReserve());
			const isCheck = tiersPolicy.isCheck ?? ((command: string) => runsACheck(command));
			const reason = tierReason(used, t, why, () => phaseEnd(events, lastSummaryPoint(events), isCheck));
			if (reason === null) return [];
			const urgent = reason === "overflow" || reason === "emergency";
			// ADR-0055 Amendment 2: the breaker stands at every tier but
			// overflow (once per request by construction). An urgent tier that
			// meets it skips the summary call and keeps the prune fallback — a
			// session whose checkpoints cannot shrink it stops paying for them.
			const breakerOpen = reason !== "overflow" && this.#summaryFailures >= (tiersPolicy.maxFailures ?? MAX_SUMMARY_FAILURES);
			if (breakerOpen && !urgent) return [];
			const summarized = breakerOpen ? null : await this.#summarizeInRun(events, messages, t.tail, reason, run, tiersPolicy.onDiscard, tiersPolicy.onSummary);
			if (summarized !== null) return [summarized];
			if (!urgent) return [];
			const pricing = lookupModelMetadata(this.#model, this.#baseUrl)?.pricing ?? null;
			const beforeSeq = guardedPruneSeq(events, breakEvenFactor(pricing?.inputPerM, pricing?.cacheReadPerM));
			return beforeSeq === undefined ? [] : [{ type: "microcompacted", beforeSeq }];
		};
	}

	/**
	 * ADR-0055 A2 — one checkpoint call, both paths: IN-BAND first (the
	 * messages as a run sends them, under the run's system prompt and tool
	 * table, the instruction appended — the prefix reads at the cache-hit
	 * price), and ONCE the serialised covered range when that reply is
	 * rejected (a tool call, markup, a missing section). An
	 * abort is never answered with the second call. Throws when both fail.
	 */
	async #checkpointCall(args: {
		readonly messages: readonly Message[];
		readonly inBand: { readonly systemPrompt?: string; readonly tools: readonly ToolSpec[]; readonly focus?: string };
		readonly reasoning?: { readonly thinking?: "adaptive" | "enabled" | "disabled"; readonly effort?: string };
		readonly serialized: () => string;
		readonly serializedReasoning: boolean;
		readonly budget: number;
		readonly signal?: AbortSignalLike;
		readonly onProgress?: (progress: import("./summarize.js").SummaryProgress) => void;
	}): Promise<{ readonly result: Awaited<ReturnType<typeof summarizeConversation>>; readonly path: "in-band" | "serialized" }> {
		const learned = this.#learning(this.#isolated(this.#adapter));
		const common = {
			adapter: learned,
			model: this.#model,
			maxOutputTokens: args.budget,
			...(args.signal !== undefined ? { signal: args.signal } : {}),
			...(this.#config.maxRetries !== undefined ? { maxRetries: this.#config.maxRetries } : {}),
			onRetry: async (info: RetryInfo) => {
				await this.#config.hooks?.onRetry?.(info, {});
			},
			...(args.onProgress !== undefined ? { onProgress: args.onProgress } : {}),
			...(this.#checkpoint !== undefined ? { checkpoint: this.#checkpoint } : {}),
		};
		try {
			// ADR-0064 A2, invariant 2: a lease session's bootstrap is never summary
			// material. The in-band call would hand it to the summarizer as context, so a
			// lease session goes straight to the serialised form, which never carries it.
			// This is A2's implementation, not the invariant: it gives up the in-band
			// call's cache reuse. Debt to settle before C0: a request projection
			// (bootstrap + checkpoint + records + tail) and a separate summary-material
			// projection (without the bootstrap and record projections) would keep the
			// invariant and bring the in-band savings back.
			if (this.log.all[0]?.type === "context_bootstrap") throw new BootstrapSessionSummary();
			// The in-band call carries the run's whole context, so the overflow
			// belt applies to it; the serialised fallback below is small, and
			// its failures keep their own classification.
			const inBandAdapter = overflowBelt(learned, () => this.overflowMeasure());
			const result = await summarizeConversation({ ...common, adapter: inBandAdapter, messages: args.messages, inBand: args.inBand, ...(args.reasoning !== undefined ? { reasoning: args.reasoning } : {}) });
			return { result, path: "in-band" };
		} catch (err) {
			// Only a REJECTED reply earns the second call: a transport failure
			// already spent its retries, and an exhausted budget would exhaust
			// the serialised call the same way.
			if (args.signal?.aborted === true || !(err instanceof Error) || err instanceof SummaryBudgetExhausted) throw err;
			const result = await summarizeConversation({
				...common,
				messages: [{ role: "user", content: args.serialized() }],
				...(args.serializedReasoning ? summaryReasoning(this.#model, this.#baseUrl) : {}),
			});
			return { result, path: "serialized" };
		}
	}

	/** A2 — one in-run summary: in-band first, the serialised form once on
	 *  a rejection; null when neither produced a valid checkpoint. The
	 *  summary call's usage and path ride the trace ledger, as /compact's do. */
	/**
	 * M2b: start ONE extraction over (cursor, target], unless one is in
	 * flight (the later boundary pays the merged range once it lands) or the
	 * range is empty. Not awaited: it overlaps the run (B1). `floor` is the
	 * coverage of a batch being appended in the same compaction call.
	 */
	#startRecords(events: readonly Event[], target: number, floor = -1): void {
		if (this.#recordsFlight !== undefined) return;
		const from = Math.max(recordCoverage(events), floor);
		if (from >= target) return;
		const snapshot = events.slice();
		const flight: { outcome?: ExtractionOutcome } = {};
		this.#recordsFlight = flight;
		void extractRange({ events: snapshot, owner: `session/${this.id}`, from, to: target, query: (messages) => this.#recordsQuery(messages) })
			.catch((err: unknown): ExtractionOutcome => ({ kind: "transport", from, to: target, error: err instanceof Error ? err.message : String(err) }))
			.then((outcome) => {
				flight.outcome = outcome;
				this.#traceRecords(outcome);
				// a transport failure has nothing to append: the slot frees now,
				// so the next boundary computes the merged range from the cursor
				if (outcome.kind === "transport" && this.#recordsFlight === flight) this.#recordsFlight = undefined;
			});
	}

	/** M2b: the settled flight's batch to append now, or null (none, still running, or a transport failure). */
	#takeRecords(events: readonly Event[]): (EventInput & { type: "context_records" }) | null {
		const outcome = this.#recordsFlight?.outcome;
		if (outcome === undefined) return null;
		this.#recordsFlight = undefined;
		if (outcome.kind !== "batch" || outcome.from !== recordCoverage(events)) return null;
		const checkpoint = events.find((e) => e.type === "summarized" && e.coversToSeq === outcome.to)?.seq ?? "none";
		// records integrity: the batch is committed under the current semantics version with the V1 projection that
		// includes it, so it is current at once. It stays isolated from every model request (records-isolation.ts) until
		// RI-1 passes and the owner says go.
		const batch = recordsBatch(this.id, outcome.from, outcome.to, checkpoint, outcome.records);
		return batch === null ? null : currentBatch(batch, events, this.#recordsCap());
	}

	/** The records projection's budget: 1% of the window in force. */
	#recordsCap(): number {
		return projectionCap(this.#tiersWindow ?? this.#config.contextPolicy?.tiers?.windowTokens ?? DEFAULT_CONTEXT_WINDOW);
	}

	/** M2b: a run's end pays its debt to the last settled seq; overlapped, landing at the next request. */
	#recordsAtRunEnd(): void {
		if (this.#config.contextPolicy?.records?.enabled !== true) return;
		const last = this.log.all.at(-1);
		if (last?.type === "terminal") this.#startRecords(this.log.all, last.seq);
	}

	/** M2b: resume pays the debt to the last committed boundary (a terminal or a stop). */
	#recordsAtResume(): void {
		if (this.#config.contextPolicy?.records?.enabled !== true) return;
		const all = this.log.all;
		for (let i = all.length - 1; i >= 0; i--) {
			const e = all[i]!;
			if (e.type === "terminal" || e.type === "stop") return this.#startRecords(all, e.seq);
		}
	}

	/** M2b's model call: a traced side query (purpose "records"), its usage in the trace like the summary's. */
	async #recordsQuery(messages: readonly { readonly role: "user" | "assistant"; readonly text: string }[]): Promise<{ readonly text: string; readonly truncated: boolean }> {
		const tracer = new RequestTracer({
			root: this.#store.root,
			sessionId: this.id,
			runId: crypto.randomUUID(),
			provider: this.#provider ?? "adapter",
			model: this.#model,
			...(this.#baseUrl !== undefined ? { endpoint: this.#baseUrl } : {}),
			adapterVersion: runtimeVersion(),
			purpose: "records",
			log: [],
			rentParts: { base: EXTRACTOR_SYSTEM, appends: [] },
		});
		tracer.init();
		const guarded = traceGuard(tracer, idleGuard(this.#isolated(this.#sideAdapter ?? this.#adapter), this.#config.streamIdleMs ?? DEFAULT_STREAM_IDLE_MS));
		const quiet = quietReasoning(this.#model, this.#baseUrl);
		let text = "";
		let truncated = false;
		try {
			for await (const ev of guarded.stream({
				model: this.#model,
				systemPrompt: EXTRACTOR_SYSTEM,
				messages: messages.map((m): Message => (m.role === "user" ? { role: "user", content: m.text } : { role: "assistant", blocks: [{ type: "text", text: m.text }] })),
				maxTokens: this.#config.contextPolicy?.records?.maxOutputTokens ?? 6_000,
				...(quiet !== null ? { reasoning: quiet } : {}),
			})) {
				if (ev.type === "text_delta") text += ev.text;
				if (ev.type === "stop" && ev.reason === "max_tokens") truncated = true;
				if (ev.type === "stop" && ev.reason === "error") throw new Error("the provider stopped with an error");
			}
		} finally {
			tracer.finishRun();
		}
		return { text, truncated };
	}

	/** M2b: one ledger line per extraction — its range, outcome and drop counts (never record text). */
	#traceRecords(outcome: ExtractionOutcome): void {
		const line = outcome.kind === "batch"
			? { kind: "records", from: outcome.from, to: outcome.to, outcome: outcome.emptyAfterFailure ? "empty-after-failure" : "batch", records: outcome.records.length, drops: outcome.drops, retried: outcome.retried }
			: { kind: "records", from: outcome.from, to: outcome.to, outcome: "transport-failure" };
		try {
			mkdirSync(join(this.#store.root, "traces"), { recursive: true, mode: 0o700 });
			appendFileSync(join(this.#store.root, "traces", `${this.id}.jsonl`), `${JSON.stringify(line)}\n`, { mode: 0o600 });
		} catch {
			// the ledger is an observation; the batch does not depend on it
		}
	}

	async #summarizeInRun(
		events: readonly Event[],
		messages: readonly Message[],
		tail: number,
		reason: string,
		run: Parameters<AgentSession["compactionPoint"]>[0],
		onDiscard?: (info: { readonly reason: string; readonly pre: number; readonly post: number; readonly summary: number }) => void,
		onSummary?: NonNullable<NonNullable<SessionConfig["contextPolicy"]>["tiers"]>["onSummary"],
	): Promise<EventInput | null> {
		const boundary = checkpointBoundarySeq(events, { keepTokens: tail });
		if (boundary === undefined) return null;
		// the compaction round (owner, 2026-10-06): what /compact's onStart
		// and onProgress tell its caller, told here too — display only, and
		// a callback that throws changes nothing
		const tell = (event: Parameters<NonNullable<typeof onSummary>>[0]): void => {
			try {
				onSummary?.(event);
			} catch {
				// observation only
			}
		};
		const prevPoint = lastSummaryPoint(events);
		const pre = estimateTokens(projectMessages(events));
		tell({
			phase: "start",
			reason,
			info: {
				coversToSeq: boundary,
				rounds: events.filter((e) => e.type === "user_input" && e.seq > prevPoint && e.seq <= boundary).length,
				tokens: estimateTokens(projectMessages(events.filter((e) => e.seq > prevPoint && e.seq <= boundary && e.type !== "summarized"))),
			},
		});
		const summaryPrompt = typeof run.systemPrompt === "function" ? run.systemPrompt() : run.systemPrompt;
		let path: "in-band" | "serialized";
		let result: Awaited<ReturnType<typeof summarizeConversation>>;
		try {
			({ result, path } = await this.#checkpointCall({
				messages,
				inBand: { ...(summaryPrompt !== undefined ? { systemPrompt: summaryPrompt } : {}), tools: run.tools() },
				...(run.reasoning !== undefined ? { reasoning: run.reasoning } : {}),
				serialized: () => serializeCovered({ events, prevPoint, boundary }),
				serializedReasoning: true,
				budget: MANUAL_SUMMARY_BUDGET,
				...(run.signal !== undefined ? { signal: run.signal } : {}),
				...(onSummary !== undefined ? { onProgress: (progress: import("./summarize.js").SummaryProgress) => tell({ phase: "progress", progress }) } : {}),
			}));
		} catch {
			if (run.signal?.aborted !== true) this.#summaryFailures += 1;
			tell({ phase: "end", outcome: "failed", pre, post: pre });
			return null;
		}
		// ADR-0055 Amendment 2 (the shrink invariant): a fire is kept only if
		// it removes at least what it writes — post ≤ pre − summary, all by
		// the chars/4 estimate over the SAME projection (never the bill
		// against an estimate). A checkpoint that fails it is discarded:
		// nothing is appended, the run goes on as before, and the failure
		// counts toward the breaker.
		const text = this.#withTasks(result.text);
		const fire: EventInput = { type: "summarized", coversToSeq: boundary, summary: text };
		const post = estimateTokens(projectMessages([...events, { ...fire, seq: (events.at(-1)?.seq ?? -1) + 1 } as Event]));
		const written = estimateTokens([{ role: "user", content: `${SUMMARY_FRAMING}\n\n${text}` }]);
		const shrinks = pre - post >= written;
		// Every in-run fire is recorded — its reason and path are what the
		// measurement counts — and its usage when the provider reported one;
		// a discarded one too (it was paid for), marked so.
		{
			try {
				const canonical = result.usage === null ? null : canonicalizeUsageForModel(this.#model, this.#baseUrl, this.#provider ?? "adapter", result.usage);
				mkdirSync(join(this.#store.root, "traces"), { recursive: true, mode: 0o700 });
				appendFileSync(join(this.#store.root, "traces", `${this.id}.jsonl`), `${JSON.stringify({ kind: "summary", canonical, reason, path, ...(shrinks ? {} : { discarded: "no-shrink" }) })}\n`, { mode: 0o600 });
			} catch (err) {
				console.error(`[kiso] summary usage ledger degraded (${err instanceof Error ? err.message : String(err)}); the summary call's cost is not recorded`);
			}
		}
		if (!shrinks) {
			this.#summaryFailures += 1;
			// sizes only — the checkpoint's text is the owner's work
			try {
				onDiscard?.({ reason, pre, post, summary: written });
			} catch {
				// observation only — a notice that cannot be shown changes nothing
			}
			tell({ phase: "end", outcome: "discarded", pre, post });
			return null;
		}
		this.#summaryFailures = 0;
		tell({ phase: "end", outcome: "kept", pre, post });
		return fire;
	}

	/**
	 * merge round B (/model): replace the adapter for SUBSEQUENT runs. The
	 * kernel reads the adapter through the loop-config closure at each
	 * turn, so the swap takes effect at the next turn — a run already in
	 * flight keeps the adapter it started with. The CLI calls this between
	 * turns (dispatch's /model), never mid-run.
	 */
	setAdapter(adapter: Adapter, sideAdapter?: Adapter): void {
		this.#adapter = adapter;
		// the side adapter belongs to the route it was passed for: a swap without a new one clears it
		this.#sideAdapter = sideAdapter;
	}

	/** Where session.title and session.sideQuery send their request: an adapter the host has NOT wrapped (a wrapper that
	 *  injects facts, rewrites views or counts tokens belongs to the trajectory, not to a title). `undefined` restores
	 *  the default, the session's own adapter. */
	setSideAdapter(adapter: Adapter | undefined): void {
		this.#sideAdapter = adapter;
	}

	/**
	 * PH-1a (finding PH-F8, P0): the ATOMIC model switch — adapter, model
	 * id, and provider route replace together, effective at the next run.
	 * setAdapter alone is for a same-binding adapter swap (the faux
	 * re-arm); a switch that changes WHAT model answers must come through
	 * here, or the UI claims one model while requests carry another.
	 * Omitting `provider` clears the route — an unknown binding is
	 * canonicalized under the honest "adapter" route (null-priced), never
	 * the stale one. (The context window joins the binding when per-model
	 * metadata exists — the PH-1c registry.)
	 */
	setModelBinding(binding: {
		readonly adapter: Adapter;
		/** the unwrapped adapter for title/sideQuery on the new binding; absent clears it (the old one belongs to
		 *  the old route), and those requests use `adapter` */
		readonly sideAdapter?: Adapter;
		readonly model: string;
		readonly provider?: "anthropic" | "openai-compat" | "openai-responses";
		/** OR-1: the endpoint moves with the adapter too — the cost path
		 *  and the window lookup key on (model, endpoint); absent = an
		 *  endpoint-less lookup (the first row for the id). */
		readonly baseUrl?: string;
		/** MG-1 (A5): the run's continuation scope — moves atomically with
		 *  the adapter (absent = unscoped: the kernel strips envelopes). */
		readonly scope?: ContinuationScope;
		/** XP-1: the reasoning axes travel with the binding too; absent =
		 *  fresh defaults (a new binding never inherits stale effort). */
		readonly reasoning?: ReasoningSetting;
		/** 0.40.0: the config profile that named this binding; absent = none
		 *  (a direct provider/model, or an SDK caller) — recorded as null. */
		readonly profileName?: string | null;
		/** CTX-1: the compaction threshold follows the live model's window.
		 *  Absent KEEPS the current one — a caller that does not know the new
		 *  model's window must not silently reset the policy to nothing. */
		readonly microcompact?: { readonly thresholdTokens: number };
		/** A1b: the new model's window, for the in-run tiers. Absent keeps the
		 *  current one, as `microcompact` does. */
		readonly contextWindow?: number;
	}): void {
		// 0.40.0: another model counts tokens differently — the last bill
		// stops describing the context until the new model sends one.
		if (binding.model !== this.#model || binding.provider !== this.#provider || binding.baseUrl !== this.#baseUrl) {
			this.#anchorFloorSeq = this.log.all.at(-1)?.seq ?? -1;
		}
		this.#adapter = binding.adapter;
		this.#sideAdapter = binding.sideAdapter;
		this.#model = binding.model;
		this.#provider = binding.provider;
		this.#baseUrl = binding.baseUrl;
		this.#continuationScope = binding.scope;
		this.#reasoning = binding.reasoning ?? { thinking: "default", effort: "default" };
		this.#profileName = binding.profileName ?? null;
		if (binding.microcompact !== undefined) this.#microcompact = binding.microcompact;
		if (binding.contextWindow !== undefined) this.#tiersWindow = binding.contextWindow;
		// XP-1: an explicit selection is DURABLE — the setting survives
		// /resume because a revision records it now, not at some later flush.
		this.#recordProfile();
	}

	/**
	 * CTX-1: the compaction threshold alone, with NO profile revision.
	 *
	 * `setModelBinding` is the atomic switch — the adapter and everything
	 * that must travel with it, recorded durably. This is the other door:
	 * a session OPENED onto a model the process was not configured for.
	 * `/resume` restores the recorded model, which can be any model the
	 * session ever used, while the threshold came from whatever model this
	 * process started on. Resuming a 1M session from a 200k start left it
	 * clearing tool results at 100,000.
	 *
	 * It writes no revision because nothing was selected: the caller is
	 * bringing the policy into line with a model already in force, not
	 * choosing one. Recording a revision here would write a new profile on
	 * every open.
	 */
	setMicrocompactThreshold(thresholdTokens: number): void {
		this.#microcompact = { thresholdTokens };
	}

	/** CW-1 batch 2: the adapter as a run or a summary uses it — a refusal
	 *  that states a cap is learned for the binding in force NOW, the one
	 *  this adapter belongs to (a /model mid-run must not receive it). */
	/** 0.58.0 release isolation (not the integrity fix): every model request this session makes goes through here, and
	 *  a stored record projection is removed from it, so no records block reaches a model on any path (a cold resume
	 *  of a log that already holds one included). Records-off requests pass as the same object. */
	#isolated(adapter: Adapter): Adapter {
		return withoutRecordProjections(adapter, () => this.log.all);
	}

	#learning(adapter: Adapter): Adapter {
		const at = { model: this.#model, baseUrl: this.#baseUrl };
		return windowLearner(adapter, (tokens) => this.#learnWindow(tokens, at));
	}

	/** CW-1 batch 2: a route stated its cap. The in-run tiers take it at once
	 *  — the kernel's one overflow compaction runs next and must aim at the
	 *  real window, not past it — and only ever DOWN; the caller is told, to
	 *  keep it for the next session and to say so. */
	#learnWindow(tokens: number, at: { readonly model: string; readonly baseUrl: string | undefined }): void {
		const tiers = this.#config.contextPolicy?.tiers;
		if (at.model === this.#model && at.baseUrl === this.#baseUrl) {
			const current = this.#tiersWindow ?? tiers?.windowTokens;
			if (current === undefined || tokens < current) this.#tiersWindow = tokens;
		}
		tiers?.onWindowLearned?.({ tokens, model: at.model, ...(at.baseUrl !== undefined ? { baseUrl: at.baseUrl } : {}) });
	}

	/** ADR-0055 Amendment 2 (decision 3): the overflow belt's measure at send
	 *  time — null unless a window is STATED and a bill anchors the context. */
	overflowMeasure(): OverflowMeasure | null {
		const tiers = this.#config.contextPolicy?.tiers;
		if (tiers === undefined) return null;
		const window = tiers.statedWindow !== undefined ? tiers.statedWindow() : (this.#tiersWindow ?? tiers.windowTokens);
		const used = this.contextAnchor();
		return window === null || used === undefined ? null : { used, window, reserve: this.#outputReserve() };
	}

	/** ADR-0055 Amendment 2 (decision 4): the emergency reserve — what the
	 *  endpoint may grant for this binding (compaction-policy.ts). */
	#outputReserve(): number {
		return outputReserve(this.#config.maxTokens, lookupModelMetadata(this.#model, this.#baseUrl)?.capabilities.maxOutputTokens, MANUAL_SUMMARY_BUDGET);
	}

	/** The raw tail a manual cut at a settled round keeps: the tiers' tail
	 *  when a window is known, else the policy's keep floor. */
	#manualTailTokens(): number {
		const window = this.#tiersWindow ?? this.#config.contextPolicy?.tiers?.windowTokens;
		return window === undefined ? KEEP_TOKENS_DEFAULT : tiersFor(window, MANUAL_SUMMARY_BUDGET).tail;
	}

	/** A1b: the window the in-run tiers are drawn from, for a restored or
	 *  re-bound session (the CLI's one binding step calls both). */
	setContextWindow(windowTokens: number): void {
		this.#tiersWindow = windowTokens;
	}

	/** E2: the adapter identity (anthropic / openai-compat / openai-responses) — the route
	 *  key the canonical consumer (CLI usage, the trace block) keys on. The
	 *  per-run tracer reads the SAME live binding; one source, one
	 *  route — the CLI and the trace can never disagree. */
	get provider(): "anthropic" | "openai-compat" | "openai-responses" | undefined {
		return this.#provider;
	}

	/** OR-1: the live binding's endpoint — what the CLI hands the cost
	 *  path next to `provider` and `model`, so the status row's dollar
	 *  figure and the ledger's can never key on different registry rows. */
	get baseUrl(): string | undefined {
		return this.#baseUrl;
	}

	/** XP-1: the model that will answer the NEXT request — the live
	 *  binding, restored from the durable profile on open. The status row
	 *  reads THIS, so the row and the request can never disagree. */
	get model(): string {
		return this.#model;
	}

	/** 0.49.0 C1: the config profile that named the live binding — null for
	 *  a direct provider/model or an SDK caller. Moves with every binding,
	 *  so a delegated child can run on the conversation's own profile. */
	get profileName(): string | null {
		return this.#profileName;
	}

	/** A1a: the parts of the NEXT request as the kernel would assemble them —
	 *  the system prompt, the tool table (the same snapshot the loop sends:
	 *  live extension tools included), the projected messages with their
	 *  continuation envelopes, and the request's max_tokens (absent when
	 *  the provider sends none). For `requestBudget` — accounting, no policy. */
	requestParts(): { readonly systemPrompt?: string; readonly toolSpecs: readonly import("@vincemakes/kiso-core").ToolSpec[]; readonly messages: readonly Message[]; readonly maxTokens?: number } {
		return {
			...(this.#config.systemPrompt !== undefined ? { systemPrompt: this.#config.systemPrompt } : {}),
			toolSpecs: this.#config.registry.snapshot().specs,
			messages: this.projected(),
			...(this.#config.maxTokens !== undefined ? { maxTokens: this.#config.maxTokens } : {}),
		};
	}

	/** XP-1: the selected reasoning axes (resolution happens per request). */
	get reasoning(): ReasoningSetting {
		return this.#reasoning;
	}

	/**
	 * The 0.40.0 dogfood (item 2): the session list's row, written into the
	 * sidecar's `summary` tenant at a run's start (`open`) and at its end.
	 * Computed from the IN-MEMORY log — never a re-read of the file — and
	 * best-effort: a summary that cannot be written leaves the list saying
	 * less, and never fails the run. Observation only: nothing that decides
	 * recovery, projection or a request reads it.
	 */
	recordSummary(open: boolean): void {
		// DC-60: a session with no durable event has no row — writing one made
		// a session that never began appear in the list.
		if (this.log.all.length === 0) return;
		try {
			const prior = readProfile(this.#store.root, this.id);
			writeSummary(
				this.#store.root,
				this.id,
				summarizeEvents(this.log.all, {
					open,
					updatedAt: Date.now(),
					asks: open ? 0 : this.pendingApprovals().length,
					workspaceUnknown: !(prior.kind === "ok" && prior.profile.workspace !== null),
					source: "run",
				}),
			);
		} catch {
			// observation only — the row says less; the run is untouched
		}
	}

	/** XP-1: record the live binding as the next durable profile revision
	 *  (read-modify-write under the session's single-writer ownership).
	 *  DC-60: a NEW session keeps the binding in memory until its first
	 *  durable event, which records it (persist). */
	#recordProfile(): void {
		if (this.#newSession !== undefined) return;
		this.#writeProfileRevision(null);
	}

	/** The next profile revision from the live binding. `startWorkspace` is
	 *  the workspace a NEW session opened in; with no prior revision and no
	 *  start (a legacy session's first revision) the start is unknown: null. */
	#writeProfileRevision(startWorkspace: string | null): void {
		const prior = readProfile(this.#store.root, this.id);
		const revision = prior.kind === "ok" ? prior.profile.revision + 1 : 1;
		writeProfile(
			this.#store.root,
			this.id,
			buildProfile({
				revision,
				modelId: this.#model,
				provider: this.#continuationScope ?? null,
				profileName: this.#profileName,
				// 0.40.0: history is CARRIED from the prior revision, never
				// re-derived from this process. With no prior, a NEW session's
				// start is the workspace it opened in; a legacy one's is unknown.
				workspace: prior.kind === "ok" ? prior.profile.workspace : startWorkspace,
				reasoning: this.#reasoning,
				...(this.#config.systemPrompt !== undefined ? { systemPrompt: this.#config.systemPrompt } : {}),
				registry: this.#config.registry,
			}),
		);
		this.#profilePending = false;
	}

	/**
	 * TUI2-R3v2 ③ — ONE model request that belongs to no run (the
	 * safer-options seam, adjudicated 2026-08-18).
	 *
	 * A side query exists for the case where the human, staring at a
	 * paused approval, presses a button and wants an answer NOW. It is
	 * not a turn, not a run, and not part of the trajectory.
	 *
	 * IT WRITES NOTHING DURABLE. No session-log lines, no receipts, no
	 * execution records — nothing. This is the design, not an omission,
	 * and it is what makes the method safe to call while a run sits
	 * paused: it cannot interleave with that run's own event sequence
	 * because it produces no events to interleave. The ONLY durable
	 * consequence a side query can have is what the human does with the
	 * answer, and that lands through an existing channel — for the
	 * safer-options flow, the amend channel, exactly as a typed denial
	 * would. Nothing here touches the durable approval contract.
	 *
	 * IT IS VISIBLE. It rides the same traceGuard every run request
	 * rides, so it lands one request line in the trace ledger, carrying
	 * a FRESH runId (it is not the paused run's work) and the `purpose`
	 * marker (schemaVersion 4) that lets a rent audit separate on-demand
	 * requests from a run's own without heuristics. A request the ledger
	 * cannot see is rent nobody can audit, and the entire argument for
	 * an on-demand feature is that its rent is countable.
	 *
	 * IT PAYS ITS OWN, SMALLER RENT. It sends its own short system
	 * prompt and ONE user message, and NO TOOLS AT ALL — it cannot call
	 * anything, it can only answer. Its declared prediction arm is
	 * predictSideQueryRentLedger (scripts/request-surface.mjs), gated
	 * against a real call in rent-ledger-gate.test.ts.
	 *
	 * The returned string is the model's text, concatenated. The caller
	 * parses it and must treat a failure to parse as a failure — see the
	 * CLI's honest degradation.
	 */
	async sideQuery(options: SideQueryOptions): Promise<string> {
		return this.#sideQuery(options);
	}

	/** sideQuery's body; `reasoning` (resolved, native) is the title's way to ask for no thinking, not a public option. */
	async #sideQuery(options: SideQueryOptions & { readonly reasoning?: WireSetting }): Promise<string> {
		this.ensureHealthy();
		// a fresh id: this request is not the paused run's work, and giving
		// it the run's id would put on-demand rent inside a run's total.
		const runId = crypto.randomUUID();
		const tracer = new RequestTracer({
			root: this.#store.root,
			sessionId: this.id,
			runId,
			provider: this.#provider ?? "adapter",
			model: this.#model,
			// OR-1: the side query is priced by the same live endpoint as a run.
			...(this.#baseUrl !== undefined ? { endpoint: this.#baseUrl } : {}),
			adapterVersion: runtimeVersion(),
			purpose: options.purpose,
			// the manifest's seqRange pointers derive from the log, and a side
			// query's messages come from NO events — an empty log is the
			// honest input, and it keeps the manifest from pointing at events
			// this request never sent.
			log: [],
			// the declared rent arm: its own prompt, no appends, no tools
			rentParts: { base: options.systemPrompt, appends: [] },
		});
		tracer.init();
		// LT-1: the summary request is a model stream too — the same watchdog
		const guarded = traceGuard(tracer, idleGuard(this.#isolated(this.#sideAdapter ?? this.#adapter), this.#config.streamIdleMs ?? DEFAULT_STREAM_IDLE_MS));
		let text = "";
		try {
			for await (const ev of guarded.stream({
				model: this.#model,
				messages: [{ role: "user", content: options.prompt }],
				systemPrompt: options.systemPrompt,
				...(options.maxTokens !== undefined ? { maxTokens: options.maxTokens } : {}),
				...(options.reasoning !== undefined ? { reasoning: options.reasoning } : {}),
				...(options.signal !== undefined ? { signal: options.signal } : {}),
			})) {
				if (ev.type === "text_delta") text += ev.text;
			}
		} finally {
			tracer.finishRun();
		}
		return text;
	}

	/**
	 * A title for the conversation `firstMessage` opens (owner 2026-11-03: the person's first line is not a title): one
	 * side query with its own short prompt and that message (its first 500 characters), no tools, no history, purpose
	 * "title" in the trace. It asks for no thinking where the route allows it (measured on co: 6-10 tokens out instead of
	 * 100 cut short): thinking disabled, else effort `none`, resolved through the model table as the manual summary is;
	 * for a model the table does not know it sends no reasoning field and allows more output. The answer is cleaned to
	 * one line (no quotes, no ending punctuation, at most 60 characters); "" when nothing is left. It writes nothing: the
	 * caller keeps the title where it keeps names, and only for a session the person has not named.
	 */
	async title(firstMessage: string, options?: { readonly signal?: AbortSignalLike }): Promise<string> {
		const quiet = quietReasoning(this.#model, this.#baseUrl);
		const text = await this.#sideQuery({
			purpose: "title",
			systemPrompt: TITLE_PROMPT,
			prompt: firstMessage.slice(0, 500),
			maxTokens: quiet === null ? 400 : 100,
			...(quiet !== null ? { reasoning: quiet } : {}),
			...(options?.signal !== undefined ? { signal: options.signal } : {}),
		});
		return cleanTitle(text);
	}

	/** Run one user turn. Iterate to consume; `run.abort()` cancels. */
	/** REL-0152-D11: `input` is text, or the content blocks a turn with an
	 *  attachment carries. The durable event, the projection and both
	 *  provider adapters have accepted both shapes since the protocol was
	 *  written — an image block reaches Anthropic as `image` and the
	 *  OpenAI-compatible family as `image_url` with a data URI. Only this
	 *  signature narrowed it to text, which is why no caller could ever
	 *  send one. */
	run(
		input: string | readonly import("@vincemakes/kiso-core").ContentBlock[],
		// ADR-0058 3d: `maxTurns` bounds THIS run only (a background child's
		// wrap-up gets one request), over the session's own limit
		options?: { signal?: AbortSignalLike; source?: import("@vincemakes/kiso-core").MessageSource; via?: import("@vincemakes/kiso-core").UserInputVia; maxTurns?: number },
	): Run {
		this.ensureHealthy();
		if (this.#profilePending) this.#recordProfile(); // XP-1: legacy revision 1, before the first request
		const config = options?.maxTurns !== undefined ? { ...this.#effectiveConfig(), maxTurns: options.maxTurns } : this.#effectiveConfig();
		return new Run(this.#store, this.#remembering(this.#learning(this.#isolated(this.#adapter))), config, this, this.#withForkNote(input, options?.source), options?.signal, false, options?.source, options?.via);
	}

	/**
	 * Continue the interrupted run (Area 2): apply durable decisions,
	 * fill missing receipts, resume the pause, and drive the original
	 * trajectory to its terminal — WITHOUT inventing a new user turn.
	 * Yields nothing when the session already completed.
	 */
	resume(): Run {
		this.ensureHealthy();
		this.#recordsAtResume();
		return new Run(this.#store, this.#remembering(this.#learning(this.#isolated(this.#adapter))), this.#effectiveConfig(), this, undefined, undefined, true);
	}

	/** A fork's first input carries the fork note before the person's words, once (plan fork rev 2): after the copied
	 *  history, so the request's prefix is the parent's and a caching route reads it from the cache. "First" is the log
	 *  still ending where it was cut; a runtime notice (source "system") never carries it. */
	#withForkNote(input: string | readonly ContentBlock[], source: MessageSource | undefined): string | readonly ContentBlock[] {
		if (source === "system") return input;
		const origin = readForkOrigin(this.#store.root, this.id);
		if (origin === null || this.log.lastSeq !== origin.afterSeq) return input;
		return [{ type: "text", text: forkNote(origin.title) }, ...(typeof input === "string" ? [{ type: "text" as const, text: input }] : input)];
	}

	/** The adapter a run uses, noting each request it carries (the last one stands, without its signal) for followUp. */
	#remembering(adapter: Adapter): Adapter {
		return {
			stream: (options) => {
				const { signal: _signal, ...request } = options;
				this.#lastRequest = request;
				return adapter.stream(options);
			},
		};
	}

	/**
	 * A follow-up of the last run: its last request sent again, byte for byte as the run sent it, then what came after it
	 * in the conversation (the run's last reply, as the projection has it, reasoning included) and `ask` as a user message,
	 * through the session's own adapter; the model's text comes back. The prefix is the run's own, so a route
	 * that caches reads nearly all of it from the cache: the web app asks it for the line the person may send next.
	 *
	 * Like sideQuery it writes nothing durable and lands one trace line with a fresh runId and purpose "follow-up". It
	 * sends nothing, and answers "", when no run has sent a request since this session was opened, or when the model has
	 * been switched since (that prefix would not be this model's). Tools stay in the request (they are part of the
	 * prefix); a tool call in the answer is ignored.
	 */
	/** What the conversation holds after a request's messages: the projection's rest when it starts with them (the usual
	 *  case), else only its last reply. */
	#after(sent: readonly Message[]): Message[] {
		const now = this.projected();
		if (JSON.stringify(now.slice(0, sent.length)) === JSON.stringify(sent)) return now.slice(sent.length);
		const last = now.at(-1);
		return last?.role === "assistant" ? [last] : [];
	}

	async followUp(options: FollowUpOptions): Promise<string> {
		this.ensureHealthy();
		const last = this.#lastRequest;
		if (last === null || last.model !== this.#model) return "";
		const tracer = new RequestTracer({
			root: this.#store.root,
			sessionId: this.id,
			runId: crypto.randomUUID(),
			provider: this.#provider ?? "adapter",
			model: this.#model,
			...(this.#baseUrl !== undefined ? { endpoint: this.#baseUrl } : {}),
			adapterVersion: runtimeVersion(),
			purpose: "follow-up",
			log: [],
			rentParts: { base: last.systemPrompt ?? "", appends: [] },
		});
		tracer.init();
		const guarded = traceGuard(tracer, idleGuard(this.#isolated(this.#adapter), this.#config.streamIdleMs ?? DEFAULT_STREAM_IDLE_MS));
		// The built-in line asks for no thinking where the model table says how, as the title does: half of the measured
		// follow-ups spent 80-200 output tokens thinking about one line, and some were cut off by the budget. Not on the
		// anthropic route, where changing the thinking setting drops the cached prefix this request exists to reuse. A model
		// that cannot be quieted keeps its own setting and gets room for its thinking. A host's own `ask` is sent as before.
		const quiet = options.ask === undefined && this.#provider !== "anthropic" ? quietReasoning(this.#model, this.#baseUrl) : null;
		const maxTokens = options.ask === undefined && quiet === null && options.maxTokens !== undefined ? Math.max(options.maxTokens, FOLLOW_UP_THINKING_ROOM) : options.maxTokens;
		let text = "";
		try {
			for await (const ev of guarded.stream({
				...last,
				...(quiet !== null ? { reasoning: quiet } : {}),
				messages: [...last.messages, ...this.#after(last.messages), { role: "user", content: options.ask ?? FOLLOW_UP_ASK }],
				...(maxTokens !== undefined ? { maxTokens } : {}),
				...(options.signal !== undefined ? { signal: options.signal } : {}),
			})) {
				if (ev.type === "text_delta") text += ev.text;
			}
		} finally {
			tracer.finishRun();
		}
		return options.ask === undefined ? followUpLine(text) : text;
	}

	/**
	 * /compact (ADR-0044): compress the older conversation with a model
	 * summary. Covers the range (previous summary point, boundary] —
	 * boundary = the event before the keepRounds-th most recent round —
	 * and persists ONE `summarized` event. The summary call is OFF-LOOP
	 * through the session's OWN adapter: it writes nothing; a failure
	 * throws and the session is unchanged ("nothing happened"). Returns
	 * null when fewer than keepRounds+1 uncovered rounds exist (nothing
	 * worth covering yet). Crash semantics: a crash BEFORE the persist is
	 * "nothing happened"; after it, a resume projects the compressed view.
	 */
	async summarize(
		// R3a: `focus` — an optional steer for the summary call ("keep the
		// auth details"). Rides the serialized input as ONE instruction
		// line; absent = byte-identical to the pre-round call.
		// 0.39.2: `manualBudget` — the MANUAL `/compact` gesture's summary
		// call: the measured output budget, and thinking off where the
		// registry says the model can turn it off. Absent — the auto
		// policy — the call is byte-identical to before; see
		// `MANUAL_SUMMARY_BUDGET` for the measurement and for why.
		options: { keepRounds?: number; keepTokens?: number; signal?: AbortSignalLike; onStart?: (info: CompactInfo) => void; drop?: boolean; focus?: string; manualBudget?: boolean; onProgress?: (progress: import("./summarize.js").SummaryProgress) => void } = {},
	): Promise<SummarizeResult | null> {
		this.ensureHealthy();
		const keepRounds = options.keepRounds ?? KEEP_RECENT_ROUNDS;
		// W18: the signal is observed at EVERY phase boundary — the cancel
		// affordance works for the whole call (local work included), never
		// just the adapter's wait. The abort error is the honest "nothing
		// happened" outcome (ADR-0044 crash semantics).
		const cancelled = (): Error => new Error("the compaction was cancelled");
		if (options.signal !== undefined && options.signal.aborted) throw cancelled();
		await this.repairAbortedCalls(this.#store.load(this.id));
		const events = this.log.all;
		// ADR-0055 (the owner's dogfood): a long autonomous session has few
		// user turns and many tool rounds, and the user-turn cut found nothing
		// in it ("fewer than 5 rounds") while the context was hundreds of
		// thousands of tokens. When there is no user-turn cut, the manual
		// gesture cuts where the in-run tiers do: at a settled round, the raw
		// tail kept by tokens (the tiers' `min(0.1·window, 100K)` when the
		// window is known, else the policy floor).
		const tailTokens = Math.max(options.keepTokens ?? 0, this.#manualTailTokens());
		const boundary = summaryBoundarySeq(events, keepRounds, options.keepTokens) ?? (options.manualBudget === true ? checkpointBoundarySeq(events, { keepTokens: tailTokens }) : undefined);
		if (boundary === undefined) return null;
		const prevPoint = lastSummaryPoint(events);
		// E6 (a): the summarizer's input is the covered range SERIALIZED to
		// flat text — one guarded <conversation> user message — never the raw
		// provider message array (the auto-T5-1 DSML garbage). The projected
		// messages still feed the pre-call token estimate and the savings
		// figure (estimate-only, never the model input).
		const covered = projectMessages(
			events.filter((e) => e.seq > prevPoint && e.seq <= boundary && e.type !== "summarized"),
		);
		const serialized0 = serializeCovered({ events, prevPoint, boundary });
		const serializedInput =
			options.focus === undefined ? serialized0 : `Focus the summary on: ${options.focus}\n\n${serialized0}`;
		// W18: the indicator's pre-call data — rounds + the token estimate
		// are knowable BEFORE the adapter call; the summary itself is ONE
		// call with no fraction (kiso never invents a percentage here).
		if (options.signal !== undefined && options.signal.aborted) throw cancelled();
		const coveredTokens = estimateTokens(covered);
		options.onStart?.({
			coversToSeq: boundary,
			rounds: events.filter((e) => e.type === "user_input" && e.seq > prevPoint && e.seq <= boundary).length,
			tokens: coveredTokens,
		});
		let summary: string;
		let usage: import("./usage/canonical.js").RawUsage | null = null;
		let summaryPath: "in-band" | "serialized" | null = null;
		// OR-1 (the second review): the summary is priced by the binding that
		// MADE the request. A /model switch during this call — the session's
		// longest single request — moves #model/#baseUrl/#provider under it;
		// reading them after the await priced a subscription summary at the
		// first-party rate. ONE snapshot serves the request and the ledger
		// line, the PH-F8 law (adapter, model, provider move together)
		// applied to the one off-loop call.
		const binding = { adapter: this.#isolated(this.#adapter), model: this.#model, baseUrl: this.#baseUrl, provider: this.#provider };
		if (options.drop === true) {
			// E6 — the crux drop arm: mechanical, no model call, the fixed
			// placeholder replaces the covered range (experiment-only).
			summary = DROP_PLACEHOLDER;
		} else {
			// ADR-0055 A2 (the lead's ruling on the /compact gap): the checkpoint
			// is asked IN-BAND on the prefix a run sends — the session's base
			// prompt, the tool table, the extension appends, the registry's
			// tools, the session's reasoning — so a /compact on a warm session
			// reads its context at the cache-hit price; the serialised form is
			// the one fallback. The budget is unchanged: measured for the
			// manual gesture, fixed for the policy (0.39.2).
			const cfg = this.#effectiveConfig();
			const systemPrompt = composeSystemPrompt(runBasePrompt(cfg.systemPrompt, cfg.registry, cfg.toolRules ?? [], cfg.toolTable ?? "on"), cfg.extensions ?? []);
			const wire = cfg.reasoning === undefined ? undefined : resolveReasoning(binding.model, cfg.reasoning, binding.baseUrl);
			const { result: call, path } = await this.#checkpointCall({
				messages: this.projected(),
				inBand: {
					...(systemPrompt !== undefined ? { systemPrompt } : {}),
					tools: cfg.registry.snapshot().specs,
					...(options.focus !== undefined ? { focus: options.focus } : {}),
				},
				...(wire !== undefined && wire.ok && Object.keys(wire.wire).length > 0 ? { reasoning: wire.wire } : {}),
				serialized: () => serializedInput,
				serializedReasoning: options.manualBudget === true,
				budget: options.manualBudget === true ? MANUAL_SUMMARY_BUDGET : SUMMARY_MAX_OUTPUT,
				...(options.signal !== undefined ? { signal: options.signal } : {}),
				...(options.onProgress !== undefined ? { onProgress: options.onProgress } : {}),
			});
			summaryPath = path;
			summary = call.text;
			usage = call.usage;
		}
		// The post-call boundary check: an abort that landed while the
		// adapter returned must NOT persist — "nothing happened".
		if (options.signal !== undefined && options.signal.aborted) throw cancelled();
		const full = this.log.append({ type: "summarized", coversToSeq: boundary, summary: this.#withTasks(summary) });
		// The record rides the LAST recorded run's id — a summarized fact
		// must never open a run of its own: the open-run gate keys on
		// terminal-less runIds, and a "compact" runId would block the next
		// run() ("still has an open run").
		const records = this.#store.load(this.id);
		const runId = records.length > 0 ? records[records.length - 1]!.runId : "compact";
		await this.persist(runId, full);
		// E6 — the honest accounting: the summary call's usage rides the
		// trace ledger as a `kind: "summary"` line (the fifth ledger kind,
		// observation-only — the request/run_end/crash vocabulary stands).
		// The E5-era extraction could not see the call at all; both the
		// manual /compact path and the auto policy land here. Soft-fail:
		// a degraded ledger costs one stderr line, never the summary.
		if (usage !== null) {
			try {
				const canonical = canonicalizeUsageForModel(binding.model, binding.baseUrl, binding.provider ?? "adapter", usage);
				const line = JSON.stringify({ kind: "summary", canonical, ...(summaryPath !== null ? { path: summaryPath } : {}) }) + "\n";
				mkdirSync(join(this.#store.root, "traces"), { recursive: true, mode: 0o700 }); // DF-0322-F1
				appendFileSync(join(this.#store.root, "traces", `${this.id}.jsonl`), line, { mode: 0o600 });
			} catch (err) {
				console.error(
					`[kiso] summary usage ledger degraded (${err instanceof Error ? err.message : String(err)}); the summary call's cost is not recorded`,
				);
			}
		}
		return { coversToSeq: boundary, summary, savedTokens: estimateSummarySavings(covered, summary) };
	}

	/**
	 * E6 — the run-start context policy (candidate A + the crux drop arm).
	 * Called at the start of every FRESH run, BEFORE its user_input lands:
	 * when the policy is armed and the projected context crosses the
	 * trigger (and enough uncovered rounds exist — the keepRounds gate
	 * inside summarize), one `summarized` fact is persisted through the
	 * existing summarize() path. The boundary then rides the LAST recorded
	 * run and the run's first request projects the compressed view.
	 * Restraint: a short session never crosses the trigger — firing is a
	 * net loss by the E5-F1 accounting (a break that cannot amortize).
	 * Failure is swallowed: the compaction is an optimization — "nothing
	 * happened" must never break the user's turn.
	 */
	async maybeApplyContextPolicy(signal?: AbortSignalLike): Promise<void> {
		const policy = this.#config.contextPolicy;
		if (policy === undefined) return;
		// A1b: with the in-run tiers armed, the kernel's compaction point
		// decides before every request, the first one included.
		if (policy.tiers !== undefined) return;
		const mode = policy.drop ?? policy.summary;
		if (mode === undefined) return;
		// E6 (g): the trigger is exactly one of triggerTokens (absolute)
		// or windowTokens (window − POLICY_RESERVE, the product arming).
		// The undefined guard is the belt: `projected <= undefined` is
		// ALWAYS false, so a naive gate would fall THROUGH and fire
		// unconditionally — an unresolved trigger must never fire.
		const triggerTokens =
			mode.windowTokens !== undefined ? policyTriggerFromWindow(mode.windowTokens) : mode.triggerTokens;
		if (triggerTokens === undefined) return;
		// E6 (h): the circuit breaker — after maxFailures consecutive
		// summary failures the auto policy stands down for the rest of
		// the session (a persistent failure — a broken provider, a
		// hostile model — must never wedge the session into paying the
		// summary call every run).
		const maxFailures = mode.maxFailures ?? MAX_SUMMARY_FAILURES;
		if (this.#summaryFailures >= maxFailures) return;
		if (this.contextUsed() <= triggerTokens) return;
		try {
			await this.summarize({
				keepRounds: mode.keepRounds ?? KEEP_RECENT_ROUNDS,
				// E6 (f): the keep budget is rounds AND tokens — the policy
				// layer applies the 20k floor by default (small sessions are
				// inert: the E5-F1 restraint, token-shaped).
				keepTokens: mode.keepTokens ?? KEEP_TOKENS_DEFAULT,
				...(signal !== undefined ? { signal } : {}),
				...(policy.drop !== undefined ? { drop: true } : {}),
			});
			// A persisted fire resets the breaker — the failures were a
			// transient blip, the budget starts fresh.
			this.#summaryFailures = 0;
		} catch {
			// the compaction failed — the session is unchanged and the run
			// proceeds with the full context (the ADR-0044 "nothing
			// happened" crash semantics, policy-shaped). The failure counts
			// toward the breaker (both adapter failures and (b) rejections
			// land here).
			this.#summaryFailures += 1;
		}
	}

	// ── Phase D: approvals ───────────────────────────────────────────────

	/**
	 * Pauses that still await a human decision (durable, survives restart).
	 * B group: a request whose RUN has terminated is DEAD — it is neither
	 * re-presented here nor recoverable; expired requests are excluded too.
	 */
	pendingApprovals(): ApprovalRequest[] {
		const records = this.#store.load(this.id);
		const terminatedRuns = new Set<string>();
		for (const r of records) {
			if (r.event.type === "terminal") terminatedRuns.add(r.runId);
		}
		const requestRun = new Map<string, string>();
		for (const r of records) {
			if (r.event.type === "permission_requested") requestRun.set(r.event.decisionId, r.runId);
		}
		const decided = new Set(
			this.log.all.filter((e) => e.type === "permission_decided").map((e) => (e as { decisionId: string }).decisionId),
		);
		const expired = new Set(
			this.log.all.filter((e) => e.type === "permission_expired").map((e) => (e as { decisionId: string }).decisionId),
		);
		return this.log.all
			.filter((e): e is Event & { type: "permission_requested" } => {
				if (e.type !== "permission_requested") return false;
				if (decided.has(e.decisionId) || expired.has(e.decisionId)) return false;
				const runId = requestRun.get(e.decisionId);
				return runId === undefined || !terminatedRuns.has(runId);
			})
			.map((e) => ({
				decisionId: e.decisionId,
				callId: e.callId,
				name: e.name,
				input: e.input,
			}));
	}

	/**
	 * Answer a pending approval (Area 2). With a live run, the decision is
	 * RESOLVED into the run's frame — the loop (or the resume recovery)
	 * writes `permission_decided` itself, so there is exactly one writer per
	 * event and seq never duplicates. With no live run, the decision is
	 * persisted directly (durable, attributed to the original run) and the
	 * next resume applies it without re-asking. The crash window between a
	 * resolve and the run's write is benign: nothing has executed yet, so a
	 * lost decision only re-presents the request.
	 * W21: an optional reason rides a DENIAL (the panel's feedback — the
	 * tool_result carries `[Permission denied] <the words>`); allow reasons
	 * are never persisted (the words ride the next user turn instead).
	 */
	async approve(decisionId: string, allow: boolean, reason?: string): Promise<void> {
		// round 4: a poisoned session may not mutate the log — checked before
		// anything is recorded.
		this.ensureHealthy();
		// Idempotent: one decision per request (review finding 7). The
		// in-memory answered-set covers the same-tick double answer — the
		// loop writes the durable record asynchronously after the resolver
		// wakes, so the log cannot be consulted yet. The durable check below
		// covers answers arriving after the record landed.
		if (this.#answered.has(decisionId)) return;
		this.#answered.add(decisionId);
		if (this.log.all.some((e) => e.type === "permission_decided" && e.decisionId === decisionId)) return;
		// B group: a late approve() on a TERMINATED run writes nothing and
		// executes nothing — a dead run's approval cannot resurrect it.
		const records = this.#store.load(this.id);
		const request = records.find(
			(r) => r.event.type === "permission_requested" && (r.event as { decisionId: string }).decisionId === decisionId,
		);
		if (request) {
			const runTerminated = records.some((r) => r.runId === request.runId && r.event.type === "terminal");
			if (runTerminated) return;
		}
		const resolver = this.#pendingResolvers.get(decisionId);
		if (resolver !== undefined) {
			// round 4 (adversarial): recorded so an abort racing the verdict cannot
			// lose it — the loop's abort path consults approvalVerdict.
			this.#approvalVerdicts.set(decisionId, allow);
			// round 5(P1-5): the verdict is SUBMITTED — the Run's finally
			// flushes it to disk if the generator never gets to persist it.
			// (Waiting here for durability would deadlock: the generator
			// only advances on the consumer's next(), which the consumer
			// cannot issue while awaiting approve().)
			this.#pendingDurableApprovals.set(decisionId, allow);
			this.#pendingResolvers.delete(decisionId);
			// W21: the panel's feedback rides the denial — the tool_result
			// carries `[Permission denied] <the words>` (the rejection
			// asymmetry: words keep the run alive).
			resolver(allow ? { action: "allow" } : { action: "deny", reason: reason ?? "denied by user" });
			return;
		}
		const runId = request?.runId ?? "approval";
		const decided = this.log.append({
			type: "permission_decided",
			decisionId,
			...(request !== undefined ? { callId: (request.event as { callId: string }).callId } : {}),
			decision: allow ? "approved" : "denied",
			...(allow ? {} : { reason: reason ?? "denied by user" }),
		});
		await this.persist(runId, decided);
	}

	// ── Phase D: the uncertain-execution ledger ──────────────────────────

	/** Executions that started but never reported a result (crash window). */
	uncertainExecutions() {
		return [...executionLedger(this.log.all).values()].filter((r) => r.status === "uncertain");
	}

	/** The uncertain executions nothing here is still running: the crash window's, the only ones a verdict may be given on. */
	interruptedExecutions() {
		return this.uncertainExecutions().filter((r) => !this.#isLive(r.executionId));
	}

	/**
	 * The human's verdict on an interrupted execution, keyed by EXECUTION ID
	 * (B group): "rerun" (the human says the side effect did NOT happen — the
	 * attempt is completed with a recorded failure so the model may re-issue
	 * it as a new logical call) or "abandoned" (treated as failed forever).
	 * Only uncertain → rerun/abandoned is legal; a resolved or successful
	 * execution is left untouched (idempotent, irreversible). Both fill a
	 * model-facing result — a dangling tool_use with NO result would be
	 * rejected by real providers (review finding 1).
	 */
	async resolveUncertain(executionId: string, resolution: "rerun" | "abandoned", content?: string): Promise<void> {
		// round 4: a poisoned session may not mutate the log.
		this.ensureHealthy();
		const record = executionLedger(this.log.all).get(executionId);
		if (!record) throw new Error(`no execution record for ${executionId}`);
		if (record.status !== "uncertain") return; // idempotent + irreversible (the append below is synchronous, so a same-tick second call sees it)
		// ADR-0038: a call still running is not uncertain, whatever the ledger's shape; a verdict on it would add a result the
		// call's own outcome then repeats (two tool_result for one call, which a provider refuses)
		if (this.#isLive(executionId)) throw new ExecutionLiveError(executionId);
		// CT-1 (ADR-0051 Amendment 6): the verdict is persisted directly — there
		// is no live resolver to hand it to (the loop never read one since
		// ADR-0038; the round-7 live branch that waited for it was unreachable).
		// round 4: the verdict is attributed to the ORIGINAL run of the execution
		// — never the fake runId "resolution".
		const runId = this.runIdFor(executionId);
		// the verdict and the result it fills are appended together, nothing awaited between: a run resuming at the same moment
		// reads both or neither, never a verdict whose result is missing (it would fill its own and this one would be skipped)
		const filled = this.log.all.some((e) => e.type === "tool_result" && e.executionId === record.executionId);
		// round 8 (adversarial): the fill also carries the tags from the durable RECEIPT — the normal live path emits the result
		// with tags before the pause, so a crash-window repair reproduces them
		const receipt = [...this.log.all]
			.reverse()
			.find(
				(e): e is Event & { type: "tool_execution_failed" | "tool_execution_succeeded"; tags?: readonly string[] } =>
					(e.type === "tool_execution_failed" || e.type === "tool_execution_succeeded") && e.executionId === executionId,
			);
		// a host that knows the tool may say what the model should do instead (ADR-0062 § 10c: a question cut off is asked again)
		const denial = content !== undefined ? { content, errorKind: "precondition" as const } : denialResult(
			resolution === "rerun"
				? "interrupted execution — rerun approved: the attempt is treated as NOT applied; the model may retry"
				: "abandoned by human decision — the interrupted attempt must not be treated as applied",
		);
		const resolved = this.log.append({
			type: "tool_execution_resolved",
			executionId,
			callId: record.callId,
			resolution,
		});
		// round 4: the fill is keyed by THIS execution — a tool_result belonging to a different (same-callId) execution must not
		// suppress the verdict's model-facing result, and the fill itself carries the executionId
		const result = filled
			? null
			: this.log.append({
					type: "tool_result",
					callId: record.callId,
					content: denial.content,
					isError: true,
					errorKind: denial.errorKind,
					...(receipt?.tags !== undefined ? { tags: receipt.tags } : {}),
					executionId: record.executionId,
				});
		// both writes are queued now, in order (the store keeps one queue per session): a run's next event cannot land between them
		await Promise.all([this.persist(runId, resolved), ...(result !== null ? [this.persist(runId, result)] : [])]);
	}

	/** The runId that owns an execution — from its durable started record. */
	// ── ADR-0062 § 10b: rewind the line just sent ───────────────────────────

	/** The person's last line, when it can be taken back: the session is idle, and its last run holds that one input (the
	 *  person's own), ended `aborted`, with no committed model turn (`stop`) and no started execution. Null otherwise. */
	rewindable(): { readonly seq: number; readonly content: string | readonly ContentBlock[] } | null {
		if (this.#activeRuns.size > 0) return null;
		const events = this.log.all;
		const end = events.length - 1;
		const last = events[end];
		if (last?.type !== "terminal" || last.outcome.kind !== "aborted") return null;
		let start = end - 1;
		while (start >= 0 && events[start]!.type !== "terminal") start--;
		const run = events.slice(start + 1, end);
		const inputs = run.filter((e) => e.type === "user_input");
		const line = inputs[0];
		if (inputs.length !== 1 || line?.type !== "user_input" || isRuntimeInput(line) || line.source === "system") return null;
		if (run.some((e) => e.type === "stop" || e.type === "tool_execution_started")) return null;
		return { seq: line.seq, content: line.content };
	}

	/** Take back the person's last line (rewindable() says when): one `user_input_replaced` with no content, appended outside
	 *  any run, so the projection renders nothing at the line's place and the next request is byte for byte what it would have
	 *  been had the line never been sent; same session, same cache. Returns the line's content, for the box. */
	async rewind(): Promise<string | readonly ContentBlock[] | null> {
		const line = this.rewindable();
		if (line === null) return null;
		const runId = this.#store.load(this.id).at(-1)?.runId ?? "rewind";
		await this.persist(runId, this.log.append({ type: "user_input_replaced", replaces: line.seq, content: null }));
		return line.content;
	}

	private runIdFor(executionId: string): string {
		const rec = this.#store
			.load(this.id)
			.find(
				(r) =>
					r.event.type === "tool_execution_started" &&
					(r.event as { executionId?: string }).executionId === executionId,
			);
		if (!rec) throw new Error(`no durable execution record for ${executionId}`);
		return rec.runId;
	}

	// ── internal: the resolver registry ──────────────────────────────────

	registerResolver(decisionId: string, resolve: (decision: PermissionDecision) => void): void {
		this.#pendingResolvers.set(decisionId, resolve);
	}

	/** round 4 (adversarial): a verdict the human already gave for a live decision. */
	approvalVerdict(decisionId: string): boolean | undefined {
		return this.#approvalVerdicts.get(decisionId);
	}

	/**
	 * round 5(P1-5): flush every verdict submitted to a live resolver that is
	 * not yet durable. Called from the Run iterator's FINALLY — whether the
	 * run completed, aborted, or was abandoned by the consumer. An event the
	 * loop already appended is left alone (its persist precedes its yield);
	 * a missing event is appended here and persisted, attributed to the run.
	 */
	async flushPendingVerdicts(runId: string, log: EventLog): Promise<void> {
		for (const [decisionId, allow] of this.#pendingDurableApprovals) {
			const decided = log.all.find(
				(e): e is Event & { type: "permission_decided" } => e.type === "permission_decided" && e.decisionId === decisionId,
			);
			if (decided === undefined) {
				const app = log.append({
					type: "permission_decided",
					decisionId,
					decision: allow ? "approved" : "denied",
					...(allow ? {} : { reason: "denied by user" }),
				});
				await this.persist(runId, app);
			}
			this.#pendingDurableApprovals.delete(decisionId);
		}
	}

	dropResolver(decisionId: string): void {
		this.#pendingResolvers.delete(decisionId);
	}
}

/**
 * E6 — the session context policy (all optional; absent = the pre-E6
 * behavior, zero change). The policy is INJECTION-side only: every action
 * persists a durable fact (`summarized`, `microcompacted`) whose projection
 * shrinks the SENT view — the durable log's bytes never change (the E5
 * discipline). Actions land at RUN START, never mid-run (D5); the manual
 * /compact affordance point.
 */
export interface ContextPolicy {
	/**
	 * 0.51.0 — the sections of every checkpoint this session writes (the run-start
	 * auto-summary, the in-run tiers, the manual compact). Static data: a list of
	 * `{ heading, instruction }`, rendered in place of the coding outline; EVERY
	 * listed heading must appear as its own `## <heading>` line or the checkpoint
	 * is rejected (the usual route: serialized retry, then the breaker). Absent:
	 * the coding outline of 0.50.0, byte for byte. Validated and copied when the
	 * agent or session is constructed; extend the default with
	 * `[...DEFAULT_CHECKPOINT_SECTIONS, { heading, instruction }]`.
	 */
	readonly checkpointSections?: readonly CheckpointSection[];
	/**
	 * ADR-0063 M2b — session records (spec `spec-m2b-extraction-wiring`).
	 * OFF unless `enabled`: absent or false, no extraction call is ever made
	 * and nothing is written — the log, the requests and the cost are those
	 * of a session without records. On: one serialized extraction per
	 * boundary (after a checkpoint commits, at a run's end, at resume),
	 * overlapped with the run and accounted as a side call (purpose
	 * "records" in the trace); its batch lands through the compaction point,
	 * the session's own writer. `maxOutputTokens` defaults to 6,000.
	 */
	readonly records?: { readonly enabled: boolean; readonly maxOutputTokens?: number };
	/**
	 * A — the auto-summary: at run start, when the projected context
	 * crosses the trigger AND enough uncovered rounds exist, the
	 * existing summarize() path persists ONE `summarized` fact. The
	 * keepRounds gate is the amortization structure — a fire needs
	 * keepRounds+1 uncovered rounds, so each boundary is preceded by
	 * that much content and followed by the kept rounds' requests to
	 * amortize the break (the E5-F1 accounting).
	 *
	 * E6 (g): the trigger is EXACTLY ONE of triggerTokens (an absolute,
	 * the legacy override) or windowTokens (the product arming — the
	 * runtime computes window − POLICY_RESERVE; never a fixed low
	 * absolute). keepTokens floors the kept suffix (the (f) budget;
	 * the default KEEP_TOKENS_DEFAULT applies when absent). maxFailures
	 * sets the (h) circuit breaker (the default MAX_SUMMARY_FAILURES
	 * applies when absent).
	 */
	readonly summary?: {
		readonly triggerTokens?: number;
		readonly windowTokens?: number;
		readonly keepRounds?: number;
		readonly keepTokens?: number;
		readonly maxFailures?: number;
	};
	/**
	 * C — the crux-experiment drop arm (EXPERIMENT-ONLY, never a default):
	 * the same trigger persists the same-shaped fact with a fixed
	 * placeholder and NO model call — the covered turns leave the sent
	 * context at zero generation cost. When present, it REPLACES the
	 * summary mode (one conversation-layer compactor at a time). The
	 * adopted shape — if the crux evidence earns it — is a distinct
	 * `dropped` event family, not this placeholder text. Same trigger
	 * shapes, keep budget, and breaker as the summary arm.
	 */
	readonly drop?: {
		readonly triggerTokens?: number;
		readonly windowTokens?: number;
		readonly keepRounds?: number;
		readonly keepTokens?: number;
		readonly maxFailures?: number;
	};
	/**
	 * B — the session-aware microcompact: the threshold/keep-window
	 * override the session's own microcompact (a tuned policy wins over
	 * the CLI default). minTurns is the no-fire guard: below that many
	 * completed user inputs the boundary config is OMITTED from the loop
	 * — a short task never pays a break it cannot amortize.
	 */
	readonly microcompact?: { readonly thresholdTokens: number; readonly keepResults?: number; readonly minTurns?: number };
	/**
	 * ADR-0055 Amendment 1 (A1b) — the IN-RUN tiers, drawn from the window:
	 * soft `min(0.5·w, 400K)` waits for a phase end, hard `min(0.8·w, 700K)`
	 * and emergency `w − reserve` fire at the next request, an overflow once.
	 * Present, the kernel asks before every request; the run-start summary
	 * and the standing microcompact above do not apply. `isCheck` is the
	 * phase detector's rule 1 (default: the runner table).
	 */
	readonly tiers?: {
		readonly windowTokens: number;
		readonly isCheck?: (command: string) => boolean;
		readonly maxFailures?: number;
		/** ADR-0055 Amendment 2: told when a checkpoint is discarded because it
		 *  did not shrink the context — chars/4 estimates only, never text. */
		readonly onDiscard?: (info: { readonly reason: string; readonly pre: number; readonly post: number; readonly summary: number }) => void;

		/** ADR-0055 Amendment 2 (decision 3): the window someone STATED for the
		 *  live binding, or null when the tiers run on a fallback. Absent, the
		 *  caller's own windowTokens counts as stated. Only a stated window
		 *  arms the overflow belt. */
		readonly statedWindow?: () => number | null;

		/** CW-1 batch 2: told when an endpoint's refusal states its cap — the
		 *  binding it was learned for rides along. The tiers have already
		 *  taken it (only ever down); the caller keeps it for later sessions. */
		readonly onWindowLearned?: (learned: { readonly tokens: number; readonly model: string; readonly baseUrl?: string }) => void;

		/** The compaction round (owner, 2026-10-06): an in-run summary call,
		 *  told as `/compact`'s caller is told one — when it starts (the tier
		 *  that fired it, and `onStart`'s pre-call data: the covered rounds
		 *  and their estimated tokens), its progress against the output
		 *  budget (`onProgress`'s reports), and how it ended: `kept` (a
		 *  `summarized` event follows), `discarded` (it did not shrink the
		 *  context; `onDiscard` is told too) or `failed` (both paths refused,
		 *  or the run was aborted). `pre` and `post` are the context's
		 *  chars/4 estimates before and after (equal when nothing was kept).
		 *  Display only: nothing here reaches a request, and a callback that
		 *  throws changes nothing. */
		readonly onSummary?: (
			event:
				| { readonly phase: "start"; readonly reason: string; readonly info: CompactInfo }
				| { readonly phase: "progress"; readonly progress: import("./summarize.js").SummaryProgress }
				| { readonly phase: "end"; readonly outcome: "kept" | "discarded" | "failed"; readonly pre: number; readonly post: number },
		) => void;
	};
}

export interface SessionConfig {
	readonly model: string;
	/** E1: the adapter identity (anthropic / openai-compat / openai-responses) — trace
	 *  provenance, additive (S1 surface untouched: type-only, optional). */
	readonly provider?: "anthropic" | "openai-compat" | "openai-responses";
	/** OR-1: the adapter's endpoint. The registry row for one model id can
	 *  differ per endpoint (gpt-5.5 is priced at the first-party API and
	 *  unpriced at the ChatGPT backend), so the cost path and the window
	 *  lookup key on (model, endpoint). Travels with the live binding,
	 *  exactly as `provider` does. Type-only, optional. */
	readonly baseUrl?: string;
	/** MG-1 (A5): the run's continuation scope — the kernel stamps it on
	 *  committed envelopes; absent = unscoped (envelopes stripped). */
	readonly continuationScope?: import("@vincemakes/kiso-core").ContinuationScope;
	/** XP-1: the selected reasoning axes (native-only resolution per request). */
	readonly reasoning?: import("./provider/metadata.js").ReasoningSetting;
	/** XP-1 internal: a legacy session's deferred revision-1 write. */
	readonly profilePending?: true;
	/** DC-60 internal: a NEW session — nothing is on disk yet; its revision 1
	 *  (with the workspace it opened in) lands with its first durable event. */
	readonly newSession?: { readonly workspace: string | null };
	/** ADR-0062 Amendment 1: the host's table, followed once the first event is written. */
	readonly followHost?: { readonly sessionsTools: boolean };
	/** 0.40.0: the config profile name in force — recorded per revision. */
	readonly profileName?: string;
	/** 0.40.0: set when this open acknowledged material drift. */
	readonly driftAcknowledgement?: import("./agent.js").DriftAcknowledgement;
	readonly systemPrompt?: string;
	readonly tools?: readonly Tool<any>[];
	readonly registry: import("@vincemakes/kiso-core").ToolRegistry;
	readonly hooks?: import("@vincemakes/kiso-core").HookHost;
	readonly maxTurns?: number;
	readonly maxTokens?: number;
	readonly temperature?: number;
	/** C area: microcompact threshold — passed through to the loop verbatim. */
	readonly microcompact?: { readonly thresholdTokens: number };
	/** E6: the session context policy (run-start actions, injection-side only). */
	readonly contextPolicy?: ContextPolicy;
	readonly maxRetries?: number;
	/** LT-1: the stream watchdog's idle bound (ms); default 120 s, 0 off. */
	readonly streamIdleMs?: number;
	/** R1: the tool table's vocabulary rows, the product's (see AgentDefinition). */
	readonly toolRules?: ReadonlyArray<{ readonly tool: string; readonly line: string }>;
	/** 0.42.0: "off" withholds the generated tool table entirely (see AgentDefinition). */
	readonly toolTable?: "on" | "off";
	/**
	 * E1: loaded extensions — their tools join the registry (idempotently;
	 * a collision with a built-in name was already rejected at agent
	 * creation), their hooks compose AFTER the existing ones (the existing come first),
	 * their approval policies enter the loop's policy chain.
	 */
	readonly extensions?: readonly KisoExtension[];
}
