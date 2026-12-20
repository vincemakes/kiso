/**
 * The SDK surface — the curated root manifest (S1, 2026-08-12).
 *
 * Every name here is a review-approved contract: adding or removing one
 * WITHOUT the ritual (the review's sign-off + a public-surface.json
 * refresh) turns the public-surface gate red. See docs/sdk.md for the
 * contract, the aliases, and what deliberately lives behind the
 * first-party door.
 *
 * What is NOT here is not the SDK. The recovery / compose / summarize /
 * lock-adapter machinery and buildAdapter live behind "./internal"
 * (unstable, first-party only — see internal.ts).
 *
 * Canonical names: Agent = AgentRuntime, Session = AgentSession. The old
 * names are deprecated aliases, removed in the next major (additive). The
 * cadence is ADR-0051 Amendment 4 — the LOCKSTEP line: all thirteen public
 * packages share one version, a release round is a minor on the line and a
 * fix-only round a patch. (Amendment 1's per-package counters, which moved
 * the cli minor on its own, are superseded.)
 */

// agent
export { AgentRuntime, AgentRuntime as Agent, createAgent } from "./agent.js";
export type { AgentDefinition, PermissionPolicy, PermissionRule } from "./agent.js";

// session
export { AgentSession, AgentSession as Session } from "./session.js";
// TUI2-R3v2 ③ (the safer-options seam, adjudicated 2026-08-18): the one
// off-trajectory request a session can make. The api-surface pin moves
// 39 -> 40 for this name and this name alone.
export type { FollowUpOptions, SideQueryOptions } from "./session.js";
export { PoisonedSessionError, ResumeBlockedError } from "./session.js";
export type { ApprovalRequest, CompactInfo, ContextPolicy, SessionConfig, SummarizeResult } from "./session.js";
// 0.51.0: host-defined checkpoint sections (the type and the coding outline as data; the prompt machinery stays behind ./internal)
export { DEFAULT_CHECKPOINT_SECTIONS } from "./summarize.js";
export type { CheckpointSection } from "./summarize.js";

// the seed encoding (moved here from core: the kernel takes an already-seeded log)
export { messagesToEvents } from "./seed.js";

// run
export { Run, RunClosedError } from "./run.js";
// #24: the content of the result a call gets when an abort lands after its
// durable start and before its handler (errorKind "precondition": nothing ran)
export { ABORTED_BEFORE_EXECUTION } from "./aborted-calls.js";

// store
export { SessionStore, StaleWriterError, StoreCorruptionError, UnsupportedLogVersionError } from "./store.js";
export { ForkRefusedError } from "./fork.js";
export { addFolder, EnvironmentRefusedError, isEnvironmentNote, readEnvironment, removeFolder } from "./environment.js";
export type { EnvironmentState } from "./environment.js";
export type { ForkOrigin } from "./profile.js";
export type { Event, SessionMeta, StoreRecord } from "./store.js";

// extensions
export { disposeExtensions, loadExtensions, loadProjectExtensions } from "./extensions.js";
export type { KisoExtension } from "./extensions.js";

// tasks (ADR-0058): a host that wires background tasks needs the manager
export { TaskManager } from "./tasks/manager.js";
export type { TaskInfo, TaskListener, TaskTransition } from "./tasks/manager.js";
export type { TaskState } from "./tasks/journal.js";

// ledger
export { executionForCallId, executionLedger } from "./ledger.js";
export type { ExecutionRecord, ExecutionStatus } from "./ledger.js";

// trust
export { kisoHome, projectArtifacts, recordTrust, trustFor } from "./trust.js";
export type { ProjectArtifact, ProjectArtifacts, TrustDecision, TrustRecord } from "./trust.js";

// compaction — where a person wants it (`contextPolicy.tiers.compactAt`), and
// the test-runner check, deprecated since ADR-0055 Amendment 4.
export type { CompactAt } from "./compaction-policy.js";
export { runsACheck } from "./compaction-policy.js";

// usage — the canonical accounting schema (E2/1.3.0, R4b-1 ruling:
// additive minor, one function; the signature is frozen the moment this
// line lands — changing it is a MAJOR ritual). R5b-④a set the final
// shape at freeze time: the trailing `table?: PricingTable` injection
// slot defaults to the builtin v1 table, so the R5a-1-commercial table
// rides day one without ever widening this signature. Raw stays
// provider observation; canonicalizeUsage derives at the accounting
// boundary (R4 Case B — the frozen usage union does not move).
export { canonicalizeUsage } from "./usage/canonical.js";
// ADR-0043 Amendment 13: the token estimator is runtime context-accounting
// policy, not a kernel primitive — it moved here unchanged from the core
// package, which never called it.
export { estimateTokens } from "./estimate-tokens.js";
// ADR-0025 Amendment 2: what a tool returns to hand the model a picture, so a host's or an extension's tool can type it.
export type { PictureToolResult, ResultPicture } from "./pictures.js";
// The context window a host needs for a model and route (a child session's window, a display): the same
// resolution the runtime uses — the route's row, the upstream's, every row of the model, then the release snapshot.
// Promoted from ./internal on the three products' request (2026-11-14): hosts import from the root only.
export { lookupContextWindow } from "./provider/metadata.js";
export type { ContextWindowSource, ResolvedContextWindow } from "./provider/metadata.js";
// The continuation scope of a binding (provider, API, model, endpoint): what a host that builds its own adapter hands it,
// so provider-specific continuation (reasoning signatures, encrypted reasoning) is replayed only to the identity that made
// it. The type is @vincemakes/kiso-core's ContinuationScope. Promoted from ./internal on the products' request (2026-11-14).
export { resolveContinuationScope } from "./provider/manifest.js";
// The live wait for the model's next response (AgentDefinition.onWait).
export type { RequestWait } from "./request-wait.js";
export type { StallChoice, StallHold } from "./idle-guard.js";
