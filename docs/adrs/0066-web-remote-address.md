# ADR-0066: kiso web, one remote address

> A signed-in device is a shell on this computer. Everything here decides who
> may become one; nothing here makes one harmless.

- **Status:** Proposed, 2026-12-14. The owner's merge of the PR that adds this
  file accepts it.
- **Baseline:** `origin/main` c4c3526b.
- **Layer:** `apps/web` only. No change in `core`, `runtime`, `protocol`,
  `server`, `client` or the terminal. Nothing the model sees changes.
- **Companions:** ADR-0050 (the lock the session file is written under),
  ADR-0058 (kiso web and its file doors).
- **Reverses:** "this computer only" as the whole of kiso web's sign-in. It
  stays the default, and the listener stays where it was.

## 1. The decision

`kiso web --remote https://<machine>.<tailnet>.ts.net --remote-user <login>`
lets the person's own devices use this computer's kiso web, through
`tailscale serve` running on the same computer. The proxy terminates TLS; kiso
still listens on 127.0.0.1 and no flag changes that. One address, one login.
kiso starts no proxy, configures none and looks nothing up: the person names
both, and runs the proxy themselves.

With the flag unset none of this code decides anything.

## 2. What a request must have

Checked on every request and on every stream's opening, in this order. Each
refuses alone, with everything else right.

| | Check | Refusal |
|---|---|---|
| 1 | no public-funnel mark (`Tailscale-Funnel-Request`) | 403 |
| 2 | `Host` is the named address | 403 |
| 3 | the proxy says the device came over https | 403 |
| 4 | `Tailscale-User-Login` is exactly the configured login; missing is a refusal (a tagged device has none) | 403 |
| 5 | an `Origin`, when there is one, is the named address | 403 |
| 6 | no `Authorization` header: the scripts' bearer token is not taken there, not even beside a good cookie | 403 |
| 7 | the device's own session cookie, not signed out and not expired | 401 |

1 to 6 are second locks and none is a sign-in. Any program on this computer can
reach the port and write the same headers; only 7 says who is asking.

**A device can write this computer's `Host`.** The proxy picks its target by
the TLS name and passes the client's `Host` on as it came. So with the flag
set, a request that carries a proxy's marks (`Tailscale-*`, `X-Forwarded-*`,
`Forwarded`) and any other `Host` is refused, 127.0.0.1 included: it is never
taken for a request made on this computer. Without this rule checks 1 to 6
could be stepped around by naming 127.0.0.1.

## 3. Pairing, and what a device holds

- A signed-in page on this computer, or the command at its start, makes a link:
  `https://<name>/#c=<code>`. The code is 256 random bits, kept hashed in
  memory, works once and for two minutes, as the connect code always has. It is
  in the fragment, which a browser does not send.
- A code and a session belong to the address they were made for. A code made
  here signs nobody in there, and the reverse; the same for a cookie.
- The cookie is `__Host-kiso_web`: `Secure`, `HttpOnly`, `SameSite=Strict`, for
  that host only. It lasts 30 days from pairing however much it is used, and
  the host checks that, not the browser.
- After ten wrong codes in two minutes the remote address takes none until the
  oldest is two minutes old. Signed-in devices and this computer are not
  affected.
- The device is a row in the same list as every browser, with its address, and
  is signed out there like any other: its streams end and its next request is
  refused. `--revoke-sessions` signs it out too.
- A device cannot make a link. Only a page on this computer can.

## 4. What a device may not ask

Refused at the remote address: typing in a provider key, opening a folder
picker or an app on this computer, and previews.

**These are guards against accidents, not a boundary.** A signed-in device can
send the model a message and approve a command, which is enough to do anything
this user can do here.

**A device chooses any permission tier, full access included,** as a page on
this computer does (the owner, 2026-12-14, during the phone trial). This
reverses the plan's "no remote action switches a session to full access". That
limit protected little: a signed-in device could already run anything by
approving it. What full access takes away is the question itself, on every
device at once, so a locked phone and signing out a lost one matter more.

**Previews are refused, not proxied.** Each preview is its own server on
another port and refuses any `Host` but its own, and the proxy points at kiso's
port alone, so they were not reachable to begin with. The door that opens one
is refused too, and the page served there may frame nothing.

**Amended 2026-12-31: a paired phone sees previews, in Kiso for iPhone's own
viewer, never on kiso's origin** (the owner agreed with the design of the
phone's preview viewer). A page, a PDF or a video the model made opened blank on
a phone: its preview server is on this computer's loopback address. Now, in the
app only, the page hands the app the file's path, and the app asks
`POST /desk/device-viewer {key, path}` with the phone's session. That door answers
a paired phone's device session alone (`phones.ts`), for a page, a PDF, a video
or a sound inside the Work's folder, with a ticket: 128 random bits, bound to that
session and that file's folder, gone after ten minutes unused or a restart.
The app reads the folder's files with it, `GET /desk/viewer/<ticket>/<rel>`,
which serves them with the previews' own refusals (dot-files, `node_modules`,
key-like names, a link out of the folder), ranges and no redirects, and answers
anything else with a plain 404 (`preview.ts`, one serving function for both).

The page is drawn in a web view of its own: its own non-persistent store, no
message handler, no windows, no downloads, at `kiso-view://file/<name>` from a
scheme handler, with the previews' sandbox. It may load its own files and
anything on https; a tapped https link opens in Safari; everything else is
cancelled. Proven in the app's own WKWebView (`ViewerTests`): a page there that
fetches, loads an image, posts a form and navigates to the computer's address
sends no kiso cookie and never navigates there, and its store stays empty; the
same page on the computer's own origin sends the cookie, and a viewer without
the rule lets its form and navigation through. Its policy is the desktop
preview's, word for word. A PDF is drawn by PDFKit, and a video or a sound plays
from a file of its own in the caches, downloaded to it as it comes and deleted
when the viewer closes, or at once when a load finishes after the viewer closed
or Open it again overtook it. The viewer's page answers carry the previews'
sandbox policy themselves, so a page opened straight at kiso's origin still runs in
an opaque origin. A .webm video or an .ogg sound, which the panel plays but iPhone
cannot, is refused in those words. A second phone's session gets nothing with the first
one's ticket, and a phone signed out on the computer gets nothing at all. Pictures, text, code and changes stay on the page.

## 5. Not built, on purpose

- A listener on any other address, or an option for one.
- Public tunnels. Funnel traffic is refused, not supported.
- The proxy's identity, or being on the tailnet, as a sign-in.
- A credential in a query string or a log.
- More than one address or login; a QR code (it costs a dependency or an
  encoder); notifications; a layout for phones (the next PR).

## 6. What is not proven here

The proof (`apps/web/scripts/proofs/remote.mjs`) puts a small proxy in front of
the host that does what the proxy's published source says it does to a
request's headers. It is not the real one. A real device, the real proxy, its
certificate, and a stream held open for a long time are for the owner's phone.

## 7. Known limits

**Only `tailscale serve` in its HTTPS mode is supported, and kiso cannot detect
another setup.** A remote request is recognised by what that proxy adds. A raw
TCP forward, or another reverse proxy that adds none of those headers and passes
`Host` through, makes a device look like this computer. It still cannot sign in:
it has neither this computer's cookie nor the token, and cannot get a connect
code. But the remote-only limits (the doors of § 4, the 30-day sign-in) would
not apply to a cookie of this computer's that it somehow held.

## 8. When to overturn this

- The proxy stops setting, or stops stripping, the headers of § 2.
- A second person, or a device without a login, has to be let in: that needs
  roles, which a shared shell key does not have.
