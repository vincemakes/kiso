# ADR-0072: Kiso Computer's engine, written here

> How Kiso Computer (ADR-0071) looks at an app's window and acts on it: our own Swift, public macOS calls first, inside the helper.
> E1 looks, clicks, sets a value and chooses from a menu; E2 types, presses keys and scrolls; E3 right and double clicks, clicks
> at a point and drags.

- **Status:** Proposed, 2026-12-28. The owner decided on 2026-12-28 that no third-party driver is used and the engine is written
  here, and must do more than the driver it replaces. The design and the line it is judged by were approved by the leader on
  2026-12-28 (kiso-doc's engine design, rev 1). Merging the PR that adds this file accepts it.
- **Layer:** `apps/desktop/helper/` only. No kernel change, no tool, no prompt byte, no dependency.

## 1. Where it runs

- **In the helper, one worker per app** (`Workers.swift`). Screen Recording does not pass to a child process (the spike's Q1
  control), so pictures must be taken in the helper whatever we choose.
- **Every AX message to an app waits at most 1 s** (`AXUIElementSetMessagingTimeout`). A whole look waits at most 2 s.
- **A call past its deadline leaves that app's worker hung.** The app's later calls answer `APP_NOT_RESPONDING` at once until the
  call returns, and at most 4 apps may be hung at once (`BUSY` past that). An app that ends takes its worker along, so that a new
  process with its pid inherits nothing.
- **A deadline counts from when the call starts.** A call still queued behind another call of the same app at its deadline answers
  `BUSY` (`app_busy`, naming the call that runs), never runs, and marks nothing hung: a long type is not a hung app.
- **Gates are registered as calls arrive.** The thread that reads the socket registers each action's gate, in the order of arrival,
  before any call is dispatched; `stop`, `close` and `revoke` cancel there too, and `close` and `revoke` take away the page or
  grant there first. Sleep and a lost permission take away the state before they cancel. Page and grant are checked again just before the
  engine starts. So an action that arrived before a stop is never sent after it.
- **Calls are answered as they end.** The lock guards the helper's state only, never an engine call, so the list never waits on an
  app.
- **What would move AX to a child:** an AX call seen to block past its timeout (cell H1 at the mini).

## 2. What it does

| Call | How |
|---|---|
| `open` | The app's focused, else main, else first window, from `kAXWindowsAttribute`, shown or not. Its window-server number is taken where exactly one window of the app has its frame and title. It says the window's `document` (`kAXDocumentAttribute`, a file URL, or null). |
| `look` | One walk of the window's tree. Each element is read in one round trip (`AXUIElementCopyMultipleAttributeValues`), and **the elements themselves are held** for the snapshot; at most 800, 40 deep. A table, outline or list that names its visible rows (`kAXVisibleRowsAttribute`) has the others read last, once everything that can be seen has been read, so that 800 is not spent on rows no one sees. A look that stops at 800 says `truncated`. A value longer than 500 characters is shown cut, with `value_cut` and its whole `value_length`. The model is never shown a password field's value or a run of mask characters. Read-only facts for the model's tool: `document` as for `open`; `default_button`, the `element_index` of `kAXDefaultButtonAttribute` in this outline, or null; and, with a picture, `window_size` in points, `[width, height]`. |
| picture | ScreenCaptureKit, a filter of that window alone, at most 1,600 pixels wide. Every password field's frame, and every field showing a run of mask characters, is covered in grey a little wider than the field, so that not even its dots show the length. The frames are read again after the picture: if one moved, the picture is taken once more, then `CANNOT_CAPTURE` (`fields_moved`). A picture that cannot be covered does not leave, and a look the app ended early gives no picture. **What stays uncovered:** a password shown in plain text (a "show password" box), which no field marks; and fields past the 800 a look reads. There is no second route: the window-list call is unavailable to our target, so a refusal is `CANNOT_CAPTURE`, or `PERMISSION_GONE` when Screen Recording is missing. |
| `click` | The held element's `AXPress`. `button: "right"`, `count: 2`, or a point (`x`, `y` in window points) go by §2a. |
| `drag` | From and to, each an element's index or a point (`{x, y}` in window points), by §2a. |
| `set` | The held element's `kAXValueAttribute`, read back. Never a password field, nor a field that shows a run of mask characters. A value the model was shown cut is refused unless the call says `replace_whole`: a model that writes back a cut value would destroy the rest of the person's text. |
| `menu` | The app's own menu bar along the path. An item is pressed without opening its menus where AX lists them already. A menu built only when opened is opened, then cancelled again and read back closed, whatever happened. **Refused whatever the path or language**, by place and structure, not title: the Apple menu (the menu bar's first item: Restart, Shut Down, Lock Screen, Force Quit, System Settings) and, in the app's own menu (the second), any item with a menu of its own, which is Services (it runs other programs). |
| `type` | Inserted at the held field's selection by setting `kAXSelectedTextAttribute`. **200 characters or fewer go in one write**, so undo is one step. Longer text goes in chunks of 32 characters, cut only between grapheme clusters, so no surrogate pair or combined character is split. After each chunk the field's **whole value** is compared with what it should hold (the selection counted in UTF-16, as Accessibility counts); if the person or the app changed it (an app that corrects or formats text does), the run stops and says how many characters are confirmed and that the last piece written may be in too; it never says nothing went in after a write that succeeded. The reply says how many undo steps it took. One call takes at most 10,000 characters, so its deadline has an upper bound. Never a password field. |
| `press` | A key event to the app's process, from a short list of keys and shortcuts, sent only with **focus proven just before each key**: the held element reads focused itself, and its window is the app's focused window. The engine may set focus on the element first, then proves it again; if it is not proven then, the answer is `KEY_NOT_SENT` (focus was moved, no key sent), never uncertain. Never while Secure Input is on (a password field focused anywhere): macOS would drop the key. |
| `scroll` | About one view, in the area around the held element: its scroll bar's value; else, up or down, an element about one view past the visible edge scrolled into view (`AXScrollToVisible`, for web content), found where the view is (a long list's children searched by halves), not from the page's top; else a wheel event to the app's process at the area's centre. Each reads the position back, for up to about 300 ms until it moves (a page that scrolls smoothly has not moved yet when the call returns): nothing moved is `NO_EFFECT`, not scrolled. |
| `stop` | Every call of the conversation not yet sent is cancelled, and sends nothing. A type stops within one chunk, and says how many characters went in. |

- **Before an action** the held element is read again, in one round trip. It is still the one looked at when its role, name,
  value, enabled state and window are the same. A moved frame alone is not a change; it counts only for an action at a point.
  - An element that no longer answers is `STALE_SNAPSHOT changed:true`. This is how a rebuilt row is seen, where rows matched by
    text were not.
  - An action on a snapshot that is not the page's latest is `STALE_SNAPSHOT`.
- **Each call has a gate, and a send claims it** in one atomic step: either the send goes ahead, or the call was cancelled first
  and sends nothing. The deadline, `revoke`, `close`, sleep, a permission found gone and `stop` cancel. So `not_sent` is true: a
  call still re-reading its target at its deadline, or queued behind a slow call on the same app, sends nothing when it goes on.
- **Uncertain is not failed.** After a claimed send, only the errors that prove nothing was done are plain
  (`kAXErrorActionUnsupported`, `kAXErrorAPIDisabled`); every other, and a deadline passed, is `uncertain`, and the action is never
  sent again. `kAXErrorInvalidUIElement` is among the others: a press that closes its own window may answer it after acting.
- **Keys under macOS's per-app grant.** Before a key, every running app is asked afresh, at once, with one wait of at most 0.5 s.
  Any app turned away refuses keys (`keys_under_per_app_grant`): a per-app grant is in use. Every app must answer yes in that ask
  (`keys_unprovable`), and the unknown ones are named in the answer. An earlier version let an unknown app other than the target
  through, on the premise that an app left out of the grant answers no at once. The mini disproved it on 2026-12-29: test app B,
  left out and stopped, answered unknown in 256 ms, since the process asked makes the decision. So, as this ADR said beforehand,
  keys refuse unknown apps again, and one hung app blocks keys on the whole Mac until it answers. That is the safe answer for now;
  the refusal's message names the app that does not answer, so the person can wait for it or quit it.
- **"Ask every time" under the per-app grant.** An app just chosen in System Settings starts undecided: macOS asks the person in a
  window, and until then Accessibility refuses it just as it refuses an app left out. No public call tells the two apart, so
  `NOT_ALLOWED_BY_MACOS` says both (`may_be_asking`: press Allow in macOS's window, or choose the app). Nothing of a no is kept: the
  next call asks afresh, and works once the person presses Allow. That allowance lasts a while only, so the question comes back.
- **An app still launching** answers Accessibility only once it has finished: `open` waits for that, at most 1.5 s of its 4 s.
- **Grants and pages belong to a conversation** (ADR-0071): a page of one is `NOT_ALLOWED` for another.
- **Electron apps** build their tree for Accessibility only when asked to, so a look would show an empty window. When `open` makes
  a page of an app that holds `Electron Framework.framework`, the helper reads `AXManualAccessibility` and sets it only if it is not
  on already. Only what the helper turned on is set back off, when no page of that app is left in any conversation: on `close`,
  `revoke` and sleep. One already on (a screen reader or another tool turned it on) is left as it was. If the helper ends first, it stays on until the
  app quits. What the person could notice while it is on: the app works a little harder and uses a little more memory, as with any
  screen reader; nothing on screen changes.
- **AX turned off** answers `kAXErrorAPIDisabled`. A fresh `--check` then names the permission (`PERMISSION_GONE`). A look with
  no element is never an empty window.

## 2a. Right and double click, a point, a drag (E3)

Accessibility first: a right click is the element's `AXShowMenu`, a double click its `AXOpen`. Only where the element has no such
action, or for a point or a drag, mouse events are posted **to the app's process** (`CGEvent.postToPid`, the public call E2's keys
use), never to the system: the pointer never moves. The events name the page's window (the public window fields), carry the click
count, and no modifier. **No private call** is used: a reference implementation focuses a window without raising it through
private window-server calls, and this engine does not. Where public events do not reach a background window, the answer says so.

- **A point is allowed only** against the look that carried the picture, in a window whose frame has not moved since (else
  `STALE_SNAPSHOT moved`), inside it, where the window in front at that point is the page's (the helper's own overlay left out;
  else `covered`), and where Accessibility's hit test finds no control to use instead (`use_element`, with its index when the
  outline holds it) and no password field. A drag may start on an item (a file, a row), but not on a control whose value can be
  set, such as a slider: that is `set`'s.
- **The person's input** is never mixed with ours: nothing goes while they hold a key, a modifier or a mouse button, or within
  0.5 s of their last input (`person_active`). The pointer is read before and after each event: if it moved, the engine stops.
- **The front app.** An event posted to a process skips the window server's click-to-front, so no activation is expected; an app
  may still bring itself forward on a mouse-down. The front app is read after every event; if it changed, the engine stops, puts
  the person's app back in front, answers `FRONT_APP_CHANGED`, and refuses points in that app while the helper runs. This finds
  and undoes such a change; it cannot prevent the first.
- **A menu is never left open.** A right click by either route reads the menu it opened from the app's tree, presses the enabled
  item named `item`, or else closes the menu again (`AXCancel`) and answers its `menu_items`: an open menu would hold the
  person's mouse. A menu Accessibility cannot see is said (`menu_unseen`), with Escape as the person's way out.
- **Uncertain by nature.** A posted event has no answer from the app: every such action is `result: "uncertain"`,
  `route: "event_to_pid"`, judged by the next look.
- **Unproven until a sitting:** whether background windows take posted clicks and drags, and whether any app brings itself
  forward on one.

## 3. Proofs

- **`scripts/checks/computer.mjs`** compiles the engine's files with a test program of their own, with no permission and no window:
  - a stop, or a close of the page, cancels every action that arrived before it; a look queued behind a long type is busy, never
    hung, and never runs; a deadline counts from the start; a key asks every app afresh, and any no or no answer refuses;
  - a hung app's call ends at its deadline; its next call answers at once; another app goes on; past the most hung apps a new one is
    refused; an app that ended leaves nothing hung to its pid;
  - a call past its deadline, or queued behind a slow one, sends nothing when it goes on; one that had sent is `uncertain`; closing
    a page, a revoke, `stop`, sleep and a lost permission cancel calls in flight;
  - after a send, `kAXErrorFailure` and the like are `uncertain`;
  - the Apple menu and Services are refused by place;
  - a cut value says its length, and `set` refuses it unless it replaces the whole;
  - a look that stops at its most says so, and rows no one sees are read last;
  - what the model is shown of a password field, and its frame covered in the picture;
  - type's chunks never start inside a grapheme; the value expected after a chunk is counted in UTF-16; every key on the list has
    an event and nothing else does; a scroll bar's step is one view and never runs past an end;
  - a stopped type says what may be in, never "0 went in" after a write; one type takes at most 10,000 characters; focus set and no
    key sent is a plain answer; far down a long page a scroll moves about one view, up and down, and nothing moved is not scrolled.
- **`scripts/proofs/computer.mjs`** (Desktop job): every row of ADR-0071, with no page made and no app asked.
- **`scripts/proofs/computer-mini.mjs`** (the sitting):
  - a look with the Press button and one picture;
  - the password field hidden;
  - a click, judged by the app's own label;
  - Latin and Chinese set into a field;
  - 250 characters typed in chunks, Chinese and an emoji among them, judged by the field's value;
  - stop during a type of 2,000 characters: what went in is what the field holds;
  - type into the password field refused; press with focus proven; with the password field focused, a key refused for Secure Input;
  - set into the password field refused;
  - an old snapshot refused;
  - a button that closes its own window: ok or `uncertain`, never a plain error;
  - keys with one hung app (test app B stopped): no key in A goes, B is named as unknown, and keys go again once B answers;
  - a button in a sheet: whether its window is the page's, and the click lands or is refused, never sent elsewhere;
  - a press that opens a modal alert: ok or `uncertain`, never `not_sent`, and how long `AXPress` took;
  - how long connecting takes with every pin checked;
  - a click with a target from before Accessibility was taken away is `PERMISSION_GONE`.
- **The comparison with the driver it replaces** is the engine design's frozen suite, run at the mini when the leader says it is
  free. It is not part of this PR.
