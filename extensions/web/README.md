# kiso-web-ext

The kiso official web extension: one tool, `web_search`, backed by
DeepSeek's Search API. It is off unless the person turns it on, and off
means it is never constructed: no tool, no prompt text, no byte in any
request.

## Turning it on in the kiso CLI

Add one entry to `~/.kiso/config.json` (the user config; a project config
may not set it). With no variable named, it uses the DeepSeek key kiso has
stored, the one `kiso login deepseek` or adding a DeepSeek model in the app
saves:

```json
"webSearch": { "provider": "deepseek" }
```

Or name a variable, and that variable alone is used:

```json
"webSearch": { "provider": "deepseek", "apiKeyEnv": "DEEPSEEK_API_KEY" }
```

Neither falls back to the other, so which key pays is always the one the
entry says. The stored key is the one saved for DeepSeek itself, whatever
model the chat runs on, and it is sent only to `api.deepseek.com`. An app
opened from the Dock has no shell variables, so there the stored key is
the one that works.

The terminal, the web page and the desktop app all read it. In the
terminal the next session or `/reload` loads it, and the opening says
`web search: DeepSeek`. If the named variable is unset, it says
`web search: DEEPSEEK_API_KEY is not set — not loaded`; with no variable
named and no stored key,
`` web search: no DeepSeek key — run `kiso login deepseek` — not loaded ``.
Either way no tool is loaded. The key is a
DeepSeek platform key with a balance; a named variable is kept out of
every shell command the model runs, and the stored key is never in the
environment, the config or a request to the model.

Turning it on is the consent: a search does not ask, in any mode. A deny
from another extension still wins.

What DeepSeek learns: the query text, the account behind the key, the time
and the machine's public address. A query can carry project context.

## In another host

```js
import { createWebExtension } from "@vincemakes/kiso-web-ext";

const web = createWebExtension({ provider: "deepseek", apiKey: process.env.DEEPSEEK_API_KEY });
```

The host reads the key; the extension reads no file and no environment.
`webSearchFrom(config.webSearch, process.env, () => storedKey)` is the rule
kiso's own hosts use: the extension only when the entry is there and its
key is: the named variable, or with no name the stored key the host reads.

## Limits

One host (`https://api.deepseek.com`), no redirect followed, a 15 s
timeout, a 256 KB read cap and an 8 KB result cap, 1–10 results. A query
that looks like it carries a secret is refused before anything is sent.
The results sit between `<<page …>>` marks: they are the sites' words, not
the person's. A result is kept only when its address is `http` or `https`,
has no name or password in it and fits in 500 characters whole; the rest
are dropped, never cut.
