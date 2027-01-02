<div align="center">

**English** · [简体中文](README.zh.md)

<picture><source media="(prefers-color-scheme: dark)" srcset="assets/readme/lockup-dark.png"><img src="assets/readme/lockup-light.png" height="44" alt="kiso"></picture>

### Hand over the work. Kiso sees it through.

An open-source agent that works on your own computer, with the model you choose.<br>
In the terminal and the browser, and from your phone.

<sub><b>v0.64.0</b> · Node ≥ 22 · macOS and Linux</sub>

[![npm](https://img.shields.io/npm/v/@vincemakes/kiso-code?label=npm&style=flat-square&color=4b5160)](https://www.npmjs.com/package/@vincemakes/kiso-code) [![CI](https://img.shields.io/github/actions/workflow/status/vincemakes/kiso/ci.yml?branch=main&label=CI&style=flat-square&color=4b5160)](https://github.com/vincemakes/kiso/actions/workflows/ci.yml) [![License](https://img.shields.io/badge/license-MIT-4b5160?style=flat-square)](LICENSE)

<picture><source media="(prefers-color-scheme: dark)" srcset="assets/readme/hero-dark.webp"><img src="assets/readme/hero-light.webp" width="100%" alt="Kiso in a browser window, in a terminal and on a phone: one project, its conversation, the steps it ran and its answer"></picture>

**[Install](#install)** &nbsp;·&nbsp; **[Docs](#documentation)** &nbsp;·&nbsp; **[kiso.work](https://kiso.work)**

</div>

## Install

**Terminal.** macOS and Linux, Node 22 or later.

```bash
npm install -g @vincemakes/kiso-code
```

**Browser.** The app in these pictures, on this computer only. More in [docs/web.md](docs/web.md).

```bash
npm install -g @vincemakes/kiso-web
kiso web
```

**Mac app** · *soon.* The same app in its own window, for Apple silicon. Until it is signed, [build it from source](apps/desktop/README.md).

**Phone.** The browser app, laid out for touch. Reach it from your phone with `kiso web --remote` behind `tailscale serve`: [how](docs/web-remote.md).

Then connect a model and start in a project folder:

```bash
kiso login deepseek      # or anthropic / openai / zai
kiso login chatgpt       # a ChatGPT subscription: a browser sign-in, no key
kiso login --endpoint https://gateway.example/v1   # a gateway: its key, sent to it alone
kiso
```

<sub>Or try it without installing: `npx @vincemakes/kiso-code`. The first run needs no key: it plays a short scripted demo, so you see the shape before anything is spent. Keys never go in the config file; profiles, effort levels and every other option are in [docs/configuration.md](docs/configuration.md).</sub>

<sub>Not yet: Windows, or a cloud agent that works while your computer is off.</sub>

<br>

<div align="center">

### Every change, in plain sight.

Files, diffs and commits sit beside the conversation.<br>Every step says what it ran and how it ended.

<picture><source media="(prefers-color-scheme: dark)" srcset="assets/readme/changes-dark.webp"><img src="assets/readme/changes-light.webp" width="100%" alt="Kiso in the browser: the conversation on the left, and beside it the diff of one changed file, src/report.js"></picture>

<br>

### Kill it. It carries on.

A crash, a closed laptop, a `kill -9`: `kiso resume` continues from the committed prefix on disk.<br>A reply still streaming when it died is regenerated; a command whose outcome is unknown goes to a human, never silently repeated.

<picture><source media="(prefers-color-scheme: dark)" srcset="assets/readme/resume-dark.webp"><img src="assets/readme/resume-light.webp" width="100%" alt="Kiso after a restart: a card says it stopped while npm run migrate was running, so it may or may not have finished, with Run it again and Skip it"></picture>

<br>

### Any model you have.

DeepSeek, Claude, GPT, Z.ai, a ChatGPT subscription or your own gateway.<br>Pick one per conversation, and how hard it thinks.

<picture><source media="(prefers-color-scheme: dark)" srcset="assets/readme/models-dark.webp"><img src="assets/readme/models-light.webp" width="100%" alt="The model menu in Kiso, listing a DeepSeek, a Claude and a GLM model"></picture>

<br>

### Answer it from your phone.

Follow a run, approve, send or stop.<br>A conversation moves between terminal, browser and phone between turns.

<picture><source media="(prefers-color-scheme: dark)" srcset="assets/readme/phone-dark.webp"><img src="assets/readme/phone-light.webp" width="100%" alt="Two phones: one shows a conversation in Kiso, the other the list of projects and their conversations"></picture>

</div>

<br>

## And the rest

- **You see where it goes.** Every turn ends with its input, output, cache hits and speed; every session is a JSONL log you can read. [Usage](docs/usage.md)
- **Long tasks don't overflow.** Past half the window (at most 400K) it compacts before the next request. [Context](docs/context.md)
- **Tell it once.** "From now on…" becomes a short note for that project, kept outside the repository. [Memory](docs/features.md#it-remembers-what-you-told-it-about-a-project)
- **Long commands keep running** as background tasks, never killed; the model is told when they end. [Tasks](docs/features.md#background-tasks)
- **Asks first.** Four approval modes; a destructive command aimed at your home, the workspace root or its `.git` is refused in every mode. [Modes](docs/features.md#approval-modes)
- **Plain-file extensions.** An `.mjs` file, no build step; MCP, skills and subagents are built in. [Extensions](docs/extensions.md)
- **Works talk to each other** in kiso web: one finds another, writes to it, or starts a new one. [Sessions](docs/web-sessions.md)
- **Small and readable.** A kernel capped at 2,200 lines (2,128 of 2,200 today), a JSONL log per session, and 60 ADRs, each with why. [Design](docs/architecture.md)
- **Measured.** Each minor release (0.x.0) is benched against the one before it, paired, on the same route. [Bench](bench/README.md)

`?` shows the keys in a session and `/help` lists the commands. `ctrl+v` attaches the clipboard image on macOS; elsewhere, put the image's path in your message. All of it: [docs/cli.md](docs/cli.md).

<details>
<summary><b>Approvals and credentials, exactly</b></summary>

<br>

A mode is one voice in a `deny > allow > ask` chain, so a saved "don't ask again" rule still allows under any mode: switching modes is not a revocation. The rules live in `~/.kiso/extensions/dont-ask-again.mjs`; delete one to be asked again. The four modes and the floor: [docs/features.md](docs/features.md#approval-modes).

**Which children are stripped.** The two a model can cause to run — the shell tool and an MCP server started over stdio — lose provider credentials: the known key variables, anything ending `_API_KEY` or `_AUTH_TOKEN`, and every variable a profile names in `apiKeyEnv`. NOT stripped: a subagent's child (it is kiso itself and must reach the model) and the programs you start yourself (`$EDITOR`, the sign-in browser, `kiso update`), which inherit your environment.

</details>

## Using it

The agent is built on `@vincemakes/kiso-runtime`: a durable, append-only session store, an agent factory and a typed event stream.

```ts
import { defineTool } from "@vincemakes/kiso-core";
import { createAgent, SessionStore } from "@vincemakes/kiso-runtime";
import { createAnthropicAdapter } from "@vincemakes/kiso-provider-anthropic";
import Anthropic from "@anthropic-ai/sdk";

const agent = createAgent({
  model: "claude-sonnet-5",
  tools: [
    defineTool({
      name: "add",
      description: "Add two numbers",
      parameters: { type: "object", properties: { a: { type: "number" }, b: { type: "number" } }, required: ["a", "b"], additionalProperties: false },
      execute: async ({ a, b }) => ({ content: String(a + b), isError: false }),
    }),
  ],
  store: new SessionStore("./sessions"),          // append-only JSONL
  adapter: createAnthropicAdapter(new Anthropic()),
});

const session = await agent.session({ id: "demo" });
for await (const ev of session.run("What is 2+3?")) {
  switch (ev.type) {
    case "text_delta": process.stdout.write(ev.text); break;
    case "terminal": console.log("\n", ev.outcome.kind); break;
  }
}
```

Getting started with the SDK: [docs/getting-started.md](docs/getting-started.md).

## Documentation

| | |
|---|---|
| Start | [cli-quickstart.md](docs/cli-quickstart.md) · [getting-started.md](docs/getting-started.md) |
| Use | [features.md](docs/features.md) · [web.md](docs/web.md) · [web-remote.md](docs/web-remote.md) · [web-sessions.md](docs/web-sessions.md) |
| Reference | [cli.md](docs/cli.md) · [configuration.md](docs/configuration.md) · [extensions.md](docs/extensions.md) · [sdk.md](docs/sdk.md) |
| Design | [durability.md](docs/durability.md) · [context.md](docs/context.md) · [architecture.md](docs/architecture.md) · [kernel-rule.md](docs/kernel-rule.md) · [ADRs](docs/adrs/README.md) |
| Status | [status.md](docs/status.md) · [bench/README.md](bench/README.md) |

## License

MIT
