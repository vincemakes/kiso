// The desktop browser's switch, both ways. With no variable set it is on: the Browser tile opens a site in a view of its own, and the
// guards hold (a site has no bridge, kiso's own host is refused, the person's sites, a page made here and kiso each have a partition).
// With KISO_DESKTOP_VIEW=0 the app is as before: no bridge, no Browser tile, addresses of this computer only, in a sandboxed frame.
// Opens a window: run it on a machine nobody is using. KISO_DESKTOP_APP proves a packaged app.
import { writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { checker, says, scratch, sleep, start, waitUntil } from "./lib.mjs";

const { check, verdict } = checker("switch");
const site = createServer((req, res) => res.writeHead(200, { "content-type": "text/html" }).end(`<title>site</title><body>${req.url}</body>`));
await new Promise((ok) => site.listen(0, "127.0.0.1", ok));
const S = `http://127.0.0.1:${site.address().port}`;
const W = "electron.BaseWindow.getAllWindows()[0]";
const front = (sel) => `document.querySelector('.tabpane:not([style*="none"]) ${sel}')`;

async function open(env) {
	const work = scratch("switch-work");
	writeFileSync(join(work, "made.html"), "<title>made</title><body>made</body>");
	const app = await start({ home: scratch("switch"), workspace: work, script: [says("Seen.")], env });
	/** the window's views, bottom first: whose partition each is in, and its address */
	const views = () => app.main(`${W}.contentView.children.map((v) => [v.webContents.session === electron.session.defaultSession ? "kiso" : v.webContents.session === electron.session.fromPartition("kiso-person") ? "person" : "other", v.webContents.getURL()])`);
	const type = async (field, text) => {
		await app.eval(`(() => { const el = ${front(`[data-field=${field}]`)}; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ${JSON.stringify(text)}); el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
		await sleep(400);
		await app.eval(`${front(`[data-field=${field}]`)}?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))`);
	};
	const newTab = async () => { await app.eval(`document.querySelector("[data-act=tab-new]").click()`); await waitUntil(() => app.eval(`${front("[data-field=start]")} !== null`)); };
	const tiles = () => app.eval(`[...${front(".trio")}.children].map((b) => b.dataset.open).join()`);
	const hint = () => app.eval(`${front("[data-field=start]")}.placeholder`);
	const doors = () => app.eval("[typeof window.kisoBrowser, typeof window.kisoPathOf].join()");
	/** whether main hears the page tab's calls: a second handler for a name is refused */
	const hears = () => app.main(`(() => { try { electron.ipcMain.handle("kiso:browser", () => undefined); } catch { return true; } electron.ipcMain.removeHandler("kiso:browser"); return false; })()`);
	await app.send("hello");
	await waitUntil(async () => (await app.count("[data-act=workbench]")) === 1, 30_000);
	await app.eval(`document.querySelector("[data-act=workbench]").click()`);
	await waitUntil(() => app.eval(`${front("[data-field=start]")} !== null`));
	return { app, views, type, newTab, tiles, hint, doors, hears };
}

{
	const { app, views, type, newTab, tiles, hint, doors, hears } = await open({});
	check((await app.main("process.env.KISO_DESKTOP_VIEW ?? null")) === null, "no variable is set");
	check((await doors()) === "object,function" && (await hears()), "on: the page has its door, and main hears it");
	check((await tiles()) === "changes,term,files,page" && (await hint()) === "Open a file or a web address", "the Browser tile is there, and the field takes a web address");
	await app.eval(`${front("[data-open=page]")}.click()`);
	await waitUntil(() => app.eval(`document.activeElement === ${front("[data-field=url]")}`));
	await type("url", `${S}/one`);
	check((await waitUntil(async () => (await views()).at(-1)[1] === `${S}/one`, 15_000)) && (await app.count("[data-panel-body=web] iframe")) === 0, "a site opens from it in a view, not a frame");
	const inSite = (js) => app.main(`${W}.contentView.children.at(-1).webContents.executeJavaScript(${JSON.stringify(js)})`);
	check((await inSite("[typeof kisoBrowser, typeof kisoPathOf, typeof require, typeof process].join()")) === "undefined,undefined,undefined,undefined" && (await app.main(`${W}.contentView.children.at(-1).webContents.getLastWebPreferences().preload ?? null`)) === null, "the site has no bridge, no preload and no Node");

	// kiso's own host: refused by the bar, by main when the page asks all the same, and to the site itself
	await type("url", `${app.origin}/`);
	check((await waitUntil(async () => (await app.count(`.tabpane:not([style*="none"]) .pnote.warn`)) === 1, 5_000)) && (await views()).at(-1)[1] === `${S}/one`, "kiso's own address in the bar is refused");
	check((await inSite(`fetch("${app.origin}/", { mode: "no-cors" }).then(() => "reached", () => "refused")`)) === "refused" && (await inSite(`fetch("${S}/two", { mode: "no-cors" }).then(() => "reached", () => "refused")`)) === "reached", "a request of the site's to kiso's host is refused, and one to its own is not");
	await inSite(`location.href = "${app.origin}/"; 0`);
	await sleep(1_000);
	const asked = await app.eval(`window.kisoBrowser.call({ op: "open", url: "${app.origin}/" })`);
	await sleep(1_000);
	const drawn = await app.main(`Promise.all(${W}.contentView.children.filter((v) => v.webContents.session !== electron.session.defaultSession).map((v) => v.webContents.executeJavaScript("window.__kiso === undefined && document.querySelector('[data-kind=signedout]') === null").catch(() => true)))`);
	check(drawn.length === 2 && drawn.every(Boolean), `kiso's page is drawn in no site's view, gone to or opened (${drawn.length} looked at)`);
	await app.eval(`window.kisoBrowser.call({ op: "close", tab: ${JSON.stringify(asked.tab)} })`);

	await newTab();
	await type("start", "made.html");
	check(await waitUntil(async () => (await views()).map(([who]) => who).sort().join() === "kiso,other,person", 15_000), `kiso, the person's site and a page made here are in three partitions (${JSON.stringify((await views()).map(([who]) => who))})`);
	await app.quit(true);
	await app.exited;
}

{
	const { app, views, type, newTab, tiles, hint, doors, hears } = await open({ KISO_DESKTOP_VIEW: "0" });
	check((await doors()) === "undefined,function" && !(await hears()), "KISO_DESKTOP_VIEW=0: the page has no door, and main hears no call");
	check((await tiles()) === "changes,term,files" && (await hint()) === "Open a file or a local address", "no Browser tile, and the field takes a local address");
	await type("start", "https://example.com");
	check((await waitUntil(async () => (await app.count(`[data-panel-body=start] .pnote.warn`)) === 1, 5_000)) && (await app.count("[data-panel-body=web]")) === 0, "a site elsewhere is refused");
	await type("start", `${S}/one`);
	const frame = () => app.eval(`(() => { const f = ${front("[data-panel-body=web] iframe")}; return f === null ? null : [f.dataset.frame, f.getAttribute("sandbox")].join(" "); })()`);
	check(await waitUntil(async () => (await frame()) === `${S}/one allow-scripts allow-same-origin allow-forms`, 10_000), `an address of this computer opens in a sandboxed frame (${await frame()})`);
	await type("url", "https://example.com");
	check((await waitUntil(async () => (await app.count(`.tabpane:not([style*="none"]) .pnote.warn`)) === 1, 5_000)) && (await frame()).startsWith(`${S}/one `), "and its bar refuses a site elsewhere too");
	await newTab();
	await type("start", "made.html");
	check(await waitUntil(() => app.eval(`${front("iframe.pageview")}?.getAttribute("sandbox") === "allow-scripts"`), 15_000), "a page made here is in its frame");
	check((await views()).length === 1, "and the window has kiso's view alone");
	await app.quit(true);
	await app.exited;
}
site.close();
verdict();
