# push-relay

The notice relay for Kiso for iPhone (ADR-0074 § 5): a Cloudflare Worker, `worker.mjs`, with no dependency and no build step. It
holds the APNs key and, per phone, a device token and the hashes of two secrets the phone made, in one Durable Object per phone (why
not Workers KV: ADR-0074 § 5). It forwards sealed blobs it cannot open and writes every visible word of a push, the category and the
topic itself. Nothing is logged.

| Call | Who | Body | Does |
|---|---|---|---|
| `POST /v1/phones` | the phone | `{token, env: "sandbox" \| "production", phoneHash, sendHash}` | makes an id; 30 a day per address |
| `PUT /v1/phones/<id>` | the phone, `Bearer <phone secret>` | `{token}` | a new device token |
| `DELETE /v1/phones/<id>` | either secret | | forgets the row |
| `POST /v1/phones/<id>/notices` | the computer, `Bearer <send secret>` | `{kind: "approval" \| "done" \| "answered", collapse, k}` | one push; `k` at most 3 KB; 10 a minute, 60 an hour |

Rows unused for 90 days expire (an alarm, moved at most once a day). A token Apple answers as unregistered drops its row. A notice
costs one storage write, made after the push: a write that fails never loses a push.

## Tested here

`tests/push-relay.test.ts` runs the Worker in Node against a fake APNs and in-memory Durable Objects: the two secrets and what each
may do, the push's words, category and headers, a provider token that verifies with the key's public half, the limits, and a token
Apple no longer knows, two notices at once, a token moved during a notice, the writes a notice costs, and a storage that refuses.
**Not proven here:** that a deployed Worker reaches Apple. APNs speaks HTTP/2 only; whether a Worker's `fetch` to
`api.push.apple.com` succeeds must be checked once, on the owner's account, with a real device token.

## Deploying (the owner's steps; nothing here deploys)

1. In Cloudflare: a Worker from `worker.mjs`, with a Durable Object binding `PHONES` to its class `Phone`, declared in a migration
   as a SQLite class (`new_sqlite_classes = ["Phone"]`).
2. Add the secrets `APNS_KEY` (the text of the `.p8` key from the Apple Developer account, Keys, with APNs enabled), `APNS_KEY_ID`
   and `APNS_TEAM_ID`, and the variable `APNS_TOPIC` (the app's bundle id).
3. Put the Worker's address in `apps/ios/Config/Kiso.xcconfig` (`KISO_RELAY_URL`), and on each computer start kiso web with
   `KISO_PUSH_RELAY=<the same address>`.
