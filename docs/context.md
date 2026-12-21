# Context economy — microcompact, `/compact`, and the byte discipline

Three mechanisms, in the order a session meets them: a zero-API boundary
that clears old tool output, a model summary that compresses the
conversation itself, and the byte contract that keeps both of them
cache-friendly and replayable.

## In-run compaction — one trigger (ADR-0055 Amendment 4)

**The CLI ships it ON by default**, drawn from the LIVE model's window
(`/model` and `/resume` move the window with the model — CTX-1). Before
every request the kernel asks the runtime whether to compact; the context is
measured by the provider's own count of the last request (§1a), the
estimate only where no bill describes it. Past ONE number, the
next request is preceded by a summary:

| choice | the number |
|---|---|
| **Auto** (the default) | the smallest of 400K, half the window, and Max |
| **Max** | the window, less what the endpoint reserves for the answer (the model's registered output limit, else 131,072; 131,072 for DeepSeek V4.1 Flash at DeepSeek's own endpoint, which was measured to set nothing aside), less a margin of 5% of the window, at most 32K; never below half the window |
| **a number of your own** | at least 100K, or half the window when that is less; never past Max |

The choice is one for all sessions of both apps, kept in
`preferences.json` as it was typed (a smaller model lowers the number in
force, not the choice) and read before each request, so it counts in a run
already under way. `/autocompact` shows and sets it in the terminal, the
Context section's "Compact at" row in the web. `/context`, `/status` and
`/settings` say the number in force.

After a compaction there is no other until the context has grown by 5% of
the window. Three failed summaries in a row rest it for the same growth; they
do not switch it off. The summary is requested IN-BAND — the run's own cached prefix with the
instruction appended — with one fallback to the serialised form. When the
request cannot fit the window, as after a switch to a smaller model, the
serialised form is used at once, in parts if one request cannot hold it. The
most recent `min(0.1·window, 100K)` stays verbatim. A provider that still
refuses the context gets one compaction and one retry; a server error near
the limit is first retried like any other, at most twice.

## MicroCompact — the prune primitive

**No longer a standing trigger** (ADR-0055 Amendment 1, A4): repeated
mid-history clearing breaks the prompt cache on every clear. The
`microcompacted` event and its projection stay, with two uses: the clear after
a long pause (below), and in-run compaction, which uses a prune
only when the provider refused the context and a summary cannot complete, and
only where the break-even rule says it
pays. The standing threshold for library callers
(`microcompact: { thresholdTokens }`) is retired (ADR-0055 Amendment 5): a
host that wants automatic compaction sets `contextPolicy.tiers`.

A model the registry has no window for falls back to 200,000. That is a
stated unknown, not a measurement: the registry never guesses.

A prune appends **one** `microcompacted` boundary event through the
kernel's compaction point —
never a per-turn progressive clearing. The projection then derives the
compacted view deterministically: tool results older than the boundary
whose tool is in the whitelist (`read_file`, `list_dir`, `search_text`,
`shell`) are replaced by the fixed placeholder
`[old tool output cleared: <tool> <arg>]`. write/edit outputs are never
touched; results tagged `do-not-compact` are never touched; recent turns
stay intact.

The decision is a persisted fact, not runtime state: the same events always
derive the same messages — a crash/resume replays the boundary and lands on
the byte-identical projection (see the byte discipline below). No counting
API, no price table, no tokens spent on the compaction itself.

**After a long pause** (ADR-0055 Amendment 6): when a new message or a wake
starts a run more than 60 minutes after the last billed request, and the
context is over 200,000 tokens, the old tool results are cleared before the
first request if that drops at least 20% of the context. The newest 4 results
stay. On routes that send plain thinking back, thinking up to the same point
goes too. No model is called, the log keeps everything, and one line says what
was cleared. An interrupted run that is resumed is not cleared.

**The model-summary layer (`/compact`, ADR-0044)**: the mechanical clearing
works on tool results only — the CONVERSATION still grows. `/compact`
(summarize the older conversation to free context) compresses the covered
rounds — everything before the most recent 4 rounds, from the last summary
point — into one durable `summarized` event via an off-loop call through
the session's own adapter. The projection replaces the covered range with
a single assistant summary message; the original events stay on disk
forever (the raw log, /last, and /think still reach them); a crash before
the persist is "nothing happened", after it the resume projects the
compressed view. The classic auto-compaction (`config.compaction` +
`compacted` events) was retired into the boundary by ADR-0044 — old logs
with `compacted` events replay verbatim, forever. (Matrix note: context
economy ◐→● — ◐ was the mechanical clearing alone, 0.1.19; ● adds the
model summary, 0.1.20.)

Wired end to end and test-verified: a session running through the real
runtime records the boundary on disk and a reloaded session projects the
placeholders (`packages/runtime/tests/microcompact-e2e.test.ts`); the CLI
resumes an over-threshold session with a tiny window and the boundary
lands (`apps/cli/tests/microcompact-cli.test.ts`).

## Prompt-cache byte discipline

Contract: the same event-stream prefix projects to a **byte-identical**
message prefix (`JSON.stringify`, element for element). New events only ever
change the projection at the tail — the one exception is the `microcompacted`
boundary, itself a persisted fact whose replay derives the same projection
every time. The contract is pinned by three regression tests
(`packages/core/tests/prompt-cache.test.ts`): ① the same log projects
identically twice, ② appending a turn leaves the old prefix byte-identical,
③ a microcompact boundary replays byte-identically after a JSON round-trip
(the crash + resume shape).
