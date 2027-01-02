# ADR-0073: The model's `computer` tool

> One tool, `computer`, lets the model use an app on the person's Mac in the background, through Kiso Computer Use (ADR-0071) and its
> engine (ADR-0072). It is off unless the app is started with `KISO_DESKTOP_COMPUTER=1`; while it is off, nothing of it is made and
> every request is the same, byte for byte. The person allows each app per conversation, at Look or Use, in every mode, Full access
> included; a step whose name may send, remove or pay is asked about first, as the browser's on an outside site.

- **Status:** Proposed, 2026-12-29. The owner approved the name `computer` and its description on 2026-12-29, relayed by the leader,
  and E3's words the same day (section 1); any other change to the words needs their yes again. Merging the PR that adds this file accepts it.
- **Why now:** PR 3 of plan-computer-use rev 4, section 15: the tool, copies of documents, and the steps that always ask. The card, Stop
  and Take over are PR 4 (the UI), which draws from what this sends.
- **Layer:** `apps/desktop`: `src/computer-tool.ts` (the host's process), `src/computer/use.ts` and `documents.ts` (main), the wiring,
  a check; and in `apps/web/src/main`, one field of `BrowserWork` (`document`, section 5) and a `settled` word to the Work's listener
  (section 2), which only the desktop app uses. No kernel
  change, no new dependency, no system-prompt byte. `helper/` is not touched.

## 1. The tool

Name `computer`. Its words are in `src/computer-tool.ts` (`DESCRIPTION`, `PARAMETERS`): one flat object, as `browser`'s, since every
provider takes one. Actions: `list`, `open` (`app`, optional `file`), `look` (`page`, optional `picture`), `click`, `set`, `type`, `press`,
`scroll` (each `page`, `snapshot`, `target`, and `text`, `key` or `direction`), `menu` (`page`, `snapshot`, `path`), `close`. A field an
action does not take, or one it lacks, is answered before anything is asked (`wrongFields`).

**E3** (ADR-0072: right and double clicks, a click at a point, a drag) is built. **Offered since 2026-12-29** (the leader, once
the engine landed points, doubles and drags behind other windows): a point, a double click and a drag; the right click stays off
until its proof. `OFFERS` holds one constant each, and `words()` makes the description and the schema from it: off, they are the approved ones byte for byte; each on
adds its own clause and fields alone, and `wrongFields` takes no field that is not offered. **The owner approved E3's words on
2026-12-29**, relayed by the leader, with the leader's correction in them: a point `x`, `y` is in the picture of the last look, in
the picture's pixels, and so are `drag`'s `from` and `to`; the helper places it in the window. All on, the sentence reads
"`click` also takes `button: "right"` (then `item`, a name from the menu it read) or `count: 2`, or, for a control the outline
lacks, a point `x`, `y` in the picture of the last look; `drag` goes `from` an entry or a point `to` another". Each stays off until
the sitting proves it on a real Mac: nothing unproven is offered. A double click is kept behind its own constant too, as it falls back
to events where a control offers no `AXOpen`. Any other wording needs the owner's yes again. Judged: a menu read by a right click is plain, an `item` chosen is judged
by its name as a menu item, a double click as a click on its target; a drag always asks. **A click at a point is judged by what it
hits**: the helper's `at` reads, from the same snapshot and sending nothing, the outline row drawn on top at that point. A row is
judged exactly as a click on it (never, ask, the sheet's words, a document that is not Kiso's copy, a control with no name); the
card names it and marks its frame; and the act is sent by its index, which the helper checks against the snapshot. Nothing the
outline knows (a canvas), an index the snapshot lacks, or no answer is asked as a point with no name, ringed where it is, and sent
as the point. A point that `at` refuses as it would the act (a password field, covered, outside the window, a control the outline
did not reach) is refused at once with that reason, and nothing is asked; `unchecked` is asked. The row is in the seal even when nothing is asked, so a yes given for one control never presses another, even one of
the same name. The same holds for `count: 2` at a point. An event posted to
the app answers "sent; the next look shows whether it took"; the helper's refusals (the person active, a control there, covered,
outside the window, no picture, the app come to the front) are said in words. A menu's items are the app's text, between marks.

## 2. The way of a call

- The host's process holds the tool's words and its approval. The gate forbids it to reach `src/computer/`, so its half lives in
  `src/computer-tool.ts`, which imports only types.
- A call goes to main as `{type: "computer", id, work, call}`. `call.op` is `judge` (from the approval: must the person be asked?) or
  `run` (from the tool). Main answers as for `browser` (`BrowserReply`: words, `ask`, a `seal`, a picture).
- Main (`ComputerUse`) starts Kiso Computer Use when first needed (`startHelper`, ADR-0071), with the conversation's id as the helper's
  `conversation`. A helper that ends takes its grants and pages along, here and there.
- **Every call gets one answer** (`answerOf`): a Kiso Computer Use that is off answers that it is off, and a throw is said. A judge that
  throws asks, never allows; a step a throw cut off is said as one that may have taken effect.
- Stopped calls: on abort the host sends `computer-stop`, and main sends the helper `stop` for the conversation. What was not sent is not
  sent (ADR-0072). A run that settles sends `computer-stop` too, so the helper lets go of the window (the web host's task hub gains
  `settled`). A conversation that is over sends `computer-end`, and main revokes its grants. The Work keeps one listener, so with both
  tools on, `desktopTools` hears it once and tells both.
- **Off:** `desktopTools(browser, undefined)` returns the browser's own function (or none), the very one as before, and main makes no
  `ComputerUse`. The check runs the web host three times with a recording model: as before, with the tool off, and on. Off is the same
  as before, byte for byte. On differs only in the tool list, which gains `computer`, the control that shows the recording would see it.

## 3. Grants

- **One question per app and conversation, with three answers** (the owner's mock-ups, approved 2026-12-29): Allow in this
  conversation (Use), Look only, Don't allow. `open` of an app not yet allowed asks once; the first action does not ask again. After
  Look only, an action is refused with that reason and no card comes up by itself. A look-only app's card has two answers.
- **The third answer, with no change to the approval:** it stays a yes or a no. Before the page answers yes, it tells main the level
  the person chose (its bridge call, the UI's PR), and main takes it only for an `open` it is asking about (`choose`). An answer that
  names no level, as one from elsewhere, is Look only, and the helper lowers Use for an app that can only be looked at. The helper
  holds the grants (ADR-0071); main keeps a mirror only to judge.
- **The helper's refusals are answered before any question:** a refused kind (Kiso, developer tools, browsers, System Settings, password
  managers and money, unsigned) is not asked about. A look-only app (mail, chat, calendar, contacts, App Store, Finder, FaceTime) is
  never asked for Use; its actions are refused. Chat is found by its category (social networking) and its schemes, but work chat and
  meeting apps say "business" and claim no chat scheme, so they are look only by bundle id, each as its vendor declares it (Apple's
  App Store lookup, the app's own Info.plist, or the vendor's help): Slack, new Teams, WeCom, DingTalk, Feishu, Lark, Tencent Meeting
  and VooV Meeting. **Known gap:** Zoom, classic Teams and DingTalk's direct download are not on the list, because no vendor source
  gave their ids (Zoom and Teams are not in the Mac App Store); until read from an installed app, they can be granted Use.
- **An app that does not run** is judged first from its bundle on disk (the helper's `judge`, an Info.plist read, by name in the
  Applications folders): a refused kind is refused before anything is asked or started, a name that is no app is said so, and the
  card offers the level the bundle allows. After the yes it is started with `/usr/bin/open -g -a` (in the background) and read again
  from the running app. From a helper older than `judge`, the refusal is read only once it runs. A name with a `/` is refused, so that
  no path is started.
- **An app signed ad hoc** (no developer signature: what a person's own build is) is asked with the same card plus one line, the
  owner's words (2026-12-29): "This app has no developer signature, so macOS can't tell who made it. Allow it only if you built it
  or trust it." Before asking, main reads the bundle's signature from the helper's `judge` (by bundle id, for an app that runs
  too); the refused kinds and the look-only rules come first. The yes covers that build only: its cdhash is in the seal, and the
  grant names it (`adhoc: true, cdhash`), which the helper refuses with `build_changed` when the running build is another. A build
  swapped after the grant is refused at `open` (`not_the_app_granted`): main drops the grant, and the next `open` asks again. It
  is asked in every conversation and remembered no longer. If the person says no, the model reads one plain reason (the card's
  `no`, which the page sends with its no). From a helper that does not give the signature, nothing is asked differently and the
  grant is refused as before (`adhoc_not_asked`).
- **Full access does not skip a grant**, nor a step of section 4. Manual asks every step. Plan mode only looks: every action is refused.
- **Asked only of a person at the Mac.** A new app is asked only while the Mac is in use (no input for less than
  two minutes, the screen not locked) and Kiso's window is shown. Otherwise, as in a run nobody watches or one followed from a phone,
  it is refused at once and the model is told why; it is never left waiting. **What this misses:** a card answered on a phone while
  someone is at the Mac; the host does not say where an answer came from.
- **A yes covers one step, once, for two minutes** (as the browser's, it is sealed): the app's bundle id, the page, the snapshot, the
  target, its name and the key. A run whose judge differs from its yes sends nothing and says so, and so does a run that needed a yes
  and has none, or whose yes is more than two minutes old. After the yes the helper checks the target against the same snapshot
  (ADR-0072); a `STALE_SNAPSHOT` spends the yes, and the step is asked again.
- **Taken back at once:** the card's Stop using (the bridge's `revoke-app`, with the conversation and the bundle id) and the end of the
  conversation call the helper's `revoke`, which cancels what is in flight and drops the pages.

## 4. Steps that always ask

`risk` judges a step by its own target, read from the outline as the helper gave it:
- **`stakes()` of the browser's outside sites** (`browser/stakes.ts`), with its words in English and Chinese, on facts made from the
  outline entry: its name, and whether it is a field, a box of lines, a search field or a link. A name that pays or moves money is
  refused, and is the person's to do.
- **Keys are judged by what they press, not by the control's name.** Space presses the focused control, so it is judged as a click on
  it (in a field it is a space). Return presses the window's default button, so it is judged by that button's name; when the outline
  cannot say which it is, it asks. In a box of lines Return asks: in many apps, web ones above all, it sends, and `type` puts a line
  break in without a key. Delete is plain in a field only. Any other key asks unless it
  is on a short list: Tab, Shift-Tab, Escape, the arrows, Home, End, Page Up and Down, and Cmd-C, Cmd-A, Cmd-F, Cmd-Z, Cmd-Shift-Z. So
  Cmd-S, Cmd-W, Cmd-Q and Cmd-Delete always ask (and the helper refuses them beneath that).
- **A click or menu item with no name:** nothing to judge it by.
- **A harmless name in a harmful sheet** ("Delete the sheet Drafts?", OK): a click, Space or Return on a control in the window's sheet
  is judged by the sheet's words too (its texts and fields with the control's name; the other buttons, Cancel among them, are left
  out). Which rows a sheet holds is the helper's `dialog` (section 5). It landed at c1af64ee; from a helper without it, a window that shows a
  sheet asks for every click and Return.
- **Save, Close, Quit, Replace, Overwrite, Revert, Erase and Empty** (and their Chinese) on a document that is not Kiso's
  copy. A menu item is judged by the last item of its path. **A window is Kiso's copy only when it shows that it is:** its
  `AXDocument` is the copy's real path. Never a guess and never a title (two windows can have one); an app that gives no `AXDocument`
  is the person's document, so these ask.
- **Amendment (the owner, 2027-01-01): Share and Upload ask on Kiso's copy too.** This reverses the line above that had them ask
  only on a document that is not the copy. The copy holds the person's content, so sharing or uploading it reaches others as finally
  as sharing their own file would. They are among the names that always ask (with their Chinese), and no longer among those that ask
  only off the copy.
- **Purchase, Subscribe, Start subscription, Renew and Donate** (and their Chinese) always ask (the fresh review, 2026-12-31): an
  allowed app with a saved card spends money on them. A bare "subscription" does not ask, and the Chinese for subscribe asks only as a
  whole name, as it also names a subscription.
- **Text on screen is data.** It reaches the model between marks it cannot know beforehand (`<<app <id> <name>>>`); a mark in it, the
  end mark and any case of either included, is broken up. A name an app gives itself is cut to one plain line of 60 characters
  wherever Kiso says it: in the marks, `list`, a page's head and a refusal. A step is judged only by its target, so text that asks for a step widens nothing.
- **What this misses:** a control with a harmless name can still send or delete ("OK", "Done") outside a sheet; an app may save as one types; a synced
  document may reach others at once. The helper keeps its own refusals beneath these (password fields, keys outside its short list, the
  Apple menu and Services).

## 5. Copies

- **Which files.** The host's process places `file` by the conversation's own rule (`BrowserWork.document`): its whole path through its
  links (`diskPath`), and refused in the places the file tools never read: the secret places (`kiso-secrets`), the files the policy
  protects and Kiso's own folder. `read_file` itself reads anywhere else without a question, in every mode (#31), with its result
  framed as outside content. `computer` is stricter, as the copy goes to another app and its picture to the model: a file inside the
  conversation's folder or one it was given asks nothing beyond the app's grant; one outside is asked, whatever was granted, with its
  whole path on the card (`copy`, `outside`) and in the seal, so a link changed after the yes sends nothing.
- **What is copied:** a regular file, or a package folder of the apps that keep a document so (Pages, Numbers, Keynote, TextEdit's
  `.rtfd`) holding nothing but files and folders; 100 MB and 10,000 entries at most, more than an office document holds, and a copy of
  it takes about a second. A plain folder, a pipe, a device or a package holding a link is refused before anything is asked.
- **Where, and until when:** in the conversation's own folder of files (`<id>.files/copies/`), under a free name. They go with the
  conversation when it is deleted, as its pictures do, and a delete a kill cut short is finished on the next start; not when it is
  archived or a run ends, as the result may still be there.

`open` copies the document after the grant, and opens the copy with `/usr/bin/open -g -b <bundle id>`, after the grant: so no refused app is handed a file. The answer names
the copy and says the person's own file is not touched, and that the model puts the copy back with a command, which has its own
approvals. With `document` (the copy's path), the helper's `open` takes only the window whose `AXDocument` resolves to it, the
frontmost of them, waiting within its deadline; where the app gives no window a document, a window that was not there at Kiso's last
`open` of the app, or any if it started in the last 20 s, said as `found_by: "new_window"`; else `NO_WINDOW`, why `document`, and
never the focused window (2026-12-30). A page still counts as the copy only by its `AXDocument` (section 4).

**Known limit.** The helper keeps what it has seen of an app's windows only while it runs: an app that gives no documents and was
already running before Kiso's first `open` of it, or before the helper started again, answers `NO_WINDOW` for a file until it is
started anew.

**From the helper:** read-only facts, agreed by the leader on 2026-12-29 and asked of the helper's PR: `document` (the window's
`AXDocument`) on `open` and `look`, and `default_button` (the `element_index` of the window's default button) on `look`. Until they
land, every page is the person's document and every Return asks. A third, `window_size` (the window's size in points, on a look
with a picture), lets the card ring the control; without it no ring is drawn. All three landed at ac105ceb. A fourth, `dialog` (the
`element_index` range of the window's sheet and what it holds), was asked for on 2026-12-29 (section 4).

## 6. Answers

- **`look`:** the page, the snapshot, the outline as lines (`e12 button "Save" = "value"`, a password field as `(password)`, a cut
  value with its length), what the helper said was left out, and the picture through `ToolResult.pictures`, as the browser's.
- **An action:** done; or nothing was done, and why; or, when the helper says `uncertain`, "it may have taken effect. Kiso does not
  repeat it: look before you act again". Kiso never sends an action again by itself.
- **The permissions:** before the first step after the helper starts, main reads both with `status`. If one is off, the permission
  guide (ADR-0071 section 3a) is shown, sharing main's link to the helper; until both are on, nothing is sent. `PERMISSION_GONE` makes
  the next step read them again.

**Known limits of the helper's writes and looks** (proven in the lab on the mini, 2026-12-29 to 2026-12-31; accepted, not fixed):
- **Hidden content is overwritten.** A field whose whole content the app hides from Accessibility reads as an empty leaf: a write
  takes it for empty and replaces what it held (accepted by the owner, 2026-12-30). Anything worse than that is asked again.
- **A textarea of only line breaks is refused.** A leaf of blanks with a line break is a rich editor's empty state, never an
  input's, so it is not written by value; a real textarea holding only blank lines is refused with it.
- **An app may stop drawing a window that is out of view.** Chromium marks a minimised or fully covered window's page hidden and
  updates neither its outline nor its picture: a window covered before any look shows about eleven rows and no fields, and the
  picture can be old. No public way keeps a hidden page drawing. The look says `hidden` and main's line asks the model to have the
  person bring the window into view; writes into it all landed in the lab and were all answered `uncertain`.
- **A see-through cover is read as a cover.** `hidden` counts the opaque windows above, alone or together (two halves side by side
  agree with macOS). A window with an alpha of 1 whose content is see-through cannot be told from an opaque one in the window list,
  so a window under it is said `hidden` while it shows: a needless "may be old", never a missed one.
- **A field that takes the focus late can lose its text to a later type.** A native field not focused is given the focus for a
  set or type, and the focus is put back after. A field that refuses the focus and takes it later is answered "focus moved", since
  where the focus ends cannot be known; if it then selects all its text, as an AppKit field does on taking the focus, a later type
  writes over that selection. Measured on a field made for it (Kiso Proof N's N Slow, which takes the focus 0.7 s after refusing it,
  slot 7, 2026-12-31).
- **A point's square is judged at the picture's scale.** The square around a point is cut from the look's picture and from the whole
  window taken again at that picture's size, on one grid (before 2026-12-31 it was taken alone, and every point on text in a window
  larger than the picture budget was refused as changed: the mini's Numbers, 1260 by 960, changed 0.2). Where the picture is much
  smaller than the window (under 3/4 of it), a blinking caret of 1 point spreads past the 4 % guard and the point is refused: a look
  again, never a wrong click. A selection ring that comes around the cell under the point is a change, and is refused as one.
- **Another Space is untried.** A window on another Space is not on screen and is said `hidden`; no row has tried it.

## 7. What the card is drawn from

Main sends kiso's page one event per conversation, through the bridge's channel: `{type: "computer", work, named, gone?}` (the type
`ComputerNamed`, `src/computer/use.ts`; E3's marks: `at`, a point in the picture's pixels, a small ring; `ends`, a drag's two ends,
each a frame or a point). `named` holds the latest 24 calls that asked, each with the call's id, the app and its bundle
id, the step, the level the card offers (`use`: three answers; `look`: two), the target's name or the menu path, why it asks, and the
document's whole path, with `outside` when it is outside the conversation's folder (a card then with no level: a yes or a no for that
file alone). An `open` of a refused app is sent with `refused`, for the stream's one line, though nothing is asked. A step that always
asks carries the picture it was judged on, as the look's tool call whose result holds it with the picture's size, and the target's
frame in window points, so that the card rings the control. A call that macOS turned away (`NOT_ALLOWED_BY_MACOS`, which may be macOS
asking in its own window) is sent with `waiting`; a permission found off, with `gone`, and the page's Turn on runs the guide
(`setup`). `grants()` lists what is allowed now, for Settings; a look-only app's card carries `lookOnly`; an app signed ad hoc, `adhoc` (the
card's line, section 3) and `no`, the words the page sends as the reason of a no. Names are cut to one plain line (`live.ts`, `plain`). The UI's PR adds the app's icon.

## 8. Proofs

`scripts/checks/computer-tool.mjs`, with a double for Kiso Computer Use:
- off, the request is the same byte for byte as before, and on it differs in the tool list alone;
- off, the app's tools are the very function as before;
- one question per app: Allow grants Use at once, and plain steps then run without a question; Look only refuses steps and asks
  nothing; an answer that names no level is Look only; a level for a call not being asked is not taken;
- Full access asks for the app and for Send; Manual asks every step; Plan sends no action;
- refused and look-only apps; no yes, no grant and no window; a name that pays is refused; text on screen widens nothing;
- a run without the card's yes, or with another seal, sends nothing;
- `uncertain` is said and sent once; a stop and a conversation's end reach the helper;
- a document is opened as a copy, in the background, and Save on the copy is plain;
- the steps that always ask, in English and Chinese;
- without both permissions the guide is shown and nothing is sent;
- a file outside the folder, or a link to one, is asked though the app is allowed, by its real path; a secret place is refused;
- a package is copied whole; a folder, a pipe, a package holding a link and a file over 100 MB are refused;
- with both tools on, the Work's one listener reaches both, and a settled run sends `computer-stop`;
- E3 by one constant each, the words byte for byte the approved ones while off; a point and a drag ask, marked; a menu read, an item
  judged, a double click; the point and the ends sent as given, and in the seal;
- an app that does not run is judged from its bundle before the question: a browser is refused and not started;
- every call gets one answer; a sheet's words judge the button in it, and Return presses it; Return in a box of lines asks; an app's
  own name is one line in `list`, a refusal and a page's head.

- a window is the copy only by its `AXDocument`; keys by what they press; the default button; Space on a button;
- a yes spent by a stale snapshot, and one more than two minutes old; nobody at the Mac; Stop using; marks in the app's text.

Each guard was broken once in the built files (the tool built while off, names not judged, the copy guessed, every key harmless,
the end mark let through, a yes that never ages, nobody asked whether someone is there, no level taken as Use, a level for any
call, Look only that acts; then: no question outside the folder, no secret places, any kind of file, no link check, no size limit,
no catch, no sheet words, Return in a box of lines plain, app names as given): the checks that cover it failed.

## 9. Budget

`src` grows by 658 lines, to 5,744 (43 of them E3's; the ad hoc question adds 18 more; with computer-ui's and the engine's work merged, and a point judged by what it hits, the tree is at 5,985 of 6,000), and the web host's `src/main` by 25, to 5,607 of its 5,700. The owner raised its budget from 5,200 to 6,000 on 2026-12-29, for this tool and what its UI needs;
the tool keeps to about 600.
