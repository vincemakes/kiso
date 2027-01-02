# @vincemakes/kiso-browser

The model's browser for an Electron host: the `browser` tool the model is given, the person's and the model's tabs, their in-memory
partitions and proxy, and the rules around outside sites (ADR-0069, ADR-0075). Kiso's desktop app (`apps/desktop`) is its first host.

- `@vincemakes/kiso-browser/host`: the agent host's half. `BrowserTools` gives the model its `browser` tool; `DESCRIPTION` and
  `PARAMETERS` are its definition. Nothing here reaches Electron.
- `@vincemakes/kiso-browser/main`: Electron main's half. `BrowserTabs` holds the tabs and their partitions, `ModelPages` answers the
  tool's calls, and `noCertificate` refuses every client certificate to a site's page.

It depends on `@vincemakes/kiso-secrets` and on the host's own Electron (an optional peer, `>=45.7.0`). It is built against the
Electron types that `apps/desktop` installs, by that app's `build`; the root build does not build it. Its checks and proofs are in
`apps/desktop/scripts`, where the Desktop job runs them.

The package is private for now; how a host sets its own names, and what it must prove before it ships, come with the next PRs of
ADR-0075.
