# What kiso does

The features the front page names in one line each, in full. Keys, commands and the status row are in [cli.md](cli.md).

## It picks up where it left off

After a crash, a `kill -9` or a closed terminal, `kiso resume` continues from the durable committed prefix: generation still streaming when it died is regenerated, and a side effect whose outcome is unknown goes to a human rather than being repeated. In kiso web, the page offers the same choice the moment the host is back.

## Long tasks don't overflow

Past half the window (at most 400K), kiso compacts before the next request, and each new summary replaces the last instead of piling up. `/context` shows what fills the window, and `/autocompact` moves the point.

## It remembers what you told it about a project

Say something that outlives the task ("findings are all in /srv/doc", "from now on run the tests before a push", "remember this") and kiso saves a short note for that repository. The next session there, in any worktree of it, starts with the list and reads a note when it matters. Saving does not ask; kiso says so in one line.

Notes are plain Markdown files outside the repository, at most 40 of 600 characters each. `kiso memory` lists them and `kiso memory forget <name>` removes one; kiso web shows them under Memory, where you can edit or delete one. kiso saves only what you said, never what it inferred.

## Background tasks

A command still running after its wait is never killed: it becomes a background task, the model is told when it ends, and you can watch or stop it from the status row or the rail.

## Approval modes

`/mode` or `shift+tab` switches; the status row always names the mode.

| mode | does |
|---|---|
| `default` | reads and read-only shell run; writes, edits and other shell ask |
| `accept-edits` | `default`, and edits run too (except into `.git/` or `.kiso/`) |
| `plan` | reads only; everything else is refused |
| `full-access` | everything runs without asking — a user deny and the floor still hold |

A mode is one voice in a `deny > allow > ask` chain, so a saved "don't ask again" rule still allows under any mode: switching modes is not a revocation. The rules live in `~/.kiso/extensions/dont-ask-again.mjs`; delete one to be asked again. In every mode, full access included, a destructive command aimed at what cannot be recovered — `/`, your home directory, the workspace root, its `.git`, `~/.ssh` and the like — is refused. The full rules: [cli.md](cli.md).

## Extensions

An extension is a plain `.mjs` file — no build step. Five ship built in: MCP, skills, subagents, ask and task. Writing your own: [extensions.md](extensions.md).

**Which children are stripped.** The two a model can cause to run — the shell tool and an MCP server started over stdio — lose provider credentials: the known key variables, anything ending `_API_KEY` or `_AUTH_TOKEN`, and every variable a profile names in `apiKeyEnv`. NOT stripped: a subagent's child (it is kiso itself and must reach the model) and the programs you start yourself (`$EDITOR`, the sign-in browser, `kiso update`), which inherit your environment.

## Under the hood

- **Small and inspectable.** The kernel is capped at 2,200 lines; a session is a JSONL log you can read; every design decision is an [ADR](adrs/README.md), with why, and when to overturn it.
- **Measured.** Each minor release (0.x.0) is benched against the one before it, paired, on the same route; the numbers are in [bench/README.md](../bench/README.md).

Keys, commands and the status row: [cli.md](cli.md). `?` shows the keys in a session and `/help` lists the commands. `ctrl+v` attaches the clipboard image on macOS; elsewhere, put the image's path in your message.
