# ADR-0073: The model's `computer` tool

> One tool, `computer`, lets the model use an app on the person's Mac in the background, through Kiso Computer (ADR-0071) and its
> engine (ADR-0072). It is off unless the app is started with `KISO_DESKTOP_COMPUTER=1`; while it is off, nothing of it is made and
> every request is the same, byte for byte. The person allows each app per conversation, at Look or Use, in every mode, Full access
> included; a step whose name may send, remove or pay is asked about first, as the browser's on an outside site.

- **Status:** Proposed, 2026-12-29. The tool's name, description and schema need the owner's yes, relayed by the leader. Merging the PR
  that adds this file accepts it.
- **Why now:** PR 3 of plan-computer-use rev 4, section 15: the tool, copies of documents, and the steps that always ask. The card, Stop
  and Take over are PR 4 (the UI), which draws from what this sends.
- **Layer:** `apps/desktop` only: `src/computer-tool.ts` (the host's process), `src/computer/use.ts` (main), the wiring, a check. No
  kernel change, no new dependency, no system-prompt byte. `helper/` is not touched.

## 1. The tool

Name `computer`. Its words are in `src/computer-tool.ts` (`DESCRIPTION`, `PARAMETERS`): one flat object, as `browser`'s, since every
provider takes one. Actions: `list`, `open` (`app`, optional `file`), `look` (`page`, optional `picture`), `click`, `set`, `type`, `press`,
`scroll` (each `page`, `snapshot`, `target`, and `text`, `key` or `direction`), `menu` (`page`, `snapshot`, `path`), `close`. A field an
action does not take, or one it lacks, is answered before anything is asked (`wrongFields`). E3's right and double clicks, clicks at a
point and drags are one row each in its table of fields, and one in main's map to the helper's calls.

## 2. The way of a call

- The host's process holds the tool's words and its approval. The gate forbids it to reach `src/computer/`, so its half lives in
  `src/computer-tool.ts`, which imports only types.
- A call goes to main as `{type: "computer", id, work, call}`. `call.op` is `judge` (from the approval: must the person be asked?) or
  `run` (from the tool). Main answers as for `browser` (`BrowserReply`: words, `ask`, a `seal`, a picture).
- Main (`ComputerUse`) starts Kiso Computer when first needed (`startHelper`, ADR-0071), with the conversation's id as the helper's
  `conversation`. A helper that ends takes its grants and pages along, here and there.
- Stopped calls: on abort the host sends `computer-stop`, and main sends the helper `stop` for the conversation. What was not sent is not
  sent (ADR-0072). A conversation that is over sends `computer-end`, and main revokes its grants.
- **Off:** `desktopTools(browser, undefined)` returns the browser's own function (or none), the very one as before, and main makes no
  `ComputerUse`. The check runs the web host three times with a recording model: as before, with the tool off, and on. Off is the same
  as before, byte for byte. On differs only in the tool list, which gains `computer`, the control that shows the recording would see it.

## 3. Grants

- **Per app and per conversation, Look or Use.** `open` of an app not yet allowed asks: "Kiso would look at <app>". A yes is the
  helper's `grant` at `look`. The first action asks again, "Kiso would use <app>", and a yes grants `use`. The helper holds the
  grants (ADR-0071); main keeps a mirror only to judge.
- **The helper's refusals are answered before any question:** a refused kind (Kiso, developer tools, browsers, System Settings, password
  managers and money, unsigned) is not asked about. A look-only app (mail, chat, calendar, contacts, App Store, Finder, FaceTime) is
  never asked for Use; its actions are refused.
- **An app that does not run** is started after the yes, with `/usr/bin/open -g -a` (in the background), and its refusal is read then.
  So an app of a refused kind may be started in the background before it is refused. A name with a `/` is refused, so that no path is
  started.
- **Full access does not skip a grant**, nor a step of section 4. Manual asks every step. Plan mode only looks: every action is refused.
- **A yes is sealed** (as the browser's): for a step, the app's bundle id, the page, the snapshot, the target, its name and the key. A
  run whose judge differs from its yes sends nothing and says so, and so does a run that needed a yes and has none.

## 4. Steps that always ask

`risk` judges a step by its own target, read from the outline as the helper gave it:
- **`stakes()` of the browser's outside sites** (`browser/stakes.ts`), with its words in English and Chinese, on facts made from the
  outline entry: its name, and whether it is a field, a box of lines, a search field or a link. An app has no forms, so Return in a
  field always asks ("Enter in a field outside a form may send what is written"). A name that pays or moves money is refused, and is the
  person's to do.
- **A click or menu item with no name:** nothing to judge it by.
- **Save, Close, Quit, Replace, Overwrite, Revert, Erase, Empty, Share and Upload** (and their Chinese) on a document that is not Kiso's
  copy. A menu item is judged by the last item of its path.
- **Text on screen is data.** It reaches the model between marks it cannot know beforehand (`<<app <id> <name>>>`), and a mark in it is
  broken up. A step is judged only by its target, so text that asks for a step widens nothing.
- **What this misses:** a control with a harmless name can still send or delete ("OK", "Done"); an app may save as one types; a synced
  document may reach others at once. The helper keeps its own refusals beneath these (password fields, keys outside its short list, the
  Apple menu and Services).

## 5. Copies

`open` with `file` (a whole path) copies the document into `~/Library/Application Support/Kiso/Copies/<conversation>/`, under a free
name, and opens the copy with `/usr/bin/open -g -b <bundle id>`, after the grant: so no refused app is handed a file. The answer names
the copy and says the person's own file is not touched, and that the model puts the copy back with a command, which has its own
approvals. **Unproven:** that the page is the copy's window. The helper's `open` takes the app's focused, else main, else first window.
A window chosen by its title would close this, and is asked of the helper only if the sitting shows it is needed.

## 6. Answers

- **`look`:** the page, the snapshot, the outline as lines (`e12 button "Save" = "value"`, a password field as `(password)`, a cut
  value with its length), what the helper said was left out, and the picture through `ToolResult.pictures`, as the browser's.
- **An action:** done; or nothing was done, and why; or, when the helper says `uncertain`, "it may have taken effect. Kiso does not
  repeat it: look before you act again". Kiso never sends an action again by itself.
- **The permissions:** before the first step after the helper starts, main reads both with `status`. If one is off, the permission
  guide (ADR-0071 section 3a) is shown, sharing main's link to the helper; until both are on, nothing is sent. `PERMISSION_GONE` makes
  the next step read them again.

## 7. What the card is drawn from

Main sends kiso's page one event per conversation, through the bridge's channel: `{type: "computer", work, named}`. `named` holds the
latest 24 calls that asked, each with the call's id, the app, the step, the level asked for, the target's name or the menu path, why it
asks, and the copy's name. A call that macOS turned away (`NOT_ALLOWED_BY_MACOS`, which may be macOS asking in its own window) is
sent with `waiting`. Names are cut to one plain line (`live.ts`, `plain`). The app's icon is not sent yet: the UI's PR asks for it.

## 8. Proofs

`scripts/checks/computer-tool.mjs`, with a double for Kiso Computer:
- off, the request is the same byte for byte as before, and on it differs in the tool list alone;
- off, the app's tools are the very function as before;
- the grant at Look, then at Use; plain steps run without a question;
- Full access asks for the app and for Send; Manual asks every step; Plan sends no action;
- refused and look-only apps; no yes, no grant and no window; a name that pays is refused; text on screen widens nothing;
- a run without the card's yes, or with another seal, sends nothing;
- `uncertain` is said and sent once; a stop and a conversation's end reach the helper;
- a document is opened as a copy, in the background, and Save on the copy is plain;
- the steps that always ask, in English and Chinese;
- without both permissions the guide is shown and nothing is sent.

With the off path made to build the tool, and with the names not judged, five of these fail.

## 9. Budget

`src` grows by about 420 lines, to about 5,510 of 5,200. Raising it is the owner's; this PR does not raise it.
