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

The build downloads Node once (pinned, checked against its published sum and its publisher's signature, kept in
`~/Library/Caches/kiso-desktop`): the background tasks run with it. It signs ad hoc, which needs no secret. To sign with an identity
already in your keychain, name it: `KISO_DESKTOP_SIGN_IDENTITY="Developer ID Application: …" npm run app`. The build never makes or
picks one.

### Hard to borrow

Another program on the Mac must not be able to run its own code as Kiso and so use what you allowed Kiso to do
([ADR-0070](../../docs/adrs/0070-hardened-app.md)). The packaged app:

- cannot run as plain Node, ignores `NODE_OPTIONS`, and opens no debugger (`--inspect`, SIGUSR1): Electron's fuses are set;
- has the hardened runtime: no library from `DYLD_INSERT_LIBRARIES` (while System Integrity Protection is on), no debugger attaching;
- reads its code from one archive, `app.asar`, whose hash is in `Info.plist` under the signature, and checks each file as it reads it.
  A changed file is refused, before start and while it runs. Electron's own fallback app, which runs any script, is not in the bundle;
- ends at once when started with a switch that would let another program drive its page or start its processes
  (`--remote-debugging-port`, `--*-cmd-prefix`, …);
- runs background tasks with its own Node (`Contents/Helpers/kiso-node`, identifier `work.kiso.desktop.node`), which is not Kiso.

One cost: with `NODE_OPTIONS` off, Electron also ignores `NODE_EXTRA_CA_CERTS`. Behind a company proxy whose certificate authority
reaches Kiso only through that variable, the packaged app's requests to the model's provider are refused; `kiso web` and the
development build still read it.

Signed ad hoc, two things stay open, and only a signer with a team closes them: library validation is off (Electron's frameworks have
no team), so a library that code already inside Kiso loads is not checked; and an edited bundle signed again ad hoc has a valid
signature, told apart from the real one only by its hash. Either way an edit breaks the signature the build made, which
`codesign --verify --deep --strict` shows. `node scripts/proofs/hardened.mjs`, with `KISO_DESKTOP_APP` set, tries each way on a built
app; it opens windows.

### Kiso Computer Use

`Contents/Helpers/Kiso Computer Use.app` is the one program that will hold Accessibility and Screen Recording for Kiso, for the model's
`computer` tool ([ADR-0071](../../docs/adrs/0071-computer-helper.md)); Kiso itself holds neither. Nothing starts it unless the app is started with `KISO_DESKTOP_COMPUTER=1`. It
takes one connection, from this Kiso's main as built (it pins every file of the bundle), keeps the apps you grant in its memory only,
and refuses terminals, editors, browsers, System Settings, password managers and wallets whatever it is told. It is one Swift
program that links only the system's libraries. Its engine ([ADR-0072](../../docs/adrs/0072-computer-engine.md)) looks at a window
and clicks, sets values, chooses from menus, types, presses keys and scrolls; a click at a point answers `NOT_BUILT` until the next
part. Signed ad hoc, each new build of Kiso asks for the two permissions again. Its Swift is in `helper/`; `node scripts/helper.mjs <folder>` builds it alone, and
`node scripts/proofs/computer.mjs`, with `KISO_DESKTOP_APP` set, proves it on a built app (it opens windows).

The model's `computer` tool ([ADR-0073](../../docs/adrs/0073-computer-tool.md); `src/computer-tool.ts` in the host, `src/computer/use.ts` in main) is off unless
the app is started with `KISO_DESKTOP_COMPUTER=1`. You allow each app per conversation, to look at it and then to use it, in every mode;
a step whose name may send, remove or pay is asked about first, and a document is opened as a copy, never your own file.

## How it works

| Process | What it does |
|---|---|
| main (`src/main.ts`) | the window, the menus, the dialogs; starts, restarts and stops the host |
| host (`src/host-process.ts`) | the web app's host, imported from `apps/web`, at `http://127.0.0.1:4377` (`kiso web` has 4317). `KISO_DESKTOP_PORT` names another port; when it is taken, any free one is used |
| page | sandboxed, with no Node: it talks to the host over HTTP, like any browser. Its preload (`src/preload.cts`) gives it two things: where a dropped file is, and the calls of its page tab, each checked by main |
| sites (`src/browser/`) | a page tab of the Workbench is a real browser view, with no preload, in a partition kept in memory and apart from Kiso's own page; Kiso's own host is refused to it. `KISO_DESKTOP_VIEW=0` turns this off: a page tab is then a sandboxed frame, for addresses on this computer only |
| the model's pages (`src/browser/tool.ts` in the host, `pages.ts` in main) | on. Started with `KISO_DESKTOP_BROWSER=0`, the app gives no conversation the tool; Settings has no switch for it. The tool's entry adds about 2.9 KB to every request of the app (ADR-0069 Amendment 2). The model gets a `browser` tool that opens an HTML file of the folder or a local server, looks at it, clicks, types, presses keys, scrolls and goes back in it, runs a script in it and closes it. An action is checked against the snapshot it names and refused when the page changed under it (`acts.ts`); a tab's calls go one at a time (`lease.ts`). An action asks as a look does, except on a port the person allowed only to be looked at: there the first click, typing or key asks again (`using.ts`). A script asks whenever a shell command would. The conversation's Workbench gets a tab for each of its pages, beside the others: in front, it shows the model's own page, live and drawn smaller, with Kiso's edge and pointer over it and never in the model's picture; Take over, or a click or a key in it, gives it to you, and the model waits until you return it, Stop, or the page closes (`live.ts`). Twelve pages at most are open over all conversations. Its tabs stand in a window that is never shown, in a partition for each conversation; they reach only that file's server, servers the conversation's own commands run or left running, and ports you allowed; in Full access, any other port of this computer without a question, until it is left. Kiso's own address is refused always. A sign-in on an outside site hands the page to you, and the model's call waits until you return it, then answers with the page you left (ten minutes at most; ADR-0069 Amendment 3). An outside https site opens only once you allow it in that conversation, in a partition of its own whose proxy refuses every private address (`outside.ts`, `proxy.ts`; ADR-0069). Passwords, codes, card fields and what looks like a token are taken out of what the model reads (`redact.ts`), as well as that can be done; the picture is not cleaned |
| background tasks | plain processes of their own, started by the app's own Node in the packaged app (by Electron as Node in development). They go on when the app quits or is killed |

- **Closing the window** hides it; runs go on. **Quitting** asks first while a run is going, then stops it as the page's Stop does.
- **The host crashes:** it is started again at the same address and the page reconnects. After five times in a minute you are asked.
- **Environment:** opened from Finder, the app asks your login shell for its environment once (five seconds at most), so that commands
  see the `PATH` and the keys your terminal has. The values are never logged.
- **Notices on an iPhone:** the app names Kiso's relay (`https://relay.kiso.work`) to its host, so a phone paired with this Mac
  gets notices (ADR-0074). `KISO_PUSH_RELAY` in your environment names another one; set to nothing, it turns them off. `kiso web`
  and the terminal send none unless `KISO_PUSH_RELAY` is set.
- **Notifications** are on from the first launch; Settings turns them off. macOS asks once whether to allow them.
- **Light and dark** follow the Mac, or the choice in the page's Settings. The app reads that choice from a cookie of the page's, the one
  thing it learns from it.
- What the host prints is in `~/Library/Logs/Kiso/host.log`.

## Develop

`npm run build && npm start` runs the app from the build. `npm run gates` checks the size (2,400 lines), the imports and that
nothing outside this folder installs Electron. `npm run proofs` drives the real app; it opens windows, so run it on a machine nobody
is using. `KISO_DESKTOP_APP=<path to Kiso.app>` proves a packaged one.
