# Kiso for macOS

A window around [kiso web](../web): the same page and the same host, with a Mac app's menus, folder dialog, notifications and
Dock icon. It works on the same conversations, settings and sign-ins as the terminal and `kiso web`, at the same time as them.

How it looks, and why, is in [DESIGN.md](DESIGN.md); a change to the look changes that file too.

The app has a version of its own, from 0.1.0 (`package.json` here). It carries one exact agent, the kiso packages of the tree it was
built from, which have the version all of kiso's npm packages share; an npm upgrade does not change it. About Kiso shows both. A
release of the agent (`vX.Y.Z`) does not touch the app's number; a release of the app is tagged `desktop-vX.Y.Z`.

Tagged as `desktop-v0.1.0`, with no binary attached. Apple silicon only, signed ad hoc, so it is for the machine it was built on.

## Build the app

```sh
npm ci && npm run build            # at the top of the repository
cd apps/desktop && npm ci && npm run app
open release/mac-arm64/Kiso.app
```

A copy that was downloaded or sent is stopped by macOS, since no Apple developer signed it: build it where it is used.

## How it works

| Process | What it does |
|---|---|
| main (`src/main.ts`) | the window, the menus, the dialogs; starts, restarts and stops the host |
| host (`src/host-process.ts`) | the web app's host, imported from `apps/web`, at `http://127.0.0.1:4377` (`kiso web` has 4317). `KISO_DESKTOP_PORT` names another port; when it is taken, any free one is used |
| page | sandboxed, with no Node: it talks to the host over HTTP, like any browser. Its preload (`src/preload.cts`) gives it two things: where a dropped file is, and the calls of its page tab, each checked by main |
| sites (`src/browser/`) | a page tab of the Workbench is a real browser view, with no preload, in a partition kept in memory and apart from Kiso's own page; Kiso's own host is refused to it. `KISO_DESKTOP_VIEW=0` turns this off: a page tab is then a sandboxed frame, for addresses on this computer only |
| the model's pages (`src/browser/tool.ts` in the host, `pages.ts` in main) | off unless the app is started with `KISO_DESKTOP_BROWSER=1`, and not finished. The model gets a `browser` tool that opens an HTML file of the folder or a local server, looks at it, clicks, types, presses keys, scrolls and goes back in it, runs a script in it and closes it. An action is checked against the snapshot it names and refused when the page changed under it (`acts.ts`); a tab's calls go one at a time (`lease.ts`). An action asks as a look does, except on a port the person allowed only to be looked at: there the first click, typing or key asks again (`using.ts`). A script asks whenever a shell command would. The conversation's Workbench gets a tab for each of its pages, beside the others: in front, it shows the model's own page, live and drawn smaller, with Kiso's edge and pointer over it and never in the model's picture; Take over, or a click or a key in it, gives it to you, and the model waits until you return it, Stop, or the page closes (`live.ts`). Twelve pages at most are open over all conversations. Its tabs stand in a window that is never shown, in a partition for each conversation; they reach only that file's server, servers the conversation's own commands run or left running, and ports you allowed; in Full access, any other port of this computer without a question, until it is left. Kiso's own address and the internet are refused always. Passwords, codes, card fields and what looks like a token are taken out of what the model reads (`redact.ts`), as well as that can be done; the picture is not cleaned |
| background tasks | plain processes of their own. They go on when the app quits or is killed |

- **Closing the window** hides it; runs go on. **Quitting** asks first while a run is going, then stops it as the page's Stop does.
- **The host crashes:** it is started again at the same address and the page reconnects. After five times in a minute you are asked.
- **Environment:** opened from Finder, the app asks your login shell for its environment once (five seconds at most), so that commands
  see the `PATH` and the keys your terminal has. The values are never logged.
- **Notifications** are on from the first launch; Settings turns them off. macOS asks once whether to allow them.
- **Light and dark** follow the Mac, or the choice in the page's Settings. The app reads that choice from a cookie of the page's, the one
  thing it learns from it.
- What the host prints is in `~/Library/Logs/Kiso/host.log`.

## Develop

`npm run build && npm start` runs the app from the build. `npm run gates` checks the size (2,400 lines), the imports and that
nothing outside this folder installs Electron. `npm run proofs` drives the real app; it opens windows, so run it on a machine nobody
is using. `KISO_DESKTOP_APP=<path to Kiso.app>` proves a packaged one.
