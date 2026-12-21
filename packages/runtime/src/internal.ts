/**
 * The FIRST-PARTY door — NOT part of the public SDK contract (S1,
 * 2026-08-12, adjudicated).
 *
 * Unstable: anything here can move or vanish in any release without a
 * major bump. External consumers must import the curated root
 * (index.ts); this file exists for the in-repo consumers (apps/cli,
 * extensions, tests) that need machinery the SDK deliberately does not
 * expose — the recovery / compose / summarize / lock-adapter internals
 * and buildAdapter.
 *
 * This is today's pre-S1 index.ts verbatim: removing the door would be a
 * breaking change for the first-party consumers mid-migration.
 */
export * from "./agent.js";
export * from "./session.js";
export * from "./run.js";
export * from "./recovery.js";
export * from "./compose.js";
export * from "./compaction-policy.js";
export * from "./cold-clear.js";
export * from "./summarize.js";
export * from "./store.js";
export * from "./pictures.js";
export * from "./lock-adapter.js";
export { withOwnedDirLockSync } from "./dir-lock.js";
export * from "./ledger.js";
export * from "./extensions.js";
export * from "./trust.js";
// PH-1c: the model metadata registry (capabilities + dated pricing) —
// first-party consumers (the CLI window derivation) read it here; the
// curated root surface does not move.
export * from "./provider/metadata.js";
// PH-1c: the model-keyed cost derivation rides the same door (the root
// surface keeps only the frozen canonicalizeUsage).
export { canonicalizeUsageForModel } from "./usage/canonical.js";
// MG-1 (A5): the identity layer — manifests and the scope resolver.
export { BUILTIN_MANIFESTS, resolveContinuationScope, type ModelRef, type ProviderManifest } from "./provider/manifest.js";
// A1a: the checkpoint boundary (a definition — nothing fires it until A1b)
// and the request-budget accounting the CLI's status line reads.
export * from "./checkpoint.js";
export * from "./request-budget.js";
// 0.40.0: the listing reads the recorded workspace and profile name.
export { isForkNote } from "./fork.js";
// ADR-0062: the sessions extension's tool specs, used by the web host
export * from "./sessions-tools.js";
// ADR-0063 M1: the recall tool's spec (the web host's context breakdown) and the handler over a log (offline checks)
export { RECALL_HEADER, RECALL_LIMITS, RECALL_NAME, RECALL_SPEC, recall, recallTool, type RecallInput } from "./recall.js";
export { INBOX_LIMITS, InboxRefusedError, fileRevision, peerMessageId, readInbox, retriedSendCallId, releaseMessage, removeMessage, dropHeldMessage, writeMessage, type PeerFile, type PeerMessage } from "./inbox.js";
export type { PeerOutcome } from "./peer-delivery.js";
export { ChainBudget, MAX_CHAIN_WAKES, completionMessage, completionNotice, currentChain, reachesFurther, runStarter, startInitiation, type CompletionState, type Reach } from "./chains.js";
export { readOneOff, writeOneOff, hasSessionsTools, markSessionsTools, writeSessionsTools, readCards, readStartedBy, writeCard, writeStartedBy, type WorkCard, readForkOrigin, readProfile, readSessionName, readSummary, writeSessionName, writeSummary, type ExecutionProfile, type ProfileReadResult } from "./profile.js";
export { SUMMARY_MIGRATION_MARKER, listSessionSidecars, migrateSummaries, sessionSummary, summarizeEvents, summaryMigrationPending, type SessionListing, type SessionSummary } from "./session-summary.js";
// ADR-0058 §6: the task journal and the TaskManager (internal until the
// public shape is proven by the shell and delegate steps)
export * from "./tasks/journal.js";
export * from "./tasks/manager.js";
export { untoldTasks } from "./tasks/delivery.js";
