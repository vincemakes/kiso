# ADR-0064: kiso-actor — durable work over disposable sessions

> Work is not Session. Work is not Memory. Work survives sessions. A session is
> execution context for a work. The work log is authoritative for work.

- **Status:** Accepted (the owner, 2026-11-27). Drafted 2026-11-27 and merged as
  Proposed by #540; stage A1 built it in #542 (`packages/actor`, private until C0,
  and the runtime's `./evidence` subpath), shipped on main after 0.56.2. No core
  change. Later stages (A2 onward) are recorded as amendments or in their own
  records. Amendment 1 (A2, 2026-11-27): session leases and the bootstrap, with
  the one core event the owner approved as measured (+11 lines). Amendment 2
  (A3a, 2026-12-02): reasoned wake, with one more core line pair the owner
  approved as measured (+2 lines), and a precondition on wake consumers.
  **Amendment 3 (2026-12-11) retires kiso-actor:** the package and the
  runtime doors that existed only for it are removed from main; this record is
  history, not a route.
  **Amendment 4 (2026-12-11) completes the retirement:** the two protocol
  shapes Amendments 1 and 2 added to core are removed.
- **Baseline:** `origin/main` ce844ad3 (0.56.1).
- **Lineage:** kiso-doc `rfc-kiso-actor-runtime-2026-11-23.md` (rev 5, sealed by the
  owner 2026-11-23) and the A1 stage spec `spec-actor-a1-2026-11-27.md` (rev 1.2).
  This ADR records the decisions; it does not restate the RFC's argument.
- **Layer:** a new package `@vincemakes/kiso-actor` (`packages/actor`), and one
  neutral provenance module in the runtime (§ 6). **No core change** in A1;
  Amendment 1 (A2) adds one core event, and Amendment 2 (A3a) one input marker,
  each as measured and approved.
- **Companions:** ADR-0002 (the event log is the single truth), ADR-0038
  (uncertainty belongs to the crash window), ADR-0050 (the identity-confirmed
  lock), ADR-0058 § 6 (durable before the effect), ADR-0062 (sessions), ADR-0063
  (Recoverable Context: the record envelope and the provenance check).

## 1. Context

kiso runs long sessions and recovers them. A persistent agent needs more: a
commitment that outlives any one session, waits on the world, resumes in a new
session and finishes only with evidence. Folding that into the session log would
make a session the unit of work; folding it into memory would make commitments
something a model can rewrite. Neither is acceptable. The RFC puts work above
sessions in a library of its own; the first consumer is the personal-agent
consumer, a separate product.

## 2. Decision

1. **A new package, `@vincemakes/kiso-actor`.** It depends on the runtime; nothing
   in kiso depends on it. It stays `"private": true` (not published) until the C0
   consumer smoke integration needs it from outside. Private is not sloppy: it is
   imported only through its public index (§ 7).
2. **Work state is a reducer over an append-only work log**, never a stored blob.
3. **Storage is a contract**: an append-only log, single writer, sequence CAS,
   strict load. kiso ships a file backend with the session store's discipline and
   a conformance suite that any other backend must pass. The host chooses the root;
   tenancy belongs to the host.
4. **Acceptance carries authority** (`user | system | agent`); a `user` criterion
   needs a quote that passes the ADR-0063 provenance check.
5. **Completion is bound to evidence**: every required criterion evidenced, no
   effect open or uncertain.
6. **Effects are owned by a work** and share the runtime's execution identity.

## 3. Frozen contracts

```ts
type EvidenceOwner = `session/${string}` | `work/${string}`;
type EvidenceRef   = { owner: EvidenceOwner; seq: number };
```

- **EvidenceOwner / EvidenceRef** is the serialization contract for "this event in
  that log". It is the foreign key that quotes, memory records (ADR-0063 § 5's
  `evidence`), recall and the context compiler will use. It is not a core type.
  New owners (`project/…`, `actor/…`) extend the union by amendment to this ADR.
- **WorkRevision** := the authoritative work log's last committed seq. Nothing
  else is a work revision.
- **Effect identity is bound at `effect_prepared`** to `{ effectId, workId,
  workRevision (observed), actionDigest, approvalId? }`, so an effect can always
  prove what it was decided on. States: `prepared → dispatching → succeeded |
  failed`; a dispatch with no outcome reads `uncertain` (ADR-0038); `uncertain` is
  resolved only by a human (`rerun` | `abandoned`) or a receipt; never retried
  silently. An effect run inside a tool call records the call's `{ sessionId,
  executionId }` and is reconciled from the runtime's execution ledger.
- **The work log format is strict and versioned.** An unknown event, a missing field
  or an unknown `format` is corruption, not something to skip. Later stages add
  events and fields by bumping `format`, each named in its stage spec. No open
  maps "for later".

## 4. Authority of acceptance

| source \ target | user | system | agent |
|---|---|---|---|
| user | yes | yes | yes |
| system | no | yes | yes |
| agent | no | no | yes |

An invalid supersession is ignored and reported; the source criterion still
commits at its own authority. A `user` criterion whose quote fails the check is
refused, never downgraded silently; the caller may add it as `agent` explicitly.
Completion is reported per authority.

## 5. What A1 does not decide

- **Stale-basis dispatch.** A1 records the revision an effect was prepared at.
  Refusing a dispatch whose basis went stale since then (prepared at revision 17 to
  "send", cancelled at 18) is the effect gateway's (stage A4).
- Session leases, the bootstrap snapshot and the context compiler (A2); wake
  subscriptions and dependencies (A3a); work-owned memory records (after ADR-0063
  M2); actor identity, policy and grants; capability broker and sandbox (S1).

## 6. The provenance module

`packages/runtime/src/provenance.ts`, reached through the runtime subpath
`@vincemakes/kiso-runtime/evidence` (one export, its own surface snapshot, documented
as "for kiso-actor; not stable"). `locateQuote(events, { owner, seq, span })` is a
pure validator: ADR-0063 § 5.2 steps 2–4, returning the exact located source bytes
or nothing. It is neutral: neither memory nor work owns it, and both import it.

## 7. Gates

- No request, tool-table, prompt or log byte changes: kiso-actor is unreachable
  from any run (a reach gate), and the wire fixture and rent ratchet are unchanged.
- No deep imports: nothing imports `@vincemakes/kiso-actor/…` or reaches into
  `packages/actor/src` from outside; the package exports `"."` only.
- Core stays at its size; any later core line needs the owner's decision on the
  exact diff.

## 8. Prior rulings this touches

| Ruling | Relation |
|---|---|
| Actor RFC rev 5 § 15: A1 depends on "record envelope / ownership stable" | **changed by the owner (2026-11-27)**: A1 depends on R0 only; work-owned records come after ADR-0063 M2 |
| ADR-0063 § 7: a commitment is not a memory kind | kept: work state has its own events |
| ADR-0063 § 5 `evidence: Array<{ owner: string; seq }>` | narrowed: `owner` is an `EvidenceOwner` (§ 3) |
| ADR-0038 | kept for effects |
| ADR-0002 | the work log is the single truth for work |

## 9. When to overturn it

If a second backend cannot meet the contract in § 2.3 without changing the reducer,
or if the C0 consumer needs to reach past the public index, the contract is wrong
and this record is reopened.

## Amendment 1 (2026-11-27): A2, session leases and the bootstrap

Lineage: kiso-doc `spec-actor-a2-2026-11-27.md` (rev 2.1, measured on a local
spike). The owner and the reviewer approved the core diff as measured (+11
lines; core 2138 to 2149 on main fb8ebf78, beside M2's `context_records`) and
the choice of a dedicated event type. § 7's last gate is met for A2: this is the exact diff the owner decided.

### A1. The lease protocol in the work log

Three new work events, no `format` bump (an A1-era strict reader refuses them
rather than misreading them):

- `session_lease_opened { leaseId, sessionId, sourceWorkRevision }`
- `session_lease_attached { leaseId, bootstrapSeq: 0, bootstrapDigest }`
- `session_lease_released { leaseId, sessionId, result, finalSessionSeq, handoff? }`,
  with `handoff` bounded at 4 KiB and taken from the session's last committed
  text, never from an extra model call.

One lease is open or attached at a time; `attached` and `released` name it;
`sourceWorkRevision` is an observed revision. A lease open when the work reaches
a terminal event may still be released, and nothing else may follow the
terminal event. `reconcileLease` reads every durable state a crash can leave
(`no-lease`, `none`, `retry-bootstrap`, `attach`, `resume-session`,
`release-stale`, `corrupt`); the bootstrap is found by `meta.leaseId`, never by
position, and a digest mismatch is corruption, reported and not repaired.

### A2. The bootstrap: one core event

`context_bootstrap { seq, meta, projection }`: the compiled starting state of a
lease session, rendered at the head of the projection as a program-written user
message (`source: "system"`), and never covered by a checkpoint. `meta` is
opaque to core. Two zero-core paths were rejected: as a `user_input` it is
summarised away; in the system prompt it is not in the log. It is a separate
type from the memory stream's `context_records` (ADR-0063 M2) because the two
have different lifecycles: one is written once and never covered, the other is
re-derived at each checkpoint.

### A3. The three invariants, by layer

1. **Exactly one per lease session, immutable.** Split by layer:
   - **core** guarantees *at most one, and if present the first event*: its
     validator accepts the event only at `seq === 0`. Core does not know which
     sessions are lease sessions, so it does not, and cannot, guarantee
     "exactly one";
   - **kiso-actor's contract** (A2): every session a lease creates holds exactly
     one `context_bootstrap`, written before anything else. `openLease` creates
     the session through the runtime door (`@vincemakes/kiso-runtime/lease`,
     not stable), which writes only into an empty log; a test pins it.
   A new lease is a new session with a new bootstrap; a lease session cannot be
   forked (`ForkRefusedError` names the way: open a new lease).
2. **Never summary or extractor material.** No checkpoint, in-band or
   serialised, takes the bootstrap as input, and neither does the memory
   stream's extractor.
3. **It names its revision and never claims to be current.** The rendering opens
   with a fixed line naming the WorkRevision it snapshots. Priority: fresh
   in-session evidence > newer work events and records > the bootstrap.

### A4. Invariant 2's implementation is debt, not the invariant

A2 keeps invariant 2 by sending a lease session's checkpoint straight to the
serialised form, which never carries the bootstrap. That gives up the in-band
call's cache reuse. **Settle before C0:** a request projection (bootstrap +
checkpoint + records + tail) and a separate summary-material projection
(without the bootstrap and record projections) would keep the invariant and
bring the in-band savings back. The reviewer confirmed no provider concern with
a system-source user message followed by the person's message; an existing
regression test covers that shape.

### A5. Context order (provisional, frozen jointly with ADR-0063)

```text
system prompt · project instructions · actor bootstrap · working checkpoint
  · session-record projection (M3) · recent raw tail · current input
```

### A6. What does not move

kiso web never sees the bootstrap (the wire map has no entry for it; a test pins
it). The wire fixture and the rent ratchet are unchanged; kiso-actor stays
unreachable from any run. The context compiler (`compileContext`, built-in
`work-state`, `handoff` and `recent-evidence` sources, per-source byte budgets)
lives in kiso-actor and changes no request byte until a host opens a lease.

## Amendment 2 (2026-12-02): A3a, reasoned wake

Lineage: kiso-doc `spec-actor-a3a-2026-11-27.md` (rev 1.4, measured on a local
spike). The owner approved the core diff as measured (+2 lines; core 2151 to 2153),
and the reviewer approved the marker, the budget of 20 wakes per work per 24 h, the
60 s floor on a schedule or probe period, and the collapse of missed schedule slots.
§ 7's last gate is met for A3a: this is the exact diff the owner decided.

### B1. A wake run's input is the runtime's: one core marker

A wake run starts with an input that is neither the person's nor another session's.
Core recognised runtime input only by `via.kind` `tasks` or `peer`, so a wake input
would have read as the person's line in three readers that matter: the user hook
(ADR-0057 § 4 says a runtime input never passes it), the run's starter
(`start_session` keeps `asked` and `named` only on the person's own line, owner
2026-11-16) and the task wake budget (ADR-0058 Amendment 9: a person's line resets
it, so wakes could chain without bound). `source: "system"` does not help, since
`isRuntimeInput` ignores `source`.

The fix is one predicate: a third `UserInputVia` kind, `{ kind: "wake", wakeId,
workId, cause }`, its validator line, and `isRuntimeInput` accepting it. `cause` is
a plain string in core; the vocabulary of causes is the actor's. The runtime's
`humanAuthority` maps it to `runtime`, so no quote can come from it. Two rejected
ways: reusing `tasks` with a synthetic item (a wake is not a task transition, and the
task receipts read `via.items`) and teaching seven readers to also check `source`
(one of them is in core anyway).

### B2. Wake events in the work log

`wake_subscribed`, `wake_unsubscribed`, `wake_fired`, `wake_consumed` and
`wake_suppressed`: new types, no `format` bump (Amendment 1 § A1). Each cause has a
strict match shape, data and never code. A `dedupeKey` fires at most once per work.
A terminal work event ends every subscription. The commitment gains
`wakeSubscriptions` and `pendingWakes`.

### B3. The router, and what it reads from the log

`WakeRouter` holds no decision state: the host says which works are open, reports
`signal`s and calls `tick`, and the router appends through each work's own ledger.
The dedupe keys, the budget window and the backoff are all read from the work log,
so a restart decides the same way and two routers on one work are serialised by the
log's sequence check. Dedupe keys are derived from the fact, never chosen by a
caller. The budget is 20 `wake_fired` per work in a rolling 24 h. A suppression is
an event (`wake_suppressed`) for audit, coalesced to one per subscription and reason
per window with a count.

**Backoff** after a fire is `min(base × 2^(n-1), cap)` (1 min, 1 h), with n the
subscription's consecutive fires without progress, and no wait at n = 0. **Progress
is mechanical**: a pure `isProgressEvent`, exhaustive over the vocabulary, so a new
event type does not compile until it is classified. It counts new acceptance, new
evidence, an effect's resolution, an explicit state change and a terminal event. It
never counts lease events, wake bookkeeping, handoff text or model text; an external
fact counts when it is recorded as evidence, not because it woke the work. A loop of
wake, lease, release without progress therefore keeps backing off, whatever the
release result.

### B4. Schedules and probes

A schedule is an instant (`at`) or a fixed period from an anchor (`everyMs`), at
least 60 s. Slots missed while the host was down collapse into one fire, the latest;
an `at` ends once it has fired. A probe is a deterministic, cheap, host-registered
read by name; unchanged writes nothing, changed is a wake, a throwing probe is no
event. The router owns no timer: the host calls `tick`, and `nextDue` says how long
it may sleep. What a consumer schedules, and how it computes the instant, is the
consumer's.

### B5. A wake opens a lease

`wake_fired` in the work log, then `openLease` (Amendment 1) with the wake: the
lease consumes every pending wake (`wake_consumed` follows `attached`, so the lease
reconciliation table is unchanged) and returns the first run's input. A wake that
fires while a lease is attached stays pending for the next lease; there is one lease
per work at a time and a wake never opens a second session. A crash at any durable
step loses no wake and runs none twice (kill -9 at each step is tested).

### B6. The autonomy gate

**Until A4, a wake lease may prepare but may not dispatch a work-owned Actor
effect.** A reducer rule refuses `effect_dispatching` inside a lease that consumed a
wake; `prepareEffect` stays allowed, so a wake run may prepare what it would do and
the effect waits, `prepared`, for a lease a person opens. "Dispatch" means exactly a
work-owned Actor effect. Session tools still obey ordinary kiso permission policy,
never wider than default; the host declares the session's permission mode and it is
recorded on `wake_consumed`. Enforcing a mode inside kiso-actor would need the
capability broker (S1). A3b lifts the rule, after S1 and A4.

### B7. A precondition on wake consumers

**No autonomous wake consumer ships until the thrown `context_overflow` residual is
closed.** A crash that repeats can repeatedly regain a paid retry, and an unattended
wake is the caller that would hit it again and again with no person to notice the
cost. The residual is a separate finding, owned by the runtime's overflow handling;
the wake budget and backoff bound how often a wake fires, not the retries inside one
wake run, so they are no substitute. The precondition is on the **consumers** (a host
that opens wake leases and starts wake runs: C0's consumer, A3b), **not** on the
marker or on kiso-actor's wake machinery, which run no model and may land first.

### B8. For hosts

No shipped app creates a wake input, so none renders one. The CLI and kiso web
render `tasks` and `peer` inputs specially; a session holding a `wake` input would
show it as a plain user line. The host that starts wake runs adds its own
rendering. The host also supplies the open works, the signals and the `tick` calls;
kiso-actor imports no source of them.

### B9. What does not move

The wire fixture, the rent ratchet and every request that is not a wake run's are
unchanged; kiso-actor stays unreachable from any run. Session-level wakes (task
delivery, peer delivery) behave byte for byte as before: the ADR-0062 regression set
(94 tests) and the task-delivery tests pass with no existing test changed.

## Amendment 3 (2026-12-11, Accepted by the owner 2026-12-11): kiso-actor is retired

### C1. The verdict

Stage C0 asked one product question: does a person returning to multi-day work
prefer a durable work over resuming a session? The C0 trial (2026-12-10) found
work and resume equal on outcome and on cost. The owner's own dogfood on real
multi-day tasks was the last test, and on 2026-12-11 the owner ruled it FAIL.
No package or app on main ever imported `packages/actor`.

### C2. What is removed

- `packages/actor`: the work log, the reducer, the storage contract and its
  file backend, acceptance, leases, the context compiler and the wake router,
  with their tests.
- The runtime's `./lease` and `./evidence` subpath exports, `lease.ts`,
  `evidence.ts` and the provenance module of § 6, with their surface
  snapshots. Their only importer was `packages/actor`.
- The package's entries in the root build, typecheck, check and PTY lists.

`EvidenceOwner` and `EvidenceRef` (§ 3) are no longer frozen contracts: nothing
exports them.

### C3. What this amendment does not remove

Amendments 1 and 2 added one core event (`context_bootstrap`) and one input
marker (`via.kind: "wake"`), and the runtime reads both (the checkpoint guard,
the fork refusal, recovery, effective history). After this amendment nothing
on main writes either. They stay until a read-only audit lists every line and
the owner rules on the kernel change separately. No released product ever
wrote a `context_bootstrap`, so no shipped log depends on it.

Session-level wakes (task delivery, peer delivery; ADR-0058, ADR-0062) are a
different mechanism and are untouched.

### C4. The ruling this overturns

The 2026-12-10 stop line said that on a failed dogfood the package stays in
place, private and frozen. This amendment replaces "frozen in place" with
"removed from main": a package with no consumer was still built and
typechecked on every run, and held two runtime doors open. The git history
through #542, #553 and #562 is the archive.

### C5. For hosts

Breaking, for anyone who imported the unstable subpaths:
`@vincemakes/kiso-runtime/lease` and `@vincemakes/kiso-runtime/evidence` no
longer exist. Both were documented as not stable. `@vincemakes/kiso-actor` was
never published.

## Amendment 4 (2026-12-11, Accepted by the owner 2026-12-11): the actor's protocol shapes leave core

### D1. The decision

Actor retirement is complete. Amendment 3 removed the actor package and its
private runtime doors. This amendment removes the two protocol shapes whose only
producer was that retired subsystem: the `context_bootstrap` event and
`UserInputVia.kind = "wake"`. Neither was ever produced by a released kiso
product. Task delivery and peer delivery are unrelated and unchanged.

### D2. What is removed

- Core: `ContextBootstrapEvent`, its member of the event union and its
  validator; the `wake` variant of `UserInputVia`, its validator and its clause
  in `isRuntimeInput`; the bootstrap's projection branch, its exception in the
  covered/effective status, and its exception in the overflow retry state.
  Core returns the 13 counted lines Amendments 1 and 2 took (2,139 to 2,126).
- Runtime: the checkpoint guard for lease sessions, the fork refusal, the
  recovery skip, the store's known-event entry, and the two effective-history
  clauses.
- The tests that covered only these two shapes.

### D3. No compatibility reader

Session records kept their event types and validators when they were retired
(ADR-0063 Amendment 6), because released versions wrote them into people's
sessions. These shapes get no such reader: no released version wrote them.
`context_bootstrap` logs from unpublished dogfood builds are not a
compatibility target; a log that holds one is refused as holding an unknown
event.

Keeping the types as deprecated shells was considered and rejected. An event
type is protocol vocabulary: while it is in the union, a host may lawfully
write one, and the runtime would no longer honour what it means.

### D4. Gate

No paired bench: the removed protocol shapes have no shipping producer. Eight
current-product scenarios produced 32 byte-identical model requests before and
after the change.

### D5. For hosts

Breaking. `@vincemakes/kiso-core` no longer exports `ContextBootstrapEvent`,
and `UserInputVia` has no `wake` variant.
