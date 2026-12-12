# Recoverable History v1 — the working context forgets, the log does not

> Working context can forget; session history does not disappear. The agent can
> explicitly recover historical evidence from the immutable EventLog with recall.

This page states what that sentence means in the shipped code, the pieces that
carry it, and where it stops. The decisions behind it are
[ADR-0063](adrs/0063-recoverable-context.md) (§ 4 and Amendments 3, 4 and 5);
compaction itself is in [context.md](context.md).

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
- **This session only.** Recall reads the calling session's own log. Other and
  earlier sessions are invisible to it. A project-wide scope existed behind a host
  option until 0.60 and was removed
  ([ADR-0063 Amendment 8](adrs/0063-recoverable-context.md)).
- **No current-truth judgement.** An old decision comes back as evidence of what was
  said then. The header tells the model to check newer evidence before acting on it.
- **The agent must call it.** Nothing pushes recovered evidence into the context; the
  model decides when to search.
