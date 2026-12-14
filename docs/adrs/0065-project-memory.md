# ADR-0065: project memory v0 — notes the model writes, an index the host derives

> Memory is not Instructions, not History, not Working Context. It is a few
> short notes about one repository that the user caused to exist.

- **Status:** Accepted (the owner, 2026-12-13), as v0 under a stop line: after
  two weeks of the owner's own use it either stays or is removed from main; it
  is not kept behind a flag. Stage 1 (this record's § 1 to § 4, the reading
  half) is built by the PR that adds this file. Stage 2 (writing, CLI) and
  stage 3 (web list, delete and writing) are recorded as amendments when they
  land.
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
