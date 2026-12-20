// The home screen in a browser tab: the folder chip and the in-page folder browser (home, a typed path, open a folder), the shortcut,
// a permission tier per Work, notifications turned on with a click and a notification's click opening its Work at its approval, and the
// demo offered with no model (adding one: model-setup.mjs). Screenshots go outside the repository.
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { scratch, checker, launchApp, waitUntil, sleep } from "./lib.mjs";

const { check, verdict } = checker("home-ui");
const [wsA, wsB] = [scratch("home-a"), scratch("home-b")];
const data = scratch("home-data");
const notices = join(data, "notices.jsonl");
writeFileSync(notices, "");
const home = scratch("home-home");
mkdirSync(join(home, "proj"));
const pickDir = scratch("home-pick");
const answer = (text) => writeFileSync(join(pickDir, "answer"), text);
writeFileSync(join(pickDir, "picker"), '#!/bin/sh\nf="$(dirname "$0")/answer"\n[ -f "$f" ] || exit 2\na=$(cat "$f")\n[ "$a" = CANCEL ] && exit 1\n[ "$a" = SLOW ] && sleep 2\necho "$a"\n', { mode: 0o755 });
const app = await launchApp({ data, workspace: wsA, env: { KISO_WEB_SESSION: "h1", KISO_WEB_NOTIFY_LOG: notices, HOME: home, KISO_WEB_PICKER: join(pickDir, "picker") }, fauxScript: [
	{ events: [{ type: "tool_call_end", callId: "w", name: "write_file", input: { path: "x.txt", content: "hello" } }, { type: "stop", reason: "tool_use" }] },
	{ events: [{ type: "text_delta", text: "Written." }, { type: "stop", reason: "end_turn" }] },
] });
const q = (js) => app.evaluate(js);
const chip = () => app.text("[data-field=folder]");
const name = (p) => p.split("/").pop();
check(await waitUntil(async () => (await chip()) === name(wsA)) && (await app.count("[data-kind=home]")) === 1, "an empty Work is the home screen: the folder chip names the folder it runs in");
await app.shot("home");
await app.click("[data-act=folder]");
check(await waitUntil(async () => (await app.count("[data-menu=folder]")) === 1), "the folder opens a menu to choose another folder");
await app.click("[data-act=pick]");
check(await waitUntil(async () => (await app.count("dialog[data-kind=folders][open] [data-dir=proj]")) === 1) && (await app.count("[data-dir]")) === 1, "with no system picker (it fails), Choose... opens the page's own folder browser on the home folder");
await app.shot("folders");
await q(`(() => { const el = document.querySelector('[data-field=root]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ${JSON.stringify(wsB)}); el.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('[data-act=root]').click(); })()`);
check(await waitUntil(async () => (await app.text("[data-field=full]")) === realpathSync(wsB)), "a typed full path becomes the root it browses");
await app.click("[data-act=choose]");
check(await waitUntil(async () => (await chip()) === name(wsB)) && (await app.count("dialog[open]")) === 0, "opening it starts an empty Work in that folder and closes the browser");
answer(wsA);
await app.click("[data-act=folder]");
check(await q("(() => { const b = [...document.querySelectorAll('[data-menu=folder] button')]; return b.at(-1).dataset.act === 'pick' && b.slice(0, -1).every((x) => x.dataset.recent); })()"), "the menu lists the recent folders first and Choose... last");
check((await q("[...document.querySelectorAll('[data-menu=folder] [aria-checked=true]')].map((e) => e.title).join()")) === realpathSync(wsB), "the folder in use is the one checked, its full path said on hover");
await app.click("[data-act=pick]");
check(await waitUntil(async () => (await chip()) === name(wsA)) && (await app.count("dialog[open]")) === 0, "the system picker's answer opens that folder, with no page browser");
answer("CANCEL");
await app.click("[data-act=folder]");
await app.click("[data-act=pick]");
check(!(await waitUntil(async () => (await app.count("dialog[open]")) > 0 || (await chip()) !== name(wsA), 800)), "cancelling the system picker changes nothing");
const codes = await (answer("SLOW"), q(`Promise.all([1, 2].map(() => fetch("/desk/pick-folder", { method: "POST", body: "{}" }).then((r) => r.status))).then((s) => s.sort().join())`));
check(codes === "200,409", `one system picker at a time: a second request while it is open is refused (${codes})`);
await q(`window.__kisoMark = window.__kiso; window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true })); true`);
await waitUntil(async () => (await app.count("dialog[open] [data-dir=proj]")) === 1);
await app.click("[data-dir=proj]");
await waitUntil(async () => (await app.text("[data-field=full]")) === join(realpathSync(home), "proj"));
await app.click("[data-act=choose]");
check(await waitUntil(async () => (await chip()) === "proj" && (await q("window.__kiso !== window.__kisoMark"))), "the shortcut opens it too: a folder in home, chosen by a click, opens a new Work");
// notifications: off until a click turns them on (the browser's Notification is replaced by a recorder; a headless browser shows none)
await q(`window.__notes = []; window.Notification = class { static permission = "default"; static async requestPermission() { this.permission = "granted"; return "granted"; } constructor(title, o) { this.title = title; Object.assign(this, o); window.__notes.push(this); } close() {} }; true`);
await q("document.querySelector('[data-act=sidebar]').click()");
await app.click("[data-act=settings]");
check(await waitUntil(async () => (await q("document.querySelector('[data-field=notify]')?.dataset.state")) === "off"), "notifications are off at first");
await app.click("[data-act=notify]");
check(await waitUntil(async () => (await q("document.querySelector('[data-field=notify]')?.dataset.state")) === "on"), "a click asks the browser and turns them on");
await q("document.querySelector('[data-act=new]').click(); document.querySelector('[data-act=sidebar]').click()");
await waitUntil(async () => (await app.count("[data-kind=home]")) === 1);
const pill = () => app.text("[data-field=tier-pill]");
const opens = async (height) => {
	await app.cdp("Emulation.setDeviceMetricsOverride", { width: 1200, height, deviceScaleFactor: 1, mobile: false });
	await sleep(200);
	await app.click("[data-act=tier]");
	const side = await q("(() => { const r = (s) => document.querySelector(s).getBoundingClientRect(), m = r('.cmenu'), p = r('[data-act=tier]'); return m.top >= p.bottom ? 'below' : m.bottom <= p.top && m.top >= 0 ? 'above' : 'over'; })()");
	await app.click("[data-act=tier]");
	return side;
};
const sides = [await opens(860), await opens(480)];
check(sides.join() === "above,above", `on home the access level opens above its pill, in a low window too (${sides})`);
await app.cdp("Emulation.clearDeviceMetricsOverride");
await sleep(200);
await app.click("[data-act=tier]");
await app.click("[data-tier=plan]");
check(await waitUntil(async () => (await pill()) === "Read-only"), "the composer's tier pill changes this Work's tier through the host");
await q("document.querySelector('[data-act=new]').click()");
check(await waitUntil(async () => (await app.count("[data-kind=home]")) === 1 && (await pill()) === "Asks each time"), "another Work still has the default tier");
// a Work that asks, then the person goes elsewhere
await q(`window.__kiso.send("write the file")`);
check(await waitUntil(async () => (await app.count("[data-kind=ask]")) === 1, 20_000), "a Work asks for an approval");
const asked = await q("window.__kiso.state.turns.length");
await q("document.querySelector('[data-act=new]').click()");
const notice = async () => readFileSync(notices, "utf8").split("\n").filter((l) => l !== "").map((l) => JSON.parse(l));
check(await waitUntil(async () => (await notice()).length === 1, 15_000) && asked === 1, "the person went to another Work: the approval is announced");
const [n] = await notice();
check(await waitUntil(() => q("window.__notes.length === 1"), 10_000) && (await q("JSON.stringify([window.__notes[0].title, window.__notes[0].body])")) === JSON.stringify(["Kiso is waiting for you", `write_file in ${name(wsA)}`]), "the page shows it as a browser notification: the tool and the folder, never the content");
await q("window.__notes[0].onclick()");
check(await waitUntil(() => q(`document.activeElement?.dataset?.act === 'allow' && document.activeElement.closest('[data-decision]')?.dataset.decision === ${JSON.stringify(n.decisionId)}`), 10_000), "a click on the notification opens that Work and focuses that approval's Allow key");
// ADR-0067: shown again from kept state the button is disabled until the host has been read: the focus waits for it, unless
// the person has typed or moved the focus by then
await q(`window.__fetch = window.fetch; window.fetch = (u, o) => (/\\/state(\\?|$)/.test(String(u.url ?? u)) ? new Promise((r) => setTimeout(r, 1500)).then(() => window.__fetch(u, o)) : window.__fetch(u, o)); true`);
const late = () => waitUntil(() => q("document.querySelector('[data-act=allow]')?.disabled === true"), 10_000, 25);
const usable = () => waitUntil(() => q("document.querySelector('[data-act=allow]')?.disabled === false"), 10_000, 25);
const back = async () => (await q("document.querySelector('[data-act=new]').click()"), await waitUntil(async () => (await app.count("[data-kind=home]")) === 1), await q("window.__notes[0].onclick()"));
await back();
check((await late()) && (await usable()) && (await waitUntil(() => q("document.activeElement?.dataset?.act === 'allow'"), 2_000)), "a notification that finds Allow still disabled focuses it once it can be used");
await back();
await late();
await sleep(700); // past the look for the card: the move is one the person makes after it is shown
await q("document.querySelector('textarea').focus()");
await usable();
await sleep(500);
check(await q("document.activeElement === document.querySelector('textarea')"), "but not once the person has moved the focus: it stays where they put it");
await q("window.fetch = window.__fetch; true");
await app.click("[data-act=allow]");
await app.close();

// the demo
const d = await launchApp({ data: scratch("demo-data"), workspace: scratch("demo-ws"), fauxScript: [], env: { KISO_WEB_FAUX: "", KISO_WEB_SESSION: "d1" } });
// Send is disabled while the link is down (more than 2 s connecting on a slow machine): a click then does nothing, so wait for it
await waitUntil(() => d.evaluate("document.querySelector('[data-act=send]')?.disabled === false"));
await d.evaluate(`(() => { const el = document.querySelector('textarea'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(el, 'show me around'); el.dispatchEvent(new Event('input', { bubbles: true })); const b = document.querySelector('[data-act=send]'); window.__sendAt = { disabled: b.disabled, title: b.title || null, link: window.__kiso.link().state.kind }; b.click(); })()`);
check(await waitUntil(async () => (await d.count("[data-kind=no-model] [data-act=no-model-demo]")) === 1), "with no profile at all a send offers the demo");
await d.click("[data-act=no-model-demo]");
const toured = await waitUntil(async () => ((await d.text("[data-kind=answer]")) ?? "").includes("I see the workspace"), 25_000);
// on a failure, what was seen: the turns, the session's snapshot, the line still in the box, the card and Send at the click (CI shows only the check's name)
const seen = toured ? "" : ` (${await d.evaluate("JSON.stringify({ turns: window.__kiso.state.turns.map((t) => [t.user, t.phase, t.outcome, (t.detail ?? '').slice(0, 160), t.items.map((i) => i.kind ?? i.type).join()]), run: window.__kiso.state.snapshot, box: document.querySelector('textarea')?.value ?? null, card: document.querySelectorAll('[data-kind=no-model]').length, sendAt: window.__sendAt ?? null, link: window.__kiso.link().state.kind, note: document.querySelector('.cnote')?.textContent ?? null })")})`;
check(toured, `starting it sends the kept message to the scripted tour: it looks at the folder, then answers${seen}`);
await d.shot("demo");
await d.close();
verdict();
