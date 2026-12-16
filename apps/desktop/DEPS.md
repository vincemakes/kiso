# Dependencies

Every dependency of `apps/desktop`. A new one is a plan change; the dependency gate compares this list with
`package.json`.

| Package | Why |
|---|---|
| `electron` | the window, the menus, the dialogs, and the process the host runs in |
| `electron-builder` | turns the built files into `Kiso.app`. Used by `npm run app` only. It brings about 240 packages |

Both are installed in this folder only, from its own lockfile: `apps/desktop` is not one of the root's npm workspaces.
The web app's host (`@vincemakes/kiso-web`) and TypeScript come from the repository's root.
