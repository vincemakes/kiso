# Dependencies

Every dependency of `apps/desktop`. A new one is a plan change; the dependency gate compares this list with
`package.json`.

| Package | Why |
|---|---|
| `@vincemakes/kiso-secrets` | what a token looks like, for what the model reads of a page. This repository's own, linked from `packages/secrets`; it needs nothing itself |
| `electron` | the window, the menus, the dialogs, and the process the host runs in |
| `electron-builder` | turns the built files into `Kiso.app`. Used by `npm run app` only. It brings about 240 packages |
| `node-pty` | the terminal's pty (ADR-0068): the person's shell, in main only (`src/terminal/pty.ts`). Its macOS prebuild needs no compiler; its `spawn-helper` comes without its executable bit, which the build sets |
| `@xterm/xterm` | draws the terminal and takes its keys and input method, in the terminal's own page only (`src/terminal/page.ts`) |
| `@xterm/addon-fit` | sizes the terminal to its view |
| `@xterm/addon-web-links` | a plain address in the terminal, opened in the Browser tab on a press with ⌘ |

All are installed in this folder only, from its own lockfile: `apps/desktop` is not one of the root's npm workspaces.
The web app's host (`@vincemakes/kiso-web`) and TypeScript come from the repository's root.
