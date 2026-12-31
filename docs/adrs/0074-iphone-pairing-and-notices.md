# ADR-0074: Kiso for iPhone: pairing, notices and answers

> A paired phone is a shell on this computer, like every signed-in device (ADR-0066). This decides how a phone becomes one, how it
> is told that Kiso waits, and how an answer from its lock screen is held to the exact act it would allow.

- **Status:** Proposed, 2026-12-30. The owner approved the plan on 2026-12-30, with the change that Allow on a notice is
  never blind; the design was reviewed by the leader the same day (rev 2). Merging the PR that adds this file accepts it.
- **Layer:** `apps/web` (host doors, the notice sender, Settings › Devices), `apps/ios` (new), `services/push-relay` (new). No change
  in `core`, `runtime`, `protocol`, `server`, `client` or the terminal. Nothing the model sees changes.
- **Companions:** ADR-0066 (one remote address), ADR-0058 (kiso web's doors), the kiso-secrets spec (`findSecret`).
- **Reverses, by the owner's decision of 2026-12-30:**
  1. ADR-0066 §5 "not built: a QR code; notifications". Both are built here; the QR encoder is our own code.
  2. ADR-0066 §3 "a device signs in again after 30 days, however much it is used". A paired *phone* stays signed in until signed
     out, or until 90 days pass with no use. Browsers keep 30 days.
  3. `apps/web/src/main/approvals.ts`: "what is announced is the tool's name and the folder's name, never what the tool was asked
     to do: a command can carry a secret". For the phone only, the sealed notice carries a shell command, so that Allow on the lock
     screen is never blind (§ 4). The reason the old line gave still holds; § 4.3 answers it.

## 1. What is decided

- Pairing by a one-time code read **only inside Kiso** (its camera, or a paste into it), never as an openable link. The phone
  trades it for a long-lived device secret kept in its Keychain.
- Each launch the phone trades that secret for the same session cookie a browser holds, kept only in memory.
- Notices go through a small relay run by us (the owner's Cloudflare account), which holds our APNs key and sees only ciphertext
  and values that mean nothing outside. People who build the app themselves can push straight to Apple with their own key.
- A notice is sealed with a key only the phone and this computer hold. For the shell tool only, it carries the exact command,
  unaltered. Allow is offered only when the phone opened it, the command is drawable as itself and fits, and it is fresh.
  Otherwise: Deny and Open.
- An answer from the phone names the exact decision and a digest of what will run. The computer refuses an answer that is stale,
  already given, or for anything else. A lock-screen answer is a one-time allow or deny, nothing more.
- Approvals never pass through the relay. The phone answers the computer directly, over Tailscale.
- **Until a real iPhone has answered § 8 items 1, 2 and 4, Allow on the notice is built but off by default in code**; Deny and
  Open work. If item 1 fails, Allow on the notice leaves.

## 2. Pairing

1. A signed-in page **on this computer** (Settings › Devices › Pair a phone) asks the host for a code. It is the code ADR-0066 §3
   already makes: 256 bits, once, two minutes, kept hashed, bound to the remote address. A page at the remote address cannot make
   one (unchanged).
2. The page draws, as a QR code (byte mode, level M), the text `KISO-PAIR-1 <base64url of {"u": <remote origin>, "c": <code>}>`.
   It is not a URL and Kiso registers no URL scheme: no other app can claim it, and the system Camera offers it only as
   text. The page says "Scan this inside the Kiso app".
3. The phone makes, with `SecRandomCopyBytes`: a 32-byte **notice key**, a 16-byte **key id** (`d`, random, a name for the key
   that means nothing outside), and, when a relay is used, registers with it (§ 5), which leaves it a relay **id** and the
   **send secret** it gives the computer.
4. `POST /auth/device` at `u`, body `{code, name, keyId, noticeKey, relay?: {id, sendSecret}}` (name ≤ 64 characters; 2 KB at
   most). No relay URL: the computer sends only to the relay address it was given on the computer (§ 5, "Where the relay
   is"), never to one a phone supplies. The host applies ADR-0066 §2 checks 1–6 (proxy marks, `Host`,
   https, the configured `Tailscale-User-Login`, no `Authorization`), then the code. A wrong code counts towards the existing
   ten-in-two-minutes limit for codes.
5. Answer: `{deviceId, deviceSecret}` (16 and 32 random bytes, base64url), the computer's name and kiso's version. The host keeps a **phone row**
   in `web.json` (mode 0600, under its lock, as sessions are now): `deviceId`, SHA-256 of `deviceSecret`, name, address, created,
   last used, `keyId`, the notice key (the host must have it to seal), the relay id and send secret.
6. The phone keeps, per paired computer: `deviceSecret` as `kSecAttrAccessibleWhenUnlockedThisDeviceOnly` and the phone secret as
   `AfterFirstUnlockThisDeviceOnly`, both in the app's own access group (its App ID); and the notice key as
   `AfterFirstUnlockThisDeviceOnly` in the one group its notification extension shares, which holds nothing else. None syncs or
   restores onto another phone.
7. A phone may be paired with several computers, one in use at a time (Settings › Computers). Each pairing has its own device id,
   secrets, key id and relay row; pairing the same computer again replaces the old pairing. A notice's key id names the computer
   it came from, so its Open and its answer go there, whichever is in use.

**What remains.** The code is worth something only to a device on the person's tailnet with the person's login (ADR-0066 §2,
check 4) within two minutes, once. A phone is on the tailnet as a whole, so another app *on the same phone* qualifies. Such an app
gets the code only if the person scans the QR code with it instead of with Kiso, or reads the clipboard after the person copied
the code (iOS shows a "pasted from" banner; Kiso's own paste uses `UIPasteControl`, so Kiso needs no paste prompt). If it pairs
first, the person's own scan fails with "This code was already used" and the stranger shows in Settings › Devices by the name it
gave. Not closed: a hostile app the person runs on their own phone, while Tailscale is on.

**The local door.** At 127.0.0.1 the same doors exist only when the host is started with `KISO_WEB_PHONE_DEV=1`, for the
Simulator. Otherwise `/auth/device` answers 404 there.

## 3. The device session

- `POST /auth/device-session {deviceId, deviceSecret}` → the session cookie of that address (`__Host-kiso_web` remote,
  `kiso_web_<port>` local in development), `HttpOnly`, `SameSite=Strict`, `Max-Age` 24 h, belonging to the phone row.
- The app puts it into a non-persistent `WKWebsiteDataStore` with `WKHTTPCookieStore.setCookie`, then loads the page. Proven in
  the Simulator (§ 8): the page is signed in and its script cannot read the cookie. The cookie is never on disk.
- **Only one answer forgets a pairing:** `401 {"error": "unknown_device"}`, which the host gives when no phone row has that
  device id or the secret does not match it. Then the app forgets that computer, deletes its Keychain items and unregisters from
  the relay with its phone secret. Any other 401 or 403 is ADR-0066's checks turning the request away before the phone is looked
  at (another Tailscale login, a missing proxy header, a host started without `--remote`): the app keeps the pairing and says
  "mac-studio turned this phone away", with what to check. The same holds for `/desk/device-answer`.
- A secret the Keychain cannot give now (`errSecInteractionNotAllowed`: the phone is locked) is not a missing one. Only
  `errSecItemNotFound` counts as gone; every other status keeps the pairing and waits for the phone to be unlocked.
- The session lasts 24 h; the app trades again quietly when it comes back after 12 h, and once on a 401 page load.
- Wrong device secrets are not counted. A device secret is 256 random bits, so a limit protects nothing, and a shared count
  would let anyone keep every phone out by sending ten wrong ones. Pairing codes keep their limit (§ 2).
- Each trade drops that phone's older sessions but the newest (a request may still carry it), and phone sessions never count
  against the 50 the host keeps for browsers: a phone that signs in often cannot sign the person's browsers out.
- The three doors are matched by their whole path; `/auth/device-anything` is not one of them.
- A phone row ends when signed out, or 90 days after its last use (counted by the host).

## 4. Notices

### 4.1 What is sent

The sender reads the host's existing notice queue (`approvals.ts`: an approval that waits, or a run that ended, while the person
is not in front of it). For each phone row it seals:

```
plaintext (JSON, UTF-8):
  { v: 1, kind: "approval" | "done", computer, folder, key, session, decision?, issued (ms),
    tool?, shows?, digest? }
nonce:  12 random bytes
sealed: AES-256-GCM(noticeKey, nonce, plaintext, aad = "kiso-notice/1/" + keyId)
```

`shows` and `digest` are put in only for the **shell** tool, and only when all hold:

- the input's keys are within `{command, description, foregroundMs}`: `background`, `readyWhen`, `timeoutMs` or any key not
  listed changes what happens, or how long it may run, without being shown, so the notice gets no `shows`;
- the command is drawn as itself: no code point of the Unicode categories Cc, Cf, Cn, Co, Cs, Zl, Zp, Mn, Me, and no
  space separator other than U+0020, and no right-to-left letter or digit (the blocks U+0590–U+08FF, U+FB1D–U+FDFF,
  U+FE70–U+FEFF, U+10800–U+10FFF and U+1E800–U+1EFFF: Hebrew, Arabic, Syriac, Thaana, NKo and the rest, which reorder the text
  around them on screen with no format character at all). That excludes newlines, tabs, the bidirectional controls (U+202A–U+202E, U+2066–U+2069),
  zero-width characters (U+200B–U+200D, U+2060, U+FEFF), variation selectors and tag characters. No space at either end and no
  two spaces in a row, which could push the rest out of sight. The text is never altered: such a command simply gets no `shows`;
- it is at most 160 code points;
- `findSecret` (kiso-secrets) finds nothing in it. That is precision over recall and can miss a secret: what protects
  the text is the sealing; the patterns only reduce what the screen shows.

`shows` is then the command exactly. `digest` is SHA-256 of the canonical JSON (keys sorted, no spaces, UTF-8) of
`{tool, input (the full input, every key), cwd}` of the pending decision. Every other tool (edits, MCP tools, `computer`,
the browser) gets neither: a path or a name is not the whole act. Those notices offer Deny and Open.

The push, as the relay builds it (§ 5):

```
{ "aps": { "alert": { "title": "Kiso", "body": "Kiso is waiting for you" }, "mutable-content": 1,
           "category": "approval-open" | "done", "sound": "default" },
  "k": { "v": 1, "d": <keyId>, "n": <nonce>, "c": <sealed> } }
```

Headers: `apns-push-type: alert`, `apns-collapse-id: <collapse>`, `apns-expiration` ten minutes ahead. No `thread-id`:
the extension sets the thread to the computer after opening. `d` is the random key id; `collapse` is the first 16 bytes of
HMAC-SHA-256(noticeKey, "collapse/" + decision or seq), base64url. Neither means anything to the relay or Apple.

### 4.2 What the phone shows

The notification service extension finds the key by `d` and opens `c`. It checks `shows` against the same drawable rule as the
host (both must agree), and that `issued` is under ten minutes old.

| Opened? | kind | `shows` present, drawable, fresh | Title / body | Category (actions) |
|---|---|---|---|---|
| yes | approval | yes, and Allow on the notice is switched on | "garden-planner is waiting for you" / "Allow running `npm test -- test/frost.test.js`?" | `approval`: Allow, Deny, Open |
| yes | approval | no, or Allow switched off | "garden-planner is waiting for you" / "It wants to run a command" (or "…to edit a file", by tool) / "Open Kiso to see it." | `approval-open`: Deny, Open |
| yes | done | — | "garden-planner is done" / "on mac-studio" | `done`: Open |
| no (no key for `d`, damaged, extension out of time or crashed) | — | — | the original: "Kiso" / "Kiso is waiting for you" | as sent: `approval-open` or `done`. Never Allow |

The original payload never names the `approval` category, so whatever goes wrong shows no Allow: when the extension does not
finish, iOS shows the original content **[read: `serviceExtensionTimeWillExpire()`]**; that this includes the original category
is our reading, to be shown on a real iPhone (§ 8, item 1). Allow and Deny are `.authenticationRequired` (Deny also
`.destructive`); Open is `.foreground`.

Previews: the categories set `hiddenPreviewsBodyPlaceholder` "Kiso is waiting for you" and not `.hiddenPreviewsShowTitle`, since
the title names the folder. With iOS's default, Show Previews "When Unlocked", a locked phone shows neither title nor body
**[read: `UNShowPreviewsSetting`, `hiddenPreviewsShowTitle`]**. The app reads `showPreviewsSetting`; with Allow on the notice
on and Show Previews set to Always, its Settings says: "Your lock screen shows notice text, so commands Kiso asks about are
visible there." While Allow on the notice is off, a notice names no command, and Settings says only: "Notices are sealed so
only this phone can read them. Open Kiso to see a command and allow it."

### 4.3 What the unsealed text leaves behind

- On the phone, the shown title and body stay in Notification Center until cleared. Where iOS keeps delivered notices, and under
  which protection class, Apple does not document **[read: Apple Platform Security; `removeDeliveredNotifications`]**. In the
  Simulator a delivered notice with its text outlived reinstalling the app (§ 8).
- So an approval notice is replaced once its decision no longer waits, however it was answered (on the page, on a phone, or the
  run ended): the host's watch sees the decision leave and sends `answered` with the same `apns-collapse-id`, sealed, "garden-planner
  was answered" / "on mac-studio", no command and no actions, `interruption-level: passive`, no sound, priority 5. Every approval
  notice gets one, with or without a command, since a stale "waiting for you" is wrong too. If the person had already swiped the
  first away, the replacement may appear on its own as a quiet entry in Notification Center **[guess, § 8 item 3]**. When the app comes to the front it removes all its delivered
  notices: the page shows what still waits.
- The extension writes nothing to disk. It hands the app, in `userInfo`, only `{keyId, key, session, decision, issued, digest}`;
  never the command.
- On the computer the notice key and the relay send secret sit in `web.json` beside the session hashes. They are live secrets, so
  `web.json` is on the list of files the model's tools may not read, beside `auth.json`. A process that can read that file can
  already sign in as the person; with two relay secrets it still cannot move the phone's relay row (§ 5).

## 5. The relay

A Cloudflare Worker, `services/push-relay/`, public. It holds the APNs `.p8` key as a Worker secret and stores, per phone,
`{token, env, sha256(phoneSecret), sha256(sendSecret)}` and the last day's send times; nothing else. Rows unused for 90 days are
dropped. No request or payload logging.

**Each phone is one Durable Object** (SQLite storage, on the free plan), holding its row and its counters; registrations are
counted in an object named after the address. Workers KV was the first draft and is wrong here, by Cloudflare's own limits
(read 2026-12-30): one write a second per key, so two notices at once make one `put` fail and lose the push; a write may take
60 s or more to reach other places, so re-putting the row on a notice can write an old device token over a new one; and the free
plan allows 1,000 writes a day, which three writes a notice spends at about 330 notices a day across every phone. KV with a daily
refresh and the rate-limit binding was weighed and is not smaller: the binding counts per place and only over 10 or 60 seconds,
so the hourly limit would still need a counter. A Durable Object takes one request at a time, so the counters are exact; a notice
never writes the row; it costs one write (its time, written after the push and allowed to fail, so a failed counter never loses
a push), and the 90-day end is an alarm moved at most once a day. The free plan allows 100,000 such writes a day.

** Two secrets, both made by the phone.** The **phone secret** stays on the phone: it alone may change the device token or
delete the row. The **send secret** goes to the computer at pairing: it may send, and delete the row at sign-out. A stolen
`web.json` can spam one phone with blobs it cannot get opened, and delete the row; it cannot point the row at another device.

| Call | Who | Body | Does |
|---|---|---|---|
| `POST /v1/phones` | the phone | `{token, env: "sandbox" \| "production", phoneHash, sendHash}` | makes `id` (16 random bytes); 30 a day per IP |
| `PUT /v1/phones/<id>` | the phone, `Authorization: Bearer <phoneSecret>` | `{token}` | a new device token |
| `DELETE /v1/phones/<id>` | the phone (phone secret) or the computer (send secret) | — | forgets the row |
| `POST /v1/phones/<id>/notices` | the computer, Bearer send secret | `{kind: "approval" \| "done" \| "answered", collapse, k}` (the kind one of these three exactly) | builds the push of § 4.1 itself and sends it; `k` ≤ 3 KB; `collapse` 22 characters; 60 an hour, 10 a minute per id |

The computer cannot choose the category, the visible text, the topic or the thread: the relay writes them. "answered" goes out
with `category: "done"`, `interruption-level: passive`, no sound, priority 5.

If the relay is taken over: it learns device tokens and timing, and can drop, delay or repeat notices. It cannot read them (no
key), forge one the phone opens (GCM), add Allow (the phone decides that), or answer anything (answers do not pass through it).

**Where the relay is.** Kiso's relay answers at `https://relay.kiso.work`, a Custom Domain of the Worker (its workers.dev
address stays on beside it, so moving the address later keeps every phone's row). The app has it built in (`KISO_RELAY_URL` in
`apps/ios/Config/Kiso.xcconfig`). On the computer the host reads it only from `KISO_PUSH_RELAY`. The desktop app sets that to
Kiso's relay when it starts its host, unless the person's own environment names one (it wins; empty turns notices off;
`apps/desktop/src/relay.ts`). `kiso web` and the terminal set nothing, so they send no notice unless `KISO_PUSH_RELAY` is set.
Either way the computer calls the relay only for a paired phone that has a relay row: with none, nothing is sent
(`tests/web-phones.test.ts`).

Direct mode, for people who sign the app themselves: the host signs ES256 JWTs with the person's `.p8` (named on the computer) and
speaks HTTP/2 to Apple (Node built-ins), with the same payload and headers.

## 6. Answers from the lock screen

1. Allow or Deny is pressed. iOS asks for Face ID or the passcode, then wakes the app in the background (no `.foreground`).
2. The app reads `deviceSecret` (the phone is unlocked now; § 8 item 6), trades it for a session (§ 3), and posts
   `POST /desk/device-answer {key, session, decision, verdict: "allow" | "deny", digest}` to the computer over Tailscale.
   `digest` is the one from the sealed notice; for Deny it may be absent.
3. The host answers only if all hold, else 409 naming which one failed:
   - the session's pending decision is exactly `decision`, and it still waits (not answered on another device, not cancelled, not
     replaced by a later one);
   - for Allow: the tool is shell, and `digest` equals the digest the host computes now from that decision's tool, full input and
     working folder (§ 4.1). The host also re-applies § 4.1's key list: an input with any other key cannot be allowed from a
     phone;
   - the session belongs to a phone row that is not signed out.
4. It applies the verdict as a **one-time** allow or deny, through the same path the page's once-only Allow and Deny
   take. A lock-screen answer never saves a rule ("don't ask again", "always allow in this folder") and never changes the
   permission mode. A proof shows it: after an Allow from the phone, the same command asks again, and no rule is written.
5. The app posts a local notice of the outcome: nothing on success (the replacement arrives), "Already answered on mac-studio" on
   409, "Couldn't reach mac-studio — open to answer" when the computer cannot be reached (the decision keeps waiting).
6. While Allow on the notice is switched off, the app refuses an Allow itself, even one that reaches it; Deny still goes.
   The host refuses one too (`409 {failed: "allow_off"}`) until § 8 items 1, 2 and 4 pass: both switches move together.

## 6a. Which notices a phone gets

Settings › Notifications has "When Kiso waits for you" and "When a conversation finishes", per computer. A phone cannot drop a push
it was sent (that needs an entitlement Apple grants rarely), so the phone tells the computer:
`POST /desk/device-notices {approval, done}` with its session, and the computer's sender leaves out what is off. Both start on.

## 7. Signing out

- On the computer: Settings › Devices › Sign out, or `kiso web --revoke-sessions`: the row goes, its sessions end at once, and the
  computer tells the relay `DELETE` with the send secret (best effort). The notice key goes with the row.
- On the phone: the app's Settings › Sign this phone out: `POST /auth/device-revoke` with its secret, relay `DELETE` with the
  phone secret, Keychain items deleted.
- A lost phone: sign it out on the computer, and remove it from the tailnet in Tailscale's admin page.

## 8. Proven, and not proven

Proven in throwaway code on the iOS 27.3 Simulator (Xcode 27.3), not in the repository:

- A cookie from `/auth/connect` received by `URLSession` (`HttpOnly`, `SameSite=Strict`) and set with `WKHTTPCookieStore.setCookie`
  into a non-persistent store signs the real kiso web page in; `document.cookie` does not show it.
- In WKWebView `Notification` and `PushManager` are `undefined`, and there is no `serviceWorker`.
- A pairing link opened from outside reached the app after iOS's "Open in …?". That is why Kiso registers no URL scheme (§ 2.2).
- A link typed through the Chinese Pinyin keyboard was mangled by its composition. The app takes the code by camera or by a
  paste control, never typed.
- `simctl push` does not run a notification service extension (registered with PlugInKit, it did not run), as Apple's notes imply.
  The category in the payload arrives as sent.
- Delivered notices, text included, survived reinstalling the app.
- iOS 27 stops an app built with the iOS 27 SDK that has no scene life cycle: the app uses `UIScene`.

Only a real iPhone with real APNs can answer (needs the Apple account):

1. That the extension's category choice decides the actions shown, and that a timeout or crash shows no Allow.
2. With a passcode and "When Unlocked": what the locked phone shows, and whether Allow and Deny are offered there.
3. That a collapse-id replacement removes the command from Notification Center, and what a swiped-away first notice leaves.
4. That a background wake from an action reaches the computer over Tailscale (VPN On Demand).
5. The keyboard and the file picker in the web view.
6. That `deviceSecret` (`WhenUnlocked`) can be read in the background wake straight after Face ID on the lock screen.
7. That the long view shows all 160 characters of a command, unwrapped or wrapped but whole.
8. That a script's `click()` on a link to another site is not reported as `linkActivated`, so it does not open Safari.

Allow on the notice stays off in code until 1, 2 and 4 pass.

### Tried on a real iPhone, 2026-12-31 (TestFlight 0.1.0 (1), production APNs, the relay at its own domain)

Driven from the computer with a scripted model in a throwaway home; the phone was the owner's, on Tailscale.

- **Pairing over the tailnet:** paired with a relay row. A phone that pressed "Not now" on the notices screen is never asked
  again and iOS lists no Notifications page for Kiso, so the only way on was to pair again (fixed in the app: Settings shows
  the permission's state and the way on).
- **A done notice, phone locked:** arrived, sealed, and was opened by the extension. Its long view has one action, Open.
- **Item 1, passed:** with Allow on the notice off, the long view of an approval showed exactly Deny and "Open the
  conversation": the category the extension set decided the actions. Timeout and crash were not tried.
- **Item 2, partly:** locked, the notice shows its title and the computer, and no command. That is by design while Allow on
  the notice is off (§ 4.1's table); what a passcode with "When Unlocked" changes was not tried apart.
- **Open** lands in the conversation the notice is about, and its approval card shows the whole command. Allow from that
  card works.
- **Item 4, not proven.** One Deny reached the computer, but it was pressed inside the app, not on the notice. How we know:
  answering from a notice always signs the phone in first (`/auth/device-session`), and that sets the phone's `lastUsed` on
  the computer. `lastUsed` stayed at the pairing time through the Deny, so no background wake reached the computer. Item 4
  and item 3 stay open for the next build; Allow on the notice stays off.
- **Items 3, 5, 6, 7 and 8:** not tried. Item 7 cannot be seen while the notice carries no command.

Found on the way and fixed apart: the collapse id named only the decision, and decision ids repeat across conversations, so
one conversation's notice hid another's; a question answered before its notice went out still sent it; and the app's own
Settings could not be reached while connected.

Not answerable on any device: where iOS stores delivered notice text at rest. Apple does not say.

Tests in the first PRs: the drawable rule, one case per excluded category and each named code point (§ 4.1), on both sides; the
key list for shell inputs; the digest's canonical form against a fixed vector (host only: the phone hands back the digest it
was sealed and never computes one); a sealed notice made by the host's code opened by the app's (a fixed vector made with
Node's crypto is in the app's tests); a stale, an answered and a
mismatched answer each refused; the one-time rule.

## 9. When to overturn this

- Apple's extension cannot choose a category: then no Allow on the lock screen at all.
- The relay must carry anything a phone can read without its key.
- A second person must be let in (ADR-0066 §8).
