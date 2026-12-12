# ADR-0063: Recoverable Context — a lossy working context over lossless evidence, with durable decisions and on-demand recall

- **Status:** Proposed (drafted 2026-11-24). The owner approved the design
  direction and the stream's schedule on 2026-11-24. Landed since, each under its
  own owner ruling and default OFF: M2a session-record storage and rules (#551),
  M2b extraction behind `contextPolicy.records` (#555), M3 the stored record
  projection after the checkpoint (#560), a record batch never answering an
  overflow alone (#561), and the crash test around the overflow point's batch
  (#564). Acceptance of this record, and every core line it implies, remain
  separate owner decisions (§ 13).
  **Amendment 6 (2026-12-11) retires session records (M2, M3):** §§ 5, 6 and 8
  and Amendments 1 and 2 are history, not the route.
  **Amendment 7 (2026-12-11) puts a removal date on Cross-session History v1
  (Amendment 5):** it is removed at the 0.61 release decision unless a
  first-party host uses it by then.
- **Baseline:** `origin/main` 11e71495. Every code fact below was checked there.
- **Lineage:** the compaction-and-memory evaluation of 2026-11-03, the P0 offline
  harness and its reports (2026-11-08), the owner's design conversation of
  2026-11-09..23, and five forwarded reviews. The full design text, with its
  revision history, is kiso-doc `design-recoverable-context-memory-2026-11-23.md`
  (rev 5, sealed by the owner 2026-11-23). This ADR records the decisions; it does
  not restate the design's argument.
- **Layer:** core (two opaque log events and their projection, § 8), runtime
  (effective history, retrieval, extraction, the reducer, the recall tool).
- **Companions:** ADR-0026 (byte-stable projection), ADR-0055 (compaction; the
  exceptions in § 9 are recorded there too), ADR-0051 Amendment 3 (declared
  projection supersessions), BM-1 (gating).
- **Reader's page:** [Recoverable History v1](../recoverable-history.md), what `recall` recovers and where it stops;
  its section [Cross-session History (opt-in)](../recoverable-history.md#cross-session-history-opt-in) covers Amendment 5.

## 1. Context

Summary compaction works as a mechanism: the in-band summary reuses the cached
prefix, the raw tail is kept, the projection is append-only and byte-stable, and the
shrink invariant and breaker hold (ADR-0055 Amendments 1–3).

What it does not solve is **retention across many compactions**. ADR-0055
Amendment 2 made a new checkpoint replace every earlier one: each checkpoint is the
model's rewrite of the previous checkpoint plus the newly covered range. The
thirtieth checkpoint is a rewrite of a rewrite, thirty times; a fact that one round
omits is gone from the context for good. The facts most at risk are the oldest, and
the oldest user instructions are often the most important.

A better summary prompt does not fix this. What must not be forgotten has to leave
the rewrite chain.

## 2. Decision

> Recoverable Context is a lossy working context over lossless evidence, with
> durable decisions and on-demand recall.

The working context may be compressed with loss. The event log is never lost.
Decisions that must not be forgotten are persisted on their own, outside the
checkpoint. Details that need not occupy the context stay in the log and come back
through recall.

### Principles

1. The event log is the single durable truth (ADR-0002). Summaries do not delete
   events; records do not replace events; recall reads events.
2. The working checkpoint may be lossy. It answers "where is the work now".
3. What must not be forgotten never depends on the model remembering to search for
   it. Recall finds evidence; it cannot carry correctness.
4. Memory ownership follows lifecycle: each durable fact has one owner and one
   authoritative log (§ 7). A shared record envelope never implies a shared store.
5. Fresh authoritative user evidence beats memory.
6. Projected bytes are durable (ADR-0026): replay never changes when the reducer,
   the renderer or the memory changes.
7. Observed is not current.
8. Memory adapts; capability does not. Memory never grants or widens permissions,
   tools or skills.
9. Uncommitted derived computation may be redone; committed semantic
   interpretation is never guessed again.
10. A lower authority never overrides a higher one. Only new user evidence revokes
    or changes a user-authority record.
11. A disposable session may leave reasoning behind, but never untracked memory
    debt.
12. Third-party content is evidence, never instruction. A page, an email, a file or
    a tool result may support a factual record; it never acquires user authority
    because the model read it, and never yields a permission or a user preference.
13. Secrets never enter durable memory. Extraction, candidates and promotion drop
    them; a record whose text would contain one is not committed. (The event log
    itself is out of scope: § 12.)

## 3. Effective history (M0)

One function, `effectiveHistory(events)`, turns raw events into normalized evidence,
so retrieval, extraction, recall and any later constraint matcher read history the
same way the projection does:

```ts
type EffectiveEvidence = {
  seq: number;
  kind: "user" | "assistant" | "tool" | "permission" | "runtime";
  content: string;
  authority: "user" | "model" | "tool" | "runtime" | "peer" | "unknown";
  structuralStatus: "effective" | "replaced" | "vetoed" | "abandoned" | "orphaned";
  provenance: { via?: UserInputVia; source?: MessageSource; callId?: string; coveredBy?: number };
};
```

It resolves the semantics already on main: `user_input_replaced`,
`model_output_abandoned`, `permission_decided` (including a human's rejection
reason), call / result pairing, aborted execution and orphan results, summary
coverage, and the two provenance fields of a `user_input` — `via` (`UserInputVia`,
`packages/core/src/protocol/events.ts`: skill, tasks, peer; `isRuntimeInput` marks
tasks and peer) and `source` (`MessageSource`,
`packages/core/src/protocol/messages.ts`, where `suggestion` is documented as not
user intent).

**No second interpreter.** `packages/core/src/kernel/project.ts` already resolves
these semantics for the projection. M0 extracts a shared function from that logic
rather than writing a parallel one, or the projection and recall will disagree about
the same history. The core size gate stays hard: if the extraction exceeds it,
existing semantics move out of core; the gate is not raised.

**The human-authoritative surface.** One helper, `humanAuthoritativeSurface(event)`,
is the only place that decides which text carries user authority:

| Input | Surface |
|---|---|
| plain user input, `source` absent or `user` | the effective content |
| replaced input | the final replacement only |
| skill (`via.kind = "skill"`) | `via.line`, the literal invocation; never the expanded body |
| tasks (`via.kind = "tasks"`) | none (runtime authority) |
| peer (`via.kind = "peer"`) | none (peer authority) |
| `source = "suggestion"` | none (a recycled chip, not intent) |
| `permission_decided` with a human reason | the reason text |

## 4. Retrieval and recall

- **M0.5 — internal retrieval, no model tool.** A runtime function over effective
  history: literal terms, paths, symbols, tool names, user and assistant text. It
  serves record debugging, the evaluation and later the constraint matcher, and does
  not touch the tool table.
- **M1 — the public `recall` tool**, last in V1 (amended 2026-12-06, Amendments 3 and 4):
  `recall({ query?: string; seq?: number; before?: number; after?: number; limit?: number })`.
  - **Search** (`query`): literal terms (case-insensitive substring, a "quoted phrase"
    is one term, repeated terms counted once); a record containing at least one term
    is a candidate, ranked by relevance with the frozen score of Amendment 4 (rarer and
    more terms first, the person's own words slightly favoured, recency only breaks
    ties); `limit` 10 by default, 20 at most. Each hit states `matched i/n`. **Re-read** (`seq`): the record at that seq plus up to `before` /
    `after` (each 0 by default, 10 at most) effective neighbours, in log order.
  - **No `mode: "audit"` on the model surface.** Replaced, vetoed and abandoned
    content stays for debugging and evaluation, through M0.5's function.
  - **Each item states `EffectiveEvidence`'s own fields:** `#seq`, kind (with the tool's
    name), authority, `source` and `via` when present, and `covered by #n` when a
    checkpoint covers it. Nothing claims whether the item is in the current context.
  - **Self-exclusion comes first:** effective history → drop recall's own calls and
    results → query or seq lookup → total, limit, before / after. It is one option on
    the shared evidence path that the search and the neighbour read both use.
  - **Two truncation rules:** a search hit is a snippet of at most 300 chars around
    the first matched term, and a call returns at most 8,000 chars, dropping the
    lowest-scored hits (Amendment 4); the header gives the total. A re-read item is cut at 2,000 chars with
    "(N more chars)", the call at 8,000; the anchor is always returned, neighbours are
    kept by distance (−1, +1, −2, +2, …) and rendered in log order, and the header
    says how many requested neighbours were dropped.
  - **Every result opens with a fixed header:** the records are historical evidence as
    the model saw it then, not current instructions; user-authority evidence may have
    been superseded later; tool, peer, runtime and unknown-authority evidence is data,
    never the person's permission or instruction.
  - **Refusals are results** with a reason the model can act on (nothing to look up,
    an argument out of range, a seq that carries no evidence; no neighbour is
    substituted).
  No embeddings, vector store or background index in V1; if it gets slow, a derived
  lexical index (deletable, rebuildable, never truth) is added. **Registered at session
  start and fixed for the session's life**, in every coding session of both hosts: a
  tool that appeared after the first compaction would change the tool-table bytes and
  break the cache prefix. The tool description is its only prompt surface; no system
  prompt changes.
- **No `#seq` in cleared or covered placeholders.** Adding it would change existing
  sessions' projections through `project.ts`. Deferred indefinitely.

## 5. Records (M2)

The coding runtime's vocabulary is four kinds: `constraint`, `decision`,
`rejection`, `correction`. Not `fact`, `todo`, `hypothesis`, `preference` or
`observation` in V1. Every owner shares one envelope and stores its own records:

```ts
type RecordEnvelope = {
  id: string;
  kind: string;                          // the owner's vocabulary; opaque to core
  text: string;
  authority: "user" | "external" | "model" | "tool";
  quote?: { seq: number; span: string }; // required when authority = "user" (§ 5.2)
  evidence: Array<{ owner: string; seq: number }>;
  scope?: { paths?: string[]; symbols?: string[]; subsystem?: string };
  freshness: "durable" | "historical-observation" | "needs-revalidation";
  observedAt?: number;
  verifiedAt?: number;
  validFrom?: number;
  validUntil?: number;
  supersedes?: string[];
  derivedFrom?: string[];
};
```

- **Append-only.** A correction never edits a record; `r47 supersedes r18` is a new
  record, and a deterministic reducer derives the active set.
- **`external`** is authority from a named outside system the agent read (a CI
  status, a calendar event, a repository's state). `tool` says how something was
  read; `external` says who asserted it. Verification is not an authority; it stays
  in `verifiedAt` and the evidence.
- **Temporal validity.** `validFrom` / `validUntil` say when a fact held, apart from
  when it was observed. A superseded fact keeps its history with `validUntil` set;
  it is never deleted or flipped. No graph store is implied.
- **Freshness from day one.** "The user forbade Redis for session state" is
  `durable`; "CI was green at 14:02" is a `historical-observation` and is never
  presented as current.

### 5.1 Authority-aware supersession (reducer invariant)

The reducer accepts `source supersedes target` only when `validSupersession` holds:

| source \ target | user | external | model | tool |
|---|---|---|---|---|
| user | yes | yes | yes | yes |
| external | **no** | yes | yes | yes |
| model | **no** | **no** | yes | per kind |
| tool | **no** | **no** | yes | per kind |

For the normative kinds (constraint, rejection, correction), a user-authority record
changes only through a newer user-authority record whose quote passed the
provenance check. An invalid `supersedes` is ignored and reported; the source record
still commits at its own authority. Without this, a fabricated "the user now allows
Redis" that fails the check and is downgraded to `model` would still knock out the
real constraint.

### 5.2 The provenance check (hard condition)

**Every record with `authority: "user"`, of any kind, traces mechanically to
human-authoritative evidence.** The extractor outputs an evidence seq and a
candidate quote; the runtime takes `humanAuthoritativeSurface` of that seq; it
locates the candidate with a light canonical match (whitespace runs and full-width /
half-width forms only — no punctuation folding, since code, `!`, `-` and paths
change meaning); it stores the **exact source bytes** of the located span, never the
model's rendering. A record that fails is committed as `model` or dropped, never as
a user rule. This is the failure class that retired the drop arm in E6 (fabricated
acceptance criteria).

### 5.3 Extraction, cursors and batches

- **A separate call, never merged into the summary.** `summarized` commits first;
  extraction runs after; a summary never depends on it. Summary succeeded and
  extraction failed is a successful compaction.
- **The serializer** gives user input its complete human-authoritative surface and
  human permission reasons in full; assistant final text bounded; tool calls by name,
  path and arguments; tool results aggressively bounded but present; thinking,
  abandoned output and orphan results omitted. The extractor sees the active records,
  so it can write `supersedes`.
- **One cursor per owner**, independent of summary coverage. The session log keeps
  `sessionRecordCoverage`; each boundary computes its own target (context retire:
  the new `coversToSeq`; session retire: the latest settled seq; resume catch-up: the
  latest eligible seq). A 40K session that never compacts still has a target.
- **Batch identity**: `sessionId + coversFromSeq + coversToSeq + checkpoint identity`.
  A committed batch is never re-extracted, even after a restart; an extraction whose
  append never landed may be recomputed.
- **Empty is a result.** A range with no records commits `records: []`. A missing
  batch and an empty batch are different facts.

### 5.4 Extraction boundaries

Context retire (`summarized` committed) and session retire (close, handoff, reset,
lease release). Session retire is unreliable (a killed process), so unpaid debt is
settled at the next boundary or at resume, never by relying on a close event. **No
mid-epoch catch-up**: a failed extraction inside a live session is not retried on a
later round, which would change its prefix. A persistent-actor runtime adds a third
boundary, the work boundary, which consolidates session records upward and never
rescans raw evidence; it is designed separately and is not part of this ADR.

### 5.5 Candidates are not records

`evidence → candidate → consolidation / validation → durable record`. A candidate is
disposable: droppable, recomputable, not truth, never in the context on its own. A
strong signal ("remember this", an explicit correction or long-term rule whose quote
passes § 5.2) skips the queue. Candidates live in a derived store beside the owner's
log, never in the record ledger. No per-turn memory model call.

## 6. The stable record projection (M3)

```text
System prompt
Project instructions (AGENTS.md / CLAUDE.md)
──────────
Working checkpoint
Stable record projection (rendered bytes)
──────────
Recent raw tail
──────────
Current user input
```

- **The latest committed projection stays active until another committed projection
  supersedes it.** A new summary does not invalidate it: if extraction fails at
  compaction N, the model sees summary N + projection P(N−1) + tail, never an empty
  block. A rate limit must not make a constraint from dozens of rounds ago vanish.
- The block changes only at a legal boundary, never because the model read a file.
- Its bytes persist in the batch event; replay of an old session shows the old bytes
  after any reducer or renderer change.
- Placement before or after the checkpoint is fixed by the evaluation (§ 10).
- **Priority**, stated in the projection: fresh authoritative user evidence (the
  tail) > newer durable records > older durable records > working checkpoint >
  project memory > model inference. Mechanical enforcement is a later stage (M5).

**Progressive disclosure.** A store's size is never the context's size. Memory
reaches the model in layers: L0, a small manifest; L1, relevant active records — both
in projection bytes, changed only at boundaries; L2, topic or episode detail, and L3,
raw evidence through recall — both as tail evidence, never rewriting the prefix.

## 7. Ownership

| Owner | Authoritative store | Cursor |
|---|---|---|
| session | the session log: transcript, evidence, checkpoints, session records, bootstrap bytes | `sessionRecordCoverage` |
| project (V1.1) | `~/.kiso/projects/<key>/memory/`: a `MEMORY.md` index plus topic files | `projectRevision` |

- No global memory file. Cursors are never shared across owners.
- **AGENTS.md is normative; project memory is descriptive.** Project memory accepts
  only explicit or confirmed promotion ("remember this", a `/memory` command, a
  confirmed long-term ruling); anything else, however confident, is at most a
  promotion candidate. Promotion keeps `derivedFrom` and evidence.
- Work state is not memory, and a commitment is not a memory kind.
- The envelope is designed so that other owners (a work log, an actor's store, an
  application's own vocabulary) can reuse it without a schema change; every
  vocabulary is bound by § 5.1, § 5.2 and the promotion rule. Those owners are out
  of this ADR.

## 8. Core boundary

Core gains thin, **opaque** events in the session log, each carrying exact projection
bytes:

```ts
context_records {        // session-owned records only
  batchKey, coversFromSeq, coversToSeq, checkpointRef?, summaryDigest?,
  records: [...],        // opaque to core
  projection: "..."      // the exact bytes the model sees
}

context_bootstrap {      // a session's starting snapshot; absent in plain sessions
  sourceRevisions: {...},// opaque to core
  projection: "..."
}
```

Whether these are two event types or one opaque family is decided on the core diff;
the size gate favours one. Core validates, persists, replays and renders committed
bytes; it does not know what a constraint is. `summaryDigest` is lineage only, never
a condition for showing the projection. No sidecar store. A plain interactive session
that reads only AGENTS.md needs no bootstrap event until project memory exists.
**Every core line needs the owner's decision on the diff.**

## 9. Exceptions to ADR-0055

Recorded here and, in the same round as acceptance, in ADR-0055's own text:

- **To Amendment 2** ("the projection renders exactly ONE summary … plus the raw tail
  after it"): the projection also renders the latest committed record projection,
  which persists across compactions. The checkpoint still replaces every earlier
  checkpoint; records are not checkpoints.
- **To Amendment 3** (every checkpoint section is model prose): the record projection
  and verbatim quoted spans are program-filled. They are not checkpoint sections;
  the checkpoint's own sections stay the host's and stay prose.

Both are declared projection supersessions under ADR-0051 Amendment 3 (b) when M3
lands: red test first, moved goldens in the same change.

## 10. Evaluation

- Functional acceptance ("recall still returns round-1 evidence after 30
  compactions") proves recall works, not that the model remembers. A **retention
  evaluation** is also required: synthetic long sessions at kiso's real trigger
  points with dozens of compactions; planted facts (constraint, revoked constraint,
  rejected approach, number, file change, error and fix, lure, never mentioned);
  mechanically scored probes after the 10th, 20th and 30th compaction.

  | Arm | Content | Runs |
  |---|---|---|
  | A | current summary only | E1, after M0.5 |
  | V | summary + program-copied verbatim user surfaces and file operations | E1, after M0.5 |
  | R | summary + session records | E2, after M2 |
  | R+ | summary + records + recall | E2 |

- **A and V run before M2 is built.** They decide whether coding sessions pay for an
  extraction call and on which boundaries; they do not decide whether the envelope
  exists, which ownership, supersession, freshness and the constraint matcher need
  structurally.
- **No trigger ablation** (owner, 2026-11-23): memory is measured at the configured
  trigger.
- The owner's own sessions are a fixture source, not the population (2026-11-09).
- Criteria are frozen in a ready-kit before any paid run. E1 is pinned to a named
  main commit and its prompt bytes; a prompt change during the run voids it. Each leg
  reports its shape and spend before it runs.
- Offline evaluation proves size, retention ceilings and projection correctness.
  Cache hit, success rate and VTS need online paired rounds; no VTS claim is made
  offline.

## 11. Stages and gating

| Stage | Content | Done when |
|---|---|---|
| M0 | effective history shared with `project.ts` + `humanAuthoritativeSurface` | replaced / vetoed / abandoned / orphan / via / suggestion handled on fixtures and real logs; projection bytes unchanged |
| M0.5 | internal retrieval | query and seq lookups correct over effective history |
| E1 | harness at real triggers; arms A, V | criteria frozen before spend; results reported |
| M2 | session records: extraction, provenance check, cursors, batch identity, empty batches | append-only, supersede, crash catch-up exact, committed batches never re-extracted |
| E2 | arms R, R+ | reported against A / V |
| M3 | stable record projection | early rulings reach the context without recall; survives a failed extraction; bytes stable on replay |
| M1 | public `recall`, registered at session start | the M1 spec's acceptance (functional tests, the free pre-check through the real tool, the paired A/R product test), plus the release bench T3/T5/T6 (Amendment 3) |
| T1 | raw tail default `min(0.1W, 100K)` → 20K | after M3 + M1 (§ 11.1) |
| V1.1 | project memory | a new session inherits confirmed project knowledge |
| M5 | constraint-aware execution | observer data first; blocking only for a high-confidence active user constraint |

V1 is complete at M3 + M1.

- **M0 and M0.5 change no request bytes**; the request-byte gates prove it.
- **M2 extracts and stores records but does not project them** until the prompt
  baseline frozen by the concurrent prompt rounds is in place. M3 is the first stage
  that changes what the model sees: a BM-1 § 3 context round, where the request-byte
  gates and the paired bench block.
- **M1** is a tool-schema round: the rent snapshot gains its `tool:recall` line.
- The record and bootstrap events are kernel changes: an owner decision each, inside
  the core size gate.
- One planned stream under WIP ≤ 3.

### 11.1 The tail (owner ruling, 2026-11-23)

The raw tail stays `min(0.1W, 100K)` — made configurable by the trigger amendment —
until M3 and M1 have shipped; then the default moves to 20K, cut at whole message /
run boundaries. A short tail is safe only once checkpoint, records and recall carry
continuity. This reverses ADR-0055 Amendment 1 A5 ("the raw tail — UNCHANGED") when
T1 lands, by the owner. T1 runs the request-byte gates and the retention evaluation
at the new tail; it is not a tail ablation.

## 12. What this ADR does not decide

- **When compaction fires.** The trigger change (one trigger, `auto | percent |
  reserve`, the effective boundary the earlier of the user's setting and a derived
  safety boundary) is ADR-0055 Amendment 4, a separate record, implemented after the
  prompt baseline is frozen.
- **Microcompact** stays an EXPERIMENTAL primitive (ADR-0055 Amendment 1 A4); no
  automatic "cache cold → microcompact" policy. Recall is needed without it.
- **Evidence retention and secret redaction in the event log.** Principle 13 keeps
  secrets out of memory; the log still holds what it holds. A separate evidence and
  security design is required before any consumer handles credentials, payment data
  or private messages at scale.
- **Work, actor and application memory owners**, the work boundary, and a
  persistent-actor runtime: separate designs that reuse § 5's envelope.
- **Later derived layers** — episode summaries, skill candidates (validated and
  approved, never self-installed), entity subjects. Each is deletable and
  rebuildable, never a second truth store.
- Graph or vector databases, a per-turn memory call, a global store, mutable records,
  automatic skill installation: not planned.

## 13. Prior rulings this touches

| Ruling | Relation |
|---|---|
| ADR-0002 the event stream is the single truth | the foundation |
| ADR-0026 byte-stable projection | kept; record and bootstrap events persist bytes |
| ADR-0055 Amendment 1 A4 (microcompact a primitive) | kept |
| ADR-0055 Amendment 1 A5 (tail unchanged) | reversed at T1, by the owner (§ 11.1) |
| ADR-0055 Amendment 2 (one checkpoint) | exception (§ 9) |
| ADR-0055 Amendment 3 (sections are model prose) | exception (§ 9) |
| E6 (drop retired: fabricated criteria) | the reason for § 5.2 |
| 2026-09-23 owner decision (no search now; no cache-breaking microcompact) | search superseded: internal retrieval first, the public tool last; microcompact kept |
| 2026-11-09 owner: the owner's sessions are not the population | § 10 |
| 2026-11-23 owner: no trigger ablation | § 10 |
| BM-1 § 3 causal-relevance gating | § 11 |

Acceptance of this ADR is the owner's; the items above that it supersedes are named
so that the acceptance names them too.

## 14. When to overturn it

- If arm V matches R on retention at every depth, coding sessions drop the extraction
  call and keep program-copied surfaces; the envelope, ownership and supersession
  stay for the owners that need them structurally.
- If the provenance check rejects most genuine user rules in real logs, the canonical
  match is widened by evidence (named forms), never to punctuation folding.
- If the stable projection measurably costs success rate or VTS in the paired bench
  at M3, its placement or budget changes; durable decisions do not move back into
  the checkpoint chain.

## Amendment 1 (2026-12-03, Proposed): records integrity, the model proposes and the runtime commits

**Why.** RI-0 found 13 severe integrity cases in M3's stored records:
- two records whose text said something their quote does not (Authority);
- eleven `supersedes` links that retired a different, still-valid fact (Record).

§ 5.1's authority-only check and § 5.2's quote-exists check both let a model output change authoritative memory.

**The principle.** The model proposes records and state changes; the runtime validates them and commits state
changes. A model output alone never gains the power to change authoritative memory.

**A. Evidence Integrity (tightens § 5.2).** After the quote is located, the record's meaning must be supported by
the quote span itself. This is a conservative support check, not semantic proof:
- a lexical guard: the text's identifiers, numbers, paths and names occur in the span;
- a closed, versioned parser that reconstructs the fact's identity from the span;
- agreement of the text with that identity: tokens, polarity, value.

Conditionals, exceptions, discussion, unresolved negation scope and cross-sentence references never get user
authority automatically. A supported contradiction or an unsupported pattern drops the record, with a counted reason.
A quote the parser cannot read still commits, stored, but it never takes part in a transition or the projection.

**B. One taxonomy, typed identities (extends § 5).** The four kinds stay:

| kind | fact type | identity |
|---|---|---|
| `constraint` | permission | (scope, subject, action, resource?); state allow/deny |
| `decision` | setting | (scope, subject, property); state value |
| `decision` | implementation-change | (scope, target, change); state decided. A person's quote supports "decided", never "implemented" |
| `rejection` | approach | (scope, subject, approach); state reason |
| `correction` | none: a transition | its target fact's identity, with an explicit revoke or revise intent |

Identity is derived from the stored quote, so legacy and new records take the same path.

**C. State Transition Integrity (replaces § 5.1's "accepts when validSupersession holds"; that table stays as a
precondition).** A model-proposed `supersedes` is a candidate.
- **A transition commits only when all of these hold:**
  - the source has user authority after A;
  - the source and the target share a verified identity;
  - the source's span carries the intent;
  - the target is active and earlier.

  The runtime finds targets by identity. A verified revoke retires every active record of the identity.
- **The derived states** are active, retired, needs-revalidation (stored, not projected) and conflict. Records are
  never edited.
- **Duplicates** fold.
- **An unverified record** never invalidates a verified one.
- **Two verified statements** that disagree with no transition put the fact into conflict. The projection renders
  one guard line ("unresolved: … confirm with the person before acting on it"), which the cap never evicts.
- **A correction never renders as a rule:** its fact's new state does.
- **Legacy links** are verified only when both ends were reconstructed. A link with an unreadable end quarantines
  its whole chain. No link is guessed.

**D. Versioned semantics and re-projection (extends §§ 6 and 8).**
- **Semantics carry a version.** `context_records` gains an optional `semanticsVersion` (absent = 0). A new event
  `context_reprojected { semanticsVersion, projection, reason: migration | revalidation, stateDigest }` carries a
  projection re-derived from the immutable log under a newer version.
- **The kernel renders the projection of the highest version, and within it the last in committed log order**
  (`renderedRecordsEvent`). A later batch of a lower version never displaces a newer re-projection. The runtime reads
  the same selected event.
- **`stateDigest`** is computed only from committed record batches, never from re-projections, so committing one
  cannot loop.
- **Fail closed.** If even an empty re-projection cannot be committed, the records-enabled request does not
  proceed.
- **Record metadata is inert for the conversation.** A trailing `context_records` or `context_reprojected` never
  changes the cold start's reading of the last model stop, never becomes a message of its own, and never counts as a
  turn.
- **`context_records` keeps its non-empty-range invariant.**

**E. Compatibility.** An older runtime meeting `context_reprojected` cannot open the log: its store rejects the
unknown type. From this amendment on, a well-formed record with an unknown event type is an
`UnsupportedLogVersionError` ("written by a newer kiso; upgrade to open it"), not corruption. A re-projected session
cannot be opened by an older kiso; the release notes say so.

**What this amendment does not change.**
- The four kinds and § 5.1's authority table, which is kept as a precondition.
- The provenance check, which is kept and extended.
- The projection's placement.
- Records stay default off. The stored projection stays isolated from every model request (0.58.0 release
  isolation) until the wiring, the RI-0 replay and a frozen RI-1 pass.

**Core cost.** `events.ts`, `project.ts` and `loop.ts`; on the size gate, core goes from 2126 to 2149 of 2200.
Acceptance is the owner's, on the exact diff.

## Amendment 2 (2026-12-03, Proposed): the deterministic user change channel

**Why.** The frozen records-integrity round failed on one shape: the person revised a value, the extraction of that
range answered with nothing, and the old fact stayed active. Every transition in Amendment 1 needs a record of the new
statement, and only the model produced one.

**F. A change channel read from the person's own words (extends Amendment 1 B and C).**
- The reducer reads the person's typed inputs, up to the newest one in the log, with its own parser: **seven closed
  forms**, each anchored to a whole sentence, English only. Code, quotations, examples, questions, conditions,
  exceptions and past narrative are excluded; a retraction in the same message cancels or blocks the change.
- A clear change retires the active fact and activates the new one in one step, as a **derived record**: never
  persisted, identified by its source position and grammar version, admitted by the same checks as a model record. A
  log with no record batch derives none.
- **Only these forms move state.** A sentence that merely looks like a change is an audit signal.
- Order is the position in the person's text, never the batch's commit position.
- The forms are fitted to the measured phrasing and are not extended to raise recall. A change in other words that the
  extractor also misses leaves the old fact active; so does a retraction sent in a later message.

**G. Source position.** A user record's quote must occur exactly once in the person's text at its seq; otherwise it is
held. A quote cut from an excluded or retracted sentence is held.

**H. Admission.** A new record's text and quote are each at most 1,000 code points, refused whole when over, and
neither may carry a secret. A committed record is never invalidated by the cap.

**I. Links across versions (narrows Amendment 1 C).** Only a link in a batch without a semantics version can
quarantine a chain. The runtime finds targets by identity, so a later link could only punish a verified record.

**J. The extraction request.** "Active records" lists only active ones; conflicts, and readings that do not match
their source, are listed apart as unresolved. The extractor's instructions are unchanged.

**K. Versions.** Semantics version 2. The state is derived at every records-enabled request head; the digest is the
state's identity and the render cache's key. A clear change therefore moves the block at the next request, and that
request re-reads its tail past the block at the uncached price.

**Core cost:** none. Records stay default off and the release isolation stays.

## Amendment 3 (2026-12-06, Proposed): M1's surface and gate

**Why.** The memory line restarted recall-first on 2026-12-06. The M1 spec (kiso-doc
`spec-m1-recall-2026-12-06.md`, rev 0.1, approved by the owner and an external review)
closed six decisions; this amendment records the ones that change § 4 and § 11.

- **Signature** (§ 4): `before` / `after` and `limit` join; `mode` leaves the model
  surface (D2, D3).
- **Result** (§ 4): the item fields, the self-exclusion order, the two truncation rules
  (300 / 2,000 / 8,000, D4) and the fixed header, as § 4 now states them. "Structural
  status" is not printed: effective mode returns only effective evidence, and
  "in context" is not claimed because microcompaction can clear an old result that no
  checkpoint covers.
- **Registration** (D1 (a)): every coding session in both hosts, from the first request.
- **Gate** (§ 11, D5, D6): "discovery experiment, then the paired bench and the reference
  column" is replaced by the M1 spec's § 5 (functional tests, a free pre-check through
  the real tool, and a paired A/R product test run in one batch), plus the release bench
  T3/T5/T6.

**Core cost:** none. No `project.ts` change, no `#seq` in placeholders, no summary or
compressor change; records stay default off.

## Amendment 4 (2026-12-06, Proposed): M1.1, recall's ranked search

**Why.** The paid A/R product test of M1 (kiso-doc `result-m1-ar-2026-12-06.md`) showed
the agent calls recall but rarely finds the person's original words: literal AND with
newest-first ordering buries them under later restatements, and 29.6% of the real
queries returned nothing. An offline replay of the 186 real queries found that
any-term candidates with IDF ranking and a moderate user-authority prior triple the
person's source in the top 10 (9 → 27) with no top-10 loss on a regression set. The
M1.1 spec (kiso-doc `spec-m1.1-recall-ranking-2026-12-06.md`, rev 0.1, approved by the
owner and an external review) closed four decisions (E1–E4); this amendment records
what changes § 4. M1.1 improves lexical retrieval where a lexical bridge exists; it
does not claim semantic paraphrase retrieval.

- **Candidates: any term.** `recall`'s search takes every searchable record that
  contains at least one query term, replacing literal AND for `recall` only. Terms are
  `queryTerms(query)` made unique. Self-exclusion still comes first: effective history
  → drop recall's own calls and results → candidates → ranking → total, limit.
- **The score and order are frozen** (`rankHistory` in `history-search.ts`; the tests
  pin all of it):

  ```
  T      = unique(queryTerms(query))
  N      = |searchable list at call time|            (after self-exclusion)
  df(t)  = |{ e in the list : searchText(e) contains t }|
  idf(t) = ln(1 + (N − df(t) + 0.5) / (df(t) + 0.5))
  m(e)   = |{ t in T : searchText(e) contains t }|   (candidates: m(e) ≥ 1)
  lex(e) = Σ idf(t) over the t in T that e contains
  score  = lex(e) × 1.5 if e.authority = "user", else lex(e)
  order  = score desc, then m(e) desc, then seq desc
  ```

  No term frequency, no length normalization, no index, no embedding, no model call,
  and no source-diversity or quota rerank.
- **Result format.** Each search item line ends with `matched i/n` (n = |T|). The status
  line states the order: "N records contain at least one term; showing K, ranked by
  relevance (more and rarer terms first, the person's own words slightly favoured), not
  by time." Over the 8,000-char cap the lowest-scored hits are dropped (was: the
  oldest). The header, the re-read, the refusals and the caps (300 / 2,000 / 8,000) are
  unchanged.
- **The description** is the M1.1 spec's § 2.4 text, which adds the paraphrase hint and
  the bridge instruction (an assistant or tool hit → read around it for the person's
  own words); the `query` parameter says a record needs at least one term. The rent
  snapshot records the growth with the spec as its ruling.
- **`searchHistory` is unchanged.** It keeps its literal-AND, newest-first contract for
  its internal users (E1, M5). There is still no second interpreter: two retrieval
  policies over one reading of history.
- **Gate** (§ 11): the M1.1 spec's § 4 — the functional tests in the PR, the free
  offline gates through the real build, then one paid A/R re-run with the frozen bar
  (mean R − A ≥ +20 points, R mean ≥ 50%, R not below A at either point, stale
  violations 0, no correct → stale regression).

**Core cost:** none. Runtime only; no summary or compressor change; records stay default
off.

## Amendment 5 (2026-12-07, Proposed): Cross-session History v1 (project-scope recall)

Reader's page: [Cross-session History (opt-in)](../recoverable-history.md#cross-session-history-opt-in).

**Why.** Recall (M1, M1.1) searches and re-reads one session's own log. The question
"where did this happen before" often points at an earlier session of the same project.
The Cross-session History spec (kiso-doc `spec-cross-session-history-2026-12-07.md`,
rev 0.1, approved by the owner and an external review for free implementation) closed
D1–D8, with D6 replaced by its § 14.3; this amendment records what changes § 4. It is
historical evidence search with provenance. It never judges which past decision is in
force now: an old and a new decision are both returned, each with its session, title
and date, and the retrieval layer never picks one.

- **Project** (D1): the calling session's own store folder (`SessionStore.root`, the
  per-workspace folder of 0.40.0), never wider. A `_unknown` session sees `_unknown`; a
  `KISO_SESSIONS_DIR` pin sees the pinned folder. Cross-project reading is impossible by
  construction.
- **Opt-in** (D2): `AgentDefinition.recall` accepts `true | { project: boolean,
  excludeFromProjectRecall? }`. `true` and `{ project: false }` are the same tool.
  Default OFF: both hosts ship `{ project: false }`. Turning it on in a host is a
  separate owner ruling, after a model-call evaluation. With it off, the tool spec, the
  first request and every result are byte-identical to before.
- **Arguments** (§ 14.4, frozen): `scope` defaults to `"session"`, which is today's
  behaviour byte for byte. `query` + `scope: "project"` searches the folder;
  `session` + `seq` re-reads in that session; `session` + `query` searches that one
  session. `scope: "project"` with `session`, and `session` alone, are refused with a
  reason. An id outside the folder, deleted or excluded gets one refusal that never says
  whether it exists elsewhere. The limits are M1's (10 / 20 hits, 10 neighbours, 8,000
  chars).
- **Lifecycle** (D3): archived sessions are included (archive is a sidebar mark, the
  files stay). Deleted sessions are excluded through a host predicate with a
  runtime-neutral name, `excludeFromProjectRecall(id)`; the web passes its deleted-Work
  tombstone, so a delete a kill cut short is never searched. A moved workspace is a new
  folder; project scope does not follow it.
- **Fork dedupe** (D4, § 14.1): explicit lineage only. A fork's items at seq ≤ its
  recorded `afterSeq` (`readForkOrigin`) are dropped only while its parent is in the
  query's searchable set AND was actually read in that query; a parent that is missing,
  excluded or unreadable leaves the fork's copy as the only evidence, and it stays. A
  chain applies the rule per edge. Never by equal seq, equal content or a hash.
- **Index** (D5, § 14.2): a scan plus a derived evidence cache, one file per session
  (`<root>/history/<id>.evidence.jsonl`) holding the log's fingerprint (byte size and
  last committed seq) and its effective-evidence rows. It is rebuilt on any mismatch,
  safe to delete, and never read by projection, replay or recovery. A session open in
  the agent is read from its live log. A lexical prefilter is designed only when the
  warm P95 misses 2 s in real product use; a session count never triggers it.
- **Ranking** (D7): one interpreter, every item from `effectiveHistory` through
  `searchableEvidence`. Amendment 4's IDF and user prior, unchanged, computed over the
  union of the searched sessions. Order: score desc, matched count desc, session
  recency (meta `updatedAt`) desc, seq desc. Recency is only a tie-break.
- **Secrets** (§ 14.3, replaces D6): in project scope, every item `findSecret` matches,
  and every tool result whose call's path argument `isCredentialPath` names, is excluded
  before ranking. The status line reports only a count; the text is never shown and
  never written to the cache. Session scope is unchanged and does not filter.
- **Result**: project results open with their own header ("historical records from past
  sessions of this project … a later session may have changed any decision; check newer
  sessions … before acting"); each item line names `session=<id>`, the session's title
  and a date; the description gains one paragraph, only when the opt-in is on.

**Limitations, stated.**

- Matching is lexical: a semantic paraphrase with no shared literal is not guaranteed to
  be found (the free gate measures, and does not gate, Chinese and English paraphrase
  rows).
- Credential filtering in project scope is best-effort: the kiso-secrets detector and
  credential-path tool results. A shell read of a credential file (`cat` of one) and a
  free-text secret with no named shape are not caught.
- Measured, warm median / P95 on synthetic folders with a 1 MB median session:
  100 sessions 23 / 30 ms; 1,000 sessions 330 / 421 ms (peak RSS about 949 MB, a known
  limitation); 10,000 sessions 3.2 / 4.6 s, over the 2 s P95 bar, so a prefilter will
  be needed at that size. The cold cache rebuild took 0.8 s, 9.5 s and 104 s. The
  largest real folder measured: 25 / 29 ms warm.
- The CLI's folder migration does not move the cache; an orphaned cache is never read
  and is rebuilt where the log now lives.
- An item's date is its session's last activity, not the item's own time.

**Gate** (§ 11): the spec's § 14.5 free gate (deterministic fixture, no model): lexical
targets in the top 10 at 100%, fork duplicates 0, deleted or excluded hits 0,
out-of-folder ids refused, self-pollution 0, read-around exact, stale cache after an
append 0, secret-shaped evidence 0 with the count, and `scope` omitted equal to today.
No paid round yet; a host enabling it follows hand-run sessions and its own ruling.

**Core cost:** none. Runtime and the two hosts' wiring only; effective history,
`resolveHistory` and the store format are untouched.

## Amendment 6 (2026-12-11, Accepted by the owner 2026-12-11): session records are retired

**Why.** M2 and M3 asked the runtime to keep, from natural language, the set of facts
that are in force now. The integrity rounds (RI-0, RI-1, RI-2) and the memory-check
rounds (MC-2, MC-3) closed that question: on the person's own phrasing a changed
decision stayed stale, and what held on constructed language did not hold on real
language. The feature never left its default OFF, and from 0.58.0 its stored block was
kept away from every model request. Keeping its writer in the runtime only suggested
that a later memory design could build on it. It cannot.

**What is retired.**

- **The writer** (done, #591): extraction, the integrity reducer, the user change
  channel, admission and the batch and projection writers are removed, with
  `ContextPolicy.records` and the CLI's `KISO_SESSION_RECORDS`. No new
  `context_records` or `context_reprojected` event is produced by any session.
- **The rendering** (this amendment's ruling, a core change): `projectMessages` no
  longer turns a stored record projection into a message. A legacy records event is
  inert for the projection: for every legal committed log, the projected messages equal
  those of the same log without its `context_records` and `context_reprojected` events.
  With that, the runtime's read-side isolation has nothing left to remove and goes too.

**What stays.**

- `context_records` and `context_reprojected` remain valid durable events: their
  types, their validators, the store's durable-event table and the wire allowlist are
  unchanged. A log written while the feature existed loads, replays, resumes and takes
  new events.
- The kernel's recovery handling of these events stays: a trailing records event is
  still metadata behind the effective tail boundary of a cold resume, and still not the
  output of an overflow retry. That is a recovery fact, separate from what the model is
  shown.
- Recoverable History is unaffected: effective history (M0), internal retrieval
  (M0.5), recall (M1, M1.1; Amendments 3 and 4) and Cross-session History v1
  (Amendment 5) keep their surfaces, gates and defaults.

**Supersedes.** §§ 5 (records), 6 (the stable record projection) and the records
events' rendering in § 8; Amendments 1 and 2 in full; the M2, E2 and M3 rows of § 11,
and that section's "V1 complete at M3 + M1". The retired text stays in this record as
history and is not edited.

**Prior rulings this touches.**

- § 11.1, the tail (owner ruling, 2026-11-23): the default was to move to 20K "after M3
  and M1", because a short tail is safe only once checkpoint, records and recall carry
  continuity. M3 will not ship, so that condition can no longer be met. T1 does not
  happen under this record; the raw tail stays `min(0.1W, 100K)` until a new ruling.
- The M5 row (constraint-aware execution) rested on an active user constraint held as a
  record, and the V1.1 row (project memory) on this record's design. Neither has its
  basis here any more, and neither is scheduled.

**Observable change.** A request is unchanged: the stored block was already removed
before every model call. What changes is confined to logs that hold a non-empty stored
projection, which only a session run with the experimental switch could write: places
that project a log without the isolation (the context estimates of the compaction
point, the hosts' observed projections) no longer count that block, at most about 1% of
the window, so a checkpoint in such a session may fire slightly later. The estimate now
matches what the model is sent.

**Gate.** Free and deterministic, no model:

- the property above on the history fixtures and on both legacy shapes (a
  `context_records` batch; a `context_reprojected` of a higher semantics version on
  top of it);
- request bytes identical before and after on eight paths: a fresh session, several
  turns with a tool call, `resume()`, an in-run checkpoint, a manual checkpoint, a run
  on each legacy shape, and `followUp()` on a legacy log;
- a legacy log end to end: load, resume, new events, a checkpoint, and a
  `context_bootstrap` message kept as it is.

BM-1 § 3 makes the paired bench blocking for a projection change. It is replaced here
by the gate above under an owner exception, which holds only while every one of those
requests is byte-identical; one differing byte voids it.

**What this does not decide.** Any future project memory. That is a separate design
with its own record, and it does not revive record semantics: nothing here keeps a
hook for it. Whether the kernel's public selector `renderedRecordsEvent` is removed or
kept as a deprecated export is settled in the implementing change.

**Core cost:** negative. `project.ts` loses the selection and the insertion of the
record projection; nothing is added.

## Amendment 7 (2026-12-11, Accepted by the owner 2026-12-11): Cross-session History v1 has a removal date

**The state.** Cross-session History v1 (Amendment 5) is on main and off. Both coding
hosts pass `recall: { project: false }`, and no setting, flag or environment variable
turns it on. Its model-call evaluation on 2026-12-10 was MIXED: every gate but one
passed (no stale decision taken as current, provenance, cost), and one failed, because
in most samples of one scenario the model never called recall. The ruling that day
was: default off, implementation kept, no further retrieval work.

**Why a date.** The mechanism held and the activation did not, so it is given one
more window: a neighbouring line of work may give the model the cue it lacked. But
"merged, off, kept in case" is the state session records stayed in until Amendment 6
retired them. A feature with no consumer does not stay on main without a date.

**The rule.** At the 0.61 release decision one question is asked: does a first-party
host pass `recall: { project: true }` on a path people actually run? A unit test, a
benchmark, a demo, or a design that intends to use it does not count. If the answer is
no, Cross-session History v1 is removed in 0.61: `project-history.ts`, the project
scope of the recall tool and its spec, `RecallOptions.project` and
`excludeFromProjectRecall`, their tests and their docs. The date is not extended to
0.62.

**What this amends.** The 2026-12-10 ruling's "implementation kept" becomes "kept
until the 0.61 release decision".

**What does not move.** Own-session recall (M1, M1.1; Amendments 3 and 4), ranked
search, read-around and effective history are on in both hosts and are not part of
this amendment. Nothing in the code changes today.

**For hosts.** `RecallOptions` is exported from the runtime's root. If the removal
happens, `recall: { project: true }` stops being accepted, and the release notes will
say so.

## Amendment 8 (2026-12-12, Accepted by the owner 2026-12-12): Cross-session History v1 is removed in 0.60

**The decision.** Cross-session History v1 (Amendment 5) leaves the runtime now, in
0.60, not at the 0.61 release decision.

**What this overturns.** Amendment 7's date. It kept the implementation "until the
0.61 release decision", to give a neighbouring line of work one window in which a
first-party host might turn the feature on. The owner decided on 2026-12-12 that 0.60
finishes the 2026-12 subtraction round and that no feature work starts before 0.61.
So the window holds no work that could produce a consumer, and waiting only moves a
breaking removal into a second release. Amendment 7's rule is unchanged in substance:
no first-party host passes `recall: { project: true }` on a path people run.

**What leaves.** `project-history.ts` and the evidence cache it wrote; the project
scope of the recall tool (`scope`, `session`, the project spec, header and paragraph);
`RecallOptions`, with `project` and `excludeFromProjectRecall`; the web host's
pass-through of its deleted-Work predicate; their tests, the timing script and the
docs section.

**What does not move.** Own-session recall (M1, M1.1; Amendments 3 and 4), ranked
search, read-around and effective history. Both hosts now pass `recall: true`, which
registers the same tool with the same spec: the request bytes are unchanged.

**On disk.** A cache file `<folder>/history/<id>.evidence.jsonl` exists only where a
host had turned the option on; no release of either coding host did. Nothing reads
such a file any more. The web host still removes it when its Work is deleted.

**For hosts: breaking.** `AgentDefinition.recall` is a boolean again. `recall:
{ project: false }` becomes `recall: true`. `recall: { project: true }` has no
replacement. The `RecallOptions` type is gone from the runtime's root.
