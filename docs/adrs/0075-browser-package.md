# ADR-0075: The model's browser as a package

> The model's browser leaves the desktop app for `packages/browser` (`@vincemakes/kiso-browser`), so that another Electron host can use
> the same safety code. The desktop app is its first host and reaches it through the same two entries another host gets.

- **Status:** Proposed, 2027-01-02. The owner approved the plan on 2027-01-02 (relayed by the leader), with the size budgets below.
  Merging the PR that adds this file accepts it. That PR is PR 1, the move: no behaviour changes.
- **Layer:** `packages/browser` (new; the files moved from `apps/desktop/src/browser/`), `apps/desktop` (imports, its gates, its build).
  No change in `core`, `runtime`, `protocol`, `server`, `client`, `apps/web` or `apps/cli`. Nothing the model sees changes: every
  sentence, the tool's description and its schema are the same bytes.
- **Companions:** ADR-0069 (the model's browser on outside sites), ADR-0070 (the hardened app), ADR-0030 (official packages in the
  repository's workspaces).
- **Narrows:** ADR-0069's Layer line puts the policy, tabs, pages, tool and proxy in `apps/desktop`. They are in `packages/browser` now,
  and the desktop app imports them. ADR-0069's "no new dependency" still holds for third-party code: the package depends only on
  `@vincemakes/kiso-secrets`, ours, and on Electron as an optional peer.

## 1. What moves, what stays

17 files (3,298 lines) move with `git mv`, their contents unchanged but for four import lines: `acts`, `lease`, `live`, `outline`,
`outside`, `owner`, `pages`, `policy`, `proxy`, `record`, `redact`, `script`, `stakes`, `steps`, `tabs`, `tool`, `using`.

Three files stay in `apps/desktop/src/browser/`, because they are Kiso's own page door: `bridge.ts` (the one `ipcMain` door from Kiso's
page, which also serves the terminals and the computer tool), `calls.ts` (that page's IPC contract) and `annotate.ts` (the person's
comments on a page). Another host has its own pane and writes its own door.

The three imports that reached outside the folder are cut:

| Import | Cut |
|---|---|
| `../terminal/view.js` | only `bridge.ts` had it, and it stays |
| `../computer/use.js` | only `calls.ts` had it, and it stays. The browser's own tab events, `Rect`, `Go` and `Owner` (without `"terminal"`) are in the package's `events.ts`; `calls.ts` widens the union with the terminal's, the computer tool's and the window's |
| `@vincemakes/kiso-web/dist/main/env.js` (types) | these types were declared by the app (`src/kiso-web.d.ts`), never by kiso-web. `BrowserWork`, `ToolContext`, `ToolResult` and `Extension` are the package's `host-types.ts`; the app's declaration of kiso-web's host takes them from there |

## 2. The two entries

- `@vincemakes/kiso-browser/host`: the agent host's half, the `browser` tool (`BrowserTools`, `DESCRIPTION`, `PARAMETERS`) and the types
  it is given and says. Nothing it imports reaches Electron; a gate follows its imports.
- `@vincemakes/kiso-browser/main`: Electron main's half, the tabs, the model's pages, the client-certificate refusal, and what Kiso's own
  files use of it (`plain` and `stakes` for the computer tool; the cleaning `annotate.ts` uses).

The `exports` map names these two only, and the desktop app's gate allows these two specifiers and no path inside the package. The
package's checks and proofs stay in `apps/desktop/scripts`, where the Desktop job runs them, and import the built files directly.

In PR 1 the entries export what the desktop app used before. PR 2 narrows `./main` to one `openBrowser(options)`, with the classes as
types only, and takes the names a host sets (the product, the pane, the partition prefixes). Every sentence stays fixed in the package;
a host changes only those names in them. No option loosens a safety rule. PR 3 makes the package public, and its README says that a
host must pass the approval-chain cases of `apps/desktop/scripts/checks/tool.mjs` before it ships.

## 3. Electron, the build, the release train

- Electron is an optional peer (`>=45.7.0`). npm does not install an optional peer, so the root install still brings no Electron, and
  no `package.json` but the app's names it as a dependency (both held by `apps/desktop/scripts/gates.mjs`).
- The package is built against the Electron types the app installs, by the app's `build` and `typecheck` (and by `npm run app`), in the
  Desktop job, the one job that installs Electron. The root `npm run build` does not build it. The built `.d.ts` files import
  Electron's types, which a host's own Electron answers.
- The package is a root workspace (`packages/*`), so `npm run app` packs it as npm users get it, like the other kiso packages. It was
  `private` until PR 3 (§7); nothing is published to npm without the owner's word at that time.
- Lockstep version `0.63.0`, like every kiso package.

## 4. Size

From 2027-01-02, owner-approved: `apps/desktop/src` 3,650 lines and `packages/browser/src` 3,500, 7,150 together (was 7,000 for the
app alone). Both are counted by `apps/desktop/scripts/gates.mjs`, each file under 400. After PR 1: 3,618 and 3,359.

## 5. Proved (PR 1)

- `git diff -M` shows the 17 files as renames.
- Each moved file's compiled JavaScript is byte for byte what the app built from the same file before the move.
- Every string, template and regular-expression literal of the 17 files (1,403), and the tool's description, schema and exports, are
  the same before and after.
- Every existing check (`npm test`) and proof (`npm run proofs`, and the same proofs on the built app) runs against the moved code.

## 6. The names (PR 2)

- A host sets three kinds of name and nothing else: the product's, in the sentences the model reads; the pane's, where the person
  takes the model's page; and the four in-memory partitions'. `packages/browser/src/names.ts` holds them, set once a process: by
  `openBrowser` in main, all of them; by `new BrowserTools(tell, { product })` in the agent host, the product's. A sentence said before
  they are set throws, and there are no defaults, so no host speaks with Kiso's words. Setting one again to another value throws; a
  partition starting with `persist:`, or one starting with another's, is refused, so sign-ins stay in memory and the person's tab is
  never a conversation's.
- Kiso passes `Kiso`, `the Browser tab` and `kiso-person`, `kiso-output-`, `kiso-agent-`, `kiso-site-`
  (`apps/desktop/src/browser/names.ts`). Every sentence is then the same bytes as before the package: 26 literals change, each to a
  template that says the name where it said `Kiso`, `kiso` or `the Browser tab`, and nothing else changes
  (`apps/desktop/scripts/checks/names.mjs`, and a comparison of every literal with 30a984b1 in the PR).
- `openBrowser(options)` makes the tabs and, when `model`, the model's pages, and installs the client-certificate refusal once. Kiso
  installed that refusal when main started; it is installed now when the window's tabs are made. Before that no page of Kiso's exists
  and main makes no request through Chromium, so nothing a certificate could be asked for happens in between.
- `./main` exports the classes as types only. What else it gives as values is pinned (`packages/browser/main-surface.json`,
  `host-surface.json`, checked by the app's gates): `isSite`, `waitsOn`, `plain` and `stakes`, and, in one group, the five helpers a host
  reads a page of its own with (`cleaner`, `keptAddress`, `inTime`, `READ_FIELDS`, `secretsIn`), so that whatever a host shows or
  sends of a page is cleaned the way the model's reading is. Kiso's `annotate.ts` stays in the app and uses them (the leader, 2027-01-02).
- `PARAMETERS` is pinned literally beside `DESCRIPTION` (`checks/tool.mjs`).

## 7. Publication (PR 3)

- The package is no longer `private`: the 21st package of the lockstep, published with the others on the owner's word at a release,
  never before. Its manifest marks it as built by the Desktop job (`"kiso": { "builtBy": "apps/desktop" }`).
- `scripts/publishable-packages.mjs` still lists it; with `--root-built` (the packed smokes of the terminal and the web host, which
  neither need it) it leaves it out. `scripts/pack-check.mjs` checks its tarball in the Desktop job (`--desktop-built`, run by the app's
  gates), and says so when it leaves it to that job; the manifests' marks and its list must agree. A release builds `apps/desktop`
  before it packs; a pack or publish from a tree where it did not is refused by the package's `prepack` (`check-built.mjs`), so an
  empty or stale `dist/` is never shipped.
- Its README says what a host must do that the package cannot: call `openBrowser` before any page or Chromium request, keep the
  tool's asks through its own approval chain (and pass the approval-chain cases of `apps/desktop/scripts/checks/tool.mjs` before it
  ships), and give the tabs its own ports.

## 8. Not in this decision

Lasting sign-ins: they need a `persist:` partition shared across conversations, which would reverse ADR-0069 §5, and a signed app with
the cookie-encryption fuse (ADR-0070). They wait for team signing and a decision of their own. The computer tool stays in the app.
