# Kiso for iPhone

A thin shell around kiso web's phone page (`apps/web`), so that Kiso can tell you when it waits while the page is closed. The page
does everything; the app pairs with one computer, signs the page in, keeps it to that computer, and opens sealed notices. The
design is ADR-0074 (`docs/adrs/0074-iphone-pairing-and-notices.md`).

iOS 18 and later, iPhone only. No dependencies.

## Layout

| Folder | What |
|---|---|
| `Shared/` | compiled into the app and the extension: the drawable rule, sealing, what a notice shows, the Keychain |
| `Kiso/` | the app: pairing, the web view, Settings, answers from a notice |
| `NoticeService/` | the notification service extension: opens a sealed notice and decides its actions |
| `KisoTests/` | unit tests, run in the Simulator |
| `Config/` | Info.plists, entitlements, and `Kiso.xcconfig`, the one file the owner edits |

The project uses folder-synchronised groups: a new `.swift` file in one of these folders is in the build without touching
`project.pbxproj`.

## Build and test

```bash
cd apps/ios
xcodebuild test -project Kiso.xcodeproj -scheme Kiso -destination 'platform=iOS Simulator,name=iPhone 17' CODE_SIGN_IDENTITY=-
```

Built for iOS 18; tested on the Simulator runtime that is installed (27.3 when this was written).

## Trying it against a local kiso web

Until a host has the phone doors (`/auth/device`, `/auth/device-session`, `/desk/device-answer`), a Debug build can sign the page in
with the browser's own one-time connect code:

```bash
xcrun simctl launch booted dev.kiso.phone -KisoDevConnect http://127.0.0.1:<port> <code>
```

See "Screens the Simulator can show" below. None of these arguments
exists in a Release build.

## What the owner sets before TestFlight

In `Config/Kiso.xcconfig`: `DEVELOPMENT_TEAM`, `KISO_BUNDLE_ID` if `dev.kiso.phone` is not the App ID chosen, and `KISO_RELAY_URL`
once the relay is deployed. With Xcode signed in to the team, automatic signing makes the two App IDs (`<bundle id>` and
`<bundle id>.notices`) and turns on Push Notifications from the entitlements. The Keychain groups (`<team>.<bundle id>` and
`<team>.<bundle id>.shared`, in `Config/*.entitlements`) start with the team's prefix, so nothing is registered for them in the
Apple Developer account. In that account: only an APNs key, for the relay.

## Uploading a build to TestFlight

`apps/ios/testflight.sh <an empty folder outside the repository>` archives the committed tree (it refuses a working tree with
changes), signed for the team in `Config/Kiso.xcconfig`, exports it as App Store Connect would get it, and checks the package:
the bundle ids, the relay address, `aps-environment` `production`, `beta-reports-active`, no `get-task-allow`, the two keychain
groups, an Apple Distribution signature of the team, and no Simulator debug arguments. It uploads nothing. Run it again with
`--upload` on the same folder to check that archive once more and upload it, for internal testing only. Xcode must be signed in
to the team; the first run may make the distribution certificate. Raise `CURRENT_PROJECT_VERSION` before each new upload.

## Not yet

- Allow on a notice is built and off (`Flags.allowOnNotice`, and the app refuses an Allow itself) until a real iPhone has shown
  that the extension's category decides the actions, what a locked phone shows, and that an answer reaches the computer from the
  background (ADR-0074 § 8).
- Three pieces of the computer's side; the rest of it is in `apps/web` since PR 723. They are `GET /desk/app` (the app's
  "Update kiso on mac-studio" check), the page's "This phone" row that opens the app's settings, and the status-bar band. The relay
  is `services/push-relay`.
- "How it works" is a short alert, not a page of its own.
- Checked only on a real iPhone: taking a photo or video in the page's file picker (the Simulator has no camera; the microphone
  text is there), the keyboard in the web view, and downloads from the computer (built: `WKDownload`, then the share sheet;
  only the computer's own address and blobs download), and whether a script's `click()` on a link to another site opens Safari.

## Screens the Simulator can show

Debug builds take `-KisoDevScreen settings|down|paired|scan`, and `-KisoDevName <name>` after `-KisoDevConnect` to name the
computer as in the pictures.
