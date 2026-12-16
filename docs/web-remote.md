# kiso web from your other devices

kiso web listens on this computer only. With [Tailscale](https://tailscale.com)
on this computer and on your phone or laptop, they can use it too, at one https
address that only your tailnet reaches. Off unless you turn it on.

> **A signed-in device can run commands on this computer as you.** Sign in only
> devices that are yours and locked. The design, and what it does not protect
> against, is [ADR-0066](adrs/0066-web-remote-address.md).

1. Find this computer's name and your login: `tailscale status`. The address is
   `https://<machine>.<tailnet>.ts.net`. HTTPS must be on for the tailnet; its
   certificates put that name in a public log.
2. Start kiso web with both (stop it first if it is running):

   ```bash
   kiso web --remote https://<machine>.<tailnet>.ts.net --remote-user <login>
   ```

3. Let Tailscale pass requests on, with the port kiso web printed:

   ```bash
   tailscale serve --bg 4317
   ```

   Use `serve`, never `funnel`: kiso refuses traffic from the public internet.

   Only `tailscale serve` in its HTTPS mode, as above, is supported. Behind a
   raw TCP forward (`--tcp`) or another reverse proxy, a device can look like
   this computer: it still cannot sign in without this computer's cookie or
   token, but the limits on devices below would not apply to a cookie it
   somehow held. kiso cannot detect those setups.

4. Sign the device in: open the link the command printed on it, or make one in
   Settings, under Signed-in browsers. A link works once, for two minutes.

Settings on this computer lists the device with its address and signs it out;
its open pages stop at once. `kiso web --revoke-sessions` signs out everything.
A device signs in again after 30 days. To stop offering the address, start kiso
web without `--remote`, and run `tailscale serve --https=443 off`.

From a device you can read, run, answer, approve, and choose the permission
mode, Full access included. A signed-in device could already run anything by
approving it; with Full access nothing asks first. Previews, typing in a
provider key, and opening a window or an app stay on this computer. On a phone
the menus open as sheets at the bottom: tap beside one to close it.

To choose a folder from a device, the page lists this computer's folders itself,
from your home folder; a path can be typed too (`~/Projects`, or a full one).
The same goes for adding a folder to a conversation.

A conversation started in the terminal can go on from a device, and back: it
changes hands between turns, with both left open.

## If the address does not open

Open the bare address, `https://<machine>.<tailnet>.ts.net`, on the device. It
needs no link: kiso's page saying "Not signed in" means the way there works, and
only the sign-in is left. If nothing opens, check in this order:

1. **The device is on the tailnet.** The Tailscale app on it is connected and
   lists this computer. Tailscale must be the active VPN: an iPhone runs one VPN
   at a time, so another VPN or proxy app turns it off.
2. **No proxy tool takes the name.** A proxy tool in TUN or fake-IP mode, on the
   device or on this computer, can answer `*.ts.net` with an address of its own
   (often 198.18.x.x), and the request never reaches Tailscale. It shows as a
   failed secure connection. In that tool's rules, make `ts.net` and
   `100.64.0.0/10` go direct, and leave `ts.net` out of its fake addresses.
3. **This computer passes it on.** `tailscale serve status` shows the address and
   kiso web's port, and kiso web is running.

If the page says 403: the login is not the one you named, the device is tagged
(a tagged device has no login), or the address differs from `--remote`.
