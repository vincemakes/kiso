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
	type AssistantMessage,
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
import { buildProfile, hasSessionsTools, readForkOrigin, readOneOff, readProfile, writeOneOff, writeProfile, writeSessionsTools, writeSummary } from "./profile.js";
import { forkNote } from "./fork.js";
import { truncateTitle } from "./title.js";
import { summarizeEvents } from "./session-summary.js";
import { lookupModelMetadata, resolveReasoning, type ReasoningSetting } from "./provider/metadata.js";
import {
	estimateSummarySavings,
	KEEP_RECENT_ROUNDS,
	KEEP_TOKENS_DEFAULT,
	lastSummaryPoint,
	MAX_SUMMARY_FAILURES,
	MANUAL_SUMMARY_BUDGET,
	SUMMARY_MAX_OUTPUT,
	resolveCheckpoint,
	snapshotCheckpointSections,
	summarizeConversation,
	SummaryBudgetExhausted,
	summaryBoundarySeq,
	coveredLines,
	partTokens,
	previousCheckpoint,
	splitLines,
	summaryRoom,
	wrapCovered,
} from "./summarize.js";
import type { CheckpointSection, ResolvedCheckpoint, SerializeCoveredOptions } from "./summarize.js";
import type { RawUsage } from "./usage/canonical.js";
import { canonicalizeUsageForModel } from "./usage/canonical.js";
import { contextAnchor } from "./context-anchor.js";
import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { estimateTokens } from "./estimate-tokens.js";
import { claimSession, holdsSession, StaleWriterError, type SessionStore, type StoreRecord } from "./store.js";
import { LockedError } from "./lock-adapter.js";
import { keepPictures, withPictures } from "./pictures.js";
import { composeHooks, composeSystemPrompt, runBasePrompt } from "./compose.js";
import { checkpointBoundarySeq } from "./checkpoint.js";
import { ABORTED_BEFORE_EXECUTION, unansweredAbortedCalls } from "./aborted-calls.js";
import { breakEvenFactor, type CompactAt, type Compaction, compactionFor, guardedPruneSeq, outputReserve } from "./compaction-policy.js";
import { clearEvent, COLD_CLEAR_AFTER_MS, type ColdClear, decideColdClear, replayedThinkingOf, shareLeft, sizeWithThinking, withEvent } from "./cold-clear.js";
import { openRunId } from "./recovery.js";
import { Run } from "./run.js";
import { TaskDelivery, type TaskDeliveryOptions } from "./tasks/delivery.js";
import { PeerDelivery, type PeerDeliveryOptions, type PeerOutcome } from "./peer-delivery.js";
import type { TaskManager } from "./tasks/manager.js";
// TUI2-R3v2 ③ — the side query rides the SAME tracer the runs ride; that
// sameness is the whole point (one ledger, one shape, no second path).
import { RequestTracer, TRANSPORT_PROBE, traceGuard } from "./trace/guard.js";
import { DEFAULT_STREAM_IDLE_MS, idleGuard, type StallBudget, type StallChoice } from "./idle-guard.js";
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

/** One checkpoint as it was made: its text, and the usage of each call that was paid for, in order. */
interface SummaryMade {
	readonly text: string;
	readonly usages: readonly (RawUsage | null)[];
	readonly path: "in-band" | "serialized";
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

/** ADR-0057 §5 (3e D1): the age a steer detached a foreground command at,
 *  the default until the ADR-0057 Amendment (finding #56): a steer now
 *  detaches nothing unless the host passes `autoDetachMinAgeMs`. Kept as
 *  the value a host that wants the earlier rule can pass. */
export const AUTO_DETACH_MIN_AGE_MS = 2_000;

/** First-party (`./internal`, never the root): the agent's live-session map hears each settled run of a session and asks
 *  whether one is in flight, to drop a closed session once nothing runs in it. Kept off the class so the public `Session`
 *  surface does not move. */
const runSettledListeners = new WeakMap<AgentSession, Set<() => void>>();
let activeRunCount: (session: AgentSession) => number;
export function sessionHasActiveRun(session: AgentSession): boolean {
	return activeRunCount(session) > 0;
}
let quietOf: (session: AgentSession) => boolean;
const changedListeners = new WeakMap<AgentSession, Set<() => void>>();
/** ADR-0067 (9.2): `listener` runs after the session's task or peer delivery took a step on its own (a task ended, a wake was
 *  refused, a look after a run): whether the session is idle may have changed. Returns the unsubscribe. */
export function onSessionChanged(session: AgentSession, listener: () => void): () => void {
	let listeners = changedListeners.get(session);
	if (listeners === undefined) changedListeners.set(session, (listeners = new Set()));
	listeners.add(listener);
	return () => void listeners.delete(listener);
}
const changed = (session: AgentSession) => (): void => {
	for (const listener of changedListeners.get(session) ?? []) listener();
};
/** ADR-0067 (9.2), the session's half of the idle predicate: no run in it, no task of it unended, and nothing its task or peer
 *  delivery would wake or hand on. Read only. */
export function sessionQuiet(session: AgentSession): boolean {
	return quietOf(session);
}
let delivering: (session: AgentSession) => boolean;
/** A run is live in the session or a task notice is on its way to one. When neither, a task in `untoldTasks` is one the model hears
 *  of with the person's next message (a wake put back or switched off, an end nobody was here for). Read only. */
export function deliveringTasks(session: AgentSession): boolean {
	return delivering(session);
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
	/** the open run's stall budget, while it runs: what a person's answer to a held run reaches (in memory only) */
	#stalls: StallBudget | null = null;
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
	// XP-1: a legacy session records revision 1 at the next explicit
	// selection or first request — never eagerly at open.
	#profilePending: boolean;
	/** DC-60: set until a NEW session's first durable event lands. */
	#newSession: { readonly workspace: string | null } | undefined;
	/** ADR-0067 (9.6): the profile revision a changed binding needs, recorded at the first write rather than at open. */
	#pendingProfile: (() => void) | undefined;
	/** ADR-0062 Amendment 1: the host's table, to be followed once the first event is written (the lock is held) */
	#followHost: { readonly sessionsTools: boolean } | undefined;
	/** finding 64: whether a person is at this host (absent: it does not say), and whether the log was empty when this session opened */
	readonly #attended: boolean | undefined;
	readonly #openedEmpty: boolean;
	#attendance: "done" | undefined;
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
	 *  summary failures this session (a success or another model resets it). */
	#summaryFailures = 0;
	/** Amendment 4: the context at the last failure, and whether that try was
	 *  already past Max (the one last try an open breaker still gets there). */
	#failedAt = { used: 0, pastMax: false };
	/** 0.40.0: usage at or before this seq was billed under another model — never an anchor. */
	#anchorFloorSeq = -1;
	/** A1b: the window the trigger is drawn from — the live binding's, once a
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
		// ADR-0025 Amendment 2: a tool's pictures are stored after every post-tool hook, on the live and the recovery path alike
		const posted = composedHooks?.onPostTool;
		this.#config = {
			...config,
			hooks: {
				...composedHooks,
				onPostTool: async (call, result, ctx) => keepPictures(store.root, id, call.name, posted === undefined ? result : await posted(call, result, ctx), this.#model, this.#baseUrl),
			},
		};
		// 0.51.0: validate and snapshot the host's checkpoint sections here, at
		// construction (a direct `new AgentSession` included); an invalid list throws.
		const sections = snapshotCheckpointSections(config.contextPolicy?.checkpointSections);
		this.#checkpoint = sections === undefined ? undefined : resolveCheckpoint(sections);
		this.#model = config.model;
		this.#provider = config.provider;
		this.#baseUrl = config.baseUrl;
		this.#continuationScope = config.continuationScope;
		this.#reasoning = config.reasoning ?? { thinking: "default", effort: "default" };
		this.#profilePending = config.profilePending === true;
		this.#newSession = config.newSession;
		this.#pendingProfile = config.pendingProfile;
		this.#followHost = config.followHost;
		this.#attended = config.attended;
		this.#openedEmpty = this.log.all.length === 0;
		this.#profileName = config.profileName ?? null;
		this.driftAcknowledgement = config.driftAcknowledgement ?? null;
	}

	/** The config a NEW run/resume/summary sees: the frozen startup config
	 *  with the LIVE binding fields (model, provider) substituted. Built
	 *  fresh per call so an in-flight run keeps the config it started with
	 *  — the same boundary setAdapter has always drawn. */
	#effectiveConfig(): SessionConfig {
		const { provider: _startup, baseUrl: _startupUrl, continuationScope: _startupScope, ...rest } = this.#config;
		const maxTokens = this.#requestCap();
		return {
			...rest,
			...(maxTokens !== undefined ? { maxTokens } : {}),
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
			// ADR-0067 rule 5: and only once the session is ours. The lock is
			// claimed first; a refusal is the one the append would have given.
			if (this.#newSession !== undefined) {
				const { workspace } = this.#newSession;
				this.#newSession = undefined;
				const claim = await claimSession(this.#store, this.id, event.seq);
				if (claim.kind === "held") throw new LockedError(`session ${this.id} is locked by another writer${claim.pid === null ? "" : ` (pid ${claim.pid})`}`);
				if (claim.kind === "behind") throw new StaleWriterError(claim.seq, event.seq);
				this.#writeProfileRevision(workspace);
			}
			this.#settleProfile();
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
			this.#markAttendance();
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
		// ADR-0067 rule 5: an owner's write, only while the lock is ours; else it waits for the next event
		if (follow === undefined || !holdsSession(this.#store, this.id)) return;
		try {
			if (hasSessionsTools(this.#store.root, this.id) !== follow.sessionsTools) writeSessionsTools(this.#store.root, this.id, follow.sessionsTools);
			const prior = readProfile(this.#store.root, this.id);
			if (prior.kind === "ok" && buildProfile({ revision: 0, modelId: this.#model, provider: null, registry: this.#config.registry }).toolManifestDigest !== prior.profile.toolManifestDigest) this.#writeProfileRevision(null);
			this.#followHost = undefined;
		} catch (err) {
			process.stderr.write(`kiso: the host's tool table was not recorded (${err instanceof Error ? err.message : String(err)}); it is tried again\n`);
		}
	}

	/** Finding 64: once an event is written (the lock is ours), a session born without a person is marked one-off, and a person's
	 *  line in a marked session clears the mark. A failed write never fails the run; it is tried again with the next event. */
	#markAttendance(): void {
		if (this.#attended === undefined || this.#attendance === "done" || !holdsSession(this.#store, this.id)) return;
		try {
			const marked = readOneOff(this.#store.root, this.id);
			if (this.#attended ? marked : this.#openedEmpty && !marked) writeOneOff(this.#store.root, this.id, !this.#attended);
			this.#attendance = "done";
		} catch {
			// the next event tries again
		}
	}

	/** ADR-0067 (9.6): the revision a changed binding needs, written once, with the session's first write. */
	#settleProfile(): void {
		const write = this.#pendingProfile;
		this.#pendingProfile = undefined;
		write?.();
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
		this.#delivery?.onRunSettled(run); // the slot is free: a wake may follow
		this.#peers?.onRunSettled(run);
		for (const listener of runSettledListeners.get(this) ?? []) listener();
	}

	static {
		// the first-party probe below reads the private run set; a static block keeps it off the public class
		activeRunCount = (session) => session.#activeRuns.size;
		delivering = (session) => session.#activeRuns.size > 0 || !(session.#delivery?.quiet() ?? true);
		quietOf = (session) =>
			session.#activeRuns.size === 0 &&
			!(session.#tasks?.list().some((t) => t.endedAt === undefined) ?? false) &&
			(session.#delivery?.quiet() ?? true) &&
			(session.#peers?.quiet() ?? true);
	}

	// ── ADR-0058 (3c): the session's tasks reach the model ────────────────

	#delivery: TaskDelivery | undefined;
	#tasks: TaskManager | undefined;
	#autoDetachMinAgeMs: number | undefined;

	/** Deliver this session's task transitions to the model: into a live
	 *  run at its next safe point, or — idle — held for the next run, or one
	 *  continuation run through `onWake` (off with `wake: false`). */
	useTasks(
		manager: TaskManager,
		// autoDetachMinAgeMs (3e D1): how old a foreground command must be
		// before a steer detaches it — left out, never: a steer waits for
		// the running command (ADR-0057 Amendment, finding #56)
		options: Pick<TaskDeliveryOptions, "wake" | "onWake" | "windowMs" | "maxWakes" | "onLost" | "onBudgetSpent"> & { readonly autoDetachMinAgeMs?: number } = {},
	): () => void {
		this.#delivery?.close();
		const { autoDetachMinAgeMs, ...deliveryOptions } = options;
		const delivery = new TaskDelivery({ ...deliveryOptions, manager, events: () => this.log.all, liveRun: () => [...this.#activeRuns][0], changed: changed(this) });
		this.#delivery = delivery;
		this.#tasks = manager;
		this.#autoDetachMinAgeMs = autoDetachMinAgeMs;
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
	usePeers(options: Pick<PeerDeliveryOptions, "root" | "onWake" | "mayWake" | "wouldWake" | "onAccepted">): () => void {
		this.#peers?.close();
		const peers = new PeerDelivery({ ...options, sessionId: this.id, events: () => this.log.all, liveRun: () => [...this.#activeRuns][0], changed: changed(this) });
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

	/** ADR-0057 §5 (3e D1) — a person's steer arrived. By default nothing
	 *  happens here: the steer waits for the running command and is read at
	 *  the next safe point (ADR-0057 Amendment, finding #56). A host that
	 *  passed `autoDetachMinAgeMs` keeps the earlier rule: the foreground
	 *  commands running NOW are each detached once they are that old — at
	 *  once if they already are. Commands started after the steer are never
	 *  touched; a command that ends first unregistered itself, and its detach
	 *  is a no-op. Called by the run. */
	detachForSteer(): void {
		const manager = this.#tasks;
		const minAge = this.#autoDetachMinAgeMs;
		if (manager === undefined || minAge === undefined) return;
		const now = Date.now();
		for (const { executionId, startedAt } of manager.detachable()) {
			const wait = Math.max(0, minAge - (now - startedAt));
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
		return projectMessages(this.log.all);
	}

	/** 0.40.0: the context as the last bill measured it, plus what the log
	 *  appended since — or undefined when no bill describes it any more
	 *  (context-anchor.ts). `events` defaults to the session's log. */
	contextAnchor(events: readonly Event[] = this.log.all, floorSeq: number = this.#anchorFloorSeq): number | undefined {
		return contextAnchor(
			events,
			(u) => {
				const c = canonicalizeUsageForModel(this.#model, this.#baseUrl, this.#provider ?? "adapter", u);
				return c.input + c.cacheRead + (c.cacheWrite ?? 0) + c.output;
			},
			floorSeq,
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
	 * or undefined when no `tiers` are configured (the kernel then never asks).
	 *
	 * With `contextPolicy.tiers` (Amendment 4): past the one trigger, the next
	 * settled round compacts; an overflow compacts once. The summary is
	 * in-band (A2), or the covered range as text where that request would not
	 * fit or was rejected; if both fail, an overflow may prune once (A4b), and
	 * otherwise nothing happens and the run goes on.
	 */
	compactionPoint(run: {
		/** 0.42.0: a thunk — evaluated ONCE per in-band summary (the run's per-attempt snapshot). */
		readonly systemPrompt?: string | (() => string | undefined);
		readonly tools: () => readonly ToolSpec[];
		readonly reasoning?: { readonly thinking?: "adaptive" | "enabled" | "disabled"; readonly effort?: string };
		readonly signal?: AbortSignalLike;
		readonly maxRetries?: number;
		/** ADR-0055 Amendment 6: the run was started by a new input, so its first request may be preceded by a cold clear. A
		 *  resumed run is not: it is the same run, however long it lay. */
		readonly fresh?: boolean;
	}): ((events: readonly Event[], messages: readonly Message[], why: "request" | "overflow") => Promise<readonly EventInput[]>) | undefined {
		return this.#checkpointPoint(run);
	}

	/** The checkpoint logic of the compaction point (ADR-0055). */
	#checkpointPoint(run: Parameters<AgentSession["compactionPoint"]>[0]): ((events: readonly Event[], messages: readonly Message[], why: "request" | "overflow") => Promise<readonly EventInput[]>) | undefined {
		const policy = this.#config.contextPolicy?.tiers;
		if (policy === undefined) return undefined;
		let first = run.fresh === true;
		return async (events, messages, why) => {
			// read at each request: the person may have moved the trigger since the last one
			const c = this.compaction()!;
			const clear = first && why === "request" ? this.#coldClear(events, Date.now()) : null;
			first = false;
			if (clear !== null) {
				// the clear goes first: a summary sends the whole context cold and can stall the same way, so it follows only when
				// what is left is still past the trigger, and is asked for over the cleared conversation
				const event = clearEvent(clear);
				const cleared = withEvent(events, event);
				if (clear.after <= c.trigger || !this.#worthTrying(cleared, clear.after, c)) return [event];
				const summarized = await this.#summarizeInRun(cleared, projectMessages(cleared), clear.after, c, "trigger", run);
				return summarized === null ? [event] : [event, summarized];
			}
			const used = this.#carried(events, messages);
			if (why === "request" && (used <= c.trigger || !this.#worthTrying(events, used, c))) return [];
			const summarized = await this.#summarizeInRun(events, messages, used, c, why === "overflow" ? "overflow" : "trigger", run);
			if (summarized !== null) return [summarized];
			if (why === "request") return [];
			const pricing = lookupModelMetadata(this.#model, this.#baseUrl)?.pricing ?? null;
			const beforeSeq = guardedPruneSeq(events, breakEvenFactor(pricing?.inputPerM, pricing?.cacheReadPerM));
			return beforeSeq === undefined ? [] : [{ type: "microcompacted", beforeSeq }];
		};
	}

	/** ADR-0055 Amendment 6: the clear a new message would make now, or null. A host asks before it offers anything of its own
	 *  for a cold conversation. Null while a run is open: resuming it clears nothing. */
	coldClear(now: number = Date.now()): ColdClear | null {
		if (this.#config.contextPolicy?.tiers === undefined || openRunId(this.#store.load(this.id)) !== undefined) return null;
		return this.#coldClear(this.log.all, now);
	}

	#coldClear(events: readonly Event[], now: number): ColdClear | null {
		return decideColdClear(events, { idleMs: this.#lastUsageAt === undefined ? undefined : now - this.#lastUsageAt, used: () => this.#coldSize(events), replayed: this.#replayed() });
	}

	/** The thinking the live adapter sends back, by its own rule; none when it does not say. */
	#replayed(): (m: AssistantMessage) => string {
		const own = replayedThinkingOf(this.#adapter);
		return (m) => own?.(m, this.#model) ?? "";
	}

	/** The context after a long pause. An attempt that was cut off or never billed ends the anchor, and the estimate alone can
	 *  read low, so the last known bill counts too when nothing has shrunk the conversation since. */
	#coldSize(events: readonly Event[]): number {
		const anchored = this.contextAnchor(events);
		if (anchored !== undefined) return anchored;
		const billed = events.filter((e) => e.type !== "model_output_abandoned" && !(e.type === "usage" && !e.known));
		return Math.max(sizeWithThinking(events, this.#replayed()), this.contextAnchor(billed, -1) ?? 0);
	}

	/** The clear that the `microcompacted` event at `seq` made at a run's start, for the line a person sees; null for a prune
	 *  made inside a run. Read from the log, so the line is the same live and when the conversation is opened again. */
	coldClearAt(seq: number): ColdClear | null {
		const records = this.#store.load(this.id);
		const at = records.findIndex((r) => r.event.seq === seq);
		const event = records[at]?.event;
		if (event?.type !== "microcompacted") return null;
		let billedAt: number | undefined;
		for (let i = at - 1; i >= 0; i--) {
			const { runId, ts, event: e } = records[i]!;
			if (runId === records[at]!.runId && (e.type === "stop" || e.type === "model_output_abandoned")) return null; // the run had asked already
			if (e.type === "usage" && e.known) {
				billedAt = ts;
				break;
			}
		}
		// a prune after the provider refused the run's first request comes before any answer too, but not after an hour
		if (billedAt === undefined || records[at]!.ts - billedAt <= COLD_CLEAR_AFTER_MS) return null;
		const events = records.slice(0, at).map((r) => r.event);
		const clear = { beforeSeq: event.beforeSeq, clearThinking: event.clearThinking === true };
		// a model switched to since may send no thinking back: what was cleared as thinking still counts as thinking here
		const own = replayedThinkingOf(this.#adapter);
		const replayed = own !== undefined || !clear.clearThinking ? this.#replayed() : (m: AssistantMessage): string => (m.continuation === undefined ? (m.reasoning ?? "") : "");
		const before = this.#coldSize(events);
		return { ...clear, idleMs: records[at]!.ts - billedAt, before, after: Math.round(before * shareLeft(events, clear, replayed).share) };
	}

	/** What the next request carries: the bill, else the estimate. After a
	 *  switch of model the old bill still counts when it is the larger: it is
	 *  another tokenizer's, and nearer than chars/4 can be trusted to be when
	 *  the question is whether a smaller model can take it at all. */
	#carried(events: readonly Event[], messages: readonly Message[]): number {
		return this.contextAnchor(events) ?? Math.max(estimateTokens(messages), this.contextAnchor(events, -1) ?? 0);
	}

	/**
	 * Amendment 4: past the trigger, is a compaction worth its call?
	 * - Not until the context has grown by one step since the last one, however
	 *   low the trigger: it would free next to nothing.
	 * - After MAX_SUMMARY_FAILURES in a row it rests for one step of growth and
	 *   then tries again.
	 * - Past Max neither wait holds back ONE try: it is spent by the last
	 *   compaction or failure when that one was already past Max. After it, only
	 *   growth or a refusal brings another.
	 */
	#worthTrying(events: readonly Event[], used: number, c: Compaction): boolean {
		let last = events.length - 1;
		while (last >= 0 && events[last]!.type !== "summarized") last -= 1;
		const grown = last === -1 || this.#grownSince(events, last, used) >= c.step;
		const rested = this.#summaryFailures < (this.#config.contextPolicy?.tiers?.maxFailures ?? MAX_SUMMARY_FAILURES) || used - this.#failedAt.used >= c.step;
		if (grown && rested) return true;
		if (used < c.max || this.#failedAt.pastMax) return false;
		// what the last one was made at is in the log; one made before a switch of model was measured by another Max
		const before = events.slice(0, last);
		return grown || events[last]!.seq <= this.#anchorFloorSeq || this.#carried(before, projectMessages(before)) < c.max;
	}

	/** The growth since the event at `index`, bill against bill (the first one
	 *  after it) or estimate against estimate, never one against the other. Read
	 *  from the log, so a session opened again knows it too. */
	#grownSince(events: readonly Event[], index: number, used: number): number {
		const first = events.findIndex((e, i) => i > index && e.type === "usage" && e.known && e.seq > this.#anchorFloorSeq);
		const billed = first === -1 || events[index]!.seq < this.#anchorFloorSeq || this.contextAnchor(events) === undefined ? undefined : this.contextAnchor(events.slice(0, first + 1));
		return billed !== undefined ? used - billed : estimateTokens(projectMessages(events)) - estimateTokens(projectMessages(events.slice(0, index + 1)));
	}

	#summaryFailed(used: number, c: Compaction): void {
		this.#summaryFailures += 1;
		this.#failedAt = { used, pastMax: used >= c.max };
	}

	/**
	 * ADR-0055 A2 — one checkpoint call, both paths: IN-BAND first (the
	 * messages as a run sends them, under the run's system prompt and tool
	 * table, the instruction appended — the prefix reads at the cache-hit
	 * price), and ONCE the serialised covered range when that reply is
	 * rejected (a tool call, markup, a missing section) or the request does
	 * not fit. An abort is never answered with the second call. Throws when
	 * both fail.
	 *
	 * Amendment 4: a context that the window cannot take together with the
	 * summary's own output is not sent in-band at all (a long conversation
	 * moved to a smaller model), and the text goes in parts when one request
	 * cannot hold it: each part folds in the checkpoint of the one before. Only
	 * the last one is a checkpoint of the session: when a part fails or the
	 * caller stops between two, nothing is kept and `unfinished` is told what
	 * the parts before it cost. The model is the one in use, always.
	 */
	async #checkpointCall(args: {
		readonly messages: readonly Message[];
		readonly inBand: { readonly systemPrompt?: string; readonly tools: readonly ToolSpec[]; readonly focus?: string };
		readonly reasoning?: { readonly thinking?: "adaptive" | "enabled" | "disabled"; readonly effort?: string };
		readonly covered: SerializeCoveredOptions;
		readonly serializedReasoning: boolean;
		readonly budget: number;
		/** what the in-band request would carry */
		readonly used: number;
		readonly signal?: AbortSignalLike;
		readonly onProgress?: (progress: import("./summarize.js").SummaryProgress) => void;
		readonly unfinished: (paid: readonly (RawUsage | null)[]) => void;
	}): Promise<SummaryMade> {
		const learned = this.#learning(this.#adapter);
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
		const stated = this.#statedWindow();
		if (stated === null || args.used + summaryRoom(stated) <= stated) {
			try {
				// The in-band call carries the run's whole context, so the overflow
				// belt applies to it; the serialised form below is sized to fit, and
				// its failures keep their own classification.
				const inBandAdapter = overflowBelt(learned, () => this.overflowMeasure(), this.#config.maxRetries);
				const result = await summarizeConversation({ ...common, adapter: inBandAdapter, messages: args.messages, inBand: args.inBand, ...(args.reasoning !== undefined ? { reasoning: args.reasoning } : {}) });
				return { text: result.text, usages: [result.usage], path: "in-band" };
			} catch (err) {
				// Only a REJECTED reply, or a request that did not fit, earns the
				// second call: a transport failure already spent its retries, and an
				// exhausted budget would exhaust the serialised call the same way.
				const didNotFit = (err as { code?: unknown } | null)?.code === "context_overflow";
				if (args.signal?.aborted === true || err instanceof SummaryBudgetExhausted || !(didNotFit || err instanceof Error)) throw err;
			}
		}
		const window = this.#window();
		const usages: (RawUsage | null)[] = [];
		const focus = args.inBand.focus === undefined ? "" : `Focus the summary on: ${args.inBand.focus}\n\n`;
		let previous = previousCheckpoint(args.covered);
		let rest: readonly string[] = coveredLines(args.covered);
		try {
			for (;;) {
				const [part, later] = window === undefined ? [rest, []] : splitLines(rest, partTokens(window, previous));
				const result = await summarizeConversation({
					...common,
					messages: [{ role: "user", content: focus + wrapCovered(part, previous) }],
					...(args.serializedReasoning ? summaryReasoning(this.#model, this.#baseUrl) : {}),
				});
				usages.push(result.usage);
				if (later.length === 0) return { text: result.text, usages, path: "serialized" };
				if (args.signal?.aborted === true) throw new Error("the compaction was cancelled");
				previous = result.text;
				rest = later;
			}
		} catch (err) {
			if (usages.length > 0) args.unfinished(usages);
			throw err;
		}
	}

	/** A2 — one in-run summary: in-band first, the serialised form once on
	 *  a rejection; null when neither produced a valid checkpoint. The
	 *  summary call's usage and path ride the trace ledger, as /compact's do. */
	async #summarizeInRun(
		events: readonly Event[],
		messages: readonly Message[],
		used: number,
		c: Compaction,
		reason: "trigger" | "overflow",
		run: Parameters<AgentSession["compactionPoint"]>[0],
	): Promise<EventInput | null> {
		const { onDiscard, onSummary } = this.#config.contextPolicy!.tiers!;
		const boundary = checkpointBoundarySeq(events, { keepTokens: c.tail });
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
		const by = { model: this.#model, baseUrl: this.#baseUrl, provider: this.#provider };
		let made: SummaryMade;
		try {
			made = await this.#checkpointCall({
				messages,
				inBand: { ...(summaryPrompt !== undefined ? { systemPrompt: summaryPrompt } : {}), tools: run.tools() },
				...(run.reasoning !== undefined ? { reasoning: run.reasoning } : {}),
				covered: { events, prevPoint, boundary },
				serializedReasoning: true,
				budget: MANUAL_SUMMARY_BUDGET,
				used,
				unfinished: (usages) => this.#recordSummaryUsage({ usages, path: "serialized" }, by, { reason, unfinished: run.signal?.aborted === true ? "aborted" : "failed" }),
				...(run.signal !== undefined ? { signal: run.signal } : {}),
				...(onSummary !== undefined ? { onProgress: (progress: import("./summarize.js").SummaryProgress) => tell({ phase: "progress", progress }) } : {}),
			});
		} catch {
			const aborted = run.signal?.aborted === true;
			if (!aborted) this.#summaryFailed(used, c);
			tell({ phase: "end", outcome: "failed", pre, post: pre, ...(aborted ? { aborted } : {}) });
			return null;
		}
		if (run.signal?.aborted === true) {
			// the person stopped it while the last reply came in: no checkpoint, the bill stays
			this.#recordSummaryUsage(made, by, { reason, unfinished: "aborted" });
			tell({ phase: "end", outcome: "failed", pre, post: pre, aborted: true });
			return null;
		}
		// ADR-0055 Amendment 2 (the shrink invariant): a fire is kept only if
		// it removes at least what it writes — post ≤ pre − summary, all by
		// the chars/4 estimate over the SAME projection (never the bill
		// against an estimate). A checkpoint that fails it is discarded:
		// nothing is appended, the run goes on as before, and the failure
		// counts toward the breaker.
		const text = this.#withTasks(made.text);
		const fire: EventInput = { type: "summarized", coversToSeq: boundary, summary: text };
		const post = estimateTokens(projectMessages([...events, { ...fire, seq: (events.at(-1)?.seq ?? -1) + 1 } as Event]));
		const written = estimateTokens([{ role: "user", content: `${SUMMARY_FRAMING}\n\n${text}` }]);
		const shrinks = pre - post >= written;
		// Every in-run fire is recorded — its reason and path are what the
		// measurement counts — and its usage when the provider reported one;
		// a discarded one too (it was paid for), marked so.
		this.#recordSummaryUsage(made, by, { reason, ...(shrinks ? {} : { discarded: "no-shrink" }) });
		if (!shrinks) {
			this.#summaryFailed(used, c);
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
		this.#failedAt = { used: 0, pastMax: false };
		tell({ phase: "end", outcome: "kept", pre, post });
		return fire;
	}

	/** E6, the honest accounting: each call of one summary as a `kind: "summary"`
	 *  line of the trace ledger (observation only), priced by the binding that
	 *  made it. The parts before the last carry their number, and all of them do
	 *  when the compaction stopped half-way (`unfinished`). */
	#recordSummaryUsage(made: Omit<SummaryMade, "text">, by: { readonly model: string; readonly baseUrl: string | undefined; readonly provider: string | undefined }, facts: Readonly<Record<string, string>>): void {
		try {
			const lines = made.usages.map((usage, i) => {
				const canonical = usage === null ? null : canonicalizeUsageForModel(by.model, by.baseUrl, by.provider ?? "adapter", usage);
				const { discarded, ...first } = facts;
				return `${JSON.stringify({ kind: "summary", canonical, ...first, path: made.path, ...(i < made.usages.length - 1 || (facts.unfinished !== undefined && made.path === "serialized") ? { part: i + 1 } : discarded !== undefined ? { discarded } : {}) })}\n`;
			});
			mkdirSync(join(this.#store.root, "traces"), { recursive: true, mode: 0o700 }); // DF-0322-F1
			appendFileSync(join(this.#store.root, "traces", `${this.id}.jsonl`), lines.join(""), { mode: 0o600 });
		} catch (err) {
			console.error(`[kiso] summary usage ledger degraded (${err instanceof Error ? err.message : String(err)}); the summary call's cost is not recorded`);
		}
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
		/** A1b: the new model's window, for in-run compaction. Absent KEEPS the
		 *  current one — a caller that does not know the new model's window
		 *  must not silently reset it. */
		readonly contextWindow?: number;
	}): void {
		// 0.40.0: another model counts tokens differently — the last bill
		// stops describing the context until the new model sends one.
		if (binding.model !== this.#model || binding.provider !== this.#provider || binding.baseUrl !== this.#baseUrl) {
			this.#anchorFloorSeq = this.log.all.at(-1)?.seq ?? -1;
			this.#summaryFailures = 0; // the failures were the other model's
			this.#failedAt = { used: 0, pastMax: false };
		}
		this.#adapter = binding.adapter;
		this.#sideAdapter = binding.sideAdapter;
		this.#model = binding.model;
		this.#provider = binding.provider;
		this.#baseUrl = binding.baseUrl;
		this.#continuationScope = binding.scope;
		this.#reasoning = binding.reasoning ?? { thinking: "default", effort: "default" };
		this.#profileName = binding.profileName ?? null;
		if (binding.contextWindow !== undefined) this.#tiersWindow = binding.contextWindow;
		// XP-1: an explicit selection is DURABLE — the setting survives
		// /resume because a revision records it now, not at some later flush.
		this.#recordProfile();
	}

	/** CW-1 batch 2: the adapter as a run or a summary uses it — a refusal
	 *  that states a cap is learned for the binding in force NOW, the one
	 *  this adapter belongs to (a /model mid-run must not receive it). */
	#learning(adapter: Adapter): Adapter {
		const at = { model: this.#model, baseUrl: this.#baseUrl };
		return windowLearner(withPictures(adapter, this.#store.root, this.id, this.#baseUrl), (tokens) => this.#learnWindow(tokens, at));
	}

	/** CW-1 batch 2: a route stated its cap. In-run compaction takes it at once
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

	/** The window compaction is drawn from: the live binding's, else the one the policy was built with. */
	#window(): number | undefined {
		return this.#tiersWindow ?? this.#config.contextPolicy?.tiers?.windowTokens;
	}

	/** The window someone STATED for the live binding; null on a fallback, and without a policy. */
	#statedWindow(): number | null {
		const tiers = this.#config.contextPolicy?.tiers;
		if (tiers === undefined) return null;
		return tiers.statedWindow !== undefined ? tiers.statedWindow() : (this.#window() ?? null);
	}

	/** ADR-0055 Amendment 4: what the person chose and the numbers in force for
	 *  the model in use, read now; null without an in-run policy. */
	compaction(): (Compaction & { readonly at: CompactAt; readonly window: number }) | null {
		const window = this.#window();
		const tiers = this.#config.contextPolicy?.tiers;
		if (tiers === undefined || window === undefined) return null;
		const at = tiers.compactAt?.() ?? "auto";
		return { ...compactionFor(window, this.#outputReserve(), at), at, window };
	}

	/** ADR-0055 Amendment 2 (decision 3): the overflow belt's measure at send
	 *  time — null unless a window is STATED and a bill anchors the context. */
	overflowMeasure(): OverflowMeasure | null {
		const window = this.#statedWindow();
		const used = this.contextAnchor();
		return window === null || used === undefined ? null : { used, limit: compactionFor(window, this.#outputReserve()).max };
	}

	/** The output cap the next request names: the host's, else the live binding's measured one (ModelCapabilities.requestCap), else none. */
	#requestCap(): number | undefined {
		return this.#config.maxTokens ?? lookupModelMetadata(this.#model, this.#baseUrl)?.capabilities.requestCap?.tokens;
	}

	/** ADR-0055 Amendment 2 (decision 4): the output reserve — what the
	 *  endpoint may grant for this binding (compaction-policy.ts). */
	#outputReserve(): number {
		return outputReserve(this.#config.maxTokens, lookupModelMetadata(this.#model, this.#baseUrl)?.capabilities, MANUAL_SUMMARY_BUDGET);
	}

	/** The raw tail a manual cut at a settled round keeps: in-run compaction's tail
	 *  when a window is known, else the policy's keep floor. */
	#manualTailTokens(): number {
		const window = this.#window();
		return window === undefined ? KEEP_TOKENS_DEFAULT : compactionFor(window, MANUAL_SUMMARY_BUDGET).tail;
	}

	/** A1b: the window the trigger is drawn from, for a restored or
	 *  re-bound session. */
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
	 *  continuation envelopes, and the host's own max_tokens (absent when it
	 *  sets none; a measured requestCap is left out, so a new session does not
	 *  read as 6% full). For `requestBudget` — accounting, no policy. */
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
		// ADR-0067 rule 5: an owner's write. A run whose writes were refused (another process holds the session) leaves that
		// process's row alone
		if (!holdsSession(this.#store, this.id)) return;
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
		this.#pendingProfile = undefined; // this revision records the live binding: the one deferred at open is older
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
		const guarded = traceGuard(tracer, idleGuard(this.#sideAdapter ?? this.#adapter, this.#config.streamIdleMs ?? DEFAULT_STREAM_IDLE_MS));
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
		return new Run(this.#store, this.#remembering(this.#learning(this.#adapter)), config, this, this.#withForkNote(input, options?.source), options?.signal, false, options?.source, options?.via);
	}

	/**
	 * Continue the interrupted run (Area 2): apply durable decisions,
	 * fill missing receipts, resume the pause, and drive the original
	 * trajectory to its terminal — WITHOUT inventing a new user turn.
	 * Yields nothing when the session already completed.
	 */
	resume(): Run {
		this.ensureHealthy();
		return new Run(this.#store, this.#remembering(this.#learning(this.#adapter)), this.#effectiveConfig(), this, undefined, undefined, true);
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

	/** A run the model sent nothing on, again, is held before its next attempt (RequestWait phase "held"). The person's
	 *  answer: "retry" sends it as before, "extend" gives that attempt 5 minutes for its first output. To stop instead, abort
	 *  the run as always. False when no run is held. */
	answerStall(choice: StallChoice): boolean {
		return this.#stalls?.release(choice) ?? false;
	}

	/** @internal The run hands its budget in as it starts and takes it back as it ends. */
	attachStalls(budget: StallBudget | null): void {
		this.#stalls = budget;
	}

	/** The adapter a run uses, noting each request it carries (the last one stands, without its signal) for followUp. */
	#remembering(adapter: Adapter): Adapter {
		return {
			stream: (options) => {
				const { signal: _signal, [TRANSPORT_PROBE]: _probe, ...request } = options as StreamOptions & { [TRANSPORT_PROBE]?: unknown };
				this.#lastRequest = request; // the run's transport probe stays with the run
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
		const guarded = traceGuard(tracer, idleGuard(withPictures(this.#adapter, this.#store.root, this.id, this.#baseUrl), this.#config.streamIdleMs ?? DEFAULT_STREAM_IDLE_MS));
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
		options: { keepRounds?: number; keepTokens?: number; signal?: AbortSignalLike; onStart?: (info: CompactInfo) => void; focus?: string; manualBudget?: boolean; onProgress?: (progress: import("./summarize.js").SummaryProgress) => void } = {},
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
		// gesture cuts where in-run compaction does: at a settled round, the raw
		// tail kept by tokens (`min(0.1·window, 100K)` when the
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
		// OR-1 (the second review): the summary is priced by the binding that
		// MADE the request. A /model switch during this call — the session's
		// longest single request — moves #model/#baseUrl/#provider under it;
		// reading them after the await priced a subscription summary at the
		// first-party rate. ONE snapshot serves the request and the ledger
		// line, the PH-F8 law (adapter, model, provider move together)
		// applied to the one off-loop call.
		const binding = { adapter: this.#adapter, model: this.#model, baseUrl: this.#baseUrl, provider: this.#provider };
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
		const projected = this.projected();
		const made = await this.#checkpointCall({
			messages: projected,
			used: this.#carried(events, projected),
			inBand: {
				...(systemPrompt !== undefined ? { systemPrompt } : {}),
				tools: cfg.registry.snapshot().specs,
				...(options.focus !== undefined ? { focus: options.focus } : {}),
			},
			...(wire !== undefined && wire.ok && Object.keys(wire.wire).length > 0 ? { reasoning: wire.wire } : {}),
			covered: { events, prevPoint, boundary },
			serializedReasoning: options.manualBudget === true,
			budget: options.manualBudget === true ? MANUAL_SUMMARY_BUDGET : SUMMARY_MAX_OUTPUT,
			unfinished: (usages) => this.#recordSummaryUsage({ usages, path: "serialized" }, binding, { unfinished: options.signal?.aborted === true ? "aborted" : "failed" }),
			...(options.signal !== undefined ? { signal: options.signal } : {}),
			...(options.onProgress !== undefined ? { onProgress: options.onProgress } : {}),
		});
		const summary = made.text;
		// The post-call boundary check: an abort that landed while the
		// adapter returned must NOT persist — "nothing happened" but the bill.
		if (options.signal !== undefined && options.signal.aborted) {
			this.#recordSummaryUsage(made, binding, { unfinished: "aborted" });
			throw cancelled();
		}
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
		if (made.usages.some((u) => u !== null)) this.#recordSummaryUsage(made, binding, {});
		return { coversToSeq: boundary, summary, savedTokens: estimateSummarySavings(covered, summary) };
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
 * The session context policy (all optional; absent = no automatic
 * compaction). The policy is INJECTION-side only: every action persists a
 * durable fact (`summarized`, `microcompacted`) whose projection shrinks
 * the SENT view — the durable log's bytes never change (the E5
 * discipline). ADR-0055 Amendment 5: in-run compaction is the one
 * automatic compactor; the E6 run-start arms are retired.
 */
export interface ContextPolicy {
	/**
	 * 0.51.0 — the sections of every checkpoint this session writes (the
	 * in-run compaction, the manual compact). Static data: a list of
	 * `{ heading, instruction }`, rendered in place of the coding outline; EVERY
	 * listed heading must appear as its own `## <heading>` line or the checkpoint
	 * is rejected (the usual route: serialized retry, then the breaker). Absent:
	 * the built-in coding outline, byte for byte. Validated and copied when the
	 * agent or session is constructed; extend the default with
	 * `[...DEFAULT_CHECKPOINT_SECTIONS, { heading, instruction }]`.
	 */
	readonly checkpointSections?: readonly CheckpointSection[];
	/**
	 * ADR-0055 (A1b, Amendment 4) — compaction INSIDE a run. Present, the
	 * kernel asks before every request: past the one trigger the next settled
	 * round compacts, and a refused context compacts once. The numbers come
	 * from the window and `compactAt` (compaction-policy.ts `compactionFor`).
	 */
	readonly tiers?: {
		readonly windowTokens: number;
		/** Where the person wants compaction: "auto" (the default), "max", or a
		 *  number of tokens. Read at each request, so a change reaches a
		 *  session that is already open. */
		readonly compactAt?: () => CompactAt;
		/** @deprecated The phase detector that asked this is gone (Amendment 4): never called. */
		readonly isCheck?: (command: string) => boolean;
		/** Failed summaries in a row before compaction rests for 5% of the window (default 3). */
		readonly maxFailures?: number;
		/** ADR-0055 Amendment 2: told when a checkpoint is discarded because it
		 *  did not shrink the context — chars/4 estimates only, never text. */
		readonly onDiscard?: (info: { readonly reason: string; readonly pre: number; readonly post: number; readonly summary: number }) => void;

		/** ADR-0055 Amendment 2 (decision 3): the window someone STATED for the
		 *  live binding, or null when compaction runs on a fallback. Absent, the
		 *  caller's own windowTokens counts as stated. Only a stated window
		 *  arms the overflow belt. */
		readonly statedWindow?: () => number | null;

		/** CW-1 batch 2: told when an endpoint's refusal states its cap — the
		 *  binding it was learned for rides along. Compaction has already
		 *  taken it (only ever down); the caller keeps it for later sessions. */
		readonly onWindowLearned?: (learned: { readonly tokens: number; readonly model: string; readonly baseUrl?: string }) => void;

		/** The compaction round (owner, 2026-10-06): an in-run summary call,
		 *  told as `/compact`'s caller is told one — when it starts (why:
		 *  `trigger` or `overflow`, and `onStart`'s pre-call data: the covered rounds
		 *  and their estimated tokens), its progress against the output
		 *  budget (`onProgress`'s reports), and how it ended: `kept` (a
		 *  `summarized` event follows), `discarded` (it did not shrink the
		 *  context; `onDiscard` is told too) or `failed` (both paths refused,
		 *  or the run was aborted: then `aborted` is true). `pre` and `post` are the context's
		 *  chars/4 estimates before and after (equal when nothing was kept).
		 *  Display only: nothing here reaches a request, and a callback that
		 *  throws changes nothing. */
		readonly onSummary?: (
			event:
				| { readonly phase: "start"; readonly reason: string; readonly info: CompactInfo }
				| { readonly phase: "progress"; readonly progress: import("./summarize.js").SummaryProgress }
				| { readonly phase: "end"; readonly outcome: "kept" | "discarded" | "failed"; readonly pre: number; readonly post: number; readonly aborted?: true },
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
	/** ADR-0067 (9.6) internal: the drift revision `Agent.session` found at open, written at the first write. */
	readonly pendingProfile?: () => void;
	/** DC-60 internal: a NEW session — nothing is on disk yet; its revision 1
	 *  (with the workspace it opened in) lands with its first durable event. */
	readonly newSession?: { readonly workspace: string | null };
	/** ADR-0062 Amendment 1: the host's table, followed once the first event is written. */
	readonly followHost?: { readonly sessionsTools: boolean };
	/** finding 64: true when a person is at the host's terminal or page (their line clears a one-off mark), false when the run was
	 *  started without one (a new session is marked one-off); absent: the host does not say, and the mark is left alone. */
	readonly attended?: boolean;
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
	/** The session context policy (in-run compaction, the checkpoint sections). */
	readonly contextPolicy?: ContextPolicy;
	readonly maxRetries?: number;
	/** LT-1: the stream watchdog's idle bound (ms); default 120 s, 0 off. */
	readonly streamIdleMs?: number;
	/** The bound before an attempt's first model output (see AgentDefinition.firstEventIdleMs). */
	readonly firstEventIdleMs?: number;
	/** The deadline of the first model output (see AgentDefinition.firstOutputDeadlineMs). */
	readonly firstOutputDeadlineMs?: number;
	/** A host that can ask the person (see AgentDefinition.holdOnStall). */
	readonly holdOnStall?: boolean;
	/** The live wait for the model's next response (see AgentDefinition.onWait). */
	readonly onWait?: (wait: import("./request-wait.js").RequestWait) => void;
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
