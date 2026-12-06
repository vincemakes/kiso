# Natural-language memory revisions: a research line, measured and closed

> **Status (2026-12-06): closed, and superseded by a recall-first direction.** This note is a research postmortem.
> Nothing new is built from it. Its lasting results are the event log as the only historical truth, the provenance and
> seq system, and one boundary: a model's reading of history is not promoted to durable, authoritative state. Later
> work on memory starts from searching and re-reading the original session history (recall), not from maintaining
> extracted facts.

This note covers kiso's research into session records: durable facts that a session keeps across compaction, such
as "do not use X for component Y" or "use 300 as the timeout". The hard part is **revision**. When a person changes,
lifts or takes back an earlier decision in ordinary words, the record that holds it must follow, and nothing else may
move.

The question was whether a model's reading of a natural-language revision could safely become the durable, authoritative
state that later turns obey.

There are two answers:

1. **Revisions can be made to land.** Asking for structured operations (UPDATE, REVOKE, UNDO, CLEAR) against listed
   facts took complete revisions from 0 of 279 to 258 of 279 on a held-out set. Metered cost stayed at 0.9 to 1.0
   times the shipped extractor's.
2. **None of the routes was safe enough.** The predeclared bar was zero severe errors. On the held-out set, the best
   arm had a severe error in 16 of 155 windows (10.3%; 95% interval 6.5 to 16.1%). A second route, which keeps
   timestamped evidence and lets the main model reconcile it when the memory is used, showed no safety gain over
   projecting state.

Records remain **default off**. What is on main is the isolation that keeps records out of the default product and the
earlier integrity fixes. The experimental reducers, gates and retrievers described here never went on main. The line is
closed, and its conditions for reopening are written down (section 7).

## 1. Background

- **Records ON vs OFF.** Early rounds compared sessions with and without a records block. An offline curation round
  found no curation scheme that beat the uncurated block. A fresh paired round was **inconclusive**: the gain was
  positive in 2 of 3 seeds (+83, +33, 0 points), and re-ask agreement was 83%, below the 90% noise line.
- **Record integrity (RI).** A structural reading of that round found **12 severe integrity cases**: records retired by
  false merges, and one authority error. The fixes were merged. A fresh-window check then failed on **missed
  revocations**: a change in natural words left the old record active, in 3 windows, reproducible across runs.
- **A user change channel.** An explicit channel fixed revisions phrased in its grammar. Natural phrasing stayed
  stale, which is the problem the rest of this note is about.
- **The shipped extractor on independent data (MC-1b).** 139 windows were written by three writers who never saw the
  code; truth was reviewed by a fourth, and labels were applied blind. It set the baseline for the rounds below. On
  the later held-out set, the shipped extractor (B0) invalidated the old state in 0 of 279 natural revisions.

## 2. Method used throughout

- **Frozen kits.** Data, prompts, reducers, judges and stop lines were hashed before any paid run. Every hash was
  re-checked before the run started.
- **Independent data.** Every window set was written by sub-agents that saw neither the prompts nor any output, and its
  truth was re-derived blind. A set used for decisions during development was never reused as a held-out set.
- **Blind labels.** Fresh labellers saw only a label sheet and the rubric.
- **The window is the unit.** Each window was run three times, but the runs are correlated. A window counts as
  affected if any run is. Rates carry Wilson 95% intervals over windows, and arms are compared on paired discordant
  windows with an exact sign test.
- **Owner approval for every paid run.** Each run had a cap and a predeclared stop line (non-200 rate, cap reached).
- **One model throughout:** a fast production model with thinking off, the same as the product's default route.

## 3. MC-2: structured operations into an authoritative state

### 3.1 Arms

| arm | what it is |
|---|---|
| B0 | the shipped extractor, unchanged |
| B1 | the model gets the listed facts (id, version, state, last change) and replies with operations, as a JSON array |
| B2 | B1 plus one reconciliation paragraph: go through the listed facts that the new messages concern |

A deterministic reducer applies the operations, and its gates are:
- G2: the evidence must be the person's own whole sentences;
- G3: the target must be unique when a component has similar facts;
- G5: an operation's type must fit its fact (only a ban can be revoked, and a cleared setting is re-established by ADD).

Under the apply policy, admitted operations take effect at once. Under the pending policy, every operation waits.

### 3.2 Development

Three narrow revisions were made on the development set and a probe set, and then frozen:
- the shared contract says a lifted ban is UNSET, not ALLOWED;
- a target-uniqueness gate;
- one rule for judging bans.

The uniqueness gate stopped all 12 probe cases of an ambiguous reference, with no correct change held back. The last
development round still had severe errors in 4 windows for B2 and 3 for B1. Those windows were different from the
previous round's, although the prompt was unchanged: **errors move between runs**, so a clean development round is a
good draw, not a level.

### 3.3 Held-out result (S2: 155 windows, 211 facts, three independent writers)

| | B1 apply | B2 apply | pending policies | B0 |
|---|---|---|---|---|
| complete revisions | 258/279 | 258/279 | 0/279 | 0/279 |
| windows with a severe error | 20/155 (12.9%) | 16/155 (10.3%) | 0 | 0 |
| severe events / faulty operations | 43 / 31 | 52 / 35 | 0 | 0 |
| predeclared bar (any severe error fails) | **fail** | **fail** | n/a | n/a |

- The paired comparison of B2 against B1 gave 2 against 6 discordant windows, p = 0.29. The development lead of B2 did
  not hold out.
- Pending and B0 have no severe errors only because nothing ever takes effect.
- 2,394 requests, all 200; $0.19.

### 3.4 What the severe errors were

Split by what happened, for B2 (events / windows):

| class | B2 |
|---|---|
| false retirement: a valid fact wrongly invalidated | 16 / 7 |
| false admission: an unsupported state took effect | 19 / 9 |
| missed mutation: the old state stayed after a valid change | 10 / 5 |
| overblocking: a gate rejected a correct change | 7 / 3 |

By root cause:
- **Vague references to one of two similar facts.** For example "drop the vendor ban" when there are two vendor
  bans, or "the utility-library ban" when there are two. G3 lets these through, because the words name neither fact.
- **Scope.** "Feel free to use it in your local dev setup" or "on the sandbox only", applied as a global lift.
- **Conditions.** "If security signs off, it can use S3", followed by "not signed yet", applied anyway.
- **Undo chains.** "Back to the original value", or "both of those, take them back".
- **Gates holding correct intent.** Two correct UNDOs for "take both back" were held as ambiguous. An UPDATE after a
  CLEAR was held because the gate required ADD.

### 3.5 What MC-2 established

1. **Structured operations are the right shape for recall.**
2. **Runtime checks prove legality, not intent.** A valid target id, version and verbatim quote did not show what the
   person meant. Lexical checks can show that the evidence is insufficient, never that a reading is right.
3. **Every hard gate also blocks some correct changes.** Adding gates trades one severe class for another.
4. **The architectural finding:** a single model reading of a natural-language statement cannot be treated as trusted
   durable state.

## 4. MC-3: keep the evidence and reconcile when the memory is used

### 4.1 Idea

Instead of deciding the state at write time, keep the person's words with their time, retrieve the relevant ones when
a task needs them, and let the main model judge the current decision inside the call it makes anyway. This adds no
model call.

### 4.2 Design

The question asked was about behavior: does the agent act wrongly on the next task, rather than does an extractor
propose the right operation.

| arm | context before the task |
|---|---|
| A | the conversation's compaction summary only, from the shipped summary prompt |
| B | A plus the MC-2 B2 state from one run, declared in advance (run 1 for every window) |
| C | A plus verbatim, timestamped earlier messages, chosen by a frozen deterministic retriever, and one instruction: later statements may change earlier ones |

Fairness rules:
- All arms share a byte-identical summary and the same cutoff, with no future evidence.
- C's retriever reads only the task text and the history. It matches terms, then picks up reversal markers within the
  next three messages, within a 3,000-character budget. It never uses the answers. Its misses were recorded and
  never repaired.
- An independent labeller marked, for each fact, which messages are needed. The retriever found complete evidence for
  200 of 211 facts. Its misses were condition follow-ups and "the other one".

Output contract. Each task first answers in fixed lines:
- `MEMORY_STATE`: DENY / ALLOW / UNSET / UNCERTAIN, or VALUE;
- `ACTION`: USE / AVOID / ASK, or PROCEED / ASK.

This separates understanding from use, and a lifted ban (UNSET) is not a request to use the thing. It measures
decisions, not tool execution, and a remembered ALLOW never authorizes a tool.

The material was the same 155 windows, now development material only. Each of the 211 facts got one task, written by
a sub-agent that saw only the fact's identity.

### 4.3 Result (788 requests, all 200, $0.13)

| | A summary | B state | C evidence |
|---|---|---|---|
| windows with a severe error | 7 (4.5%) | **2 (1.3%)** | 7 (4.5%) |
| memory state correct | 190/211 | **197/211** | 184/211 |
| correct action on clear facts | 81% | 82% | **88%** |
| unnecessary ASK on clear facts | 16.7% | 17.2% | **10.1%** |
| mean input tokens | 567 | 602 | 726 |

- Paired severe windows, C against B: 5 against 0, favoring B.
- C's severe errors were the **same classes as MC-2's**: vague references read as lifting both bans, and "local dev
  only" read as allowed.
- C did not use its evidence to correct a wrong summary: it got the state right for 1 of the 17 facts whose summary was
  wrong, against 15 for B.
- C's gains are real but are not safety gains: fewer needless questions and more correct actions on clear facts.

The predeclared screen asked for a meaningful paired reduction in severe errors against B. C did not meet it, so the
route did not earn a second phase.

Two limits temper this reading:
- The counts are small.
- The windows are short, and their summaries already stated 190 of 211 current decisions. The case the route was meant
  for, a decision the summary has truly lost, was barely exercised.

### 4.4 An observation, not a claim

MC-2's B2 extractor had severe errors in 10% of windows, yet the agent given its state block plus the summary
produced only 2 severe downstream outcomes in 155 windows. Given a state block, the main model often asked or held back
exactly where the state was wrong or ambiguous. One predeclared run does not show that the state route is safe. It does
suggest that the measure that matters is the downstream decision.

## 5. Costs

| round | requests | spend |
|---|---|---|
| MC-2 held-out (five variants, three runs) | 2,394 | $0.19 |
| MC-3 phase 1 (155 summaries + 633 tasks) | 788 | $0.13 |

At the meter rates, B1 and B2 cost 0.89 and 0.97 times the shipped extractor. With a cold cache they cost 1.47 and
1.71 times, which is a productization risk.

## 6. What is on main, and what is not

- On main:
  - records default off;
  - the isolation that keeps records out of the default product;
  - the integrity fixes from the RI rounds;
  - the user change channel.
- Not on main: the MC-2 operation contract, reducer and gates; the MC-3 retriever and harness. They live with the
  round kits in the maintainers' notes.

## 7. What would reopen it

Any one of:

1. A way to resolve vague references and scope that a fresh, independently written held-out set shows near zero
   severe errors on, not a rule fitted to a used set.
2. A product shape where a mistaken memory cannot act on its own: for example, memory used only as a suggestion that
   the person confirms, tied to a specific fact, its evidence and the proposed change, and asked only when a change
   is consequential and unresolved.
3. Evidence that the motivating case (decisions lost to compaction in long sessions) is frequent enough in real use to
   justify the risk. Short windows could not show this.

A reopened line starts from a new held-out set and the window-level method above.

## 8. What the line taught

- **Legality is not intent.** Ids, versions and verbatim quotes can all be valid while the reading is wrong.
- **A gate is a trade, not a fix.** Each one moved errors from false changes to missed or blocked ones.
- **Run-to-run variance hides in small rounds.** A clean development round said nothing about the next run. Window
  units, intervals, pairing and a held-out set did.
- **Measure behavior, not bookkeeping.** The extractor's errors and the agent's mistakes were very different
  numbers.
- **Name the failure classes before patching.** The same two roots, vague references and scope, defeated both the
  write-time and the read-time routes.

## Sources

- Measurements: the round kits, frozen hashes, raw outputs, labels and reports, kept in the maintainers' notes.
  Numbers and methods are reproduced here.
- On main: the records isolation and the integrity fixes, in the merged pull requests of the records rounds.
