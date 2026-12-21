# The kiso SDK

The public SDK surface of kiso — what `@vincemakes/kiso-runtime` exports at
its root, what that contract means, and what deliberately lives behind the
first-party door. Adjudicated for the S1 round (2026-08-12); every name in
the manifest is review-signed and pinned by the surface gate
(`scripts/api-surface.mjs --check`), so the table below cannot silently
drift.

## 1. The root manifest (49 names, pinned by the gate)

The curated three-column manifest. `keep` = the SDK surface; `alias` =
deprecated old names, additive until the next major; `internal` = the
machinery the SDK deliberately does not expose (see §3).

| Name | Column | Notes |
|---|---|---|
| `Agent` | keep (canonical) | the canonical name for the runtime class |
| `Session` | keep (canonical) | the canonical name for a session |
| `AgentRuntime` | keep, deprecated alias | `@deprecated` — the canonical name is `Agent` (removed next major) |
| `AgentSession` | keep, deprecated alias | `@deprecated` — the canonical name is `Session` (removed next major) |
| `createAgent`, `AgentDefinition` | keep | the agent factory and its config |
| `Run` | keep | the run handle (`abort()`, `steer()`, `retract()`, `unadmitted()`, async iterable of `Event`) |
| `RunClosedError` | keep | ADR-0057: `steer()` on a run whose ingress sealed — the host starts a new run with the input |
| `ABORTED_BEFORE_EXECUTION` | keep | 0.56.1 (#24): the `content` of the result a call gets when an abort lands after its durable start and before its handler; its `errorKind` is `"precondition"` (nothing ran), on the kernel's path and the runtime's alike |
| `SessionStore`, `StoreRecord`, `SessionMeta`, `StaleWriterError`, `StoreCorruptionError` | keep | the append-only JSONL store |
| `ForkRefusedError`, `ForkOrigin` | keep | `SessionStore.fork(parent, { afterSeq? })`: a new session with the conversation up to the end of one of the parent's runs; its origin in the fork's sidecar |
| `PoisonedSessionError`, `ResumeBlockedError` | keep | the two documented session failure modes |
| `ApprovalRequest`, `CompactInfo`, `ContextPolicy`, `FollowUpOptions`, `SessionConfig`, `SideQueryOptions`, `SummarizeResult` | keep | session-level types |
| `CheckpointSection`, `DEFAULT_CHECKPOINT_SECTIONS` | keep | 0.51.0: the sections of a checkpoint, as data (see "Checkpoint sections" below) |
| `Event` | keep | the durable event union (§2) |
| `disposeExtensions`, `loadExtensions`, `loadProjectExtensions`, `KisoExtension` | keep | the extension contract |
| `TaskManager`, `TaskInfo`, `TaskState`, `TaskListener`, `TaskTransition` | keep | ADR-0058: the per-session task manager and its types, for a host that wires background tasks (the shell's `ShellTasks` is satisfied by it) |
| `executionLedger`, `executionForCallId`, `ExecutionRecord`, `ExecutionStatus` | keep | the durable execution ledger |
| `kisoHome`, `projectArtifacts`, `recordTrust`, `trustFor`, `TrustRecord`, `TrustDecision`, `ProjectArtifact`, `ProjectArtifacts` | keep | trust decisions, durable |
| `CompactAt` | keep | ADR-0055 Amendment 4: `"auto" \| "max" \| number`, what `contextPolicy.tiers.compactAt()` returns: where the context is compacted, read before each request |
| `runsACheck` | **deprecate** | whether a shell command line runs a check (test runner). Nothing in kiso asks it since ADR-0055 Amendment 4: `contextPolicy.tiers.isCheck` is accepted and ignored |
| `PermissionPolicy`, `PermissionRule` | keep | the permission gate config |
| `estimateTokens` | keep | the chars/4 context estimate — runtime policy since ADR-0043 Amendment 13 (moved from `@vincemakes/kiso-core`) |
| `canonicalizeUsage` | keep | the canonical usage derivation (E2/1.3.0): provider-raw in, canonical out — `input` is FRESH-ONLY, cost at the versioned pricing table (R4b-1: additive minor, signed 2026-08-13) |

Adjudication detail (review rulings, 2026-08-12): `ledger` and `trust`
stayed **public**; `lock-adapter`, `recovery`, `compose`, `summarize`, and
`buildAdapter` moved **internal**.

### Checkpoint sections (`contextPolicy.checkpointSections`, 0.51.0)

Every summary kiso writes (the in-run tiers, the
manual compact) is a checkpoint with fixed sections. The default is the coding
outline: Goal, Constraints, User requests, Files and changes, Errors and fixes,
Current work, Next steps. A host whose long sessions record something else
lists its own:

```ts
createAgent({
  // ...
  contextPolicy: {
    checkpointSections: [
      { heading: "Story", instruction: "The story so far, in two sentences." },
      { heading: "Storyboard", instruction: "Every shot decided, one by one." },
      { heading: "Assets", instruction: "Every asset id and what it is." },
    ],
  },
});
```

- **Static data.** No callback: two summaries from one configuration send the
  same bytes. The list is validated and copied when the agent (or a direct
  `Session`) is constructed; later edits to the host's array change nothing.
  1 to 16 sections; a heading is one line of at most 80 characters, does not
  start with `#`, and is unique ignoring case; an instruction is not empty; the
  rendered sections stay under 8,192 UTF-8 bytes. A violation throws
  `Invalid contextPolicy.checkpointSections: ...` at construction.
- **Every listed section must appear**, each as its own `## <heading>` line,
  or the checkpoint is rejected: the usual route follows (the serialized
  retry once, then a failure toward the breaker, the context unchanged).
  Order is requested in the prompt but not checked.
- **A section with nothing to record** reads as "none recorded": kiso adds one
  rule to a custom prompt so that strict validation does not push the model to
  invent content.
- **Kiso keeps the mechanics:** when a checkpoint is written, its boundary, the
  tail it keeps, the guard sentence, the identifiers rule, the "plain prose"
  rules, the budget and the retries. `focus` on the manual compact still adds a
  per-call instruction and never changes the sections.
- **Absent, nothing changes:** the built-in coding outline, byte for byte.
  Passing `DEFAULT_CHECKPOINT_SECTIONS` explicitly takes the custom path (the
  one added rule and every-section validation). Extend the default with
  `[...DEFAULT_CHECKPOINT_SECTIONS, { heading, instruction }]`.
- The kiso CLI never sets the field.

## 2. The Event Stream Contract

> **durable observation ≠ committed conversational history**

Every event in the union is durable (persist-first: written to the JSONL
store before it is yielded by `Run`; there is no ephemeral plane). But only
some events become committed *history*. The table is the contract.

### 2.1 The contract sentences

- **persist-first, no ephemeral plane** — every event is written to the
  JSONL store before it is yielded by `Run`; there is no ephemeral event
  stream.
- **drafts are durable observations** — `text_delta` / `thinking` /
  `tool_call_*` are persisted like everything else; they become committed
  history only when a committed boundary closes them (stop / user_input /
  terminal / compaction / summarized).
- **crash before a boundary** → the kernel writes `model_output_abandoned`
  on resume; the projection voids `(voidFromSeq, marker.seq]` — **model
  output only** (the R-E 0.1.44 void scope sentence: text_delta / thinking /
  tool_call_start / tool_call_input_delta / tool_call_end); framework facts
  never void (permission*, tool_execution*, tool_result, user_input,
  terminal).
- future UI-only signals (spinner / TTFT / elapsed) must be a NEW type
  (LiveUpdate / RuntimeSignal) — never a new Event variant, never in the
  frozen union.

### 2.2 The table (27 variants; stability is derived, not chosen — ADR-0051 §1 puts every variant in the forever-ABI)

| Event | projection role | stability | notes |
|---|---|---|---|
| assistant_start | committed/projecting (explicit message boundary; empty messages preserved) | frozen | |
| assistant_end | committed/projecting (closes the explicit message) | frozen | |
| text_start | committed/projecting (block boundary) | frozen | |
| text_delta | **draft observation** (voidable) | frozen | |
| text_end | committed/projecting (block boundary) | frozen | |
| tool_call_start | **draft observation** (voidable; provenance boundary) | frozen | |
| tool_call_input_delta | **draft observation** (voidable) | frozen | |
| tool_call_end | **draft observation** (voidable; projects a tool_use block when committed) | frozen | |
| tool_result | committed/projecting (renders a tool message; pair-atomicity) | frozen | |
| user_input | committed/projecting (renders a user message; may be replaced/vetoed by user_input_replaced) | frozen | |
| thinking | **draft observation** (voidable; accumulates into the assistant's reasoning) | frozen | |
| usage | control fact (renders nothing; token accounting) | frozen | |
| stop | control fact (turn boundary; renders nothing) | frozen | |
| terminal | control fact (renders nothing; the one terminal per run) | frozen | |
| compacted | control fact (replaces covered results in place; renders nothing itself) | frozen · **deprecate-with-upgrade** (ADR-0051 §1: never-writable by 1.0+ bins) | |
| microcompacted | control fact (replaces eligible results in place; with `clearThinking: true`, plain-text thinking up to the same boundary becomes an empty text) | frozen | |
| summarized | control fact **with rendering payload** (its summary message renders at the boundary position — the one control fact that produces content) | frozen | |
| tool_execution_started | control fact (durable side-effect start) | frozen | |
| tool_execution_succeeded | control fact (durable receipt) | frozen | |
| tool_execution_failed | control fact (durable receipt) | frozen | |
| tool_execution_resolved | control fact (human verdict) | frozen | |
| permission_requested | control fact (durable ask) | frozen | |
| permission_decided | control fact (durable answer) | frozen | |
| permission_expired | control fact (durable close) | frozen | |
| uncertain_pending | control fact (durable pause marker) | frozen | |
| user_input_replaced | **flag:** control fact (a veto/rewrite decision; its payload renders at the replaced input's position) | frozen | |
| model_output_abandoned | control fact (the void marker; renders nothing, skips itself) | frozen | |

Totals: **5 draft observation · 6 committed/projecting · 16 control fact**.
Stability: **27/27 frozen** — stable/evolvable are reserved for the future
non-durable surface (LiveUpdate / RuntimeSignal), which is outside this
union by construction.

### 2.3 What a consumer does with this

- **Render** the committed/projecting rows and — while streaming — the
  draft observations that precede their boundary (text_delta / thinking
  stream in live).
- **Ignore** the control facts, except `summarized` (render its payload at
  the boundary position) and `user_input_replaced` (render its payload at
  the replaced input's position).
- **Know what the void does**: a `model_output_abandoned` marker means the
  draft suffix `(voidFromSeq, seq]` was never committed — model output
  only (block boundaries included), framework facts survive. A
  commit-required tool call inside a voided range never executed and
  never will; a precommit-safe read MAY have executed before the void
  (F4) — its receipts survive as audit facts, and pair atomicity keeps
  the voided declaration and its orphan result out of the provider
  projection.

## 3. `./internal` — the first-party door

`@vincemakes/kiso-runtime/internal` exports today's pre-S1 root verbatim —
`recovery`, `compose`, `summarize`, `lock-adapter`, `buildAdapter`, and the
rest. It exists for the in-repo consumers (the CLI, the extensions, the
tests). **It is NOT part of the public SDK contract**: unstable — anything
there can move or vanish in any release without a major bump. External
consumers must import the curated root.

## 4. Canonical names

`Agent` = `AgentRuntime`, `Session` = `AgentSession` — additive aliases
introduced in 1.1.0 (ADR-0051 Amendment 1: release rounds move the cli
minor). The old names carry `@deprecated` JSDoc and are removed in the next
major. Existing code keeps compiling; new code should use the canonical
names.

## 5. Store ownership

`Agent.close()` releases the injected store's handles and marks its
sessions closed; a store reused across multiple runtimes over its
lifetime must outlive `close()` via the caller's own re-open, or each
runtime must own its own store.

In concrete terms (GAP #20 ①, documented 2026-08-12): the store holds a
file descriptor and a writer lock per open session; `close()`/`closeAll()`
(Promises since 2026-11-25: await them; they wait for the appends in
flight and their syncs) release both and mark the session closed, after which THAT store
instance refuses to reopen it (a re-open requires a fresh store on the
same directory). A runtime always calls `close()` on exit — so an
injected store shared between two runtimes, open while the first closes,
is left closed. Embedders have two supported shapes: give each runtime
its own store, or have the caller re-open the store between runtimes.
(GAP #20's structural option — an opt-in `close({keepStore})` — is a
future additive minor, not this round.)
