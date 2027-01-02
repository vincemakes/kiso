# ADR-0072: Kiso Computer Use's engine, written here

> How Kiso Computer Use (ADR-0071) looks at an app's window and acts on it: our own Swift, public macOS calls first, inside the helper.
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
| `look` | One walk of the window's tree. Each element is read in one round trip (`AXUIElementCopyMultipleAttributeValues`), and **the elements themselves are held** for the snapshot; at most 800, 40 deep. A table, outline or list that names its visible rows (`kAXVisibleRowsAttribute`) has the others read last, once everything that can be seen has been read, so that 800 is not spent on rows no one sees. A look that stops at 800 says `truncated`. A value longer than 500 characters is shown cut, with `value_cut` and its whole `value_length`. The model is never shown a password field's value or a run of mask characters. Read-only facts for the model's tool: `document` as for `open`; `default_button`, the `element_index` of `kAXDefaultButtonAttribute` in this outline, or null; `dialog`, the indices `[first, last]` of the window's frontmost sheet or dialog (`AXSheet`, or subrole `AXDialog` or `AXSystemDialog`) and everything in it, or null, so that an "OK" is judged by the sheet's words; and, with a picture, `window_size` in points, `[width, height]`. |
| picture | ScreenCaptureKit, a filter of that window alone, at most 1,600 pixels wide. Every password field's frame, and every field showing a run of mask characters, is covered in grey a little wider than the field, so that not even its dots show the length. The frames are read again after the picture: if one moved, the picture is taken once more, then `CANNOT_CAPTURE` (`fields_moved`). A picture that cannot be covered does not leave, and a look the app ended early gives no picture. **What stays uncovered:** a password shown in plain text (a "show password" box), which no field marks; and fields past the 800 a look reads. There is no second route: the window-list call is unavailable to our target, so a refusal is `CANNOT_CAPTURE`, or `PERMISSION_GONE` when Screen Recording is missing. |
| `click` | The held element's `AXPress`. `button: "right"`, `count: 2`, or a point (`x`, `y` in **the picture's own pixels**, as the model sees it; the helper turns them into window points) go by §2a. |
| `drag` | From and to, each an element's index or a point (`{x, y}` in the picture's pixels), by §2a. |
| `judge` | An app judged before Kiso starts it, from its bundle on disk (`bundle_id`, a `path` to an `.app`, or a `name` in the Applications folders): `name`, `bundle_id`, `at_most` and `refused` as `list` says them. Needs no conversation. Its signature is checked only at the grant. |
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
use), never to the system: the pointer never moves. Each event is built as AppKit builds one (`NSEvent.mouseEvent`, public), so it
carries the page's window number, the click count and no modifier.

**Three private calls, and what they are for.** Measured on the mini (macOS 27.3, 2026-12-29), public events alone do not reach a
window that is not in front: an event with no window number never reaches a window, and one with a number but no place inside the
window is read by AppKit at (-1, -1). Nor does a view that refuses the first mouse (AppKit's default, SwiftUI's drag gesture,
Chromium) act on a click while its window is not key. So the engine uses, all from `Behind.swift` and nowhere else:
- **a call that sets an event's place inside its window**, and its reader, from the window server's private framework: the
  event's screen place is public, its window place is not, and setting the screen place clears it;
- **a call that posts a focus record to a process**, with the public-looking call that names the process for it: it makes the
  page's window key **without raising it or activating its app**, just before a point's events, and gives it back after. The
  record names no window, and the front app is never touched, so its window stays key throughout (the lab: 200 of 200 letters
  typed into the front app at the keyboard's path while 20 points went behind, none lost, its window never lost key).

These are not in Apple's headers and **may change or go away with any macOS release**. They are looked up by name when the helper
starts, and a self-test reports each one (`focus_record`, `window_point`). If one is missing, every point, drag and double click
sent as events answers `NOT_SUPPORTED` (`behind_unavailable`, `result: "not_sent"`) before anything is sent, and the model is
told to use the app's controls by their index; Accessibility's acts are unaffected. If the focus record is refused at run time,
the answer is `NOT_SUPPORTED` (`focus_refused`) and nothing more is sent. If a release keeps the names but changes what they do,
the engine cannot tell beforehand: a point may then land nowhere, which the next look shows, and the front-app check (below)
still holds, because the front app is read after every event whatever the calls did. No other private call is used: not the
window server's own event post, not an authentication message on events, and no outside click to prime a window.

**Only with Accessibility for Kiso Computer Use itself.** macOS lets a process post events to another only with Accessibility for
that process (`CGPreflightPostEventAccess`). Under Accessibility's "Choose apps", the grant reaches chosen apps' trees but not
this: **clicks, keys and wheel events are dropped without an error**. So a point, a drag, a double click by events, a key and a
wheel scroll each check it first and answer `NOT_ALLOWED_BY_MACOS` (`post_events`, `result: "not_sent"`), naming the whole grant.
A look, `AXPress`, `set` and `type` work under either.

**On, as measured.** A point, a drag and a double click sent as events go without any proof named, since the sitting's rows
(the mini, 2026-12-29: AppKit, SwiftUI, Electron and Numbers, 20 of 20 each behind another app's window, some with a small window of another
app over the point (an 80x50 patch, not a window macOS counts as covered), the front app never changed). Where the private calls above are missing they answer `NOT_SUPPORTED` before anything is sent. A right click
stays `NOT_BUILT` (`menus_not_proven`) unless the call names `["menu"]`: Numbers' context menu item was not taken (0 of 5).

**An act says ok only for what it changed.** A scroll is judged by its page's content, read from up to 40 elements shown in the
view before and after, never by its bar alone: a bar that takes the value while the page does not move (Preview) goes on to the
wheel, and a wheel event is named to its window as a point's events are. A key is judged by the field's text, its selection and
which element has focus; nothing changed is `UNCERTAIN` (`nothing_changed`), never done.

- **Coordinates** are the picture's own pixels, as the model was shown it; the helper divides by the picture's pixels per point.
  The model never does that sum.
- **A point is allowed only** against the look that carried the picture, in a window whose frame has not moved since (else
  `STALE_SNAPSHOT moved`), inside it, where the window in front at that point is the page's (the helper's own overlay left out;
  else `covered`), and where Accessibility's hit test finds no control to use instead (`use_element`, with its index when the
  outline holds it) and no password field. The hit test goes **by role**: a real control (a button, a link, a check box, a radio
  button, a pop-up, a text field or area, a slider, a tab, a menu item, a row) with a route for the act is used by its index; a
  container or a picture (a group, a web area, an image, a scroll area, an unknown) lets the point through whatever it claims,
  since where one clicks in a drawing, a map or a canvas is the meaning, and Chromium marks a whole drawing area pressable.
  Editable text counts as a control: it is set, never clicked into. The hit test reads the element and at most four parents,
  stopping at the window, so that a label or a picture inside a button is the button, and a password field anywhere in that
  chain refuses. A hit test that does not answer is `unchecked`, never "nothing there". A drag may start on an item (a file, a row), but not on a control whose value can be
  set, such as a slider: that is `set`'s.
- **A point checks what it hits.** A frame that did not move says nothing of the contents. Just before the events, a square of 32
  points around the point is taken again (covered as the look's picture was) and compared with the same square of the snapshot's
  picture; more than 4% of its pixels changed by more than 32 of 255 in a channel is `STALE_SNAPSHOT content_changed`. The same at
  both ends of a drag. A square that cannot be taken refuses (`unchecked`). **A blinking caret** is about 1 by 16 points of 32 by
  32, under 2%: it passes, whichever phase each picture caught. **An animation** (a spinner, a progress bar, a video) in the
  square changes more than that: a point there is refused until it stops, which is the safe side, and the model is told to look
  again. A change under the threshold (a 1-pixel border's colour, a few letters) passes: the check is against a moved or redrawn
  layout, not against every change.
- **The person's input** is never mixed with ours: nothing goes while they hold a key, a modifier or a mouse button, or within
  0.5 s of their last input. The call waits inside itself for such a pause, up to 3 s, then answers `person_active`, so that
  steady typing cannot hold a point off for ever. The pointer is read after each event: if it moved, the engine stops.
- **No button is left down.** A click or drag stopped part way (the person, the front app, or the gate, read between events: a
  stop, a take over, the deadline) sends the up its last down is owed, where that down was: a click's at its point, a drag's
  where it began. Then it answers as it would.
- **The front app.** An event posted to a process skips the window server's click-to-front, so no activation is expected; an app
  may still bring itself forward on a mouse-down. The front app is read after every event; if it changed, the engine stops, puts
  the person's app back in front, answers `FRONT_APP_CHANGED` with `away_ms` (from the event to their app's return, since putting
  it back is itself an activation), and refuses events to that app while the helper runs. This finds and undoes such a change; it
  cannot prevent the first.
- **A context menu is never left open.** While a context menu is open the app's main thread is inside its tracking: the call that
  opened it does not return until it closes, and the main queue and default-mode timers stand still (the mini, 2026-12-29: 2.25 s
  for a menu shut after 2 s, 0 default-mode firings, 22 common-mode ones). So `AXShowMenu` may answer only at Accessibility's
  1-second timeout; that is taken as "maybe open", never as hung, and the menu is looked for, at most for one second more. An open
  menu would take the person's next click or key. A right click is refused while the app shows a menu already (`menu_open`: it may
  be the person's). The app is remembered as ours just before we ask, by conversation, and only then is a menu cancelled: a stop
  closes its own conversation's, a take over its page's, and nothing else is ever pressed or closed. It is read from the app's tree, and the item named `item` pressed: an exact
  title among the menu's own items, enabled, with **no menu of its own**, so that Services, Share and the like are refused by
  place whatever the language (`has_submenu`). Otherwise it is cancelled (`AXCancel`) and read back closed (`menu_closed`). A
  stop, a take over, sleep, a lost permission and a deadline cancel it too. A menu that cannot be closed is said, with Escape as
  the person's way out. Whether Accessibility answers inside the tracking at all is for the sitting; if it does not, right click
  stays off, which is a fine answer.
- **`AXOpen` may start another app or open another window or file.** After it, the answer says what came up (`came_up`: new apps
  by name and bundle id, new windows of the app), and `followed: false`: Kiso Computer Use acts in none of it, and an app with no grant
  is never followed. An app that took the front is put back, with `away_ms`.
- **Uncertain by nature.** A posted event has no answer from the app: every such action is `result: "uncertain"`,
  `route: "event_to_pid"`, judged by the next look.
- **Unproven until a sitting:** whether background windows take posted clicks and drags (rows: plain views with no
  Accessibility action, in AppKit (one that takes the first click in a window not in front and one that does not), SwiftUI and
  Electron test apps, that say in their own label what reached them; and a cell of Numbers clicked by a point, its selection read
  back); whether any app brings itself forward
  on one (rows: an AppKit, a SwiftUI and an Electron test app, Numbers and Preview, at least 20 posted events each, with another
  app in front); whether Accessibility answers inside a context menu's tracking, and how long `AXShowMenu` holds.

## 2b. The person's keys while our menu is open (`KeyTap.swift`)

The owner decided on 2027-01-01 that while a menu Kiso asked for may be open, the person's keys go to the app they are typing in,
not into that menu. A menu takes the keyboard while it is open, so without this a letter typed into another app can be lost, or
can land in the app behind, as a menu choice or as text.

**What it does.** Just before an opening's act (a right click, a pop-up, a pull-down, a page's `<select>`), the helper puts up a
session-level key tap. Each key down and key up goes straight to the app that is in front at that key, read afresh for every key,
and is not delivered to the menu. The tap comes down when the opening is done and its menu is closed, and never stays up more
than 1 s: the second is kept, and the tap taken down, on a thread of its own, so neither a pool full of the helper's
waiting work nor a held main thread can hold it (CI, 2027-01-01: on the default global queue it came late on a loaded runner). It goes with the helper's process if that ends. Taking it down lets every key by first, and waits for the keys already
on their way, so that none is lost as it goes.

A menu that comes late after a plain click, and that a watch closes once it has found it to be Kiso's, is held the same way
while it closes (the lab: a late menu stood about 270 ms after its cancel, and 4 letters landed). No tap goes up when a panel held
the keyboard while the watch waited for the menu: once the menu tracks, the focused app reads as the menu's own, so the panel
can no longer be seen then (the last reading, M2a). So the watch keeps its last answer while the menu's own app has the focus
(the app takes the keyboard 100 to 150 ms before its window is listed): our own menu never reads as a panel, and with none the
tap goes up for the close as before. A plain click's watch that never read the focus before the menu came counts a panel, and
puts no tap up; a watch after an opening starts from none, since the opening asked for a panel in its check. A key of the person's
while the watch closes the menu may have chosen an item, so its items are then not kept as "read and closed, nothing chosen" (M4).
- **One owner per app: a watch's close is a call on the app's worker** (the fifth reading). A watch waits off the worker,
  reading only the window list and the focus. Once its menu is up and no opening or menu path holds the app's ask, it takes that ask, keeps the
  menu's element as it read it, and parks its close with the ask. The close runs once, on the app's worker: queued there
  between acts, or before the next send of an act that runs (a gate's claim runs it first). So a type's next chunk, a scroll's
  next step or a menu path's next press never goes into our late menu, and no close of a watch ever runs beside an act. On the
  worker the close reads again and acts only on a window still standing. The key tap goes up there, only for that close. The
  ask is given back only once the menu is gone, so no watch takes an act's menu while it closes.
- A stop, a take over, sleep or quitting never waits for the worker. They close on a thread of their own every ask held, except a
  watch's close already running: that one they only end. It closes its menu, once, and then writes nothing, since its ask is gone.
- A watch's close past its time (20 s, queued behind a long act) gives up. It marks nothing hung, and the next look shows the
  menu as it stands. A call that waits behind one answers as behind any call of the app, named by the call that started the watch.
- **Known limits.** A menu later than the watch's time, and a submenu of a menu path that comes after the path's end, have no
  owner. A menu path holds its own ask, so a watch's menu that comes during it waits for the path's end (2.5 s at most), and the
  path's own close takes it. A handed element cleared by another act between the app's notification and the watch's first read
  (one turn, about 30 ms) is lost to that watch, which then reads the menu only if the app lists it or its control shows it.
- **A known limit: a chord just before a late menu's tap.** A chord sets keys aside only in a tap that stands, or one that
  replaces it. A plain click has no tap until its late menu is found, and a watch after an opening none after the opening's own
  has gone: a Cmd-Space the person presses in the moment before (about 0.2 s, before Spotlight has the keyboard) is not known to
  the tap that then goes up, and the letters they meant for Spotlight, a Return with them, go to the app in front. Nothing is
  built for it: a test of the modifiers would set aside the Shift of a capital letter too, and so ordinary typing.

After an opening that found no menu, a menu that comes
within 2 s with the app in front and a key of theirs since may be theirs (Space on a pop-up of theirs): only the menu the
opening's control shows is closed, and never by Escape; after a right click, which has no control, nothing is (M1). The same
holds in the opening's own first second, while it waits for its menu, for a pop-up or a menu button; if theirs is left then, a
watch still closes ours when it comes late (should G). A window that is not ours (a list of completions) does
not end that watch: it waits on for our menu (should D).
- **What leaving a late menu costs.** After a right click, or a `<select>` whose control shows no menu to Accessibility, a menu
  of ours more than a second late (0.3 s for a `<select>`), with the app in front and a key of the person's since, is left
  open: their keys go into it and can choose an item, and the next opening is refused (`menu_open`). It stands in the app they
  look at, so they see it; closing it could close theirs. Inside the opening's own second after a right click the two cannot be
  told apart, and ours left open took 63 letters in the lab, so there it is closed, theirs with it: a limit. So for a `<select>`
  in its 0.3 s, with the browser in front: a menu the person opens by key counts as the `<select>`'s, and is closed, by Escape if
  need be. So is the person
  pressing Space on the very control Kiso just tried: their menu is closed as ours.

**What it does not do.** Nothing of a key is kept, written, logged or put in an answer. The tap keeps two times, never a key: that
of the last key it took and that of the last it let by. It lets by, untouched: our own events; every key with Command or Control held (Cmd-C, Cmd-Tab and Cmd-Space work
as always), and after such a chord every key until the tap ends, a second at most, a tap that replaces it included: a panel
Cmd-Space opens (Spotlight) has its app behind, and the tap would send its letters to the app in front; a letter into our menu
is the lesser harm (the last reading, M2b); there a Return or a Space can choose an item, and the answer says `uncertain`. Command alone with C, V, X, Z, A or S edits in place and sets nothing aside; the
keys are read by position, so on another layout those chords set keys aside too; the modifier and lock keys themselves; every key when the menu's own app, or no app, is in front. It never takes a
click, a scroll or a volume key. No opening starts while a secure field (a password) is in front: macOS gives a tap no keys
then, so it could not keep them from the menu (`secure_input`, in the words a key press already uses). Nor while a panel holds
the keyboard without its app in front (Spotlight, a launcher): its keys would go to the app behind it. A reading of the focused
app that fails (other than "no value") counts as a panel. With the app Kiso works in
itself in front, the tap would let every key by, so none goes up there and 2 s of quiet are asked, as without it.

**What it changes in the answers.** An answer after an opening is uncertain (`person_active`) when the person pressed a key
since the act that may have reached the app: any key after the last one the tap took, whatever the reason the tap did not see it,
or one it let by. A key the tap sent to the app in front is not one. A click in the app still is. Before the opening, 0.5 s without input is asked, as for every other event; where
macOS refuses the tap, 2 s, as before it.

**Permission.** An active tap needs Accessibility, which the helper already has (Apple, WWDC19 701); Input Monitoring is for a
tap that only listens. Where the tap cannot be made, the opening falls back to the 2 s of quiet.

**Measured on the mini (2027-01-01, the lab's engine with the same tap; kiso-doc computer-compare, steps 14 to 17).**
- Without the tap: 5 letters landed and 3 were lost in 14 openings (step 14); 3 landed and 3 were lost in 112 (step 16); under a
  typist who never pauses, 45 of 500 lost, 12 changes in the app behind and 1 wrong item in 85 openings.
- With the tap: 1 letter lost in 554, typed about 3 ms after its call answered as the tap came down (that act answered
  uncertain); the way down above was written for it. Otherwise 0 lost and 0 landed: 500 of 500 under the hard typist, twice
  (pop-up and Numbers); 1,422 of 1,422 and 554 of 554 under a person-like one; 362 of 362 at 0.5 s of quiet.
- A secure field in front: not clean with the tap (250 typed, 232 received, one change behind), so no opening starts then.
- With a Chinese input method (Pinyin), the keys the tap sends go through it as typed ones do: 52 of 52 raw letters in order,
  no digit left, no composition left open; without the tap, 49 of 52 and 2 wrong items.
- The helper killed while the tap was up: gone 27 to 37 ms later in 6 of 6, no key lost, no menu left.
- While the menu's answer counted every key as the person's, a third to a half of the openings answered uncertain (29 of 84, 47
  of 101) though the tap had kept those keys from the menu; so a key it takes is not counted.
- A menu can be read up to 19 ms before its window is on screen (140 of 140 openings). An opening that closed it in that gap
  took "no window" for "closed", sent no cancel, and answered chosen in 55 ms while the menu came up after it: 2 letters landed.
  So a read menu is always cancelled, its window is waited for (at most 0.5 s) before any close or press, and the tap stays up
  until then.
- **A known limit: the helper killed while its menu stands.** A SIGKILL leaves no moment to close the menu, so it stays up and
  takes the person's keys until it closes: 6 of 6 kills in the instant the menu stood, 22 letters (the lab, step 20). Nothing
  is built for it: it needs the helper's own death within about 50 ms of a menu, and a watchdog would cost more than the case.
  A stop, a take over, sleep, quitting Kiso and SIGTERM all close the menu first: the helper ends by `finish`, which waits for
  the closes it started, a second at most. A menu still to come from a plain click when the helper ends has no owner yet,
  and stays, as after a SIGKILL.
- **A menu of another app refuses every opening of ours, and a menu of the app in front a click, a press or a menu path.** macOS tracks one menu at a time: a menu Kiso opened in an app behind
  closed the person's context menu in the app in front, every time, within about 0.2 s (the mini, 2027-01-01: a `<select>` in a web
  page, and by the code a native pop-up and a right click the same way). So before any opening (a `<select>`, a pop-up or menu
  button, a right click) the helper refuses while any process but the app and the helper has a window at the menu level, as the
  person's work (`person_active`, no new words). Under the lab engine: 9 of 9 openings refused while his menu stood, and it stood
  each time until his own click; with no menu of his, none refused so. A plain click or press, and the menu path (whose submenu
  may be built only when it is opened), are refused the same way, but only for a menu-level window of the app in front (not the
  helper's, not the app acted in): a window that always stands there for another process (an overlay utility) would otherwise
  refuse every click. With the app acted in itself in front, its own menu standing refuses a click or press, in the words an opening uses
  (`menu_open`: it may be the person's, a late one of Kiso's, or a list the app puts at that level; should F and I). A click
  asks again after its wait for the person's pause, which can last 3 s (should E). A window of alpha 0 is no menu (the last
  reading, should B). The menu path asks first, before anything else, and again before each press: every menu path waits while
  the app in front has a menu open, also one whose menus are all built already.
- **A known limit: a click refused only for the app in front.** A menu of the person's in an app not in front (a status menu, a
  panel's menu) is not seen by a click's check, and a click that opens a menu behind may close it. A click that opens no menu
  cannot be told from one that does before it is sent, so the check is the front app's alone.
- **A known limit: a window that always stands at the menu level.** One of another process that is visible refuses every
  opening for as long as it stands, in the words "the person is using the Mac now", and the model may try again and again.
- **A known limit: his menu opening in the moment after that check.** Between the check and the send there are about 10 ms; a
  menu of his that opens inside them is closed by ours, which is read and closed as usual. Nothing is built for it. The lab could
  not produce it: its calls run one at a time, so an opening sent with his click always came after it.
- **Not measured: an input method's candidate window and the menu bar's status menus.** At rest the mini had no window at the menu
  level (60 s and 20 s sampled; Notification Center stands at a level of its own). A status menu open is the person's, and
  refusing then is right; a candidate window at the menu level would stop every opening while it stands. Neither was read, as the
  mini keeps its ABC input source.
- **A known limit: a menu that comes more than a second after a plain click.** The app takes the keyboard as its menu starts,
  100 to 150 ms before the menu's window is listed, and no tap goes up before Kiso knows the menu is its own. Under a typist who
  never pauses: 3 of 10 tries, 5 letters lost and 2 landed. Nothing is built for it.
- **A gap between two taps let the person's keys into a right click's menu (fixed, the lab, 2027-01-02).** Around a right click,
  the watch that closes a late menu put up its own tap for the same app as the menu came. The old tap was taken down first, about
  40 ms of letting keys by and then none, and only then the new one went up. Keys in that gap went into our menu: 3 of 4,000 on
  the sitting copy and under the lab host, each at the menu's first moment, some answered ok. A Return or a Space there chose the
  item under the person's pointer, whenever it stood where the menu opened (6 of 6, each answered `uncertain`). A letter only
  moves the highlight. A lab tap at the HID level saw every lost key, and the session tap had let the first by as ending and never
  seen the next. Now the new tap goes up before the old one goes, and the old one routes as the new one does until it is gone.
  Under the lab host, with a typist of its own process and keys every 18 ms: 0 of 480 letters lost in 20 right clicks, 0 Returns
  in the menu and nothing chosen in 20 with the pointer where it opens. The native pop-up and the `<select>` never had the gap:
  0 keys in 40 openings.
- **The cap is where the guard ends.** With the lab's close held back 1.3 s (an injected delay, not load), 72 of 2,000 keys went
  into the menu, every one after the tap's first second while the menu still stood.
- An opening's own menu is never left to the person because they typed: a key opens no menu, it only goes into ours, which is
  closed (the lab: one left open took 63 letters and their keys chose an item). A click of theirs in the app, or the app come to
  the front, still leaves it, until the mini shows whether that is ever right.
- Still to read on the mini: this build's tap, live (the checks here only ever run it on stubs, never over the person's typing).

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
  - E3: right click read and closed; points, drags and double clicks with the proof flag; whether a point lands, read from plain
    views in AppKit, SwiftUI and Electron test apps and a Numbers cell; at least 20 posted events into each of five kinds of app,
    with another app in front;
  - the overlay over a held page, hands-off (the lead's ruling of 2026-12-29: no extra step for the person, no prompt of our own,
    no whole-screen picture): its panels in the window list, the look's picture kept for review, Show brings the held app forward
    and never Kiso Computer Use, the held app quit takes the overlay away and main hears `gone`. Take over is pressed by the overlay's
    own proof, not here. **Unproven on a real password prompt:** the overlay standing aside is shown by a check with a
    SecurityAgent window in the list; at the sitting it is recorded only if macOS asks by itself.
- **The comparison with the driver it replaces** is the engine design's frozen suite, run at the mini when the leader says it is
  free. It is not part of this PR.
