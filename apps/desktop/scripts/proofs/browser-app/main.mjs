// Electron's main for scripts/proofs/browser.mjs: the app's own browser/tabs.js in a window of its own, against servers made here.
// Every refusal of plan-desktop-browser-2026-12-20 section 4.3 is proved through Chromium's real requests: a server that must not be
// reached counts what reached it, and a granted one shows that the page itself did load. Prints ok/FAIL lines; the exit code is the verdict.
import { createServer } from "node:http";
import { readdirSync } from "node:fs";
import { app, BaseWindow, session, WebContentsView } from "electron";
import { BrowserTabs, MODEL_TAB_LIMIT } from "../../../../../packages/browser/dist/tabs.js";
import { safeKey } from "../../../../../packages/browser/dist/policy.js";
import { checker, sleep, waitUntil } from "../../../../web/scripts/proofs/lib.mjs";
import { setNames } from "../../../../../packages/browser/dist/names.js";
import { KISO } from "../../../dist/browser/names.js";

setNames(KISO);

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==";
const { check: checked, verdict } = checker("browser");
const check = (ok, label) => checked(ok, label);
const step = (what) => process.env.KISO_PROOF_TRACE && console.error(`.. ${what}`);
process.on("unhandledRejection", (e) => (console.log(`FAIL the proof threw: ${e?.stack ?? e}`), app.exit(1)));
app.commandLine.appendSwitch("use-mock-keychain");
app.enableSandbox();
// the proof runs on a desk someone works at: it never takes the keyboard, and a Cmd+W meant for another window cannot end it
if (process.platform === "darwin") app.setActivationPolicy("accessory");
const downloads = process.env.KISO_PROOF_DOWNLOADS;
app.setPath("downloads", downloads);

/** A server that counts what reached it, by path. */
async function server(routes = {}) {
	const hits = [];
	const s = createServer((req, res) => {
		hits.push(req.url);
		const route = routes[req.url.split("?")[0]];
		if (typeof route === "function") return route(req, res);
		res.writeHead(200, { "content-type": route?.type ?? "text/html", "access-control-allow-origin": "*" });
		res.end(route?.body ?? `<title>${req.url}</title>ok`);
	});
	s.on("upgrade", (req, socket) => (hits.push(`ws ${req.url}`), socket.destroy()));
	await new Promise((ok) => s.listen(0, "127.0.0.1", ok));
	return { port: s.address().port, hits, close: () => s.close() };
}

// not awaited at the top: Electron is ready only once this file has been read
void app.whenReady().then(proof);

async function proof() {
const other = await server();
const kiso = await server();
const redirect = (to) => (_req, res) => (res.writeHead(302, { location: to }), res.end());
const granted = await server({
	"/hop1": redirect("/hop2"),
	"/hop2": redirect(`http://127.0.0.1:${other.port}/hop3`),
	"/dl": (_req, res) => (res.writeHead(200, { "content-type": "application/octet-stream", "content-disposition": 'attachment; filename="x.bin"' }), res.end("x")),
	"/pic.png": { type: "image/png", body: Buffer.from(PNG, "base64") },
});
const A = `http://127.0.0.1:${granted.port}`;
const B = `http://127.0.0.1:${other.port}`;

const window = new BaseWindow({ width: 900, height: 700, show: false, closable: false });
window.showInactive();
const page = new WebContentsView();
window.contentView.addChildView(page);
await page.webContents.loadURL("about:blank");
const events = [];
const heard = [];
const tabs = new BrowserTabs(window, page, () => new Set([kiso.port]), (e) => events.push(e), (e) => heard.push(e));
const modelPage = (tab, key = "s1") => tabs.modelTabs(key).find((t) => t.id === tab)?.page;
tabs.grant("s1", [`http://127.0.0.1:${granted.port}`, `http://127.0.0.1:${kiso.port}`, `http://localhost:${kiso.port}`]);

step("open");
const opened = await tabs.openModel("s1", `${A}/`);
check("tab" in opened, "a model tab opens on a granted origin");
const id = opened.tab;
const wc = modelPage(id);
const run = (code) => wc.executeJavaScript(code, true);
check((await run("document.title")) === "/", "and its page loaded");

// requests of every kind to another loopback port
const tried = await run(`(async () => {
	const out = {};
	out.fetch = await fetch("${B}/fetch").then(() => "loaded", () => "refused");
	out.img = await new Promise((ok) => { const i = new Image(); i.onload = () => ok("loaded"); i.onerror = () => ok("refused"); i.src = "${B}/img.png"; });
	out.script = await new Promise((ok) => { const s = document.createElement("script"); s.onload = () => ok("loaded"); s.onerror = () => ok("refused"); s.src = "${B}/s.js"; document.head.append(s); });
	out.ws = await new Promise((ok) => { const w = new WebSocket("${B.replace("http", "ws")}/ws"); w.onopen = () => ok("open"); w.onerror = () => ok("refused"); setTimeout(() => ok("timeout"), 3000); });
	const f = document.createElement("iframe"); f.src = "${B}/frame"; document.body.append(f);
	const g = document.createElement("iframe"); g.src = "https://example.com/"; document.body.append(g);
	await new Promise((ok) => setTimeout(ok, 800));
	out.ownImg = await new Promise((ok) => { const i = new Image(); i.onload = () => ok("loaded"); i.onerror = () => ok("refused"); i.src = "/pic.png"; });
	out.dataImg = await new Promise((ok) => { const i = new Image(); i.onload = () => ok("loaded"); i.onerror = () => ok("refused"); i.src = "data:image/png;base64,${PNG}"; });
	out.blob = await fetch(URL.createObjectURL(new Blob(["b"]))).then((r) => r.text(), () => "refused");
	out.nonLiteral = await fetch("http://localhost.:${granted.port}/nonliteral").then(() => "loaded", () => "refused");
	out.otherName = await fetch("http://localhost:${granted.port}/othername").then(() => "loaded", () => "refused");
	out.kiso = await fetch("http://127.0.0.1:${kiso.port}/api").then(() => "loaded", () => "refused");
	out.kisoByName = await fetch("http://localhost:${kiso.port}/api").then(() => "loaded", () => "refused");
	return out;
})()`);
check(tried.fetch === "refused" && tried.img === "refused" && tried.script === "refused", `a fetch, a picture and a script from another loopback port are refused (${JSON.stringify(tried)})`);
check(tried.ws === "refused", "a WebSocket to another loopback port is refused");
check(granted.hits.includes("/pic.png") && tried.ownImg === "loaded" && tried.dataImg === "loaded" && tried.blob === "b", "the granted origin's own picture, a data: picture and its own blob load");
check(tried.nonLiteral === "refused" && tried.otherName === "refused", "a non-literal host name and another loopback name for the same port are refused");
check(tried.kiso === "refused" && tried.kisoByName === "refused", "kiso's own host is refused, granted or not, by either name");
check(wc.mainFrame.framesInSubtree.every((f) => f === wc.mainFrame || !/^https?:/.test(f.url) || f.url.startsWith("chrome-error:")), `outside frames never load (${wc.mainFrame.framesInSubtree.map((f) => f.url).join(", ")})`);

// a redirect: the granted hops load, the hop away is refused
await wc.loadURL(`${A}/hop1`).catch(() => undefined);
await sleep(300);
check(granted.hits.includes("/hop1") && granted.hits.includes("/hop2"), "the redirect's granted hops were asked");
check(!other.hits.includes("/hop3"), "the hop to another port was refused");

// forbidden schemes, from the page and from main
await wc.loadURL(`${A}/`);
// a javascript: address the page itself follows is its own script, already its to run; main never opens one (below)
for (const url of ["file:///etc/hosts", "data:text/html,<title>data</title>", "chrome://version", "kiso://x"]) {
	await wc.loadURL(`${A}/`);
	await run(`location.href = ${JSON.stringify(url)}; 0`).catch(() => undefined);
	await sleep(300);
	check(wc.getURL() === `${A}/` && (await run("document.title")) === "/", `the page cannot go to ${url.split(/[:,]/)[0]}:`);
}
for (const url of ["file:///etc/hosts", "javascript:document.title='js'", "data:text/html,x", `${B}/`]) tabs.navigate(id, url);
await sleep(500);
check(wc.getURL() === `${A}/` && (await run("document.title")) === "/", "main does not take a model's tab to file:, javascript:, data: or another port");
const refusedOpen = await Promise.all([`${B}/`, "file:///etc/hosts", "javascript:1", "data:text/html,x", `http://127.0.0.1:${kiso.port}/`].map((u) => tabs.openModel("s1", u)));
check(refusedOpen.every((o) => !("tab" in o)), "a model tab does not open on another port, kiso's host, file:, javascript: or data:");

// permissions, a download, a file chooser
const asked = await run(`(async () => ({ notify: await Notification.requestPermission(), geo: await new Promise((ok) => navigator.geolocation.getCurrentPosition(() => ok("given"), (e) => ok("refused " + e.code))), clip: await navigator.clipboard.readText().then(() => "given", () => "refused") }))()`);
check(asked.notify === "denied" && asked.geo.startsWith("refused") && asked.clip === "refused", `permissions are refused (${JSON.stringify(asked)})`);
await run(`location.href = "/dl"; 0`);
await sleep(800);
check(granted.hits.includes("/dl") && !readdirSync(downloads).some((f) => f.startsWith("x.")), "a download is refused");
await run(`(() => { const i = document.createElement("input"); i.type = "file"; document.body.append(i); i.click(); return 0; })()`);
check(await waitUntil(() => tabs.modelTabs("s1")[0].said.some((s) => /file chooser/.test(s)), 3_000), "a file chooser is refused and reported");

// new windows become tabs of the same partition, under the same rules; at most six
const count = () => tabs.modelTabs("s1").length;
const before = count();
await run(`window.open("${A}/second"); window.open("${B}/popup"); 0`);
await sleep(800);
check(count() === before + 1 && !other.hits.includes("/popup"), "a new window opens as a model tab, and one to another port does not");
for (let i = count(); i < MODEL_TAB_LIMIT; i++) await tabs.openModel("s1", `${A}/more${i}`);
check(count() === MODEL_TAB_LIMIT && !("tab" in (await tabs.openModel("s1", `${A}/seventh`))), `at most ${MODEL_TAB_LIMIT} model tabs`);

// partitions: the person's storage and the model's never meet; a closed tab is gone, and the last one takes the storage
await session.fromPartition(KISO.partitions.person).cookies.set({ url: A, name: "person", value: "1" });
await run(`localStorage.setItem("model", "1"); document.cookie = "model=1"; 0`);
check(!(await run("document.cookie")).includes("person"), "the model's tab does not see the person's cookie");
check(!(await session.fromPartition(KISO.partitions.person).cookies.get({ url: A })).some((c) => c.name === "model"), "the person's partition does not see the model's");
const pid = wc.getOSProcessId();
tabs.close(id);
check((await waitUntil(() => wc.isDestroyed(), 5_000)) && modelPage(id) === undefined, "a closed tab's page is destroyed");
check(await waitUntil(() => { try { return !process.kill(pid, 0); } catch { return true; } }, 5_000), "and its process ended");
tabs.closeAll(["model"], "the proof");
check(count() === 0, "every model tab closed");
const again = await tabs.openModel("s1", `${A}/`);
check((await modelPage(again.tab).executeJavaScript("localStorage.getItem('model') + document.cookie")) === "null", "the session's last tab took its storage with it");

// the person's partition: any site, but never kiso's own host, under any name
const open = await server();
const personTab = tabs.openPerson(`http://127.0.0.1:${open.port}/`).tab;
const person = window.contentView.children.find((v) => v.webContents?.session === session.fromPartition(KISO.partitions.person)).webContents;
await waitUntil(() => !person.isLoading() && person.getURL().startsWith("http"), 5_000);
const personTried = await person.executeJavaScript(`(async () => {
	const out = {};
	for (const host of ["127.0.0.1", "localhost", "[::1]", "127.1", "0.0.0.0", "localhost."]) out[host] = await fetch("http://" + host + ":${kiso.port}/person").then(() => "loaded", () => "refused");
	out.ws = await new Promise((ok) => { const w = new WebSocket("ws://127.0.0.1:${kiso.port}/person"); w.onopen = () => ok("open"); w.onerror = () => ok("refused"); setTimeout(() => ok("timeout"), 3000); });
	out.other = await fetch("http://127.0.0.1:${open.port}/other", { mode: "no-cors" }).then(() => "loaded", () => "refused");
	return out;
})()`, true);
check(Object.entries(personTried).every(([k, v]) => (k === "other" ? v === "loaded" : v === "refused")), `the person's tab reaches another server, never kiso's host by any name (${JSON.stringify(personTried)})`);
tabs.back(personTab);
const { width: shown } = window.getContentBounds();
check(window.contentView.children.find((v) => v.webContents === person).getBounds().x >= shown, "a person's tab behind leaves the window's visible area");
tabs.bounds(personTab, { x: 10, y: 20, width: 300, height: 200 });
check(window.contentView.children.find((v) => v.webContents === person).getBounds().x >= shown, "and stays out when its place changes while behind");
tabs.front(personTab);
check(JSON.stringify(window.contentView.children.find((v) => v.webContents === person).getBounds()) === JSON.stringify({ x: 10, y: 20, width: 300, height: 200 }) && window.contentView.children.at(-1).webContents === person, "in front again: at its place, over kiso's page");
tabs.close(personTab);
open.close();

// a crash closes the tab
const crashed = modelPage(again.tab);
heard.length = 0;
crashed.forcefullyCrashRenderer();
check(await waitUntil(() => heard.some((e) => e.type === "closed" && e.reason === "crashed"), 5_000) && tabs.owner(again.tab) === undefined, "a crashed tab is closed and said so");

// kiso's page hears of a model's tab only as the model's (live.ts), and that it closed: never as a tab of the person's, which it could drive
const ofModel = events.filter((e) => e.tab === id || e.tab === again.tab);
check(window.contentView.children.length === 1 && ofModel.every((e) => e.type === "model" || e.type === "closed"), `kiso's window never held a model's tab, and its page heard of one only as the model's, and its end (${[...new Set(ofModel.map((e) => e.type))].join(", ")})`);

// partition names: ids that the old name made one stay apart
const long = "k".repeat(64);
const ids = ["a:b", "ab", "a/b", "a.b", `${long}1`, `${long}2`, "", "~", "ä", safeKey("a:b")];
check(new Set(ids.map(safeKey)).size === ids.length, "no two conversations' ids make one partition's name");
for (const [key, mark] of [["a:b", "one"], ["ab", "two"]]) {
	tabs.grant(key, [A]);
	await modelPage((await tabs.openModel(key, `${A}/`)).tab, key).executeJavaScript(`localStorage.setItem("mark", localStorage.getItem("mark") ?? "${mark}"); 0`);
}
check((await modelPage(tabs.modelTabs("ab")[0].id, "ab").executeJavaScript('localStorage.getItem("mark")')) === "two", "and two of them do not share a store");
tabs.closeAll(["model"], "the proof");

for (const s of [granted, other, kiso]) s.close();
check(other.hits.length === 0, `nothing reached the other port (${other.hits.join(", ")})`);
check(kiso.hits.length === 0, `nothing reached kiso's host (${kiso.hits.join(", ")})`);
check(!granted.hits.some((h) => h === "/nonliteral" || h === "/othername"), "nothing reached the granted port under another name");
verdict();
app.exit(process.exitCode ?? 0);
}
