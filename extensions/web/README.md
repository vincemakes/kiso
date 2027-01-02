# kiso-web-ext

The kiso official web extension: one tool, `web_search`, backed by
DeepSeek's Search API. It is off unless the person turns it on, and off
means it is never constructed: no tool, no prompt text, no byte in any
request.

## Turning it on in the kiso CLI

Add one entry to `~/.kiso/config.json` (the user config; a project config
may not set it) and set the variable it names:

```json
"webSearch": { "provider": "deepseek", "apiKeyEnv": "DEEPSEEK_API_KEY" }
```

The terminal, the web page and the desktop app all read it. In the
terminal the next session or `/reload` loads it, and the opening says
`web search: DeepSeek`. If the variable is unset, it says
`web search: DEEPSEEK_API_KEY is not set — not loaded` and no tool is
loaded. The key is a DeepSeek platform key with a balance; the variable is
kept out of every shell command the model runs.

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
`webSearchFrom(config.webSearch, process.env)` is the rule kiso's own hosts
use: the extension only when the entry is there and its variable is set.

## Limits

One host (`https://api.deepseek.com`), no redirect followed, a 15 s
timeout, a 256 KB read cap and an 8 KB result cap, 1–10 results. A query
that looks like it carries a secret is refused before anything is sent.
The results sit between `<<page …>>` marks: they are the sites' words, not
the person's.
