# ADR-0037: Project-level capability is trusted by content digest, not by directory

- **Status:** Accepted
- **Date:** 2026-08-04
- **Layer:** Runtime (trust) + CLI (gate)

## Context

A project's `.kiso` directory is a code-execution surface: extensions
load into the agent, `mcp.json` spawns server processes, and skills inject
prompt text. The common vector is a CLONED REPO — an attacker-controlled
`.kiso` that executes on the first `kiso chat` the victim runs in that
directory. pi and dscode both gate project-level capability before it
runs; the question was WHICH gating promise kiso could keep.

Two candidate mental models failed under scrutiny:

- **Trust the directory.** "I trusted this repo before" breaks the moment
  the repo is re-cloned, moved, or updated — and a directory path says
  nothing about what the files currently do.
- **Trust once, then remember the path.** Same failure: the next
  `git pull` can swap the `.kiso` contents under the remembered path.

The only promise that survives updates is binding the decision to the
CONTENT that will execute, and letting content change invalidate it.

## Decision (E3, the four rulings)

1. **Content digest is the trust key.** A trust record is
   `{root, digest, decision, ts}` where `digest` is a sha256 over the
   sorted relative paths of `<cwd>/.kiso`'s artifacts and their contents.
   Any file change changes the digest, which invalidates every prior
   record — the decision dies with the files it decided about.
2. **The three artifact kinds share ONE gate.** `extensions/*.mjs`,
   `mcp.json`, and `skills/<name>/SKILL.md` are discovered together
   (`projectArtifacts`), listed together at the gate, and trusted or
   refused as one bundle. A mixed gate would let a project smuggle an
   untrusted skill past a trusted extension.
3. **Untrusted capability is never loaded.** `granted` loads; `refused`
   never loads and is never re-asked (sticky — re-evaluate by deleting
   the trust line or changing a file); no record means only a HUMAN may
   decide, TTY only — first discovery lists every artifact (file name +
   digest short prefix) and asks once, and non-TTY refuses with one
   stderr line. There is no automated auto-allow path.
4. **The kernel stays untouched.** The mechanism lives in the runtime
   (`projectArtifacts`, the trust store, `loadProjectExtensions`) and the
   gate in the CLI; core has zero diff. The mcp/skills merges go through
   the EXTENSIONS' existing mechanisms (the mcp factory's
   `KISO_MCP_CONFIG`, the skills scan's `KISO_SKILLS_DIR`), never a new
   extension surface.

## Consequences

- A grant is durable across restarts and kill -9 (append-only
  `~/.kiso/trust.jsonl`, last record per (root, digest) wins) but never
  durable across content change — the re-ask on repo update is the
  design, not a nuisance. The trust store's tolerance is deliberately
  different from the session store: a corrupt line means "no record"
  (skip, never throw) because a lost grant or refusal only re-asks a
  human — there is no trajectory to preserve.
- Known cost: headless/CI runs of a project with untrusted `.kiso`
  artifacts never load them until someone runs interactively once —
  the README documents pre-granting (writing the record) for CI.
- Known cost: `refused` is sticky, which can surprise a user who changed
  their mind without changing the files — the README states the revoke
  path (delete the trust.jsonl line).
- Known cost: skills merging symlinks project skill dirs into a temp
  scan dir; a skill name in both levels resolves project-wins with a
  stderr note (only extension NAMES and mcp server NAMES are loud
  errors — skills merge visibly, not silently).

## When to revisit

A signature/public-key system would upgrade the trust from "decided by
the human who ran it" to "signed by the author" — out of scope by
design (v1 interactive trust is the honest minimal gate); revisit when
project-level capability distribution is a real product surface.
A `KISO_TRUST`-style skip-ask environment variable is explicitly
rejected (it would turn the gate into a toggle) and should stay rejected.

## Evidence

- Commits: `b431ea7` (feat(runtime): E3 trust — projectArtifacts digest
  discovery, trust.jsonl store, loadProjectExtensions), `4703f6b`
  (feat(cli): E3 — the project trust gate).
- Tests: `packages/runtime/tests/trust.test.ts` (digest changes on any
  file change; last-wins; corrupt lines skipped) and
  `apps/cli/tests/project-trust.test.ts` — the seven acceptance flows
  ①-⑦ through the CLI's topmost entry: first-discovery ask (y/n),
  granted restart without re-ask, digest change re-asks, non-TTY
  refusal, cross-level name conflict, refused stickiness, plus the
  mcp-server conflict and the mcp/skills merge unit coverage.

## Amendment 1 (2026-12-29, issue #706 part 2): the trust store is private

The trust gate can run before first-run makes the kiso home, so
`recordTrust` may be the home's first creator. It now makes the home 0700
and `trust.jsonl` 0600 whatever the umask, and tightens an existing
`trust.jsonl` that is wider when it next records a verdict. The other
writers that may come first (the CLI's preferences, learned windows,
update cache and don't-ask-again file; the task manager's task root; the
web host's update cache and sign-in file) pass the same modes. An
existing home keeps the mode its owner gave it. Windows has no mode bits.
Test: `apps/cli/tests/home-first-creator-modes.test.ts` (umask 000).

## Amendment 2 (2026-12-29, issue #704): the digest covers what can load or be read

The digest covered `extensions/*.mjs`, `mcp.json`, `skills/<name>/SKILL.md`
and `config.json` and called anything deeper inert. It was not: an
extension's imports from below `.kiso/extensions` run, and `read_skill`
serves any file in a skill's folder. Now, in `projectArtifacts`:

- once a top-level `extensions/*.mjs` exists, every entry below
  `extensions/` is hashed with its path; for a skill whose `SKILL.md`
  exists, every entry of its folder;
- a symlink adds its own entry (its text) and the content it reaches,
  under the link's path, files and folders; a link to a folder above it
  is recorded as a loop and not entered; a link to nothing or to itself
  reaches nothing;
- past 2,000 entries or 64 MiB, or on a read error, the check fails
  CLOSED: `unchecked` carries the reason, there is no digest, no question
  and no record, and nothing loads;
- a project with none of the newly covered entries keeps its digest
  exactly (pinned against main's code); a project whose existing `x.mjs`
  or skill folder is itself a symlink is asked once more;
- the question lists the old rows one by one and groups the rest, one row
  per folder below `extensions/`, one for its other top-level files, one
  per skill folder.

NOT covered, stated: code an extension imports from outside
`.kiso/extensions` (the project's source, a parent `node_modules`, the
neighbours of a link's real target). Covering it would mean following
imports; trusting the project trusts that code as it stands.

Tests: `packages/runtime/tests/trust-coverage.test.ts` (pins, grouping,
bounds, and a seeded property test: everything `read_skill` serves and
everything a top-level extension can reach by a relative path is
covered).
