# kiso web

The browser app, in detail: how it runs, how sign-in works, and how a session moves between the terminal, the browser and your phone. The front page is [README.md](../README.md).

## Install and start

The same agent in the browser, on this machine: a local web app with a stream of each run, its changes and files beside it, and the history of every folder's work. It is its own package, beside the terminal's:

```bash
npm install -g @vincemakes/kiso-web
kiso web
```

`kiso web` starts the host and opens the page at `http://127.0.0.1:4317` (`--port <n>` for another, `--no-open` to print the address instead). **The host must be running for the page to work:** it runs while the command runs, and with the command stopped the page cannot load. The model, the effort and the sign-in are the terminal's own (`~/.kiso/config.json`, `kiso login`). Without the package installed, `kiso web` prints the install command.

To keep it on the desktop, open the page once and add it as an app: Safari (macOS Sonoma or later), File > Add to Dock; Chrome or Edge (macOS or Linux), Install page as app. The port is fixed, so the app keeps its address; start `kiso web` before opening it. kiso web runs on macOS and Linux; Windows is not supported yet.

Sign-in is local: the command opens the page on a one-time code, which the page trades for a session cookie. **A signed-in session is a key to this machine's shell**: whoever holds it can run commands as you. The host listens on 127.0.0.1 only. Settings lists the signed-in browsers and signs out one; `kiso web --revoke-sessions` signs every page out. Either ends that page's streams and refuses its requests; a run it already started continues, and is stopped from another signed-in page. A page signed out signs in again from the command. Deleting `~/.kiso/web.json` also signs every page out, should the command say that file is locked.

From your phone or another computer: `kiso web --remote https://<name> --remote-user <login>`, behind `tailscale serve` on this machine. Off by default; each device is signed in with a link that works once, appears in Settings, and can be signed out from the computer, which ends what it has open. On a phone the page is laid out for touch: follow a run, answer an approval, send or stop, choose the model and the approval mode. See [web-remote.md](web-remote.md).

## Continue a session from anywhere

A session is not tied to the window it started in. Start it in the terminal, go on from the phone or the browser, come back to the terminal: leave them all open, and there is no command to hand it over.

- **Between turns.** It changes hands when the side that has it is idle: never during a run, an open question or approval, or while a background command runs. Until then the other side says which process has it, and refuses to send.
- **You see what happened first.** Turns made on the other side are shown before anything new is sent. A line you typed before seeing them comes back to the box.
- **Both sides need this version.** An older kiso keeps a session until it exits.

## Sessions and messages

On by default in kiso web (`KISO_WEB_SESSIONS=off` turns it off). Works can reach each other:

- **`list_sessions` and `message`:** a Work finds the others and writes to one; the message wakes it, and its reply comes back to the sender's address.
- **`start_session`:** a Work starts another, fresh or as a fork of itself. What you asked for starts at once; anything else is a card you start, do here, or dismiss. The new Work sits under its parent, and the parent hears when it finishes.

Also in kiso web, on by default: `ask_user`, a question with options in the stream (`KISO_WEB_ASK=off` turns it off). kiso web also asks the npm registry once a day whether a newer release exists, and says so with one small chip above the box on the new-conversation screen (`KISO_NO_UPDATE_CHECK=1`, or the switch in Settings, turns the check off; it never installs anything). Deleting a Work with Works under it asks whether to delete only it, so they move up, or the whole tree.

A Work follows the host that opens it: a session started in the terminal has the sessions tools when it is opened in the web, and loses them when it is opened in the terminal again (the cache is rebuilt once per switch). More in [web-sessions.md](web-sessions.md).

<table>
<tr>
<td width="50%"><img src="../assets/readme/web-messages.png" alt="kiso web: the api-server Work receives a message from the docs-site Work, answers it with the message tool, and states the port its server listens on"></td>
<td width="50%"><img src="../assets/readme/web-card.png" alt="kiso web: a New Work card titled Add a --help flag, with Do it here and Start; in the sidebar, a Work started earlier sits under its parent"></td>
</tr>
</table>
