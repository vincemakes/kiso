// The page tab in the app, as it is by default (switch.mjs proves the switch): a real view in the person's partition where the page's hole is, over kiso's page while the tab is in front,
// gone with the tab; the page's door to it refuses what is not its own; the view has no preload; nothing is left after a crash, a kill
// and a quit. Opens a window: run it on a machine nobody is using.
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { browse, checker, fromMenu, below, says, scratch, sleep, start, waitUntil } from "./lib.mjs";

const { check, verdict } = checker("page tab");
const site = createServer((req, res) => (res.writeHead(200, { "content-type": "text/html" }), res.end(`<title>site ${req.url}</title><body style="background:#2f6bff">${req.url}</body>`)));
await new Promise((ok) => site.listen(0, "127.0.0.1", ok));
const S = `http://127.0.0.1:${site.address().port}`;
const app = await start({ home: scratch("pagetab"), workspace: scratch("pagetab-work"), script: [says("Seen.")] });

const front = (sel) => `document.querySelector('.tabpane:not([style*="none"]) ${sel}')`;
const type = async (field, text) => {
	await app.eval(`(() => { const el = ${front(`[data-field=${field}]`)}; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ${JSON.stringify(text)}); el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
	await sleep(300);
	await app.eval(`${front(`[data-field=${field}]`)}?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))`);
	await sleep(300);
};
/** the window's views, bottom first: which page each shows, where it is, and its preferences */
const views = () => app.main(`electron.BaseWindow.getAllWindows()[0].contentView.children.filter((v) => v.webContents !== undefined).map((v) => ({ id: v.webContents.id, url: v.webContents.getURL(), bounds: v.getBounds(), partition: v.webContents.session === electron.session.defaultSession ? "default" : v.webContents.session === electron.session.fromPartition("kiso-person") ? "kiso-person" : "other", prefs: v.webContents.getLastWebPreferences() }))`);
const hole = () => app.eval(`(() => { const r = document.querySelector('[data-panel-body=web] .siteview')?.getBoundingClientRect(); return r ? { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) } : null; })()`);

// the Workbench belongs to a conversation
await app.send("hello");
check(await waitUntil(async () => (await app.count("[data-act=workbench]")) === 1, 30_000), "a conversation with its Workbench");
await app.eval(`document.querySelector("[data-act=workbench]").click()`);
await sleep(600);
await type("start", `${S}/one`);
check(await waitUntil(async () => (await views()).some((v) => v.url === `${S}/one`), 15_000), "an address opened in the Workbench loads in a view of its own");
check((await app.count("[data-panel-body=web] iframe")) === 0 && (await app.count("[data-panel-body=web] .siteview")) === 1, "there is no frame in the page tab, only its hole");
const all = await views();
const top = all.at(-1);
check(all.length === 2 && all[0].partition === "default" && top.url === `${S}/one` && top.partition === "kiso-person", "the view is in the person's partition, over kiso's page");
check(top.prefs.preload === undefined && top.prefs.sandbox && top.prefs.contextIsolation && !top.prefs.nodeIntegration && !top.prefs.nodeIntegrationInSubFrames, "the site's view has no preload, is sandboxed and isolated");
check(await waitUntil(async () => { const h = await hole(); const b = (await views()).at(-1).bounds; return h !== null && Math.abs(h.x - b.x) <= 1 && Math.abs(h.y - b.y) <= 1 && Math.abs(h.width - b.width) <= 1 && Math.abs(h.height - b.height) <= 1; }, 5_000), `it stands where the page's hole is (${JSON.stringify(await hole())} / ${JSON.stringify((await views()).at(-1).bounds)})`);
const seen = await app.main(`electron.BaseWindow.getAllWindows()[0].contentView.children.at(-1).webContents.executeJavaScript("[typeof window.kisoBrowser, typeof window.kisoPathOf, typeof require].join()")`);
check(seen === "undefined,undefined,undefined", `the site sees nothing of the app (${seen})`);
check(await waitUntil(async () => (await app.eval(`${front("[data-field=url]")}.value`)) === `${S}/one`), "the address bar shows the view's address");

// the page's own door, asked wrongly
const ask = (payload) => app.eval(`window.kisoBrowser.call(${JSON.stringify(payload)})`);
check((await ask({ op: "close", tab: "t0000000000000000" })).error === "no such tab", "a tab id main did not make is refused");
check((await ask({ op: "open", url: "file:///etc/hosts" })).error === "not a valid call" && (await ask({ op: "open", url: S, webContents: 1 })).error === "not a valid call", "a file address and an unknown key are refused");
check((await app.eval(`(async () => { const f = document.createElement("iframe"); f.src = "/assets/none"; document.body.append(f); await new Promise((ok) => (f.onload = ok)); const t = typeof f.contentWindow.kisoBrowser; f.remove(); return t; })()`)) === "undefined", "a frame of kiso's page has no door");
check((await views()).length === 2, "and none of it opened anything");
// the same preload in a page of another server on 127.0.0.1: main names no origin to it, so it gets neither door
const elsewhere = await app.main(`(async () => {
	const preload = ${JSON.stringify(fileURLToPath(new URL("../../dist/preload.cjs", import.meta.url)))};
	const v = new electron.WebContentsView({ webPreferences: { preload, sandbox: true, contextIsolation: true } });
	await v.webContents.loadURL("${S}/elsewhere");
	const seen = await v.webContents.executeJavaScript("[typeof window.kisoBrowser, typeof window.kisoPathOf].join()");
	v.webContents.close();
	return [process.getBuiltinModule("fs").existsSync(preload), seen].join(" ");
})()`);
check(elsewhere === "true undefined,undefined", `another 127.0.0.1 port with the app's own preload gets no door (${elsewhere})`);

// an address typed in the bar is a navigation of the same view
await type("url", `${S}/two`);
check(await waitUntil(async () => (await views()).at(-1).url === `${S}/two` && (await views()).length === 2, 10_000), "an address typed in the bar loads in the same view");

// another tab in front: the view stays, under kiso's page, never hidden
await fromMenu(app, "files");
check(await waitUntil(async () => { const v = await views(); return v.length === 2 && v.at(-1).partition === "default" && v[0].url === `${S}/two`; }, 5_000), "another tab in front: the page tab's view is under kiso's page");
check(await app.main(`electron.BaseWindow.getAllWindows()[0].contentView.children[0].getVisible()`), "and not hidden");
const stack = () => app.main(`electron.BaseWindow.getAllWindows()[0].contentView.children.map((v) => v.webContents === undefined ? "stop:" + JSON.stringify(v.getBounds()) : v.webContents.session === electron.session.defaultSession ? "kiso" : "site:" + JSON.stringify(v.getBounds())).join(" ")`);
// the "+" menu lifts kiso's page over the view before the tab goes behind: wait for the move, not only the order
const width = await app.main("electron.BaseWindow.getAllWindows()[0].getContentBounds().width");
const out = (st) => /^site:\S+ kiso$/.test(st) && JSON.parse(/^site:(\S+)/.exec(st)[1]).x >= width;
let st = "";
await waitUntil(async () => out((st = await stack())), 5_000);
check(out(st), `it has left the window's visible area: nothing of it shows through kiso's translucent page (${st})`);
await browse(app, `${S}/three`);
check(await waitUntil(async () => (await views()).at(-1).url === `${S}/three` && (await views()).length === 3, 10_000), "a second page tab has a view of its own, in front");
await app.eval(`document.querySelector('.ptabs [data-what=page]').click()`);
check(await waitUntil(async () => (await views()).at(-1).url === `${S}/two`, 5_000), "the first page tab in front again: its view is over the page again");
check(/^site:\S+ kiso site:\S+$/.test(await stack()) && JSON.parse(/^site:(\S+)/.exec(await stack())[1]).x >= width, `the second, now behind, is out of sight (${await stack()})`);
const fits = async () => { const h = await hole(); const b = (await views()).at(-1).bounds; return h !== null && Math.abs(h.x - b.x) <= 1 && Math.abs(h.y - b.y) <= 1 && Math.abs(h.width - b.width) <= 1 && Math.abs(h.height - b.height) <= 1; };
await app.eval(`document.querySelector("[data-act=panel-full]").click()`);
check(await waitUntil(fits, 5_000), `the Workbench wide: the view follows its hole (${JSON.stringify(await hole())})`);
await app.eval(`document.querySelector("[data-act=panel-full]").click()`);
check(await waitUntil(fits, 5_000), "and back to half");

// a crash of the site closes its view; kiso's page goes on
const before = (await views()).length;
const sitePid = await app.main(`electron.BaseWindow.getAllWindows()[0].contentView.children.find((v) => v.webContents.session !== electron.session.defaultSession).webContents.getOSProcessId()`);
await app.main(`(electron.BaseWindow.getAllWindows()[0].contentView.children.find((v) => v.webContents.session !== electron.session.defaultSession).webContents.forcefullyCrashRenderer(), 0)`);
check(await waitUntil(async () => (await views()).length === before - 1, 5_000), "the site's process crashed: its view is closed");
check((await app.eval("document.title")) !== "" && (await app.count("[data-kind=signedout]")) === 0, "kiso's page goes on");
check(!below(app.pid).some((p) => p.pid === sitePid), "and the site's process is gone");

// kiso's page loaded again: the tab it had is no one's
const had = (await views()).filter((v) => v.partition === "kiso-person").map((v) => v.id);
await app.main("(electron.webContents.getAllWebContents().find((w) => w.session === electron.session.defaultSession).reload(), 0)");
await app.attach();
check(await waitUntil(async () => !(await views()).some((v) => had.includes(v.id)), 10_000), `kiso's page loaded again: the views it had are closed (${had.length})`);

// a quit leaves nothing
await app.eval(`document.querySelector("[data-act=workbench]")?.click()`);
await sleep(500);
const kids = below(app.pid).map((p) => p.pid);
await app.quit(true);
await app.exited;
check(await waitUntil(() => kids.every((pid) => { try { return !process.kill(pid, 0); } catch { return true; } }), 10_000), `after quitting, none of its ${kids.length} processes is left`);

// a kill leaves nothing either, the site's view among it
const killed = await start({ home: scratch("pagetab"), workspace: scratch("pagetab-work"), script: [says("Seen.")] });
await killed.send("hello");
await waitUntil(async () => (await killed.count("[data-act=workbench]")) === 1, 30_000);
await killed.eval(`document.querySelector("[data-act=workbench]").click()`);
await sleep(600);
await killed.eval(`(() => { const el = ${front("[data-field=start]")}; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, "${S}/six"); el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
await sleep(300);
await killed.eval(`${front("[data-field=start]")}.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))`);
await waitUntil(async () => (await killed.main("electron.BaseWindow.getAllWindows()[0].contentView.children.length")) === 2, 10_000);
const all2 = below(killed.pid).map((p) => p.pid);
process.kill(killed.pid, "SIGKILL");
await killed.exited;
check(await waitUntil(() => all2.every((pid) => { try { return !process.kill(pid, 0); } catch { return true; } }), 15_000), `main killed with a site's view open: none of its ${all2.length} processes is left`);
site.close();
verdict();
