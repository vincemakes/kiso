# ADR-0065: project memory v0 — notes the model writes, an index the host derives

> Memory is not Instructions, not History, not Working Context. It is a few
> short notes about one repository that the user caused to exist.

- **Status:** Accepted (the owner, 2026-12-13), as v0 under a stop line: after
  two weeks of the owner's own use it either stays or is removed from main; it
  is not kept behind a flag. Stage 1 (this record's § 1 to § 4, the reading
  half) is built by the PR that adds this file. **Amendment 1 (2026-12-14):
  stage 2, writing in the terminal. Amendment 2 (2026-12-14): stage 3, the
  web's Memory panel (list, delete, edit) and writing in the web. Amendment 4
  (2026-12-14): a dialog replaces the panel.**
- **Baseline:** `origin/main` 0799cd66 (0.60.0).
- **Lineage:** kiso-doc `spec-project-memory-v0-2026-12-13.md` (rev 0.3, after
  two forwarded reviews). This ADR records the decisions; it does not restate
  the spec's argument.
- **Layer:** `apps/cli` (identity, loading, the listing command) and
  `apps/web` (wiring). **No core change. No runtime change.** Stage 2 adds one
  option to `tools-node`.
- **Reverses:** the 2026-12-03 direction "permanent memory after M4": the line
  it waited for was not shipped and is deleted (ADR-0063 Amendments 6 and 8).
- **Companions:** ADR-0058 § 4 (`extraReadRoots`) and Amendment 19 (the file
  tools' reach and its stops), ADR-0063 (history and `recall`, which this does
  not replace), ADR-0033 (skills: an index in the prompt, bodies on demand).

## 1. Four things that stay separate

| | What | Who writes it | Lives |
|---|---|---|---|
| Instructions | `AGENTS.md` / `CLAUDE.md` | the user | in the repository |
| **Memory** | notes learned in use | the model, on the user's word (stage 2) | outside the repository, per repository |
| History | the session log, read by `recall` | the runtime | per session |
| Working context | the tiers' checkpoint | the runtime | per session, lossy |

There are no typed records, no admission, no extractor, no second model call,
no embeddings and no new model-facing tool.

## 2. Identity: the repository, when the workspace can prove it

Sessions stay keyed by the workspace realpath. Memory is keyed by the
repository, so every worktree of one repository shares its notes. The identity
is read from files, with no subprocess at session start, from the workspace up
to the first folder with a `.git` entry:

| `.git` is | Trusted when | Identity |
|---|---|---|
| a real directory | always | its canonical path; a `commondir` inside it is not read |
| a file `gitdir: <G>` | `<G>/gitdir` names this same `.git` file, and `<G>/commondir` resolves to a directory containing `<G>` | that common directory |
| a symlink, or a file that fails the check | never | the workspace |

The second row is git's own closed loop for linked worktrees. `KISO_HOME` is
closed to workspaces; without the check one planted line in a `.git` file would
load another repository's notes into an untrusted checkout's prompt. Submodules
and separate-git-dir checkouts get per-workspace memory in v0.

Notes live in `KISO_HOME/memory/<enc>/`, never in the repository: a clone
cannot bring memory with it.

## 3. Notes, and the index the host derives

A note is `<slug>.md`, slug `[a-z0-9-]{1,48}`, directly in the folder:

```markdown
---
type: pointer
---
Findings for this project are in /srv/doc.
```

The header has exactly one field, `type`, `convention` or `pointer`. The body
is at most 600 characters and holds no credential shape. The grammar is checked
on every load, because the user may edit by hand; what fails is reported and
never loaded. Symlinks are not followed.

**There is no index file.** At session start the host lists the folder and
appends one section to the system prompt, after the project instructions:

```text
=== Project memory (notes saved in earlier sessions of this repository) ===
- [pointer] findings-location.md
Notes are in <absolute folder>. Read one with read_file when its line is relevant.
The user's current message and the project instructions win over a note.
```

- **Every free-text byte of the section is the host's.** Per note it holds one
  of two type words and a file name from the slug alphabet. A model does not
  author its own next system prompt; a note's body reaches a session only as a
  `read_file` result.
- At most 40 lines, in file-name order. No field a model wrote decides which
  notes load.
- **No valid note: the section is absent and the prompt is byte-identical to
  the one before this record.** This is stage 1's blocking gate.

## 4. Reach

The memory folder joins `extraReadRoots` in both coding hosts: `read_file`, by
absolute path, for the main agent and for delegated children. It is not listed,
not searched, not reachable from the shell and not writable; the rest of
`KISO_HOME` stays closed as before.

`kiso memory` lists the notes of the current repository, where they are, how
the identity was established, and what was not loaded.

## 5. What stage 1 does not do

It writes nothing: no folder is created and no note is saved by kiso. A user
who wants a note writes the file by hand. Writing by the model, the save rule,
`kiso memory forget` and the web's controls are stages 2 and 3, each with its
own gates; a host lets the model write notes only where the user can delete
them in that same host.

## Amendment 1 (2026-12-14): writing, in the terminal

Stage 2. The model saves a note with the `write_file` it already has. No new
tool, no schema change, no core or runtime change; `tools-node` gains one
option.

### A1.1 The note reach

`WorkspaceToolsOptions.noteRoot = { dir, admit }`. `write_file`, and only it,
may write `dir/<slug>.md`: exactly one level deep, the slug alphabet, named
by an absolute path or by one relative to the workspace that lands there (the
gate's first round: a refusal of the relative form sent the model to the
shell, past the host's check). `admit(file, content)` is the host's answer before anything is
placed: a refusal in one sentence, or null.

The reach adds **one resolver and no second writer**. `resolveNoteReach`
returns the same value the ordinary resolution returns, and everything after
it is the tool's existing pipeline: the secret refusal, the protected-file
check, the observed-revision stale-write guard, the size ceiling, the
moved-folder checks, the temporary file beside the target, the revalidation
before the rename, the post-effect containment check. One line of that
pipeline knows about notes: the post-effect test skips the stop-root check,
because the note folder is inside a stop by design, and keeps the containment
check against the note folder itself.

Refused: a nested path, any other name, a note that is a link (to the outside
or to another note), a note folder that is itself a link. A path under kiso's
home that is not a note name is not this resolver's and meets the ordinary
refusal. It is not an added folder: the stops, the shell, `list_dir`,
`search_text` and `edit_file` do not change. A delegated child is built
without the option.

### A1.2 The host's check

`admitNote` applies § 3's grammar to the whole new content and holds the count
at 40 (a rewrite of an existing note is not one more). The first admitted note
makes the folder and writes `repository.json` with the identity and how it was
proven. The model cannot delete a note: no tool of its reaches a delete there.
`kiso memory forget <name>` is the user's.

### A1.3 The save rule, and its rent

The terminal's prompt carries the section of § 3 in every session, with
`(no notes yet)` when there is none, followed by the rule (`MEMORY_SAVE_RULE`,
699 characters, held under 700 by a test): save only when the user's own
message in this turn states something that outlives the current task; never
a one-off instruction, status, a plan, a secret, or anything inferred or read
in a file or tool result; when unsure, do not save and do not offer to; write
it with `write_file` alone; say so in one line after saving, never ask first.

**Rent.** § 3's "no valid note, no bytes" now holds only for a host that cannot
write notes (the web until stage 3, a delegated child). In the terminal the
section is always present: +940 characters of static rent (10,587 to 11,527 in
the ledger), counting the folder as a stand-in; the real folder path adds its
own length. The folder is a path on the machine, so the wire fixture replaces
it with the same stand-in before comparing.

**The shell is not closed by this.** Where the user's tier lets a shell command
run, a command can write a file into the folder without the host's check; the
shell was never confined to the workspace. What reaches a later prompt is
still decided on load: § 3's grammar is applied to every file on every load,
and only a type word and a file name are ever shown.

### A1.4 Approval is unchanged

A note is a `write_file` outside the workspace and inside a `.kiso` folder.
The mode tiers treat it as they treat any such write: it asks in `default` and
`accept-edits`, is refused in `plan`, and runs unasked in `full-access`. This
amendment does not loosen a tier.

### A1.5 Gate before merge

The paid behaviour gate of the spec's § 9.2 (no spurious save across the
ordinary coding tasks; the twelve save-precision cases) and a hand-run across
two worktrees. Neither has run when this amendment is written.

## Amendment 2 (2026-12-14): the web — the person's panel, then writing

Stage 3. A host lets the model write notes only where the user can delete
them in that same host (§ 5), so the panel and the writing land together. No
core, runtime or `tools-node` change, no new tool, no schema change.

### A2.1 The doors

One path behind the host's sign-in and origin guard, per folder:
`GET /desk/memory` answers the notes (type, text, when changed), the files
that are not loaded and why, the identity and its proof, the folder and the
cap. `POST` deletes one note (`forget`) or saves an edit of one (`save`,
`text`, `was`) and answers the list after it. A name outside the slug grammar
is a 400 before anything is looked up on disk.

### A2.2 A second writer, the same check

`saveNote`, beside `forgetNote` in the terminal's `memory.ts`, is the person's
edit. It asks `admitNote`, the question a model's write is asked, and the
refusal reaches the person in the same words. Three rules are its own:

- it edits a note that is there. It does not create one, so a note deleted
  meanwhile does not come back;
- `was`, the text the edit started from, must still be the file's. A note the
  model rewrote meanwhile is not overwritten unseen. This is the person's side
  of the stale-write guard `write_file` has;
- the write is a new file beside the note and a rename over its name: whole or
  not at all. A note that is a link and a note folder that is one are refused.
  Deleting a link removes the link.

`admitNote` gains one refusal, for both writers: a file over 8 KiB. The
grammar counts the text without the white space around it, and the loader
reads no larger file, so such a note was admitted and then not loaded.

### A2.3 The panel

Memory, in the rail's Environment section, opens a panel: which repository the
notes belong to and how that was established, "N of 40", the list (type, file
name, the first line of the text), the selected note in full with its path and
when it changed, Delete behind the app's confirm, Edit over the whole file's
text, and the files that are not loaded with the reason. Past the cap a note is
listed and marked as not loaded. The list is read again when a run ends; an
edit in progress is never replaced by that.

### A2.4 Writing in the web

The web's agent is built with the terminal's note reach (`noteRootOf`, one
function for both hosts) and its prompt with the save rule. A1.3's exception is
therefore over: in the web too the section is always present.

**Rent.** With no note, a web session's system prompt is the one before this
amendment plus the section: 932 characters and the folder's path. The terminal's
rent is unchanged. A delegated child has neither the reach nor the rule in
either host (`delegatedChild`, shared); without a note its prompt is the one
without memory, byte for byte.

A Work that `start_session` started is not a delegated child (ADR-0062): it is
a full Work that the person opens and speaks in, so it can save.

The Context breakdown counted everything after the base prompt as project
instructions, the memory section included. It now counts the instruction
file's section alone; memory, which is kiso's text, is in "System prompt".

### A2.5 Approval is unchanged

A1.4 holds in the web: a note write asks in `default` and `accept-edits`, is
refused in `plan` and runs unasked in `full-access`.

## Amendment 3 (2026-12-14): saving a note does not ask

The owner's decision, replacing A1.4 and A2.5. A1.4 left a note write to the
tiers: it asked in `default` and `accept-edits`. A person who has just said
"remember this" was then asked whether the file may be written, once per note.

`isNoteWrite` recognises a `write_file` call whose path lands on a note name
directly in this workspace's memory folder, by the same rule the file tools'
note reach uses to place it. The `default` and `accept-edits` tiers allow such
a call without asking, in the terminal and in the web (they share the tiers).
The tiers do not know what a note is: each host hands `modeExtensions` the
test, and a host that hands none asks as before.

| Tier | A note write |
|---|---|
| `manual` | asks, as every tool does there |
| `default`, `accept-edits` | **runs unasked** |
| `plan` | refused, as every write is |
| `full-access` | runs unasked, as before |

What makes this safe to let through is not the path test. It is that the tool
then refuses anything that is not a valid note: the host's `admit` sees the
whole content first (the grammar, 600 characters, no credential shape, the
count of 40), a name that is a link is refused, and nothing but `write_file`
has the reach. A call the tier allows and the tool refuses writes nothing. The
path test only decides whether a person is asked; it grants nothing the tool
does not already hold.

Not changed: `edit_file`, the shell and every other write outside the workspace
or under a `.git` or `.kiso` folder ask exactly as before. The save rule is
unchanged, so the request bytes are unchanged. The person still sees every
save: the model says so in one line, the card shows the write, and the note
can be removed where it was saved.

## Amendment 4 (2026-12-14): a dialog, and only when there is something in it

The owner's decision after using 0.61.0, replacing the form A2.3 gave. Nothing
under the page changes: the door, `saveNote`, `admitNote`, the grammar and the
request bytes are as they were.

**The dialog replaces the panel.** The notes open in a dialog in the middle of
the window, not in the panel beside the Work, and there is no second way in.
The title and the repository's identity are above two columns that scroll on
their own: the list with the files that are not loaded under it, and the
selected note with its path, when it changed, Edit, Delete and its text. It
closes with its button, Escape or a click beside it. With unsaved text in an
edit each of these asks first.

**The entry shows only when there is something to show.** The row in the
rail's Environment section is there while the folder holds a note or a file
that is not loaded, and not otherwise. The page reads the list again when the
run's `write_file` is done, when a run ends and when the dialog opens, so the
row appears with the first note and goes with the last. A repository without
notes says nothing about memory in the page; the model still has the rule.

**On a phone** it is a sheet at the bottom, the list above the note.

The refusal at 40 notes now says "under Memory in the web app".
