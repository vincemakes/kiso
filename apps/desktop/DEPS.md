# Dependencies

Every dependency of `apps/desktop`. A new one is a plan change; the dependency gate compares this list with
`package.json`.

| Package | Why |
|---|---|
| `@vincemakes/kiso-browser` | the model's browser: the `browser` tool, the tabs, their partitions and proxy (ADR-0075). This repository's own, linked from `packages/browser`; it needs `@vincemakes/kiso-secrets` and the app's Electron, and nothing else |
| `@vincemakes/kiso-secrets` | what a token looks like, for what the model reads of a page. This repository's own, linked from `packages/secrets`; it needs nothing itself |
| `electron` | the window, the menus, the dialogs, and the process the host runs in |
| `electron-builder` | turns the built files into `Kiso.app`. Used by `npm run app` only. It brings about 240 packages |
| `node-pty` | the terminal's pty (ADR-0068): the person's shell, in main only (`src/terminal/pty.ts`). Its macOS prebuild needs no compiler; its `spawn-helper` comes without its executable bit, which the build sets |
| `@xterm/xterm` | draws the terminal and takes its keys and input method, in the terminal's own page only (`src/terminal/page.ts`) |
| `@xterm/addon-fit` | sizes the terminal to its view |
| `@xterm/addon-web-links` | a plain address in the terminal, opened in the Browser tab on a press with ⌘ |

Not an npm package, and so not in `package.json`: **Node 22.24.0** for Apple silicon, from nodejs.org, pinned by version and SHA-256 in
`scripts/app.mjs` and checked to be signed by its publisher (team HX7739G8FX). The packaged app carries it as
`Contents/Helpers/kiso-node`, signed with the app, to run the background tasks' runner, since the app's Electron cannot run as Node
(ADR-0070). It is downloaded by `npm run app` only, once, into `~/Library/Caches/kiso-desktop`.

All are installed in this folder only, from its own lockfile: `apps/desktop` is not one of the root's npm workspaces.
The web app's host (`@vincemakes/kiso-web`) and TypeScript come from the repository's root.
