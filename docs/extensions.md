# Extending kiso — the extension contract and the official extensions

One mechanism underneath all of it: an extension is a plain `.mjs` file
whose default export supplies hooks, tools, an approval policy, a
compaction parameter, or a system-prompt append. The four official
extensions are written against that same contract — nothing they do is
privileged. The README names them in a paragraph each; this page is the
reference.

## Extensions — approval policies beyond the human

**Four official extensions ship built-in in the CLI**: `mcp`, `skills`,
and `subagent` (0.1.45+) are registered at startup by module import — a
fresh install has all three with zero disk setup — and **`ask`** joins
them on an interactive terminal (KC3.5), where the banner reads
`[4 extensions: built-in: mcp, skills, subagent, ask]`. A piped or
headless session has nobody to answer a question, so it never loads
`ask` at all: its banner still reads
`[3 extensions: built-in: mcp, skills, subagent]` and its tool table
never mentions `ask_user`. Nothing pays prompt rent for a question that
could not be answered.

A fifth, **`web`** (web search), is built only when you turn it on in
`~/.kiso/config.json` — see [Web search](#web-search--off-unless-you-turn-it-on)
below. Off, it is not constructed and no request carries a byte of it.

The **task** extension (durable long-horizon working memory) was
opt-in from 0.3.0 and is **retired in 0.44.0** — see
[Task](#task--retired-in-0440) below.

On top of the built-ins, the classic layers still load, in cascade order:
**built-in → user → project**. An extension is a plain `.mjs` file — no
SDK, no build step. kiso scans `~/.kiso/extensions/*.mjs` at startup
(`KISO_EXTENSIONS_DIR` overrides) and names what loaded in the startup
banner. Loading is **loud**: a broken file or a duplicate extension name
fails the process at startup with the file name — an extension that cannot
load must never silently change behavior.

- **A user extension may SHADOW a built-in by name** — loudly: the
  built-in leaves the loaded set and the banner drops it
  (`[extensions] user extension "mcp" shadows the built-in — the built-in
  is not loaded`). Your copy, your rules.
- **A project extension may NOT shadow a built-in** — a project extension
  whose name collides with a built-in is refused with a loud error: a
  repo you cloned must never silently replace the CLI's own behavior.

The contract is pure types (`packages/core/src/protocol/extension.ts`):
each file's default export is the extension, or a factory returning it.

```ts
export default {
  name: "safe-defaults",              // unique per installation
  hooks: { /* ... */ },               // optional — compose AFTER the harness's
  tools: [ /* ... */ ],               // optional — merged into the registry
  approvals: [{ decide(call, ctx) { /* ... */ } }], // optional — the policy chain
  compaction: { thresholdTokens: 50_000 }, // optional — supplies the loop's
                                        // microcompact params when the
                                        // session sets none
  systemPrompt: { append: "..." },   // optional — EXTEND the system prompt
};
```

`systemPrompt.append` is appended to the end of the session's own system
prompt (`\n\n`-joined, extensions in load order) — append-only, never
replace: adding an extension can never remove existing guidance (the same
monotonicity as the approval chain and the veto short-circuit). The
composition is deterministic — the same extension list always assembles
the same prompt, byte for byte.

A policy's `decide(call, ctx)` sees `call = { name, input }` — the tool's
name and parsed arguments, exactly those two keys — and the tool context
`ctx`, whose `sessionId` and `callId` are the same on a fresh call and on
the same call decided again after a crash. It returns `{ action: "allow" }`,
`{ action: "deny", reason }`, or `{ action: "ask" }`. The chain runs **before** the human
approval flow and composes across all loaded policies:

- **deny > allow > ask** — any deny wins (the FIRST denial's reason reaches
  the model); else any **allow** wins — a later allow overrides an earlier
  ask (the allow-only don't-ask-again extension must be able to override
  a mode tier's ask; `packages/runtime/src/compose.ts`); a chain in which
  nobody allowed and someone asked goes DIRECTLY to the human approval
  pause (the CLI prompts `approve ...? (y/n)` — never through the static
  policy hook, which must not answer for the human; ruling A, the E1 ask
  semantics fix).
- A policy that throws counts as **ask**; `ask` with no approval channel
  configured (no `resolveApproval`) degrades to an honest denial — judged
  by the channel's presence, not the hook's.
- allow/deny are recorded durably as `permission_decided` with
  `decidedBy: <extension>` — never a human pause. A policy verdict is a
  PERSISTED FACT like any human decision: `kill -9` the agent and the
  already-decided calls are never re-asked — a fresh-process resume applies
  the durable verdicts and the policy's `decide` is never re-run for them.

### safe-defaults — the tutorial

`examples/extensions/safe-defaults.mjs` is the reference extension: allow
the cheap read-only tools outright, deny the most dangerous shell
commands, ask for everything else. Install it with one line:

```
mkdir -p ~/.kiso/extensions && cp examples/extensions/safe-defaults.mjs ~/.kiso/extensions/
kiso chat     # → [4 extensions: built-in: mcp, skills, subagent · safe-defaults]
```

Now every `read_file`/`list_dir`/`search_text` auto-allows (no prompt); a
`shell` command matching `\bgit\s+(stash|reset|checkout\s+--)|rm\s+-rf` is
denied, with the reason fed back to the model; every write and every other
shell command is still asked of the human. The gate is automated in
`apps/cli/tests/extensions-e2e.test.ts` — a real PTY session, a real
`kill -9`: the read is auto-allowed, the write is asked, the destructive
shell is denied, and the resume re-presents only the one undecided request
while the extension's own call log (a marker file written per `decide`
call) proves the policy never re-runs across the kill.

## `/reload` — read the extensions again, without losing the conversation

`/reload` rereads the extension directories, the skills, and the config into
the session you are already in. The conversation is untouched: its truth is
the durable log on disk, so a reload is invisible in the record — nothing the
model said or did changes.

It is a REBUILD, and it has to be. The system prompt and the approval chain
are composed per run, so those would follow a swapped array on their own, but
the tool registry is built once when the agent is constructed and has no
unregister, and hooks are frozen into the session's config. Reloading two of
those four surfaces would be worse than reloading none: a system prompt that
announces a skill whose tool is not in the table is a change that appears to
have happened and did not.

What that buys you:

- an extension you just edited takes effect, source and all;
- a skill you just wrote is in the index AND readable by `read_skill`;
- an extension you deleted stops being callable;
- `config.json` is read again;
- a wedged MCP server is torn down and started again, which makes `/reload`
  the way to recover one without losing your session.

What it does not do: it does not reload kiso itself, and a run in flight
refuses it — let the turn finish, or stop it with esc.

A broken extension does not cost you the session. The new set is loaded FIRST
and swapped in only if it is sound; a file that throws leaves one line saying
so and the previous set still in force. The one case that fails cleanly rather
than silently is a stdio MCP server holding an exclusive resource such as a
port or a lock: two of them are briefly alive during the swap, so the second
will not start, and the reload reports the failure.

The cost, stated plainly: kiso appends a per-load nonce to each extension's
import URL, because Node caches ES modules by URL forever and would otherwise
hand back the code you just edited. Node has no module unloader, so every
reload leaves one unreachable module object per extension file allocated for
the life of the process. The only real resources an extension holds are its
MCP servers, and those are disposed.

## MCP — external tools over the MCP bridge

**Ships built-in in the CLI** — every `kiso chat` has the `mcp__` bridge
loaded already, no install step. `extensions/mcp` is the official
extension's source: self-host or customize by building and copying
`dist/kiso-mcp.mjs` into `~/.kiso/extensions/` (a user copy shadows the
built-in, loudly). The bridge is an ordinary extension — a self-contained
single file (the MCP SDK inlined) — with the four kernel packages
untouched:

```
cd extensions/mcp && npm install && npm run build   # only to self-host/customize
cp dist/kiso-mcp.mjs ~/.kiso/extensions/
```

Configuration: `$KISO_MCP_CONFIG` (default `~/.kiso/mcp.json`):

```json
{
  "mcpServers": {
    "filesystem": {
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-filesystem", "/tmp"],
      "env": { "SOME_VAR": "1" }
    },
    "remote": {
      "url": "https://mcp.example.com/mcp",
      "headers": { "Authorization": "Bearer ..." }
    },
    "legacy": { "command": "node", "args": ["server.js"], "disabled": true }
  }
}
```

- Every MCP tool becomes a kiso tool named `mcp__<server>__<tool>`; the
  input schema passes through as-is. `mcp__status` (zero args) reports each
  server's connection state and errors — connection is a load-time fact
  and the CLI has no new UI for it, so the tool itself presents it.
- **A host supplies its own servers** with `createMcpExtension({ servers })`,
  the same map as `mcpServers` above. The file is not read, every entry is
  checked as a file entry is, and the tool cache is not used: it is keyed
  by server name alone, so a host's server and yours with the same name
  would otherwise trade tool lists. The CLI passes no `servers`.
- A server that fails to connect is a SOFT failure: its error lands in
  `mcp__status`, every other server keeps working. A missing config file
  means no servers (never an error); a broken config throws loudly at
  startup (the E1 loader convention).
- stdio children get provider credentials STRIPPED (the same list as the
  shell tool — `ANTHROPIC_/OPENAI_` KEY/BASE_URL/MODEL plus every
  `*_API_KEY`/`*_AUTH_TOKEN`) plus the config's `env` — the explicit env
  wins and may deliberately re-add a variable.
- Calls carry the run's abort signal and a 60s timeout — an interrupted
  call returns an error, never a hang.
- **The task contract (DT-1a, 0.30.0).** Each task may add:
  `scope` — allowed WRITE paths (globs relative to the worktree); a
  scoped task has **no shell tool** (a shell writes anywhere; the
  worktree is the only boundary a shell respects) and every
  `write_file` / `edit_file` target is checked after path
  normalization (symlinks resolved); `acceptance` — `{ "check": "name" }`
  names an entry of the config's `checks` map (`"checks": { "test":
  "npm test" }`, user-authored or trust-gated project config) or
  `{ "evaluator": "/abs/path" }` names a script the PARENT holds outside
  the project AND the user listed in the config's `evaluators`
  (`"evaluators": ["/abs/path/evaluate.sh"]`, compared by real path — an
  unlisted path is refused, since a path the model picks could be an
  interpreter running code the child wrote; 0.40.7, finding CS-1);
  **a model never supplies a command** — anything else is
  refused before a child runs; the parent runs the acceptance in the
  child's worktree after a `completed` child (own process group, the
  child's timeout, output capped, killed on abort); a check's exit code
  proves the command ran on the tree as the child left it, only an
  evaluator proves correctness; `model` — a configured profile name;
  `after` — a completed implementer's child id (verifier only; the
  verifier runs in a copy of that worktree); `timeoutMs`. `acceptance` and
  `model` are in the schema only when the user configured a check or an
  evaluator, or a profile; the configuration is read once per session, so
  the schema and the executor agree (Plan B). Every child sees the parent's
  `HEAD` — uncommitted parent changes are not visible, and the section
  says so. Each task writes `<sessions>/subagent/<childId>.result.json`
  (status, changed files from `git diff --numstat` / `--name-status`,
  patch path, verification, the child's `UNRESOLVED` list or "not
  reported", usage as responses-with-usage plus abandoned attempts).
- **Approval: no auto-allow.** `mcp__` tools fall in the ask tier — an
  external tool must pass human review before it runs. Write your own
  policy extension to allow specific ones:

```ts
export default {
  name: "allow-my-mcp",
  approvals: [{
    decide: (call) => call.name === "mcp__filesystem__read_text_file"
      ? { action: "allow" } : { action: "ask" },
  }],
};
```

Tools only: MCP resources/prompts and OAuth are not bridged this round.

## Subagents — delegate to child kiso processes

**Ships built-in in the CLI** — the `delegate` tool is loaded at startup,
no install step. `extensions/subagent` is the official extension's source:
self-host or customize by copying `dist/kiso-subagent.mjs` into
`~/.kiso/extensions/` (a user copy shadows the built-in, loudly). The
extension is a zero-dependency single file — no SDK, no build step beyond
the copy:

```
cd extensions/subagent && npm install && npm run build   # only to self-host/customize
cp dist/kiso-subagent.mjs ~/.kiso/extensions/
```

The extension adds ONE tool, `delegate`, which runs 1-8 subagent tasks in
child kiso processes (the same binary), at most 4 concurrently:

| role | allowed tools | cwd | isolation |
|---|---|---|---|
| explorer | read/list/search | parent's cwd | role policy |
| reviewer | read/list/search | parent's cwd | role policy |
| verifier | all six | a `git worktree` — a copy of the implementer's kept one when `after` names it, else fresh from HEAD; removed after the run | role policy |
| implementer | all six | a detached `git worktree` | diff comes back |

- **Role policies are generated per child** (a temporary extensions dir):
  only allow/deny — never ask (a headless child cannot answer an approval
  prompt). Explorer/reviewer may only read; implementer/verifier may
  change files — only an implementer's changes come back (a verifier runs
  checks and reports evidence; it was called tester before 0.46.0).
- **implementer isolation**: the child works in a detached `git worktree`
  (parent must be a git repo — otherwise the task fails honestly); after
  the child exits, `git diff` (with its `--stat` header) comes back in the
  result. A worktree with changes is KEPT and its path returned; a clean
  one is deleted.
- **Results come from the child's own session JSONL** — terminal outcome,
  the final assistant text, and the tool-call count — never from stdout
  (stdout rides along only as a diagnostic when the child exits non-zero
  or the JSONL is missing). Children land in the normal sessions directory
  (`sub-<parent>-<n>-<role>`): they are durable, auditable, and resumable
  with `kiso resume` even if the parent is killed — the subagent selling
  point.
- **Depth guard**: `KISO_SUBAGENT_DEPTH ≥ 1` (set on every child) makes
  the factory return no tools — subagents can never nest.
- **Timeouts**: 10 minutes per child by default (`KISO_SUBAGENT_TIMEOUT_MS`
  overrides); a timeout or the parent run's abort SIGKILLs the child's
  whole process group.
- **Provider credentials deliberately pass down** with the parent's
  environment — the difference from the shell tool (#7): shell runs
  arbitrary commands (stripped by default); delegate is a CONTROLLED spawn
  the human just approved.
- **Approval: no auto-allow.** `delegate` falls in the ask tier — a human
  sees every delegation and can deny it.

## Skills — two-tier progressive skill loading

**Ships built-in in the CLI** — skills load at startup, no install step.
`extensions/skills` is the official extension's source: self-host or
customize by copying `dist/kiso-skills.mjs` into `~/.kiso/extensions/`
(a user copy shadows the built-in, loudly):

```
cd extensions/skills && npm install && npm run build   # only to self-host/customize
cp dist/kiso-skills.mjs ~/.kiso/extensions/
```

A skill is a directory with a `SKILL.md` under `$KISO_SKILLS_DIR`
(default `~/.kiso/skills`), e.g. `~/.kiso/skills/review/SKILL.md`:

```markdown
---
name: review
description: a review checklist for pull requests
---

# Review checklist

... the skill body ...
```

- **Tier 1 — resident index.** Every skill's frontmatter (a `---` wrapped
  YAML subset; only `name`/`description` are read — no dependency, no
  parser) becomes one line of the system prompt, sorted by directory name:
  `Available skills (load with read_skill):` followed by one
  `- <name>: <description>` per skill. The index has a 3,000-character
  budget: over it, every name stays and the descriptions are cut to one
  common length (short ones stay whole), down to names only if it must —
  a skill is never dropped from the index (ADR-0033 Amendment 2). A broken entry (no frontmatter, no
  description, a broken link, a duplicate name) is skipped — a soft
  failure, like the MCP bridge — and reported to you in `/skills` and the
  reload line, not in the model's prompt; `read_skill` names the reason if
  the model asks for that skill. No valid skill → an empty extension,
  never an error.
- **Tier 2 — on demand.** The `read_skill` tool returns the `SKILL.md`
  (capped at 32KB with a truncation note) — its body alone when the
  frontmatter holds only `name`/`description`/`user-invocable`, which the
  index already carries; any other key keeps the whole file as written; an unknown name is an honest,
  actionable error listing the installed skills.
- **Tier 3 — a skill's own files, through read_skill.** Files other than
  `SKILL.md` are NOT auto-loaded. When the body names one
  (`references/forms.md`, `scripts/fill.py`), the model reads it with
  `read_skill {name, file}`, by its path relative to the skill's directory
  and confined to it: no absolute path, no `..`, no symlink out, regular
  files only. A script comes back as text; running it is shell's business.
  read_file stays bounded to the workspace (ADR-0033 Amendment 1).
- **Compatible with the common skill format.** The other agents that read
  skills use the same frontmatter shape; the name/description subset
  parses them as-is — drop such a skill directory into `~/.kiso/skills/`
  and it works.
- **Approval:** `read_skill` reads user-installed local docs — the
  safe-defaults example allows it (read_file trust); everything else
  about skills is plain file access governed by the existing policy.
- **A name found twice** resolves to its first occurrence (root order,
  then directory-name order within each root); the later one joins the
  broken skills (in `/skills`) instead of sitting in the index as a
  skill `read_skill` could never serve.
- **A host chooses the skills.** `createSkillsExtension({ roots, include })`:
  `roots` replaces the default scan, in order; `include(entry)` filters
  the one list that the index, `read_skill`, the catalog and the count
  are built from. The CLI passes neither.

## Ask — the model puts a real choice to you

**Ships built-in in the CLI, on an interactive terminal only.** The
model can stop guessing and ask: `ask_user` carries 1-4 questions in one
call, each with 2-4 options and optional one-line descriptions, single
or multi select.

```text
│ which bundler? ‹ 1/2 ›
│ bundler
─ pick one ─
│  1 ◉ vite — fast dev server
│  2   esbuild — one binary
│  t   type your own answer
│ 1-4 pick · t type · esc decline
└
```

- **The keys.** Digits pick (a single-select question answers and moves
  on; a multi-select one toggles and waits for enter), space selects at
  the cursor without committing, ↑↓ move it, ← walks back a question,
  `t` opens a free-form answer line, and esc declines.
- **A decline is an outcome, not silence.** The result names every
  question that went unanswered, options included — the model learns
  that you chose not to choose, which is different from not being asked.
- **A host supplies its own panel.** `createAskExtension(ui)` takes the
  bridge; `ui.ask(spec, signal, ctx)` receives `ctx = { sessionId, callId }`
  from the tool context, so a host serving many sessions from one runtime
  can route each question to the session that asked it.
- **The answers are durable facts.** They ride the ordinary
  `tool_result` of an ordinary tool call, so **an answered question is
  never asked again — including across `kill -9`**. A question that was
  interrupted before you answered it is surfaced on the next `kiso
  resume` for an explicit re-ask — on a terminal a panel that quotes the
  question and asks `ask it again?` (`1 ask it again` · `2 drop it`) —
  because an unanswered question is not a side effect that may have
  applied.
- **No new durable machinery.** No new event kinds, no per-keystroke
  persistence: a crash re-presents the whole call rather than a
  half-filled form.
- **Approval:** `ask_user` is allowed by the ask extension itself —
  requiring approval to ask a question would put two panels in front of
  one decision, and the panel can already be declined. A user
  extension's deny and plan mode's read-only refusal still win.

## Web search — off unless you turn it on

One tool, `web_search`, backed by DeepSeek's Search API or by a ChatGPT
sign-in (below). It loads only when
the user config names it and its key is there. With no variable named, the
key is the one stored for DeepSeek (`kiso login deepseek`, or a DeepSeek
model added in the app); with one named, that variable alone. Neither
falls back to the other, and the chat's own model never chooses the key:

```json
"webSearch": { "provider": "deepseek" }
"webSearch": { "provider": "deepseek", "apiKeyEnv": "DEEPSEEK_API_KEY" }
```

The opening says `web search: DeepSeek`, or
`web search: DEEPSEEK_API_KEY is not set — not loaded`, or with no
variable named and no stored key
`` web search: no DeepSeek key — run `kiso login deepseek` — not loaded ``.
An app opened from the Dock has no shell variables, so there the stored
key is the one that works. A project config may not set it. The key is a DeepSeek platform key with a balance, and its
variable is kept from every shell command. Turning it on is the consent: a
search does not ask, in any mode; a deny from another extension still wins.
DeepSeek learns the query, the account, the time and the machine's public
address, and a query can carry project context.

`"webSearch": { "provider": "chatgpt" }` searches with the ChatGPT sign-in
instead (`apiKeyEnv` is refused there). The opening says
`web search: ChatGPT`, or
`` web search: not signed in to ChatGPT — run `kiso login chatgpt` — not loaded ``.
Each search asks the sign-in for a fresh token, sent to `chatgpt.com`
alone and never kept. It runs on one fixed model (`gpt-6.1-terra`, low
effort) whatever the chat uses, and counts against the plan's usage
allowance. The answer is ChatGPT's summaries, framed as such: only lines
citing a page the search returned are kept, uncited text never reaches the
model, and a reply with no search in it is a failure. The limit is 45 s.
The backend (`chatgpt.com/backend-api/codex/responses`) is not a
documented API and may change or stop without notice. OpenAI learns the
query, the account, the time and the machine's public address.

When on, every request carries the tool's definition (668 bytes on an
openai-compat request, the same for both backends). A result is kept only when its address is `http`
or `https`, has no name or password in it and fits in 500 characters whole. One host is reached, no redirect is followed, 15 s,
a 256 KB read cap, an 8 KB result cap, and a query that looks like it
carries a secret is refused before it is sent. The terminal, the web page
and the desktop app read the same entry by the same rule (`webSearchFrom`):
a Work opened after the change has it. The page shows no line about it.
Plan mode refuses it, as it refuses every tool but the reads. Another host
passes `createWebExtension({ provider: "deepseek", apiKey })` from
`@vincemakes/kiso-web-ext`.

## Task — retired in 0.44.0

The task extension (one `task_set` tool, a whole-table plan echoed into
the log) left the default composition in 0.3.0: on 13 consecutive
real-provider sessions it paid its prompt rent on every request and was
never called (findings E5-F1/E5-F2). It stayed opt-in until 0.44.0,
which retires it together with everything that existed only to serve
it — the runtime's `session.assessTasks()` projection and its types, the
terminal's checklist cell, and the verify offer after a plan's last step.

- **Old sessions still resume.** A `task_set` call in an existing log is
  an ordinary tool call and result, and it replays as an ordinary tool
  row. The log format did not change.
- **A copy you keep is a plain user extension.** A `task_set` tool in
  `~/.kiso/extensions/` loads and runs like any other user extension; the
  terminal simply shows its result as a normal tool row. The package's
  last published version is 0.43.0 and it receives no further releases.
- **The generic seams stay.** A tool result tagged `do-not-compact` is
  still never covered by a summary, and `run(input, { source })` still
  records where a turn's input came from — any extension can use both.

## Project-level `.kiso` — trusted by content digest, not by directory

A repo's own `.kiso` directory is a capability surface: cloned code that
executes on your machine the moment you run `kiso chat` in it. Four
artifact kinds are recognized there — `extensions/*.mjs`, `mcp.json`,
`skills/<name>/SKILL.md` and `config.json` — and they share ONE trust gate
(ADR-0037):

- **What the digest covers.** Once a top-level `extensions/*.mjs` exists,
  every file below `extensions/`, at any depth (what an extension imports
  from its own folder runs too); for each skill with a `SKILL.md`, every
  file in that skill's folder (`read_skill` serves them); `mcp.json`;
  `config.json`. A symlink counts as its target path and as what it
  reaches, files and folders alike. The question lists the files that
  load directly one by one and groups the rest (`extensions/lib/  12
  files`, `skills/review/  4 more files`).
- **What it does not cover.** Code an extension imports from OUTSIDE
  `.kiso/extensions` — the project's own source, a `node_modules` above
  it — is not in the digest: covering it honestly would mean following
  every import. Trusting the project trusts what it imports from there,
  as it stands when it loads.
- **A bound.** Past 2,000 files or 64 MiB below `extensions/` and
  `skills/`, or when a file there cannot be read, the project is not
  trusted and nothing loads, with one line that says why — never a
  partial digest. This holds for a project trusted before, too: it is not
  asked and does not load. Move dependencies such as `node_modules` to
  the project's own folder, outside `.kiso` — and know that kiso does not
  check what an extension imports from there, nor a script that
  `mcp.json` starts.

- **First discovery.** The CLI lists every artifact (file name + digest
  short prefix) and asks once — on a terminal a panel, `trust this
  project?` with the files quoted (`1 trust it` · `2 not now`); without
  one, `trust this project's .kiso? (y/n)`. The
  verdict is recorded in `~/.kiso/trust.jsonl` (append-only,
  `KISO_HOME`-aware).
- **Granted** — the project's extensions load (marked `project:` in the
  banner: `[5 extensions: built-in: mcp, skills, subagent · safe-defaults · project: lint-rules, mcp]`), its
  `mcp.json` merges with your user config (a server name in both is a loud
  startup error), and its skills merge into the skills scan (a skill name
  in both: project wins, one stderr note). A project extension whose name
  collides with a built-in is refused with a loud error — a cloned repo
  must never silently replace the CLI's own behavior.
- **Refused** — nothing loads, and the refusal is sticky: it is never
  re-asked. Re-evaluate by deleting the `trust.jsonl` line for that
  project, or by changing an artifact file.
- **The trust dies with the files.** The digest is a sha256 over the
  sorted paths and contents of everything it covers — `git pull` that changes `.kiso`
  makes you decide again. Same project, same files, same verdict: the
  gate never re-asks.
- **Non-TTY (CI, pipes).** Never asks, never loads — one stderr line
  explains. To pre-grant for CI, run `kiso chat` interactively once in
  the repo, or write the record yourself: a `trust.jsonl` line
  `{"root": "<realpath of <repo>/.kiso>", "digest": "<bundle sha256>", "decision": "granted", "ts": "..."}`.
  There is deliberately NO `KISO_TRUST`-style skip-ask environment
  variable — the gate is not a toggle.
- **Your home is never a project.** When you run kiso in your home
  directory, `<cwd>/.kiso` IS your user-level config directory — discovery
  returns nothing and the gate never runs (discovery#10). A stale
  `trust.jsonl` grant for the home dir is inert and can be left alone.

## The per-request append (0.42.0)

`systemPrompt.append` may be a function. It is evaluated exactly ONCE per
provider attempt, as the request is built (a retry is a new attempt; an
in-band summary reads the last attempt's text), never during a tool, so
text that changes as the run goes — a plan, a stage gate a tool just
opened, a note that depends on the model in force — is seen by the very
next request, while the session's own `systemPrompt` stays byte-stable
for the session's lifetime (it is what the profile digest hashes). The
one evaluation is what the model is sent and what the request trace
records. A function that throws fails the run: it is the product's code.
A function may return `undefined` (0.42.1): no append this attempt and no
separator — `""` is a real, empty append and still joins. Likewise a
session `systemPrompt` of `""` composes as absent: no bare `\n\n` ahead
of the tool table or the appends. Hosts that must send
a prompt identical to another system's byte for byte set
`AgentDefinition.toolTable: "off"`, which withholds the generated
"Tool use:" block entirely; the tool schemas still ride the request.

## A tool that ends the turn (0.42.0)

A tool result may carry the reserved tag `END_TURN` (exported by
`@vincemakes/kiso-core`): `{ content, isError: false, tags: [END_TURN] }`.
Once the batch it belongs to has settled, the loop writes
`terminal { kind: "completed" }` instead of asking the model again, and
the next user input continues the conversation. The check runs at the
head of every turn, from the log, so a run resumed after a crash between
the settled result and the next request completes the same way — with
zero requests. A question to the
person, a product's round cap, a hand-off: the facts a tool used to be
unable to state without an abort. The tag rides the durable
`tool_result` event, so a resumed run honours it too.

## The lexical arguments (0.43.0)

A tool handler receives `ctx.rawInput`: the arguments exactly as the
model streamed them (`{"x":5.0}` keeps its `5.0`), the lexical companion
of the parsed `input` — present when the provider streamed deltas, absent
otherwise. It is not a second argument channel: validation, permission and
execution read the parsed input. The projection carries the same text on
the assistant's tool-use block, for the host; the adapters replay the
canonical stringified input to the provider, not the raw text (0430-B1:
replaying it changed every call's bytes and the release bench read more
requests on that arm); the durable source is the `tool_call_input_delta`
events. ToolContext is
derived from the durable invocation and execution, never from ephemeral
process state: a handler that runs after a crash recovery gets the same
invocation context as a fresh one (`sessionId`, `callId`, `rawInput`),
and `executionId` is the id of the durable execution each path writes.
The same text rides the `onPreTool` and `onPostTool` payloads as
`rawInput` (0.44.0), fresh or recovered, so a host acting at the
pre-tool verdict has it without assembling the stream itself; the
approval chain never receives it — it decides on the parsed call, never
on the lexical form.
