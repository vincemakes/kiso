# ADR-0067: An idle session changes hands

> One writer; no input lost; no execution repeated.

- **Status:** Proposed, 2026-12-15. The owner's merge of the PR that adds this
  file accepts it.
- **Baseline:** `origin/main` 49ce12ab.
- **Layer:** `packages/runtime` in this ADR's first PR. `packages/server`, the
  web host and the terminal follow in PRs 2 to 4. Nothing in `packages/core`.
  Nothing the model sees changes: no tool, no prompt byte.
- **Companions:** ADR-0050 (the session lock; Amendment 4 is this ADR's change
  to it), ADR-0025 (the store releases its locks at `close()`), ADR-0062
  (sessions and messages), ADR-0066 (kiso web's remote address).
- **Reverses:** nothing. ADR-0050's rule that a live holder is never taken
  over stands. ADR-0036's "no live multi-writer store" stands: this is one
  writer at a time, changing between turns.

## 1. The decision

A session that is doing nothing can be continued from another kiso process.
Today a session belongs to the process that last wrote to it until that
process exits, so a Work used from the phone cannot be resumed in the
terminal, and a session open in the terminal cannot be sent to from the
phone. After this ADR a holder lets the session go the moment it is idle, and
any process may take it, between turns, never during one.

Three invariants rule every part of it:

- **One writer.** At most one process writes a session's log at a time, and
  every append still re-checks possession and the expected sequence number
  (ADR-0050, the store's CAS). Nothing here weakens either check.
- **No input lost.** A person's line is either in the log or back in their
  hands. It is never dropped because another process wrote first.
- **No execution repeated.** A tool that may have run is never run again by a
  hand-off. A run that stops mid-way is an uncertain execution and goes to the
  person (ADR-0038). Nothing is replayed.

## 2. The rules

Each rule names the test that holds it. Tests marked *not yet built* belong to
a later PR of this stage, and that PR does not merge without them.

### Rule 1: claim

`claimSession(store, id, expectedSeq)` takes the lock, reads the log's real
end and succeeds only when the next seq is `expectedSeq` (the caller's event
count). Otherwise it returns `held` (with the live holder's pid when it can
be read) or `behind` (with the real next seq). It gives back whatever it took,
keeps a lock it already held, and writes no event. It runs in the session's
append queue, so it is ordered with every append of that store.

- `session-claim-release.test.ts`, "ADR-0067 rule 1: claim": a new and an
  existing session; `behind` holds nothing and leaves the lock and the log
  byte-identical; `held` names the live holder and writes nothing; **two real
  processes racing claims** (60 rounds each): every claim is accounted for, the
  log loads strictly (no duplicate or skipped seq), and each seq was written
  by the process that claimed it.

### Rule 2: release

`releaseSession(store, id)` waits for the writes queued before it, then closes
the log's file descriptor and releases the lock, leaving ADR-0050's empty
released marker. It is not a close: the id does not join the store's closed
set, no close listener hears it, and the next claim or append takes the lock
again. It is refused (`queued`) when any write was queued behind it, and it
then lets nothing go. A release of a session being closed leaves the cleanup
to the close.

A caller that never claims or releases keeps today's behaviour exactly: the
lock is taken at the first append and released at close.

- `session-claim-release.test.ts`, "ADR-0067 rule 2: release": release then
  claim in the same process (no close listener, today's lazy lock for appends
  that do not claim); release then claim in another process, after which the
  first process is `behind` and its stale append is refused; a write queued
  behind a release refuses it; a release after close.
- The kill -9 gate, same file: the writer is killed between reading a dead
  holder's lock and moving it away, between moving it and linking its own,
  while it holds a claim, in the middle of a release (after moving its lock
  away, before the released marker), and after a release. Each time a third
  process claims and writes cleanly.

### Rule 3: claim before every write

Above the store a session is `released`, `claimed` or `releasing`. Every entry
that may write (a person's run, a wake, an approval's answer, a verdict, a
rewind, a repair) first reaches `claimed` through a successful claim. Until
then nothing is admitted, nothing is in flight and no model request is made.
Release is decided and begun in one synchronous step: the idle predicate is
evaluated and the state becomes `releasing`; an entry arriving after that
waits for the release and then claims afresh. While `claimed` the lock is held
without a break, as today, so a refused append in that state is an abnormal
takeover: the session object is poisoned and dropped, as today.

`holdsSession(store, id)` answers "is the lock ours now" for the owner writes
of rule 5.

A claim that finds the store ahead of the object (another process wrote while
it was let go) drops the object, builds it again from disk and claims again, at
most three times. After the third the entry gets `StaleWriterError`, which the
HTTP layer answers as 409 `locked`, like a session held elsewhere: the page
hands the line back. Never a hang, never a write, never a throw inside a run.
Nothing that only reads claims: a page's state, its refresh of a Work held
elsewhere, the follow stream, the history list, a title read, and a poke while
another process holds the Work.

- `idle-release.test.ts` (server): after a run settles another process writes
  the session, and the next run here rebuilds from the store (one log, no gap);
  a run asked the moment the last one settled waits for the release and claims
  afresh. Red on main (the other process was refused).
- `idle-release.test.ts`, "a line sent while the release is in progress": the
  line arrives while the session is `releasing`, waits for the release, claims
  afresh and lands once.
- `claim-behind.test.ts`: a store that stays ahead: three rebuilds, then 409
  `locked`, and no file written.
- The `handoff` proof: two web hosts on one data folder take turns A, B, A, B
  on one Work; each line lands once, in order, answered by the host that took
  it. Two hosts sending at the same instant: one line lands, the other is
  refused as `locked` with nothing written. Red on main (B was refused). And a
  host that only looks at a Work another host is running (its state every 2 s,
  the follow stream, the history list, and a message one of its Works sends
  there) only ever sees the other host holding it, catches up with its turns,
  and once the Work is let go writes nothing by looking. That part guards
  against a regression; it is green on main too, where the runner never lets
  go.

**In the terminal** (`apps/cli/src/hold.ts`, `chat.ts`). A turn, a wake,
`/compact` (also the automatic one), a model or effort switch and the recovery
of an unfinished run claim first. `/name` does not: anyone may name a session
(rule 5). One function replaces the session object inside the running
`chat()`: it disposes the old object's subscriptions, reads the session again
and binds them to the new one, and everything in `chat()` reads the session
through one variable.

- A changed session is shown before it is continued. At the first key in an
  empty box the terminal looks at the size of the log file, after the key is
  drawn; if it grew and nobody holds the session, it draws the new turns. This
  look only reads. Nothing is followed live while the session is let go.
- A claim that finds new turns draws them and gives every waiting line the
  person typed back (rule 8), whatever claimed: a line, a command or a wake. A
  wake, or a script's line, is not an answer to the screen: it goes on.
- A question about an interrupted action is asked only while this terminal
  holds the session, in the chat and in `kiso resume`, so no other process can
  answer it meanwhile. One that was answered elsewhere before is not asked:
  that answer arrives with the other process's events.
- The model a person chose in this terminal is kept over a replacement. If
  they chose none, the session is bound as a fresh resume would bind it, and a
  change is announced as there.
- A refused model switch changes nothing: the terminal stays on the old model
  and says so.
- A terminal opened on a session that is busy elsewhere shows it, says which
  process has it, and recovers nothing: the open run is that process's.

- `terminal-idle-release-pty.test.ts`, each with a real second process: a turn
  there and the next here; the model kept, or treated as by a fresh resume; a
  line and a model switch refused while the other works; the other killed in
  the middle of a run, which is shown and finished here, or inside a command,
  which is asked about here; and after five
  replacements a turn, an approval, `/name`, `/model`, `/compact` and a task's
  wake all work on the new object. That last test fails when the commands or
  the task delivery keep the old one.
- `hold.test.ts`: the three states.
- The `handoff-terminal` proof: a web host and a terminal take turns on one
  Work, each refused while the other works; one log, in order.

### Rule 4: the idle predicate

A holder releases only when all of these hold, and then at once (no timer):
no run in flight or closing; no approval pending or parked; no uncertain
execution awaiting a verdict; no task of the session unended; no line waiting
to be admitted; the last run's `onSettled` finished; no task notice pending,
in flight or waking; no peer message pending and no peer wake starting or
scheduled; no sidecar write of the session in progress; no title or follow-up
request outstanding that will write when it returns.

In the server: `sessionQuiet(session)` (runtime, internal) answers for the
session's own clauses (no run, no task unended, nothing the task or peer
delivery would wake or hand on); the service adds the rest (no entry, steered
line, approval, parking, uncertain execution or open run) and the product's
`hooks.busy` (the web host: a title asked or about to be). It is looked at
after a run's `onSettled`, after each write, on `settle(id)`, and whenever a
delivery took a step on its own (`onSessionChanged`), so no timer polls it. A
notice that waits for the person's next line (no wake for it), a held message
and a spent chain's message do not hold the session: the next process to claim
finds them in the journal and the inbox. In particular, with task wake off a
pending task notice does not hold the session (otherwise such a Work would
never be let go): the next claim recomputes it from the journal, and it rides
that entry's run.

- `idle-release.test.ts`: held while an approval waits and while the product is
  busy; let go on `settle` once it is not.
- `session-quiet.test.ts`: not quiet while a task runs or its end is waking a
  run, or while a message a wake would carry waits; quiet with a held message
  and a spent chain's.

In the terminal `Hold.letGoIfIdle` asks the same of the session, and of the
terminal itself: no run, no waiting line, no open question, no title asked or
its write still to be tried again (15 s and 5 s at most, after a session's
first message only). A session left for another one while its title is asked is
let go when the title is in. The follow-up line writes nothing, so it does not
hold the session.

- `hold.test.ts`: held while an entry or the terminal is busy, let go when the
  last one ends.
- `terminal-idle-release-pty.test.ts`, the two title tests: held while the title
  is asked, red before; and let go after a switch.

### Rule 5: the sidecar

`<id>.meta.json` is written by read-modify-write. The atomic rename keeps the
file whole; it did not stop two processes from dropping each other's field.
From this ADR on:

- **Every write** reads, changes and writes under a short lock across processes
  (`<id>.meta.json.lock`, the inbox's directory lock, here naming its holder's
  pid). One field's write never drops another's. A live holder is waited for,
  up to 3 s; a write takes milliseconds. A holder whose process is gone is taken
  over at once; a lock whose pid was never written (the holder died between
  making it and naming itself) after 1 s. `SidecarBusyError` is thrown only
  when a live process has held the lock for 3 s, which takes a stopped or hung
  process. Then a best-effort write (the summary, the tool mark) is skipped and
  the run goes on; the profile a new session writes with its first event fails
  that write, as an fs error does today; a person's rename is refused in words,
  never dropped.
- **No sidecar write ends a process.** The auto title (web host and terminal)
  catches a refused write: the web host asks again when a run settles or the
  Work opens, the terminal tries once more 5 s later. The terminal's `/name`
  says a refused rename in words. Writes from the web host's routes and tools
  already end in an error reply. The wait blocks the process's thread (it is
  synchronous, like every sidecar write), so a stuck holder freezes the
  writer for up to 3 s per write: PR 2 and 3 measure it.
- **Owner writes** (the profile, the summary, the host's tool mark, the Work
  cards) are made only while this process holds the session. In this PR: the
  profile a new session writes with its first event is written after a claim;
  the summary and the tool mark are skipped when the lock is not ours.
- **Anyone writes** (the name a person gives a session) may come from any
  process, under the sidecar's lock.
- **Creator writes** (`startedBy` and a fork's whole sidecar) are made on a new
  session that no other process knows yet, under the sidecar's lock.
- **The one-time summary migration** (0.40.0) writes under the sidecar's lock
  too; it only fills a row a session does not have yet.

Moved in PR 2: the profile revision a drifted binding needs is no longer
written on open; the session writes it with its first write (a newer revision
written first, a model switch, supersedes it). Until then the drift notice is
shown again on each open, which is the accepted cost. Under the server the
first write, a legacy session's revision 1 and a web model switch (a reopen)
all come after a claim, and so does the terminal's turn. The web host's Work
cards and a new Work's `startedBy` and name are written through
`service.write`, under the Work's claim.

- `sidecar-concurrent-writers.test.ts`: two processes write different fields
  300 times each; before each write a process reads its own field back. Red on
  main (233 of 300 lost), green with the lock.
- `sidecar-concurrent-writers.test.ts`, "what a busy sidecar lock does to a
  write": a live holder for 300 ms is waited for; a holder killed inside the
  lock is taken over in under a second (red on the first version of this rule:
  3.6 s, then a throw); an unnamed lock after about a second; a holder stuck
  3 s makes the write throw and change nothing; a run during 300 ms of
  contention completes and writes its summary.
- `auto-title-write-fails-pty.test.ts` (terminal) and the `title-busy` proof
  (web host): the title's write meets a held lock; the process and the next
  run carry on, and the title lands later. Red before (both processes died of
  the unhandled rejection).
- `owner-writes-held-elsewhere.test.ts`: a run refused because another live
  process holds the session leaves the sidecar byte-identical. Red on main
  (the run's end rewrote the summary).
- `session-quiet.test.ts`, "opening a session whose binding changed writes
  nothing": the sidecar is byte-identical after open; the first write records
  revision N+1. Red on main (rewritten at open). The XP-1 tests now check both
  halves.

### Rule 6: a handle that lost the lock touches nothing

A release first reads the lock path. When it no longer names this handle, the
release does nothing. An absent path names no one: it is a contender's
rename-away in flight (ADR-0050 Amendment 3), and the file may come back naming
this handle. So the release waits for it, bounded at 1 s, as `verify()` does;
deciding at once would forget a lock that then names this live process, and
every other process would be refused until it exits. Moving a new holder's file away, even to restore it at
once, left the path absent for a moment, and a third contender could link in
and displace the holder.

- `session-claim-release.test.ts`, "ADR-0067 rule 6": a handle whose lock was
  taken over releases; the new holder's file keeps its inode and a link count
  of 1, no tombstone is left, and a third contender is refused naming the
  holder. Red on main (the file was moved and linked back: link count 2).
- Same file, "a release that finds its path briefly absent waits for it": a
  contender holds the file at a staging name and links it back 300 ms later;
  the release leaves the released marker and another process claims. Red
  without the wait (the file came back naming this live process).

### Rule 7: notices and subscriptions

The task journal is the fact; a `user_input` carrying `via.items` in the log is
the proof of delivery; memory is a cache, and pending is journal minus
receipts. A wake that fails puts its items back and is reported, never
swallowed. Every claim recomputes the pending set. A notice found at claim time
rides the run the person is starting; a hand-off never starts a run by itself.
The web host may claim an idle, released Work on its own to run a wake (a
message from another Work, a task's end): the owner's decision of 2026-12-15.
A held session that is dropped has its task and peer subscriptions, timers and
caches disposed first.

In the server a wake that never started (the task delivery's `onWake` promise
rejects) puts its notices back to ride the next run, and the host says so to the
person, never on stderr: the terminal in its body, the web page on the task's
row, "Kiso is told of this with your next message." The row says it for every
ended task the model has not been told of while no notice of it is on its way
(`untoldTasks`: put back, wake off, or ended while nobody was here). It is not
said while another process holds the session: the notice is that one's. A
dropped object's deliveries are disposed (`hooks.activate` returns their
disposers). In the web host a message wakes a released Work only when the host
claimed it for that wake (`poke`) or once a run of it settled there; a Work
claimed for a person's line takes its waiting messages into that run.

- `session-quiet.test.ts`, "a task wake whose run never started": the next run
  carries the notice, once. Red on main (no run ever carried it).
- `idle-release.test.ts`: activated once per object; a rebuilt object's
  deliveries replace the old one's, which are disposed.
- The `handoff-notices` proof: a message wakes an idle Work nobody holds; a
  command that outlives its wait holds its Work until it ends and wakes it;
  then three hand-offs on each Work, and each notice is in its log exactly
  once. Red on main (the hand-offs were refused).

### Rule 8: the input recovery contract

| Where the refusal lands | What happens to the input |
|---|---|
| At the claim (nothing written) | Not committed: returned whole to the client that sent it, text and attachments, every queued line in order. Never sent again by itself. |
| The first event was written | Committed: it is in the log, never submitted again. |
| Mid-run, after a tool may have acted | The run stops; the log is the record; an execution without a result is uncertain and goes to the person. The line is never replayed. |
| Unknown (the reply to a write was lost) | No automatic retry. The client reads the log again and shows which it was. |

A poisoned session object is never made healthy again; the holder disposes it
and builds a new one from disk.

- The page: a refused send already puts the text and attachments back in the
  box with the host's words; lines a run never admitted that the page sends
  again come back to the box (finding #54's path) when that send is refused as
  `locked`. The `handoff` proof checks the host's half: the refused line is
  written nowhere.
- The terminal: a refused line goes back to the box. When the conversation
  went on elsewhere, every waiting line the person typed goes back, in order,
  with one line saying why; Enter sends them. A script has no box, so its line
  is printed. A refused wake gives its notice back to the next run.
  `terminal-idle-release-pty.test.ts`, "lines entered on an older screen".

### Rule 9: Observe and Activate

Opening a session to look at it reads the log, subscribes to events and shows
state. It does not claim, append, make an owner write to the sidecar, call a
model, poke the inbox or repair. The first entry that must write activates:
claim, then install deliveries, poke the inbox, repair an interrupted
`message` or `ask_user`, and settle a drifted profile.

In the web host `onSession` only records the session; `hooks.activate`
installs the task and peer deliveries, repairs an interrupted `message` or
`ask_user` (awaited, so they land before the entry's own write) and asks for a
title. So a Work left unnamed is asked for its title at its next write, not
when it is opened (the `title-durable` proof, changed with this rule).
What activation repairs is not the person's to judge, so while a Work is only
observed the server leaves those executions out of the uncertain ones it
reports (`hooks.repairs`): after a restart, a question or a send cut off by it
offers Resume, not a verdict, as it did when the repair ran at open. Resume
claims, the activation writes the repair, and the run goes on: the model reads
first that the question was never answered (the `handoff` proof).

- The `handoff` proof: a Work held by nobody, with a message in its inbox, an
  `ask_user` a crash cut off and a changed model, is opened, replayed and
  watched; every file of it is byte-identical afterwards. Red on main.

## 3. What this does not do

No two writers. No hand-off in the middle of a run, under an approval or while
a task runs. No change to the lock file's format or to ADR-0050's takeover
rules. No relay, no new tool, no core change.

## 4. The test-only affordance

`KISO_LOCK_TEST_PAUSE_RELEASE_MS` (with `KISO_LOCK_TEST_READY_DIR`) stops a
release after it moved its lock away, so the kill -9 gate can kill it there.
Default off, like ADR-0050's other `KISO_LOCK_TEST_*` pauses.
