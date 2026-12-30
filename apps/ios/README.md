# Kiso for iPhone

A thin shell around kiso web's phone page (`apps/web`), so that Kiso can tell you when it waits while the page is closed. The page
does everything; the app pairs with one computer, signs the page in, keeps it to that computer, and opens sealed notices. The
design is ADR-0073 (`docs/adrs/0073-iphone-pairing-and-notices.md`).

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

Add `-KisoDevScreen settings` or `-KisoDevScreen down` to see the two native screens the page cannot open yet. Neither argument
exists in a Release build.

## What the owner sets before TestFlight

In `Config/Kiso.xcconfig`: `DEVELOPMENT_TEAM`, `KISO_BUNDLE_ID` if `dev.kiso.phone` is not the App ID chosen, and `KISO_RELAY_URL`
once the relay is deployed. In the Apple Developer account: the App ID with Push Notifications and a Keychain group
`<team>.<bundle id>.shared` for both the app and `<bundle id>.notices`; an APNs key for the relay. An app icon is still to come.

## Not yet

- Allow on a notice is built and off (`Flags.allowOnNotice`) until a real iPhone has shown that the extension's category decides the
  actions, what a locked phone shows, and that an answer reaches the computer from the background (ADR-0073 § 8).
- The computer's side (pairing page, phone doors, the sender) is a separate PR in `apps/web`; the relay is `services/push-relay`.
