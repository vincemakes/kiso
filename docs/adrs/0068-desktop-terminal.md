# ADR-0068: A real terminal in the desktop app

> The person's own shell, in a view of its own. Kiso's page can place it, never type into it or read it. The host never has it.

- **Status:** Proposed, 2026-12-24. The owner's merge of the PR that adds this file accepts it.
- **Baseline:** `origin/main` 62aac048 plus the right side's second pass (`feat/right-side-2`, #696).
- **Layer:** `apps/desktop` only. Nothing in `packages/core`, nothing in the web host, nothing the model sees: no tool, no prompt byte.
- **Owner approvals (2026-12-24, relayed):** desktop src 3,400 → 4,100; dependencies node-pty 1.1.0, @xterm/xterm 6.0.0, @xterm/addon-fit 0.11.0, @xterm/addon-web-links 0.12.0, exact, apps/desktop only.
- **Reverses:** the Terminal tab that only lists the latest run's commands. It goes from both apps: in the desktop app the real terminal takes its place, and the web app has no Terminal entry or tab at all. The run's commands stay where they already are, in the conversation's step cards with their output. A saved right side that holds an old Terminal tab opens without it, with no error.

## 1. The decision

The desktop app's Terminal tab is a real terminal: the person's login shell in a pty (node-pty, in main), drawn by xterm in a `WebContentsView` of its own that holds a small page from the app's own files. Kiso's page asks main to open, close and place a terminal (the browser view's bounds and front calls), and learns its title and whether something runs in it. It never sends keys and never receives output.

## 2. Shape and boundaries

| Part | Lives in | Can |
|---|---|---|
| pty | main, `src/terminal/pty.ts` (the only importer of node-pty) | spawn, write, resize, kill |
| terminal page | its own `WebContentsView` with `sandbox`, `contextIsolation`, no node integration and no webview tag; an app file; CSP `default-src 'self'`, no network; navigation and `window.open` refused | draw, take keys, copy and paste |
| terminal preload | `src/terminal/preload.cts`, set only by `src/terminal/view.ts` | one object, to that page only: write, resize, on-output, drawn, open-link, back-to-composer. Main maps each sending `webContents` to its one terminal, and drops any message whose sender is not a terminal view or whose id is not that view's: one terminal's page can never write to another's pty |
| kiso's page | the existing view | `terminal:open/close/place/front/list` through `bridge.ts`, checked by `calls.ts admit` (sender, frame, origin, shape, tab) |
| web host | its own process | nothing of the terminal |

Gate rules changed in PR B (in `apps/desktop/scripts/gates.mjs`): node-pty may be imported by `src/terminal/pty.ts` only; a second preload, `src/terminal/preload.cts`, exposes exactly one thing; `src/terminal/view.ts` may set that preload. `bridge.ts` stays the only file that hears kiso's page.

## 3. The seven questions

### 3.1 spawn-helper's executable bit

Read from the packed `node-pty-1.1.0.tgz` (`tar -tvzf`):

```
-rw-r--r--  50480  package/prebuilds/darwin-arm64/spawn-helper
-rw-r--r--  85496  package/prebuilds/darwin-arm64/pty.node
```

**It is not executable in the tarball.** No script of node-pty's sets it: `install` (`scripts/prebuild.js`) only checks that the prebuilt folder exists, and `postinstall` (`scripts/post-install.js`) only cleans `build/Release` and copies ConPTY on Windows. So the bit is missing in every install, with or without `--ignore-scripts`, and node-pty's spawn fails (`posix_spawnp failed`) until it is set. It execs `prebuilds/darwin-arm64/spawn-helper` by path (`lib/unixTerminal.js`), and `asar: false` keeps it a plain file.

What PR B does:
- **Packaged app:** app.mjs installs the staging copy with `--ignore-scripts` (nothing of node-pty's runs at packaging time), then, after electron-builder's copy and **before** `codesign --force --deep --sign -`, sets mode 0755 on `Contents/Resources/app/node_modules/node-pty/prebuilds/darwin-arm64/spawn-helper` and throws unless `statSync(...).mode & 0o111` holds. It also keeps only `lib/` and `prebuilds/darwin-arm64/` of node-pty (a `files` filter). We set the bit after the copy, so the copy does not need to keep it, and the check fails the build if anything later drops it.
- **Development and CI:** the desktop build step sets the same bit in `apps/desktop/node_modules/node-pty/...`. Nothing changes a mode at run time: the app bundle may be read-only.
- **Proved by:** the Desktop CI job builds the app, reads the mode from the built `.app`, and the terminal window proof, run on the packed app (`KISO_DESKTOP_APP`), spawns a shell and reads a marker back.

### 3.2 Multi-line paste

- **Bracketed paste, when the program asks for it:** a program that turns on mode 2004 (zsh, bash 5.1+, fish, vim) gets the paste wrapped in `ESC[200~ … ESC[201~` by xterm, and decides itself, usually by not running it until Enter. Before writing, the terminal page takes `ESC[200~` and `ESC[201~` out of the pasted text, so a pasted text cannot end the bracket early and run what follows.
- **When it does not ask:** first every control character but tab and the line breaks is taken out (an ESC or a Ctrl-C in pasted text would act as a key). Then a paste that holds a line break, or lost any control character, shows in the terminal page itself (not kiso's page, which cannot answer it) "Paste 3 lines? Each runs as a command.", with "2 control characters were taken out." added when any were, and Paste and Cancel. A single clean line goes straight through. Line breaks are sent as `\r`, as a terminal types them.
- **Proved by:** the window proof pastes two lines with an ESC and a Ctrl-C in them into `cat -v` with mode 2004 off (asked, the question names the two characters taken out; Cancel writes nothing; Paste writes the lines without them), and into a shell with it on (written once, bracketed, the inner markers stripped).

### 3.3 A reload or a crash of kiso's page

**Main owns the shells**, keyed by window and terminal id. Kiso's page only holds tabs that point at them.

- **Reload of kiso's page:** main keeps the ptys. The page, once loaded, calls `terminal:list` and gets that window's living terminals (id, title, busy). It gives each a tab again, in order. A terminal not claimed within 10 s ends; the 10 s start when the reloaded page has finished loading (`did-finish-load`). A page that never loads again claims nothing, and its shells end with the window.
- **Crash of kiso's page** (`render-process-gone`): the ptys are kept while the page is reloaded (it is reloaded automatically, as today). The same 10 s rule then applies. If the window closes instead, they end.
- **Crash of the terminal view:** that view's pty ends, and its tab says the terminal ended, with Open again.
- **The shell starts when its page is ready:** the pty is spawned at the page's first `resize`, so it starts at the right size and nothing it prints (the first prompt, a login message) is sent before the page listens.
- **End means:** while our shell still lives, the processes on its tty are listed by pid and start time (`ps -t <tty> -o pid=,pgid=,lstart=`). The shell and every process group of that list get SIGHUP; a job under job control is in a group of its own, and the shell passes the hang-up to its jobs too. After 2 s, a process of that list that is still the same process (same pid, same start time) and still writes to the tty is ended with SIGKILL, and nothing else. macOS gives a free tty's name to the next terminal at once, so a pid first seen after the list was taken, or a pid now naming a process started later, is never signalled. **A shell that has ended by itself is not signalled at all:** its tty may already be another app's. A process the person started with `nohup`, `setsid` or `disown` and a daemon have left the session, or ignore the hang-up on purpose, and are theirs: they live on. The same happens on tab close (after the native question when something runs) and on quit.
- **Closing the window** hides it, as today: runs go on, and so do the terminals, which are there again when it is shown.
- **Quitting asks when something runs**, once for all terminals: a native dialog "2 terminals are running: npm run build, vim. Quit anyway?" naming the foreground program of each busy one (node-pty's `process`) and how many. An idle shell (its foreground program is the shell itself) never asks. A system shutdown, restart or log-out (`powerMonitor` `shutdown`) is never held up: it ends the terminals as above without asking.
- **No shell lives on unseen:** every pty is in exactly one window's list. A pty whose window is gone, or whose page did not claim it, is ended. `pty.ts` keeps the count, and the window proof reads it. What a shell's person detached on purpose (above) is not the terminal's, and is not counted.
- **A shell that cannot start** (no shell at `$SHELL`, no pty left, the helper not executable) is caught in main: its terminal closes and its tab stays, saying "The terminal could not start." and why.
- **Tabs and shells stay matched:** a terminal is asked of main once per tab, and its id is handed to the tab of the conversation that asked before anything looks for shells no tab names. When main answers after the tab has gone (closed, or another conversation in front), the shell is found with no tab and closed. A terminal that ended while another conversation was in front loses its tab when that conversation comes back. **Deleting a conversation:** the delete's own question names what runs in its terminals ("What runs in its terminals ends with it: npm, vim."); after its yes they end with no second question.
- **Proved by:** the window proof opens two terminals, reloads kiso's page, and finds both tabs again with the same shells (a variable set before the reload is still there). It then crashes the page (`forcefullyCrashRenderer`) and finds both again. It starts `sleep 300` in the foreground and `sleep 301 &` as a job, quits (answering the question), and finds nothing of either terminal's session left (`ps -t` of each tty is empty), while a `nohup sleep 302 &` started there lives on (and is ended by the proof itself).

### 3.4 How many

**Several per conversation, eight per window.** The menu's Terminal (and "+" then Terminal) always opens a new one; the tabs are named Terminal, Terminal 2, …, each followed by what runs in it. ⌘J goes to the terminal last in front, and opens one when the conversation has none. At eight, the menu's Terminal entry is shown off, with "Eight terminals are open in this window." Main refuses a ninth `terminal:open` whatever the page sends. Scrollback is 5,000 lines per terminal.

### 3.4a A program that prints without end

Main counts the bytes it has sent to a terminal's page and not yet heard drawn: the page answers with the count once xterm's `write` callback says a chunk is drawn. Past 512 KB not drawn, main pauses the pty (`pause()`: the program blocks on its next write, as in any terminal), and resumes it below 128 KB. So memory holds at most about 512 KB per terminal in flight, plus xterm's 5,000 lines, and the page keeps up with keys.
- **Proved by:** the window proof runs `yes` for 3 s, then sends Ctrl-C; the prompt is back within 1 s, and main's in-flight count never went past the limit plus one chunk.

### 3.4b Keys

While the terminal has the focus, every key without ⌘ goes to the shell: Esc, Tab, the arrows, Ctrl with any key, Fn keys, Page Up and Down.
- **Option types what the keyboard layout types** (`macOptionIsMeta: false`), as Terminal.app does by default: on many layouts Option is how one types characters (é, @, [ ] on some European layouts), and an input method uses it too. A person who wants Option as Meta sets it in their shell (`bindkey -e` with Esc-prefixed keys works today) — a setting for it is not in PR B.
- **The ⌘ keys Kiso keeps**: ⇧⌘D (Changes), ⇧⌘B (Browser), ⇧⌘F (Files), ⌘J (Terminal), ⌘W, and the app menu's own (⌘Q, ⌘H, ⌘, , ⌘+ ⌘− ⌘0).
- **⌘J** goes to the terminal last in front, or opens one; pressed in a terminal, it goes back to the composer.
- **⌘W** in a terminal closes that terminal's tab (asking when something runs), never the window.
- **⌘C** copies the selection (nothing happens without one; Ctrl-C is the interrupt). **⌘V** pastes, through 3.2. **⌘A** selects the whole buffer. **⌘K** clears the screen and the scrollback, as in Terminal.app.
- Any other ⌘ key goes to the app's menu as it would elsewhere, and none reaches the shell.
- **Proved by:** the window proof sends Esc, Tab, ↑, Ctrl-A and Option-e into `od -c` and reads them back as bytes; then ⌘K empties the buffer, ⌘W closes the tab and the window stays, ⌘J in the terminal puts the focus in the composer.

### 3.4c Chinese and other input methods

xterm keeps a hidden text field at the cursor and takes the input method's composition from it: while composing, the candidate window stands beside the cursor, nothing is sent to the shell, and the committed text is sent once, as one write. CJK characters are East Asian Wide in xterm's own width table and take two cells, so a line of them lines up with the cursor. An emoji's width differs between Unicode versions; xterm's Unicode 11 table would need a fifth package, which is not in PR B, so some emoji may stand one cell off.
- **Proved by:** the window proof drives a composition through the protocol (`compositionstart`, two `compositionupdate`, `compositionend` with two CJK characters (U+4E2D U+6587), as sitetab does): `od -c` reads their six bytes once, and nothing while composing. It prints them and `abc`, and asks the terminal where its cursor is: column 8.
- **Only a person can check:** that the system's candidate window stands beside the cursor, and that typing with the real Pinyin input method feels right. The owner checks it before the merge (BROWSER-CHECK-PENDING until then).

### 3.5 Links

- **http and https only.** Anything else (file:, javascript:, custom schemes, ssh:) is not made a link, and is refused by main if asked.
- **Both kinds need ⌘:** a plain press on a link selects text, as anywhere in the terminal. With ⌘ held, hovering a link shows the hand and the full address at the foot of the terminal.
- **Plain links** (the web-links addon: the text is the address) open in the app's Browser tab on a press with ⌘.
- **OSC 8 links** (`ESC]8;;URL ESC\ text`, through xterm's `linkHandler`) open on a press with ⌘ too: when the text differs from the address, the terminal page shows the full address first ("Open https://… ?", Open and Cancel). It opens only on Open. When the text is the address, it opens like a plain link.
- **Main checks again** what the page sends (`new URL`, protocol http: or https:, no credentials in the address), and opens it in the Browser tab: the person's partition, never kiso's own host (the existing refusal).
- **OSC 52** (a program setting the clipboard) is not enabled.
- **Proved by:** the window proof prints an OSC 8 link with other text and a plain link. A plain press on either opens nothing; ⌘ on the OSC 8 link asks first with the full address; ⌘ on the plain one opens it in a Browser tab.

### 3.5a Colours

- **The panel's own colours:** kiso's page reads its tokens where the terminal stands (the panel's ground, `--ink`, `--mute`, `--line`, flattened over the ground) in one place (`themeTerms` in `siteview.ts`) and sends them to main, which sends them to every terminal and to each new one once its page has loaded. They are sent again when Kiso's own light or dark choice changes (`data-theme`) and when the system's does.
- **Sixteen colours made for each ground**, one set for light and one for dark: xterm's own are made for black, and yellow and white cannot be read on white. `minimumContrastRatio` is 4.5, so any colour a program asks for is lightened or darkened until it reads.
- **Proved by:** the window proof compares the terminal's ground with the panel's, turns Kiso's theme the other way in Settings' own attribute, and compares them again.

### 3.6 The environment, by name

The shell starts as the person's login shell (`$SHELL -l`, `/bin/zsh` when unset) in the conversation's folder. Its environment is `hostEnv()`'s (shell-env.ts: the login shell's own, as the host gets it), and then these are removed:

| Removed | Why |
|---|---|
| every `KISO_*` (KISO_HOME, KISO_DESKTOP_*, KISO_WEB_*, KISO_NO_UPDATE_CHECK) | Kiso's own; `KISO_WEB_TOKEN` and `KISO_WEB_PORT` are told to the host child by message (host.ts), in no environment, but the rule removes the whole family anyway |
| every `ELECTRON_*` (ELECTRON_RUN_AS_NODE, ELECTRON_NO_ATTACH_CONSOLE, ELECTRON_ENABLE_LOGGING …) | Electron's switches; `ELECTRON_RUN_AS_NODE` would turn any Electron app the person starts into Node |
| every `npm_*` (npm_config_*, npm_package_*, npm_lifecycle_*) | set when the app is started by `npm run`; `npm_config_*` can carry a registry auth token |
| `__CFBundleIdentifier` | names Kiso as the launching app (`__CF_USER_TEXT_ENCODING`, the person's text encoding, is kept) |
| `XPC_SERVICE_NAME`, `XPC_FLAGS` | launchd's, for the app |
| `TMUX`, `TMUX_PANE`, `STY`, `WINDOW`, `WINDOWID`, `TERMCAP`, `COLUMNS`, `LINES` | node-pty removes these itself |
| `_`, `PWD`, `OLDPWD`, `SHLVL` | the shell sets its own |

Set: `TERM=xterm-256color`, `COLORTERM=truecolor`, `TERM_PROGRAM=Kiso`, `TERM_PROGRAM_VERSION=<desktop version>`, `PWD=<folder>`, `LANG` only when absent (`en_US.UTF-8`).

No key or token of Kiso's reaches the shell: Kiso keeps its keys in the kiso home (`auth.json`, never in the environment), and the host's token is in the host child's environment only.

**Proved by:**
- a unit test of the environment function: a fixture environment that holds every removed name and a decoy token value gives none of them back;
- the window proof runs `env -0` in the real terminal and checks that no name matches `^(KISO_|ELECTRON_|npm_)`, and that neither the host's token value nor a decoy `npm_config_//registry.npmjs.org/:_authToken`, started with the app, appears anywhere in the output.

### 3.7 What a remote client sees

**Nothing.** A remote client (`--remote`, the phone, another browser on the desktop's host) talks to the web host. The host is a separate process with no route, event or state that holds a terminal. The pty is in main, which serves no network.

- **Kept so by gates:**
  - in apps/desktop, `host-process.ts` and everything it imports may not import `src/terminal/*`;
  - in apps/web, `src/main` has no `terminal` door (the paths gate already lists the host's routes; a new rule fails on any `/desk/term*` route).
- **Proved by:** the window proof opens a terminal and prints a marker. A client of the app's own host, using its token as the phone would, reads `/desk/history`, the Work's state, its events stream for 2 s, `/desk/at-files` and `/desk/fs/tree`. The marker and the terminal's id appear in none of them, and no tab of kind terminal is in the Work's state.

## 4. Lines (estimates, rev 2)

desktop src about +620 for the flood control, the quit question, the keys and the paste rule (3,383 now, 4,100 after PR B's raise); web renderer about +40 net (the web Terminal tab goes, the desktop one comes; 14,800 has room); web proofs about +20; desktop proofs (not gated): the terminal window proof. Past 4,100, the work stops and the number goes to the leader.

## 5. Not in PR B

- Split panes, a terminal that outlives the window, restoring a terminal after the app quits, OSC 52, and a terminal in the web app.
- A shell as the person's other user, or with another shell than `$SHELL`.
- The model reading or typing into the terminal.
