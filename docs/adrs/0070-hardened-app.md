# ADR-0070: Kiso.app is hard to borrow

> Another program the person's account runs must not be able to run its own code as Kiso. The packaged app turns off Electron's ways
> in (run as Node, `NODE_OPTIONS`, the inspector), runs with the hardened runtime, reads its code from one archive that is checked as it
> is read, refuses the switches that hand its page or its processes to another program, and runs background tasks with a Node of its
> own. Signed ad hoc, what stays open is named; a signer with a team closes it.

- **Status:** Proposed, 2026-12-28. The task runner's way (a pinned Node in the bundle, §3) was approved in the session on 2026-12-28.
  Merging the PR that adds this file accepts it.
- **Why now:** PR 1 of the `computer` tool's four (plan-computer-use, §15). Its helper will trust Kiso.app as its host. If any command
  on the Mac can run code as Kiso.app, it borrows the screen and accessibility permissions the person gives that helper. Good for Kiso
  without `computer` too: the page, the sign-ins and the host's token are Kiso's.
- **Layer:** `apps/desktop` (packaging, main's start, the host's environment), the web host's choice of runner (`apps/web/src/main/tasks.ts`),
  one option of `processTaskBackend` (`packages/tools-node`). No kernel change, no tool, no prompt byte. One download that is not an
  npm package: Node 22.24.0 (DEPS.md).
- **Measured** on throwaway builds of today's app, with a main that opens no window, on the owner's Mac, and on the built app by
  `scripts/proofs/hardened.mjs` in the Desktop job.

## 1. The ways in, and what stops each

| Way | Before | Stopped by | After |
|---|---|---|---|
| `ELECTRON_RUN_AS_NODE=1 Kiso -e <script>` | ran the script as Kiso | fuse RunAsNode off | the app starts as itself |
| `NODE_OPTIONS=--require x.js` | reachable through run as Node | fuse EnableNodeOptionsEnvironmentVariable off | ignored |
| `--inspect`, `--inspect-brk`, SIGUSR1 | a debugger on main | fuse EnableNodeCliInspectArguments off | none |
| `DYLD_INSERT_LIBRARIES` | loaded into main and each helper | hardened runtime, without `allow-dyld-environment-variables` | not loaded while System Integrity Protection is on. With it off, as on the CI runner, dyld loads it anyway: the proof says it cannot prove this there |
| A debugger attaching | possible | hardened runtime, without `get-task-allow` | refused, unless root |
| A file of the code changed before start | ran | `app.asar`, fuse EnableEmbeddedAsarIntegrityValidation | refused at start |
| A file changed while running, then read again (the host is started again from disk after it ends) | ran | the archive's block hashes, checked at every read | refused, by a change in place and by rename |
| The code removed and a script named: `Kiso evil.js` | Electron's `default_app.asar` ran it as Kiso | fuse OnlyLoadAppFromAsar; `default_app.asar` left out | refused |
| `--remote-debugging-port/pipe` (drives Kiso's page), `--renderer-/utility-cmd-prefix`, `--gpu-launcher`, `--browser-subprocess-path`, `--ppapi-plugin-launcher`, `--no-sandbox`, `--disable-web-security` | accepted | main ends at its first line when one is given and main has no debugger | ended |
| The archive and its hash in `Info.plist` rewritten together | n/a | the signature: `Info.plist` is bound to the main executable's | runs; the signature check fails. The helper refuses a host whose signature fails (PR 2). Kiso cannot check itself: the checker would be the edited code |
| A library loaded by code already inside Kiso | loaded | library validation | **open when signed ad hoc** (§2) |
| The bundle edited and signed again ad hoc | n/a | a signer with a team | **open when signed ad hoc**: a valid signature with another hash |

The switch guard trusts the inspect fuse: main has a debugger only where that fuse is on, and turning it on changes the framework's
bytes, which a signer with a team cannot sign again.

Not changed here: the cookie-encryption fuse (it would sign the page tab out of every site), the file-protocol fuse, notarization and
macOS's protection of a notarized bundle from other apps, and a development certificate in the person's own keychain, with which any
of their programs can sign as them.

## 2. Signing

Hardened runtime with library validation and an ad hoc signature ends at once (SIGABRT within 10 ms): Electron's own framework has no
team, and validation admits only the main program's team. So:

- **No signer** (the Desktop job, anyone's build, no secret): ad hoc. Main and helpers: `allow-jit`, `disable-library-validation`.
  Node: `allow-jit` only, with validation on: it links only the system's libraries. The designated requirement is the cdhash, new with
  each build.
- **`KISO_DESKTOP_SIGN_IDENTITY`**, an identity the owner already has: every piece of code is signed from the inside out with it,
  hardened. With a team, `disable-library-validation` is left out, and the requirement is the identifier and the team. A self-signed
  identity has no team: validation stays off, but the requirement no longer changes with each build. A named signer also adds
  `--timestamp`, which notarization requires; ad hoc signing has none.
- The build never makes, imports or picks an identity. The path with one is not run in CI.
- Notarization is not part of this change. It waits until the owner's Apple developer account exists, and then needs only a step
  after the signing: submit, wait, staple.

## 3. Background tasks

The packaged app names that Node and the runner's unpacked copy to the host as `KISO_TASK_NODE` and `KISO_TASK_RUNNER`. The task
hub takes both once and removes them from the host's environment, so the commands the model runs do not inherit them: a `kiso web`
or a development build started from there would otherwise use this app's Node and runner (`scripts/checks/task-node.mjs`).

The runner (ADR-0058) was the app's Electron as Node. The fuse lives in `Electron Framework`, which main and every helper load, so no
Electron program of the bundle can keep it. The runner must outlive the app (`proofs/app.mjs` holds that a task goes on after a quit).

| Way | Size | For | Against |
|---|---|---|---|
| **A pinned Node in the bundle** (chosen) | +87 MB on disk, about +34 MB zipped | the runner and its tests unchanged; Node is not Kiso (its own identifier) and holds nothing | a download to keep current |
| The runner rewritten in C | about 0.1 MB | small | a second implementation of the journal, rotation, stop and kill contract; needs a compiler to package |
| The runner as a utility process | 0 | nothing to ship | ends with main: measured on a kill and at a quit |
| A second Electron framework with the fuse on | +245 MB | | Electron that runs as Node again |

`processTaskBackend` takes `program`. The packaged app's main tells the host where its Node and the unpacked runner are
(`KISO_TASK_NODE`, `KISO_TASK_RUNNER`); the development build keeps Electron as Node. The runner's three files are out of the archive,
under the bundle's signature.

## 4. Proofs

`scripts/proofs/hardened.mjs` tries each way of §1 on the packaged app, and reads what the bundle must hold: the fuses, one archive and
no fallback app, the hash in `Info.plist`, the hardened runtime on main, helpers and Node, the entitlements against the team, Node's
identifier, and the strict signature check. It fails on the build before this change. The other proofs drive main through its
debugger: they run on a copy of the packaged app, the same bytes but for the inspect fuse, signed again ad hoc (`proofs/lib.mjs`).

## 5. Cost

373 MB on disk, from 311 (the archive saves about 19 MB, the stripped Node adds 87 MB). Start: loading the host's modules from the
archive took 57 ms against 67 ms from plain files; the process ran as long. The first start after any signing takes 3 to 5 s, before
and after.

The NODE_OPTIONS fuse also turns off `NODE_EXTRA_CA_CERTS`. Measured on Electron 45.7.0, run as Node, against a local TLS server whose
certificate authority was named only there: trusted with the fuse on, refused with it off. A person behind a company proxy whose
authority reaches Kiso only through that variable loses it in the packaged app: the host's requests to the model's provider would
be refused. The development build and `kiso web` keep it, and so do the background tasks' commands, which run with the bundled Node.
Main's own start with the fuse off was not measured, since it opens a window.
