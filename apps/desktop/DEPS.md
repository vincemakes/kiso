# Dependencies

Every dependency of `apps/desktop`. A new one is a plan change; the dependency gate compares this list with
`package.json`.

| Package | Why |
|---|---|
| `@vincemakes/kiso-secrets` | what a token looks like, for what the model reads of a page. This repository's own, linked from `packages/secrets`; it needs nothing itself |
| `electron` | the window, the menus, the dialogs, and the process the host runs in |
| `electron-builder` | turns the built files into `Kiso.app`. Used by `npm run app` only. It brings about 240 packages |

All are installed in this folder only, from its own lockfile: `apps/desktop` is not one of the root's npm workspaces.
The web app's host (`@vincemakes/kiso-web`) and TypeScript come from the repository's root.
