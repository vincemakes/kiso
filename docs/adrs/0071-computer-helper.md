# ADR-0071: Kiso Computer Use, the one program that holds the Mac's permissions for Kiso

> The model's future `computer` tool acts on the person's Mac apps through Accessibility and pictures of their windows. Kiso.app holds
> neither permission. A small program it carries, Kiso Computer Use, run from a copy outside Kiso.app, is meant to hold both. It takes one connection, from Kiso's main as built, keeps
> the list of apps the person granted in its memory only, and refuses whole kinds of apps whatever it is told. It is one Swift program
> of ours that links only the system's libraries. How it looks at and acts on an app, the engine, is the next pull request.

- **Status:** Proposed, 2026-12-28. Owner-approved in the session, relayed by the leader on 2026-12-28: desktop `src` to 5,200 lines;
  `helper/` to 2,000, then to 3,500 with the engine (ADR-0072). Also on 2026-12-28 the owner decided that no third-party driver is used and the engine is written here
  (it replaces the driver of this ADR's first draft). Merging the PR that adds this file accepts it.
- **Why now:** PR 2 of the `computer` tool's PRs (plan-computer-use rev 4, §15). It comes after ADR-0070, which made Kiso.app hard
  to borrow. The engine, the model's tool and the card that asks the person come next. Until then nothing starts Kiso Computer Use in a
  normal run.
- **Layer:** `apps/desktop` only: `helper/` (Swift), main's client `src/computer/helper.ts` (not called), the build, the proofs, the
  gate. No kernel change, no tool, no prompt byte, no dependency.

## 1. One program

`Contents/Helpers/Kiso Computer Use.app` (`work.kiso.desktop.computer`, `LSUIElement`) holds the socket, the peer check, the list and every
refusal. It is hardened, has **no entitlement**, links only `/System` and `/usr/lib`, and holds its program, its Info.plist, its pins
and Kiso's icon. The icon is there so that the person can find it in System Settings' lists (at the sitting they could not). Any change
to the bundle, the icon included, gives it a new cdhash, so an ad hoc grant made before the change no longer applies.

- **Who holds the permissions.** Main starts Kiso Computer Use through LaunchServices (`open -g -n -a`), so macOS counts it as its own
  responsible program. Started from a shell, it would read the shell's host's permissions instead. That is not enough inside
  Kiso.app: at the mini sitting of 2026-12-29 macOS checked Accessibility against `work.kiso.desktop.computer`, but Screen
  Recording against the app that encloses it, `work.kiso.desktop`. So a nested helper does **not** hold both alone: the Screen
  Recording grant would be Kiso's, and with it every program Kiso starts (the model's shell, MCP servers) could capture windows.
- **So it runs from a copy outside Kiso.app** (ADR-0072): `~/Library/Application Support/Kiso/Kiso Computer Use.app`. That macOS then
  charges Screen Recording to Kiso Computer Use is **unproven** until the next sitting, which grants the copy and reads its row.
  - **Who can write there:** any program of the person's account. So before every start, main compares the copy, file by file
    (path, mode, SHA-256, link target), with the helper inside Kiso.app, which Kiso.app's seal covers. A copy that differs in
    anything, or has a file more, is removed and replaced whole: a fresh copy is made beside it, checked again, and renamed in. It
    is never patched in place.
  - **What a changed copy does:** a change made after main's check, before the start, is the one left. Its signature then differs
    from the granted one, so macOS gives it no grant (an ad hoc grant is keyed to one build's cdhash; one by our Developer ID to its
    team and identifier). An older genuine copy would keep a Developer ID grant, so main reads the version in the helper's `hello`
    and uses no helper that is not its own version. The copy still checks its peer as below: it serves only Kiso's main as built.
  - Main names Kiso.app to the copy (`--kiso`); the name is only where to look, since every check of the peer still applies.
- **It asks in one place only.** `AXIsProcessTrustedWithOptions` with the prompt option and `CGRequestScreenCaptureAccess` stand
  once each in `Guide.swift`, behind the guide's `ask` of §3a, and nowhere else (a check holds it). Otherwise it only reads the two
  permissions, in a fresh `--check` process of its own. Granting is the person's, in System Settings.
- **Its arguments** are `--dir <folder> [--kiso <Kiso.app>]`, `--check` and `--pins <Kiso.app>`. Its environment is not read; a library named in
  `DYLD_INSERT_LIBRARIES` is not loaded (the hardened runtime), and the proof shows what it maps to run is its own and the system's.

## 2. The channel, and who may use it

- A Unix socket in a 0700 folder that main makes and names as Kiso Computer Use's argument. Main looks for the socket only there.
- JSON lines; one connection; Kiso Computer Use ends with it, or after 30 s with none.
- One instance at a time: a lock in the user's temporary folder. A helper that another program started first holds it; main's then
  ends at once, and main says "could not start" within the time it allows and never connects to the other one.
- Signals do not open a way in. It has no inspector. SIGUSR1, SIGINT and SIGTERM end it, and nothing opens a listener.

At connect, from the socket's audit token, the peer must be all of these. Each check is run in turn; the first that fails is the
answer, `PEER_REFUSED` with why:

1. valid code with identifier `work.kiso.desktop`, and the same team as Kiso Computer Use when there is one;
2. hardened, with no `get-task-allow` and no `allow-dyld-environment-variables`;
3. started from the Kiso.app that holds this helper (or that main names to its copy), that bundle intact under a strict check, and its cdhash the running one;
4. **every file of that Kiso.app but the helper and the app's own seal**, by SHA-256, as pinned at build time in the helper's sealed
   `Resources/peer.json` (`--pins`). The main program is read up to its signature, with the two fields that signing again rewrites
   set to zero. The build pins, signs Kiso.app last, and pins again to be sure nothing moved;
5. nothing mapped to run from outside the bundle and the system.

**Without a team:**
- Kiso.app's signature only says that the bundle was not changed since it was last signed, by anyone. The pins are what refuse an
  edited Kiso signed again: PR 1's open case.
- **With a team**, check 1 does that, and the pins add nothing new.

## 3. The list

- In memory only, written by the accepted peer with `grant` and `revoke`. A new helper starts empty. Nothing written where it lives
  is read.
- **Each grant and page belongs to a conversation.** Every call but `hello`, `status` and `recheck` names one, or is `BAD_REQUEST`.
  A grant or a page of one conversation is `NOT_ALLOWED` for another, so main cannot mix two conversations by mistake.
- The host's HTTP door has no way to it: `src/host-process.ts` reaches nothing in `src/computer/` (the gate).
- An app is known by its bundle id and its team, checked against Apple's certificates. Apple's own apps answer `anchor apple`. A
  certificate of one's own counts as unsigned.
- An app **signed ad hoc** is granted only with `adhoc: true`, is bound to its cdhash, and is reported as signed ad hoc.
- An app whose signature does not hold is refused, with no field that lifts it.
- **Main can lift no refusal:** what an app may be granted at most is read from the app.

| Refused (or look only) | Told by |
|---|---|
| Kiso and Kiso Computer Use | `work.kiso.*`, or a path inside this Kiso.app |
| Terminals, code editors, script and automation tools | category `developer-tools`; document types that conform to source code, script, shell script or Unix executable; Apple's by bundle id (Terminal, Script Editor, Automator, Shortcuts, Xcode's, Activity Monitor, Console, Disk Utility) |
| Web browsers | `http` or `https` among its URL schemes; Safari by bundle id |
| System Settings, permission and administrator prompts, Installer | Apple's by bundle id |
| Keychain Access, Passwords, password managers, wallets, finance | Apple's and the well-known managers and wallets by bundle id; category `finance` |
| **Look only:** mail, chat, calendar, contacts, App Store, Finder, FaceTime | `mailto`, `webcal`, `facetime`, `imessage`, `sms`; vCard, email and calendar documents; category `social-networking`; Apple's by bundle id |

**What the signals miss** (rival agents and editors are found by signals only, never by name):
- an editor or agent that declares no source or script document type and is not in `developer-tools`;
- a terminal that claims no shell-script document and sits in another category;
- an app with a web view of its own that does not claim `http`;
- a password manager or wallet not on the list and not in `finance`;
- a chat app outside `social-networking` with no `mailto` or `sms`.

**Calls on a granted app**, checked in this order before the engine is asked anything:
- `open` makes a page of the app's front window, named by the window server (which needs no permission), for the build granted only.
- Every action names a control of the window's outline; a menu names its path; a click may name a point. A call with no target is
  `NO_TARGET`, answered before anything else.
- A page of an app no longer the build granted, or of a grant to look only, is `NOT_ALLOWED`.
- An app that macOS's per-app grant leaves out is `NOT_ALLOWED_BY_MACOS`. Key presses outside a short list of keys and shortcuts are
  refused, and all of them while macOS grants per app, until the engine shows how keys behave there.
  - Whether macOS allows an app is asked with a 0.25 s Accessibility timeout, off the caller's thread. A grant, `open` and each
    call on a page wait at most 0.5 s for it; `list` answers what is known and never waits on an app. An app that does not answer
    is `unknown`, never `NOT_ALLOWED_BY_MACOS`. What is known of an app is dropped when it ends, so a new process with its pid
    inherits nothing.
- **PERMISSION_GONE:** before the engine is asked, a fresh `--check` reads both permissions. One that is off is named, every page is
  dropped, and every call but `status`, `list`, `revoke` and `recheck` answers the same until `recheck` reads both on. A lost
  permission is never an empty window.
- **Sleep:** on sleep every page is dropped and calls answer `ASLEEP`, `uncertain`, until wake.
- Then the engine. Until it lands: `NOT_BUILT`.

## 3a. The permission guide (owner-approved 2026-12-29)

On the model's first real use of an app, or when macOS asks again after an update, Kiso shows a card (Not now / Continue).
On Continue the helper asks for the permission (below), and System Settings opens at its page. A step card stands beside its
window, with that system's numbered steps, the page by its name there, and a tick for each permission. Kiso sees each grant by
itself, turns to Screen Recording, then shows both ticks, and the task goes on. There is no drag and no logo over System Settings:
on the mini (27.3, 2026-12-30) the ask listed the app under +, and Screen Recording's ask added its row with a switch.

- **Where the window is:** the helper's `settings` call reads System Settings' windows from the window list, which needs no
  permission. It gives their places, a second window (a sheet), and whether macOS's password window is up. The step card follows
  the window and stands on its display.
- **Nothing in System Settings.** The step card stands to the left of the window, else over its left edge short of the list; it
  takes no clicks, is never key, and floats below macOS's password window.
- **The asks (the one exception to never asking, 2026-12-30).** When the person presses Continue, main sends the helper
  `{call: "guide", ask: <permission>}` once per permission and guide, only while that permission is off, and before it opens
  System Settings, as the page may read its list only when it opens (a page already open showed no Recently Requested). If the ask
  raises macOS's own question, the step card stands beside it: the guide waits up to 3 s for it to come, then however long it is
  read, and then opens the page itself, whatever was answered (no System Settings window is read for this, as one may be open from
  the step before). After a Deny the row is in the list all the same, switch off, so the list's step holds, with the question's step
  ticked. A question that never comes (macOS shows it once an app, so a later guide may get none) makes the card start at the list's
  step.

  | System | Permission | What the ask does | Source | Tried by us |
  |---|---|---|---|---|
  | 27.3 and later | Accessibility | No dialog. The app is under + → Recently Requested once the page is opened after the ask; macOS's record holds it at least 25 minutes | Measured | Yes: the mini, 27.3 (26C62), ad hoc, a home folder, `open -g` |
  | 27.3 and later | Screen Recording | macOS's question, kept until answered; the row is in the list, switch off, even after a Deny | Measured (the button names: reported) | Yes: the mini; Quit & Reopen after the switch not yet seen |
  | 27.0 to 27.2 | Accessibility | Not sent: reports conflict (no dialog; tccd "does not allow prompting"). The steps are + and Applications | Reported | No |
  | 26 and earlier | Accessibility | macOS's question, and the row in the list, switch off. 26.1 and 26.2 had a bug for plain executables, fixed in 26.3 | Reported for 15 and earlier; 26 not described | No |
  | 26 and earlier, 27.0 to 27.2 | Screen Recording | macOS's question, and the row in the list | Reported | No |

  Apple documents neither the record (`com.apple.universalaccess`, `axAuthWarnRecentlyDeniedApplications`) nor how long it lasts.
- **Grants are seen by `status`,** which reads both afresh in a new process and never asks macOS to prompt. If macOS ends the
  helper ("Quit & Reopen" after Screen Recording), the guide starts it again.
- **The page has no preload.** It tells main what the person chose only through its address (`#continue`, `#not-now`).
- **A link in Applications** to the copy stands while the guide runs (made only where nothing lies, removed only when it is ours),
  as the chooser behind + opens there. It, and step 2's "or find it in Applications", stay until the real grant is seen.

## 4. What stays open

- **While ad hoc:**
  - A program of the person's account can edit Kiso Computer Use and sign it again. Its cdhash then changes, the grant does not carry
    over, and macOS asks the person.
  - It can change the data Kiso reads.
  - And root can do anything.
  - **Each new Kiso build asks for both permissions again:** the pins change the helper's cdhash, which an ad hoc grant is keyed to.
    `tccutil reset Accessibility work.kiso.desktop.computer` (and `ScreenCapture`) clears an old row.
- **Two Kisos, one copy:** main replaces nothing while a helper of this user runs from the copy (it waits about 2 s, then says the
  helper is in use by another Kiso). Two different builds starting their first helper in the same moment can still swap the copy under
  the other's new helper, which then reads its permissions as gone once; accepted, no lock between Kisos.
- **A fake Kiso Computer Use.** A process of the same user can bind a socket in main's folder first, or answer as the helper does. It
  gains no permission, but it sees what the model asks for, the text it wants to type included, and can answer with false pictures and
  outlines. Accepted for PR 2. Closing it needs main to check the helper's code through a signed bridge over pipes.
- **The engine** decides, with reasons, whether its calls into apps run in this process or in a child: a call into a hung app
  blocks, and the list must stay answerable. Its design is written before its code.

## 5. Proofs

- **`scripts/checks/computer.mjs`:** the source never calls what could prompt, but for the asks of §3a (in `Guide.swift`, behind
  `ask`, once a permission, before the page opens); main's client in a Kiso without the helper.
- **`scripts/proofs/computer.mjs`** (Desktop job, no permission):
  - **the bundle:** its signatures, no entitlement, what it holds, the system's libraries only, its pins and size;
  - **started with a library to insert**, it maps only its bundle's code and the system's;
  - **strangers:** nc, python3 and node are refused;
  - **a second start** ends at the lock;
  - **signals** end it, and nothing listens;
  - **Kiso's main:**
    - the debuggable proof copy is refused (pins);
    - the same copy with its helper pinned to it is accepted, and a second connection is refused;
    - a foreign library in main is refused;
    - PR 1's rewritten archive, signed again, is refused;
    - another helper holding the lock: "could not start" in time, never connected to;
  - **calls with no target**, answered first;
  - **the list:**
    - ad hoc only when asked, and bound to the build;
    - Finder look only;
    - a page opened without the permission is PERMISSION_GONE, and so is the next call;
    - a new helper is empty whatever was written;
    - another build under the same bundle id is not the app granted;
    - each refused kind by its signal, whatever the grant says;
  - **telemetry:** no network connection from it through the whole proof, with a control that the watch sees one.
- **`scripts/proofs/computer-mini.mjs`** (one sitting at the mini, with the person):
  - both permissions granted: every check passes and the engine answers `NOT_BUILT`;
  - Q1: the shell holds no permission while the helper holds both;
  - PERMISSION_GONE with a page from before the permission went;
  - the per-app grant;
  - sleep and wake.
