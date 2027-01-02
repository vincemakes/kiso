# @vincemakes/kiso-browser

The model's browser for an Electron host: the `browser` tool the model is given, the person's and the model's tabs, their in-memory
partitions and proxy, and the rules around outside sites (ADR-0069, ADR-0075). Kiso's desktop app (`apps/desktop`) is its first host.

- `@vincemakes/kiso-browser/host`: the agent host's half. `new BrowserTools(tell, { product })` gives the model its `browser` tool;
  `DESCRIPTION` and `PARAMETERS` are its definition, fixed. Nothing here reaches Electron.
- `@vincemakes/kiso-browser/main`: Electron main's half. `openBrowser({ window, page, names, ownPorts, hostPid, emit, model })` makes
  the tabs and the model's pages and refuses every client certificate to a site's page. The host's pane drives the tabs it returns.

A host sets names and nothing else: `names.product` (in the sentences the model reads), `names.pane` (where the person takes the
model's page) and `names.partitions` (`person`, and the prefixes `output`, `agent`, `site`, in memory). Each is set once; a sentence
said before they are set throws, so there is no default and no host speaks with another's words. Kiso passes `Kiso`, `the Browser tab`
and `kiso-person`, `kiso-output-`, `kiso-agent-`, `kiso-site-`.

It depends on `@vincemakes/kiso-secrets` and on the host's own Electron (an optional peer, `>=45.7.0`). It is built against the
Electron types that `apps/desktop` installs, by that app's `build`; the root build does not build it. Its checks and proofs are in
`apps/desktop/scripts`, where the Desktop job runs them.

## For hosts

Five things the package cannot do for its host. A host that ships without them loses protections the package seems to give.

**Call `openBrowser` before the host loads any page or makes any request through Chromium** (a page, `net`, `session.fetch`). It is
what installs the refusal of client certificates. Until it runs nothing refuses one, and Electron sends the first certificate of the
person's keychain to any server that asks for one: it names the person and may sign them in, and nobody was asked. Kiso calls it
before its own page loads.

**Keep the tool's asks, through the host's own approval chain.** The tool's approval answers `ask` for what the person must allow: a
new outside site, and a step on an outside site that cannot be taken back (a Delete, a Send, a form), in every mode, Full access too;
and, in every mode but Full access, a port a conversation did not start, a script, and an action on a page the person allowed only to
be looked at. In `plan` it answers `allow` without judging: main still refuses an unasked site or step, but a plain click or typing
runs, so the host's own chain must refuse the tool in `plan` (Kiso's does). The host's chain decides what that answer becomes. A chain whose own rule says `allow` for the tool (a
"full access" tier, say) outranks that `ask` and opens the site with no question; Kiso's Full access tier abstains for `browser` alone
(`apps/cli/src/mode.ts`) for this reason. A card that answers for the person defeats it the same way, and so does one that does not say what the person
allows: the card shows what main named for the call, the `named` entry of the `model` event (`emit`) whose `call` is the call's id,
with its `site` and `name`, and says the step cannot be taken back when `undo` is set; never only "click e12". Before a host ships, it must
pass, through its own chain and its own card, the approval-chain cases of `apps/desktop/scripts/checks/tool.mjs`: above all "an
outside site through the whole chain and main's own judge: asked in Full access as in Default, once; a refusal and plan open nothing"
and "another port asks the person, and only their yes reaches main as one"; in the first, the click on an outside page that is asked in
Full access as in Default.

**Pass every message of the tool to `hear(pages, message, reply)`** (from `./main`), not only the calls: they also carry a Stop, a command that
ended or the conversation leaving Full access, and the conversation's end. Without them a finished conversation keeps its sign-ins,
allowed sites and pages, its ports stay open after Full access, and a stopped step may still run. When the agent host's process dies,
call `pages.endAll()`; at quit, `pages.stop()`. Kiso does all three (`apps/desktop/src/main.ts`).

**Give each conversation a true `BrowserWork`** and call `tools.for(work)` once for it. `heed` must report `"over"` when the
conversation ends and `"ended"`, with its pid, when one of its commands does: the tool tells main of the end (`work-ended`) only when it
hears `"over"`, so a `heed` that reports nothing keeps a finished conversation's sign-ins, sites and pages until the agent process dies.
`commands()` lists that conversation's own processes only, since their servers open to its pages without a question; another
conversation's, or the host's own children, would open unasked. `tier()` is read at each call: it must say the tier of that moment.

**Give the tabs every port of the host's own servers** (`ownPorts`). They are refused under every name, in every partition. An empty
set leaves the host's own server open to the model's tabs, though what the agent host itself listens on is still refused (`hostPid`).

What a host cannot change: the sentences, the tool's description and schema, the request policy, the proxy and its private ranges,
the sign-in hand-over, the fields never typed, the steps asked first, the marks around a site's words, and the cleaning. There is no
option for any of them.

## Building and releasing

The package is built against the Electron types that `apps/desktop` installs, by that app's `build` and `typecheck`, in the Desktop
job: the root build does not build it (its manifest says so: `"kiso": { "builtBy": "apps/desktop" }`). So a release builds it before it
packs: `npm ci && npm run build` at the root, then `npm ci && npm run build` in `apps/desktop`, then the packs. The Desktop job checks
its tarball (`node scripts/pack-check.mjs --desktop-built`); the root's packed smokes leave it out, since neither the terminal nor
the web host needs it. A pack or publish from a tree where that build did not run is refused before npm packs (`prepack`,
`check-built.mjs`): no `dist/`, a module older than its source, or one whose source is gone.
