# ADR-0072: Kiso Computer's engine, written here

> How Kiso Computer (ADR-0071) looks at an app's window and acts on it: our own Swift, public macOS calls first, inside the helper.
> This first part (E1) looks, clicks, sets a value and chooses from a menu. Typing, keys and scrolling come in E2; right and
> double click, clicks at a point and drags in E3.

- **Status:** Proposed, 2026-12-28. The owner decided on 2026-12-28 that no third-party driver is used and the engine is written
  here, and must do more than the driver it replaces. The design and the line it is judged by were approved by the leader on
  2026-12-28 (kiso-doc's engine design, rev 1). Merging the PR that adds this file accepts it.
- **Layer:** `apps/desktop/helper/` only. No kernel change, no tool, no prompt byte, no dependency.

## 1. Where it runs

- **In the helper, one worker per app** (`Workers.swift`). Screen Recording does not pass to a child process (the spike's Q1
  control), so pictures must be taken in the helper whatever we choose.
- **Every AX message to an app waits at most 1 s** (`AXUIElementSetMessagingTimeout`). A whole look waits at most 2 s.
- **A call past its deadline leaves that app's worker hung.** The app's later calls answer `APP_NOT_RESPONDING` at once until the
  call returns, and at most 4 apps may be hung at once (`BUSY` past that).
- **Calls are answered as they end.** The lock guards the helper's state only, never an engine call, so the list never waits on an
  app.
- **What would move AX to a child:** an AX call seen to block past its timeout (cell H1 at the mini).

## 2. What it does

| Call | How |
|---|---|
| `open` | The app's focused, else main, else first window, from `kAXWindowsAttribute`, shown or not. Its window-server number is taken where exactly one window of the app has its frame and title. |
| `look` | One walk of the window's tree. Each element is read in one round trip (`AXUIElementCopyMultipleAttributeValues`), and **the elements themselves are held** for the snapshot; at most 800, 40 deep. The model is never shown a password field's value or a run of mask characters. |
| picture | ScreenCaptureKit, a filter of that window alone, at most 1,600 pixels wide. There is no second route: the window-list call is unavailable to our target, so a refusal is `CANNOT_CAPTURE`, or `PERMISSION_GONE` when Screen Recording is missing. |
| `click` | The held element's `AXPress`. A click at a point is `NOT_BUILT` until E3. |
| `set` | The held element's `kAXValueAttribute`, read back. Never a password field. |
| `menu` | The app's own menu bar along the path. An item is pressed without opening its menus where AX lists them already. A menu built only when opened is opened, then cancelled again and read back closed, whatever happened. |

- **Before an action** the held element is read again, in one round trip. It is still the one looked at when its role, name,
  value, enabled state and window are the same. A moved frame alone is not a change; it counts only for an action at a point.
  - An element that no longer answers is `STALE_SNAPSHOT changed:true`. This is how a rebuilt row is seen, where rows matched by
    text were not.
  - An action on a snapshot that is not the page's latest is `STALE_SNAPSHOT`.
- **Uncertain is not failed.** An action marks the moment it sends. If the app does not answer in time after that, the answer is
  `uncertain`, and the action is never sent again.
- **AX turned off** answers `kAXErrorAPIDisabled`. A fresh `--check` then names the permission (`PERMISSION_GONE`). A look with
  no element is never an empty window.

## 3. Proofs

- **`scripts/checks/computer.mjs`** compiles the engine's files with a test program of their own, with no permission and no window:
  - a hung app's call ends at its deadline;
  - its next call answers at once;
  - another app goes on;
  - past the most hung apps a new one is refused;
  - an app is answered again once its call returns;
  - what decides freshness (a frame does not);
  - what the model is shown of a password field.
- **`scripts/proofs/computer.mjs`** (Desktop job): every row of ADR-0071, with no page made and no app asked.
- **`scripts/proofs/computer-mini.mjs`** (the sitting):
  - a look with the Press button and one picture;
  - the password field hidden;
  - a click, judged by the app's own label;
  - Latin and Chinese set into a field;
  - set into the password field refused;
  - an old snapshot refused;
  - a click with a target from before Accessibility was taken away is `PERMISSION_GONE`.
- **The comparison with the driver it replaces** is the engine design's frozen suite, run at the mini when the leader says it is
  free. It is not part of this PR.
