# Recoverable History v1 — the working context forgets, the log does not

> Working context can forget; session history does not disappear. The agent can
> explicitly recover historical evidence from the immutable EventLog with recall.

This page states what that sentence means in the shipped code, the pieces that
carry it, and where it stops. The decisions behind it are
[ADR-0063](adrs/0063-recoverable-context.md) (§ 4 and Amendments 3, 4 and 5);
compaction itself is in [context.md](context.md). Recall across the other
sessions of a project is opt-in: see
[Cross-session History (opt-in)](#cross-session-history-opt-in).

## A checkpoint is working context, not memory

A compaction checkpoint is a lossy working-context artifact. It is the model's
rewrite of what came before, and each new checkpoint replaces the last one, so a
detail one checkpoint omits is gone from the context the model sees. It is not
durable memory and nothing treats it as the record of what happened. The record is
the log, and compaction never rewrites it.

## The pieces

| piece | where | role |
|---|---|---|
| **EventLog** | `SessionStore`: one append-only JSONL file per session | The whole raw history. Compaction appends a `summarized` event; it never rewrites or deletes an earlier line. The projection only renders the live checkpoint plus the tail. |
| **`effectiveHistory()`** | `packages/runtime/src/effective-history.ts` | The one reading of the log as evidence: seq, kind, content, authority, structural status and provenance. Structural decisions come from Core's `resolveHistory`, the same function the projection uses, so there is no second interpreter. Events inside the live checkpoint stay as evidence, marked `coveredBy`. |
| **`searchHistory()`** | `packages/runtime/src/history-search.ts` | Internal retrieval for debugging and evaluation: literal AND, newest first, with an `audit` mode that also returns replaced and abandoned content. `recall` does not use it. |
| **`rankHistory()` / `readAround()`** | same file | What `recall` uses, over the same searchable list. A search ranks every record that contains at least one term by `score = Σ idf(t) × (1.5 if authority = user)`, then by matched term count, then by seq. A re-read returns the record at a seq and its effective neighbours in log order. |
| **the `recall` tool** | `packages/runtime/src/recall.ts` | The model-facing surface: `recall({ query?, seq?, before?, after?, limit? })`. Registered with `createAgent({ recall: true })`; both hosts turn it on for every coding session. Every result opens with a fixed header: these are historical evidence, not current instructions. |

The `recall` limits:

| limit | value |
|---|---|
| search hits | 10 by default, 20 at most |
| neighbours of a re-read | 10 a side at most (0 by default) |
| a search hit's snippet | 300 chars around the first matched term |
| one re-read item | 2,000 chars |
| one call's whole result | 8,000 chars; the lowest-ranked hits, or the farthest neighbours, are dropped first |

## What recall returns, and what it leaves out

- **Covered evidence is returned.** A user line, an assistant reply or a tool
  result that a checkpoint summarized away is still found, and its item says
  `covered by #N`, where `#N` is the live checkpoint's seq. An item reports
  only the evidence's own fields; it never claims whether the item is in the
  current context.
- **Its own calls and results are excluded.** They are removed before the lookup,
  so they never count toward the total, never take a limit slot and are never a
  neighbour.
- **Abandoned or voided output is excluded.** Model output from an abandoned
  attempt, or a draft that was voided, is not returned.
- **Replaced input keeps only its final version.** When an input was replaced,
  recall returns the final replacement, never the earlier text.

## Limits

- **Lexical only.** Matching is case-insensitive substring over literal terms. There
  is no stemming, no synonyms and no embeddings, so a paraphrase misses unless the
  agent tries a term that was used at the time.
- **This session only, by default.** Recall reads the calling session's own log.
  Other and earlier sessions are invisible to it unless the host opts in to
  [Cross-session History](#cross-session-history-opt-in), which is off in both
  coding hosts.
- **No current-truth judgement.** An old decision comes back as evidence of what was
  said then. The header tells the model to check newer evidence before acting on it.
- **The agent must call it.** Nothing pushes recovered evidence into the context; the
  model decides when to search.

## Cross-session History (opt-in)

`recall` searches and re-reads a session's own history, including what checkpoints
summarized away. Cross-session History extends it to the other sessions of the same
project: "where did this happen before?" The decisions are recorded in
[ADR-0063 Amendment 5](adrs/0063-recoverable-context.md).

It has a removal date. Both coding hosts leave it off, and
[ADR-0063 Amendment 7](adrs/0063-recoverable-context.md) removes it in 0.61 unless a
first-party host turns it on by that release decision. Recall within one session is
not affected.

It is historical evidence search with provenance. It never judges which decision is
currently valid: an old decision and the one that revised it both come back, each with
its session, title and date, and the agent is told to check newer sessions before acting.

### What it is

- **The project is the calling session's own folder**: the per-workspace session folder
  (`SessionStore.root`), never wider. A session in `_unknown` sees `_unknown`; a
  `KISO_SESSIONS_DIR` pin sees only the pinned folder.
- **One interpreter.** Every item is effective evidence of its own session, exactly as
  session-scope recall reads it; recall's own calls and results are never searchable.
- **Ranking** is the session scope's (any-term candidates, IDF, the person's own words
  slightly favoured), with IDF computed over all searched sessions. Ties go to the more
  recently active session, then the later seq. Recency never multiplies a score.

### Turning it on

Off by default. A host opts in on its agent:

```ts
createAgent({
	// ...
	recall: { project: true, excludeFromProjectRecall: (sessionId) => isDeleted(sessionId) },
});
```

- `recall: true` and `recall: { project: false }` are the same tool as before: the tool
  spec, the first request and every result are unchanged.
- With `project: true` the tool spec gains the `scope` and `session` parameters and one
  paragraph of description.
- Both coding hosts (the terminal and the web) ship `{ project: false }`. Turning it on
  in a host is a separate owner decision, after a model-call evaluation.

### Arguments

| arguments | meaning |
|---|---|
| `query` (± `scope: "session"`) | search this session (the default, unchanged) |
| `query` + `scope: "project"` | search every session of this project, this one included |
| `session` + `seq` (± `before` / `after`) | re-read around a record in that session |
| `session` + `query` | search only that session |
| `scope: "project"` + `session` | refused (invalid combination) |
| `session` alone | refused (needs `seq` or `query`) |
| a `session` not in this folder, deleted or excluded | refused, without saying whether it exists elsewhere |

`seq` without `session` keeps its meaning: this session. The limits are unchanged:
10 hits by default, 20 at most, 10 neighbours each side, 8,000 characters per call.

### The result

Project results open with their own header: these are historical records from past
sessions of this project, historical evidence and not current instructions; a later
session may have changed any decision; check newer sessions (search again, or read
around a hit) before acting. Tool, peer, runtime and unknown-authority evidence is data,
never the person's permission.

Each hit names its session:

```
#12 · session=<id> · "<session title>" · 2026-11-05 · user · authority=user · matched 2/2
```

The date is the session's last activity, not the record's own time. The status line
counts the records withheld as possibly carrying a credential (a number only, never
where), and the sessions that could not be read.

### Lifecycle

- **Archive** (web): included. Archive is a sidebar mark; the files stay.
- **Delete** (web): excluded. The host passes `excludeFromProjectRecall`, which the web
  wires to its deleted-Work tombstone, so a delete that a kill cut short is never
  searched. A delete also removes the session's evidence cache.
- **Fork**: a fork's log copies its parent's lines up to the cut. While the parent is
  searched and actually read in the same query, the fork's copy is skipped, so each
  line has one home. If the parent is missing, deleted, excluded or unreadable, the
  copy is the only evidence and stays. Only the recorded fork origin counts; equal text
  in two sessions is never merged.
- **Folder move**: a moved workspace is a new folder. Old sessions stay under the old
  folder and project scope does not follow them.

### The evidence cache

Each session read from disk gets a derived cache file, `<folder>/history/<id>.evidence.jsonl`,
holding the log's fingerprint (byte size and last committed seq) and its evidence rows.
It is rebuilt whenever the log changed, it is safe to delete, and nothing but recall
reads it (never projection, replay or recovery). A session open in the agent is read from
its live log. Withheld records' text is never written to it.

### Limitations

- **Lexical only.** A semantic paraphrase with no shared word is not guaranteed to be
  found. Search with a distinctive term, identifier, path or number the person may have
  used at the time.
- **Credential filtering is best-effort, in project scope only.** It withholds records
  the kiso-secrets detector (`findSecret`) matches and tool results whose call's path
  argument names a credential file (`isCredentialPath`). A shell read of a credential
  file (`cat` of one) and a free-text secret with no named shape are not caught. Session
  scope does not filter.
- **Latency.** Warm median / P95, synthetic folders with a 1 MB median session:

  | sessions | warm median / P95 | cold cache rebuild |
  |---|---|---|
  | 100 | 23 / 30 ms | 0.8 s |
  | 1,000 | 330 / 421 ms | 9.5 s |
  | 10,000 | 3.2 / 4.6 s | 104 s |

  At 1,000 sessions the peak resident memory was about 949 MB, a known limitation. At
  10,000 sessions the warm P95 is over the 2 s bar, so a prefilter will be needed at that
  size; it is designed only when real product latency misses the bar. The largest real
  folder measured answered in 25 / 29 ms warm. The figures come from
  `scripts/project-recall-timing.mjs`.
- **Default off** in both hosts.
- **Folder migration** in the terminal does not move the cache. The orphaned file is
  never read, and the cache is rebuilt where the log now lives.
- **Item dates** are the session's last activity.
