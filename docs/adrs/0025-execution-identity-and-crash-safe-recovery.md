# ADR-0025: executionId identity, crash-safe storage, and real cross-process resume

- **Status:** Accepted (supersedes ADR-0024 in part)
- **Date:** 2026-08-03
- **Layer:** L2 Kernel / L3 Tool / runtime / tools / providers

## Context

The Reliable Session Alpha hardening round (Areas 1-6) proved four
assumptions of ADR-0024 wrong under adversarial review:

1. **The (name, input) dedup guard swallowed legitimate repeats.** A user
   intentionally running the same shell command twice — or the model
   re-issuing an identical read after a transient failure — was silently
   replayed or blocked. Exactly-once cannot be keyed on "what the call
   looked like"; it must be keyed on "which execution this is".
2. **`approve()` after a restart only wrote a decision; it did not resume
   anything.** A pause was a durable request without a durable continuation —
   "cross-process resume" was a claim, not a state machine.
3. **Storage trusted the file.** A torn tail glued new JSON onto a fragment;
   mid-file corruption and seq gaps were silently read as prefixes; two
   processes could append to one session; an EventLog could be seeded with
   duplicate seqs masked by array length.
4. **Failures of non-idempotent tools were treated as "no side effect".**
   A throw, timeout, abort, or non-zero exit after a side effect began was
   recorded as a clean failure and freely re-run.

## Decision

1. **`executionId` is the identity of a logical execution** (Area 3): a
   framework-generated id, unique per log (`ex-<seq>`), written on every
   `tool_execution_started` and carried through `succeeded`/`failed`/
   `resolved`. The provider `callId` is correlation only and may repeat.
   The (name, input) guard is REMOVED (ADR-0024 decision #2 superseded): a
   new logical call with identical parameters executes normally. Exactly-once
   is enforced by receipt repair (2) and human decisions on uncertain
   executions (3).

2. **Receipt repair** (Area 2): a `tool_execution_succeeded`/`failed` whose
   `tool_result` never landed is completed FROM THE RECEIPT on the next
   resume/run — the side effect is never re-executed to regenerate a lost
   message.

3. **Failure semantics** (Area 3): a failed execution is `uncertain` unless
   the tool PROVED safe-to-retry (`idempotent: true`, carried as
   `tool_execution_failed.safeToRetry`). Uncertain executions block
   `resume()` (`ResumeBlockedError`) until a human resolves each —
   "rerun" (the side effect may run again) or "abandoned" (a recorded
   denial is filled so the model is never left staring at an unanswered
   call). No automatic re-run of anything that may have had a side effect.

4. **The pause is a durable state machine** (Area 2): `permission_requested`
   carries the full call (callId/name/input). `session.resume()` continues
   the INTERRUPTED run — it adopts the original runId, applies every
   durable decision (executing the persisted call or writing the denial
   result — never re-asking the model, never a second approval), fills
   receipts, and drives the original trajectory to its terminal. A
   decision made while no process ran is applied on resume without
   pausing again. `approve()` resolves into the live run's frame; the
   run's own frame (loop or recovery) writes `permission_decided` — one
   writer per event, no seq duplicates; with no live run it persists
   directly.

5. **Storage is crash-safe** (Area 1): append is write-ahead (fsync before
   publish) under an O_EXCL `<session>.lock` cross-process single-writer
   lock (dead-pid locks are taken over). A torn tail (file not ending in a
   newline) is truncated to the last complete line under the lock before
   the next append. `load` is strict: a partial FINAL line is the only
   tolerated damage; mid-file garbage, valid-JSON-but-not-a-record lines,
   and seq discontinuities throw `StoreCorruptionError`. EventLog seeding
   validates `seq === 0..N`. One `AgentSession` runs at most one active
   run. fds/locks are released by `close()`; directories are fsynced.

6. **Cancellation is one signal everywhere** (Area 4): the retry backoff,
   the approval wait, every pending tool (sibling guard), and the SDK
   calls all observe the same signal; an SDK user-cancel maps to an
   `aborted` terminal, never a generic error. `shell` kills its whole
   process tree on timeout/abort.

7. **Honest terminals** (Area 6): missing stop, duplicate stop, and
   tool_use-without-a-call are structured error terminals; provider stop
   reasons map exhaustively (refusal/pause_turn/content_filter/
   context_window/function_call are never `completed`); usage is
   `known: false` with nulls when the provider reports none.

## Consequences

- The event union grew (`executionId` fields, `safeToRetry`, source/tags on
  message events, new stop reasons) — exhaustive switches find every
  consumer.
- `tools-node` tools are bound to a workspace root with canonical path
  enforcement (Area 5); the CLI's approval prompt never truncates
  security-critical parameters.
- The runtime's `resume()` is the CLI's recovery flow; a new prompt is a
  separate, explicit step.

## Known residuals (adversarial review, 2026-08-03)

- **PID reuse can wedge a session lock**: a crashed writer's `.lock` holds
  a pid the OS later reuses for an unrelated live process → the lock looks
  alive forever. A time-based staleness fallback would break legitimate
  long-lived writers, so this stays; the error message names the pid.
- **Path TOCTOU**: `resolveWithinRoot` canonicalizes, then the filesystem
  is touched separately; a concurrent attacker swapping a verified
  directory for a symlink in the window can land a write outside the
  workspace. Post-write re-checks report the escape (the write itself
  cannot be undone). All non-concurrent escape scenarios are refused.
- The stale-lock takeover race (two processes recovering one crash) is
  tolerated: the loser retries instead of dying.

## When to revisit

- The `ex-<seq>` executionId scheme: if trajectories from multiple sessions
  ever merge into one log, ids need a session component.
- Receipt repair's O(n) scan per resume: revisit when session logs grow
  large enough to matter.
- Parallel tool execution: sequential by design (ADR-0024); restore
  windowed batching only with per-call ledger ordering preserved.

## Supersession note (2026-08-18, the SC-1 semantic contract audit)

Appended, never an edit — the body above stands as ruled. Two of its
statements no longer describe the shipped system:

- **Decision #3 (failure semantics) is SUPERSEDED by ADR-0038.** It ruled
  that a failed execution is `uncertain` unless the tool proved
  safe-to-retry, and that such executions block `resume()`. ADR-0038
  (ruling #12) removed that route: a complete receipt IS the outcome, so a
  failed execution derives `"failed"` and never `"uncertain"`. Uncertainty
  belongs to the crash window ALONE — started, no receipt. `safeToRetry`
  survives on the event for history and no longer feeds the ledger's
  status derivation (`packages/runtime/src/ledger.ts`). What decision #3
  got right and still holds: nothing that may have had a side effect is
  ever automatically re-run, and the crash window's rerun/abandoned
  verdicts belong to a human.
- **The "When to revisit" line "Parallel tool execution: sequential by
  design (ADR-0024)" is SUPERSEDED by ADR-0024 Amendment 1** — windowed
  parallel execution returned at 0.1.26 with the ledger events emitted per
  call, which is the exact condition that clause named.

Decision #1 (executionId identity; the (name, input) guard removed) and
decision #2 (receipt repair) are untouched, and together they remain the
exactly-once mechanism.

## Amendment 1 (2026-09-29): streamed fragments are written ahead without their own sync

Decision 5's "append is write-ahead (fsync before publish)" is narrowed
to what correctness needs: **every correctness-bearing append is synced
before it is published; a streamed fragment — `text_delta`, `thinking`,
`tool_call_input_delta` — is written before it is published, without a
sync of its own.** The next synced event flushes it: a call's deltas
before its `tool_call_end`, a text's fragments before its `text_end` or
the turn's `stop` (ADR-0052 Amendment 1).

Why: one turn that streams a large tool argument writes tens of
thousands of deltas, and a sync per delta cost minutes (3.48 ms per
append against 0.03 ms without the sync, measured on macOS APFS).

What holds unchanged:
- A process crash (kill -9) loses nothing: a written fragment is in the
  OS page cache, not the process (`store-fsync-classes.test.ts` kills a
  writer mid-stream and reads every fragment back).
- `load` stays strict. A partial final line is still the only damage
  repaired automatically; mid-file garbage, non-record lines and seq
  gaps still throw `StoreCorruptionError`.
- No new promise about power loss. After an OS crash in the middle of a
  stream, unsynced fragments may leave damage the strict load refuses —
  the session reports corruption instead of guessing. That is an
  availability cost in a rare case, never a correctness one. A recovery
  that could accept such a tail needs a mechanism that proves where
  durability ends (a durable watermark, framing, checksums); it is not
  part of this amendment.

## Amendment 2 (2026-12-16): a tool's picture lives beside the log and reaches the model

Before this, no tool could return a picture: `ToolResult.content` is a string, and a result
holding a picture block made a log that could not be opened again. The kernel does not change.

**Format.** A tool returns `pictures` (bytes) with its result. A post-tool step, on the live and
the recovery path alike, writes each into `<session>.files/<sha256>.<ext>`: temporary file, sync,
rename, sync the folder, before the receipt. The receipt, the result and the message carry one line
of text and one tag, `picture:<sha256>:<type>:<bytes>:<tokens>`, which the kernel already copies.
Just before a request, a result with both the tag and its line gets the picture back. Both are
needed: compaction clears the line and keeps the tags, and a line alone may be text from a file.
A tool's own `picture:` tags are dropped.

**An older kiso** reads the line. Five formats, each opened by the published 0.61.1:

| Format | Open the session | `kiso sessions`, piped | Web list of the folder |
|---|---|---|---|
| **Text and tags (chosen)** | Opens; the model gets the line | Works | Works |
| The receipt under a new event type | Refused by name: "written by a newer kiso" | Fails for every session in the folder | Fails for the whole folder |
| A new kind of block | Refused as "corruption", which is false | Fails for every session | Not run |
| Empty base64 and an extra key | Opens, and would send an empty picture | Works | Not run |
| A private address in `url` | Opens, and would send it to the provider | Works | Not run |

So a new event type would have refused by name, at the cost of the whole folder's list. This reverses the plan's "an older kiso
must refuse by name". An older kiso that forks or moves such a session leaves the folder behind; the newer one then says the
picture is missing. A tag's hash is 64 hex digits and its type one of four, so it can name no file outside the folder.

**Failures.** A missing or damaged file is a sentence in the request. A crash after the receipt is
repaired from the receipt without running the tool again. A crash before it leaves a file nothing
names, which goes with the session.

**Limits.** PNG, JPEG, GIF or WebP by their first bytes, 5 MB each. Past 20 MB of base64 or 20 pictures in one request, some are
left out down to 10 MB and 10, so the request's bytes change only at those points. Tools' pictures go first, oldest first; a
pasted one, often what the work is judged against, only when no tool's is left. Pasted pictures count toward the total, and one
left out is replaced by a sentence saying so. When pasted pictures alone fill the lower bound, a cut can take the tool picture
just made; reading it again brings it. Read on 2026-12-16 from the providers' own documents: Anthropic 10 MB of base64 a
picture, 128 MB a request, and past 20 pictures no side over 3,000 px; OpenAI 512 MB and 1,500; DeepSeek 48 MiB a request, 32 MiB
a picture, 600, and past 14 pictures no side over 4,096 px. Pixel sizes are not checked here.

**Routes.** Anthropic and the Responses API take the picture in the result. The chat dialect takes
it in the `tool` message on `api.deepseek.com` only; every other route gets one user message after
the batch of results, naming the call. Where a picture goes depends on the route and the history
alone, so past requests keep their bytes.

**Sight.** A model known not to read pictures is sent none, and `read_file` refuses a picture for it. The refusal is made by the
runtime, after the read, since only it knows the live model. Unknown is sent. When a provider answers that the model or route
takes no pictures, no more tool pictures go to that model until the process restarts, and the error says so once. Any other
refusal, a size or format error and a rate limit leave them on; a refusal in words the pattern does not know stays the
provider's error.

**Compaction.** The in-band summary request passes the same adapter with the run's messages, so it carries the pictures, byte
for byte. Sending only the line would change the prefix at the first picture, and everything after it would be read uncached;
carrying them costs their tokens at the cached price. The serialized fallback is text and carries the line only.

**Estimate.** A request's pictures count what their tags say (1,024 for a DeepSeek model, else 4,784), a pasted one 4,784 (it
was 8), and those the limit leaves out count nothing. Estimating a part of a history counts that part alone. The estimator sees
messages, not the model or a refusal, so for a model that is sent no tool pictures it still counts each one, about 48,000 tokens
too many for ten. Once the provider has billed a request the context figure starts from the bill and only what was appended
since is estimated; where there is no bill (a session before its first, a change of model) the whole history is, and compaction
may then come early.

**For hosts.** A tool returns a picture by adding `pictures: [{ bytes }]` to its result; the types `PictureToolResult` and
`ResultPicture` are exported by `@vincemakes/kiso-runtime`. `packages/core` is unchanged, so a host running the kernel without
the runtime gets the text alone. A host that deletes or moves a session takes `<id>.files/` with it.

**Not moved.** Pictures the person pasted stay inline in the log: an input has no tags, and moving
them needs the format whose refusal breaks folder lists.
