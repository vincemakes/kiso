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

The package is private for now. What a host must prove before it ships comes with its publication (ADR-0075, PR 3).
