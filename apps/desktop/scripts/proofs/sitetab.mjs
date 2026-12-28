// G1, the person's browser, in the app as it is by default: back, forward, stop, open outside, several tabs, the
// card's corners; the lift (kiso's menus and toasts over a site's view while they meet its hole, the site on top again when they close,
// the window showing the site through kiso's page meanwhile); the page's watcher idle when nothing moves; Chinese typed through the input
// method's protocol; a page the model made in a view of its own partition, held to its preview server, with none of the person's cookies.
// The window is read from the window server (screencapture). Which view a press lands on is read as the views' order, not pressed: a press
// would move the person's own pointer. Opens a window: run it on a machine nobody is using.
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { browse, checker, openFile, says, scratch, sleep, start, waitUntil } from "./lib.mjs";

const { check, verdict } = checker("site tab");
const peeks = [];
const site = createServer((req, res) => {
	const path = req.url.split("?")[0];
	if (path === "/slow") return void res.writeHead(200, { "content-type": "text/html" }).write("<title>slow</title>");
	if (path === "/peek") peeks.push(req.headers.cookie ?? "");
	const head = { "content-type": "text/html", ...(path === "/set" ? { "set-cookie": "who=person; Path=/; SameSite=Lax" } : {}) };
	res.writeHead(200, head).end(`<title>site ${path}</title><body style="margin:0;background:#2f6bff;height:100vh" onmousedown="window.n=(window.n||0)+1"><input id="f" style="margin:40px;font-size:20px"><a id="two" href="/two">two</a></body>`);
});
await new Promise((ok) => site.listen(0, "127.0.0.1", ok));
const S = `http://127.0.0.1:${site.address().port}`;
const work = scratch("sitetab-work");
writeFileSync(join(work, "made.html"), `<title>made</title><body style="margin:0;background:#16a34a;height:100vh">made</body>`);
const app = await start({ home: scratch("sitetab"), workspace: work, script: [says("Seen.")] });

const front = (sel) => `document.querySelector('.tabpane:not([style*="none"]) ${sel}')`;
/** the field's value as the page holds it */
const valueOf = (field) => app.eval(`${front(`[data-field=${field}]`)}?.value ?? null`);
/** Typed into a field, and Enter pressed once the field holds it: once, so an Enter that gets lost is a red, not hidden by a second. */
const type = async (field, text) => {
	await app.eval(`(() => { const el = ${front(`[data-field=${field}]`)}; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ${JSON.stringify(text)}); el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
	if (!(await waitUntil(async () => (await valueOf(field)) === text, 5_000))) console.log(`the ${field} field does not hold ${text}: ${await valueOf(field)}`);
	await app.eval(`${front(`[data-field=${field}]`)}?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))`);
	await sleep(300);
};
/** for a red: what the bar holds, what has the focus, and the top view's address */
const where = async () => JSON.stringify({ bar: await valueOf("url"), focus: await app.eval(`(() => { const e = document.activeElement; return e === null ? null : [e.tagName, e.dataset.field ?? e.dataset.act ?? e.className].join(" "); })()`), view: await topUrl() });
const W = "electron.BaseWindow.getAllWindows()[0]";
/** the views, bottom first: kiso, person, output (another partition) */
const stack = () => app.main(`${W}.contentView.children.map((v) => v.webContents.session === electron.session.defaultSession ? "kiso" : v.webContents.session === electron.session.fromPartition("kiso-person") ? "person" : "output").join(" ")`);
const topUrl = () => app.main(`${W}.contentView.children.at(-1).webContents.getURL()`);
const inTop = (js) => app.main(`${W}.contentView.children.at(-1).webContents.executeJavaScript(${JSON.stringify(js)})`);
const hole = () => app.eval(`(() => { const r = ${front(".siteview")}?.getBoundingClientRect(); return r ? { x: r.x, y: r.y, width: r.width, height: r.height } : null; })()`);
const click = (act) => app.eval(`${front(`[data-act=${act}]`)}?.click()`);
/** the window as the window server shows it: the colour at a point of the page */
const shot = async () => {
	const file = join(tmpdir(), `kiso-shot-${process.pid}.png`);
	const wid = (await app.main(`${W}.getMediaSourceId()`)).split(":")[1];
	execFileSync("screencapture", ["-x", "-o", `-l${wid}`, file]);
	return (x, y) => app.main(`(() => { const i = electron.nativeImage.createFromPath(${JSON.stringify(file)}); const s = i.getSize().width / ${W}.getContentBounds().width; const b = i.toBitmap(); const o = (Math.round(${y} * s) * i.getSize().width + Math.round(${x} * s)) * 4; return [b[o + 2], b[o + 1], b[o]]; })()`);
};
const blue = ([r, g, b]) => r < 80 && g > 80 && g < 140 && b > 220;

await app.send("hello");
const began = await waitUntil(async () => (await app.count("[data-act=workbench]")) === 1, 30_000);
check(began, `a conversation with its Workbench${await app.seen(began)}`);
await app.eval(`document.querySelector("[data-act=workbench]").click()`);
await sleep(600);
await type("start", `${S}/one`);
check(await waitUntil(async () => (await topUrl()) === `${S}/one`, 15_000), "a site opens in a view of its own");
check(await waitUntil(async () => (await app.eval(`${front("[data-act=back]")}.disabled && ${front("[data-act=forward]")}.disabled`)) === true), "with nothing behind it, back and forward are off");

// history
await type("url", `${S}/two`);
check(await waitUntil(async () => (await topUrl()) === `${S}/two` && (await app.eval(`!${front("[data-act=back]")}.disabled`))), "a second address: back is on");
await click("back");
check(await waitUntil(async () => (await topUrl()) === `${S}/one` && (await app.eval(`${front("[data-field=url]")}.value`)) === `${S}/one` && (await app.eval(`!${front("[data-act=forward]")}.disabled`))), "back goes to the first, and the bar says so; forward is on");
await click("forward");
check(await waitUntil(async () => (await topUrl()) === `${S}/two`), "forward goes to the second again");
await inTop(`document.getElementById("two").click()`);
check(await waitUntil(async () => (await app.eval(`${front("[data-field=url]")}.value`)) === `${S}/two`), "a link followed in the site: the bar follows it");
await type("url", `${S}/slow`);
check(await waitUntil(async () => (await app.count(`.tabpane:not([style*="none"]) [data-act=stop]`)) === 1, 5_000), "a page still loading: reload is stop");
await click("stop");
check(await waitUntil(async () => (await app.count(`.tabpane:not([style*="none"]) [data-act=reload]`)) === 1, 5_000), "stop stops it, and reload is back");
await type("url", `${S}/one`);
await waitUntil(async () => (await topUrl()) === `${S}/one`);

// open outside: main opens the address it knows (the system's opener is stood in for here)
await app.main(`(electron.shell.openExternal = async (u) => void (globalThis.opened = u), 0)`);
await click("open-external");
check(await waitUntil(async () => (await app.main("globalThis.opened")) === `${S}/one`), "open outside gives the tab's own address to the system's browser");

// the card's corners: inside the hole's bottom corner the window shows kiso's ground, not the site
{
	const h = await hole();
	const at = await shot();
	check(blue(await at(h.x + h.width / 2, h.y + h.height / 2)) && !blue(await at(h.x + 1, h.y + h.height - 1)) && !blue(await at(h.x + h.width - 1, h.y + h.height - 1)), "the view has the card's rounded corners");
}

// the watcher does nothing while nothing moves
await sleep(1_500);
const r0 = await app.eval("window.kisoSiteRuns");
await sleep(5_000);
const r1 = await app.eval("window.kisoSiteRuns");
check(r1 - r0 === 0, `an idle page: the watcher ran ${r1 - r0} times in 5 s`);

// the lift: one of kiso's dialogs over the site
const h = await hole();
const cx = h.x + h.width / 2;
const cy = h.y + h.height / 2;
check((await stack()).endsWith("person"), "before: the site's view is on top");
const box = (where) => app.eval(`(() => { const d = document.createElement("div"); d.className = "toast"; d.id = "proof-box"; Object.assign(d.style, { position: "fixed", zIndex: 999, width: "60px", height: "40px", background: "#f0f", ...${JSON.stringify(where)} }); document.body.append(d); })()`);
const unbox = () => app.eval(`document.getElementById("proof-box")?.remove()`);
await box({ left: "8px", top: `${h.y + 40}px` });
await sleep(300);
check((await stack()).endsWith("person"), "a toast away from the hole does not lift kiso's page");
await unbox();
await box({ left: `${h.x + 8}px`, top: `${h.y + 8}px` });
check(await waitUntil(async () => (await stack()).endsWith("kiso"), 1_000), "a toast over the hole lifts kiso's page over the view");
{
	const at = await shot();
	check(blue(await at(cx, cy)) && blue(await at(h.x + 100, h.y + 100)), "lifted, the site still shows through kiso's page, at its own colour: the hole is clear");
}
const swaps = [];
for (let i = 0; i < 10; i++) {
	await unbox();
	swaps.push(await waitUntil(async () => (await stack()).endsWith("person"), 1_000, 5));
	await box({ left: `${h.x + 8}px`, top: `${h.y + 8}px` });
	swaps.push(await waitUntil(async () => (await stack()).endsWith("kiso"), 1_000, 5));
}
await unbox();
check(swaps.every(Boolean) && (await waitUntil(async () => (await stack()).endsWith("person"), 1_000)), "ten swaps, each one followed: the site on top again when the toast goes");

// a real menu of kiso's: a conversation's menu in the sidebar, beside the Workbench at full width, opens over the site
if ((await app.eval(`document.querySelector(".win").dataset.side`)) !== "1") await app.eval(`document.querySelector(".sidetoggle")?.click()`);
await app.eval(`document.querySelector("[data-act=panel-full]").click()`);
await sleep(900);
const m = await hole();
check(await waitUntil(async () => (await app.count("[data-act=work-menu]")) > 0, 10_000), "a conversation's row is in the sidebar");
await app.eval(`document.querySelector("[data-act=work-menu]").click()`);
const meets = await app.eval(`(() => { const a = document.querySelector("[data-kind=work-menu]")?.getBoundingClientRect(); return a !== undefined && a.right > ${m.x} && a.bottom > ${m.y}; })()`);
check(meets && (await waitUntil(async () => (await stack()).endsWith("kiso"), 1_000)), "a conversation's menu opens over the site: kiso's page is on top");
{
	const at = await shot();
	check(blue(await at(m.x + m.width - 40, m.y + m.height - 40)), "the site goes on showing beside the menu");
}
await app.eval(`document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }))`);
check(await waitUntil(async () => (await app.count("[data-kind=work-menu]")) === 0 && (await stack()).endsWith("person"), 1_000, 5), `a press away closes the menu, and the site is on top again`);
await app.eval(`document.querySelector("[data-act=panel-full]").click()`);
await sleep(900);

// Chinese, through the input method's protocol (the system's candidate window is not driven here)
await app.main(`(async () => { const w = ${W}.contentView.children.at(-1).webContents; w.focus(); await w.executeJavaScript("f.focus()"); w.debugger.attach("1.3"); await w.executeJavaScript('window.ev = []; for (const t of ["compositionstart", "compositionupdate", "compositionend"]) f.addEventListener(t, (e) => ev.push(t + ":" + e.data))'); await w.debugger.sendCommand("Input.imeSetComposition", { text: "zhong", selectionStart: 5, selectionEnd: 5 }); await w.debugger.sendCommand("Input.insertText", { text: "\\u4e2d\\u6587" }); w.debugger.detach(); return 0; })()`);
const typed = await inTop(`[document.activeElement === f, f.value, ev.join(" ")].join("|")`);
check(/^true\|\u4e2d\u6587\|compositionstart:.*compositionend:\u4e2d\u6587$/.test(typed), `a composition into the site's focused field: its words reach the page (${typed})`);

// three tabs, three views
await browse(app, `${S}/three`);
await browse(app, `${S}/four`);
check(await waitUntil(async () => /^(person ){2}kiso person$/.test(await stack()), 10_000), `three page tabs, three views of the person's (${await stack()})`);

// a page the model made: its own partition, held to its server, none of the person's cookies
await type("url", `${S}/set`);
check(await waitUntil(async () => (await topUrl()) === `${S}/set`, 10_000), `the person's tab goes to the site's page that signs them in (${await where()})`);
await openFile(app, "made.html");
check(await waitUntil(async () => (await stack()).endsWith("output"), 15_000), `an HTML output opens in a view, in neither the person's partition nor kiso's (${await stack()})`);
// its view is there before its page is: the address once it has one
await waitUntil(async () => (await topUrl()) !== "", 10_000);
const made = await topUrl();
check(/^http:\/\/(127\.0\.0\.1|localhost):\d+\//.test(made) && !made.startsWith(S) && !made.startsWith(app.origin), `on its preview server (${made})`);
await inTop(`location.href = "${S}/one"; window.open("${S}/two"); 0`);
await sleep(800);
check((await topUrl()) === made && (await app.eval(`${front(".pnote.warn")}?.textContent ?? ""`)).includes("stays on its own page") && (await stack()).split(" ").length === 5, "it cannot leave its server, nor open a window");
// the person is signed in to the site (a cookie set in their tab): the output's partition has none of it, and a request made with it carries none
const asks = (who) => `(async () => { const v = ${W}.contentView.children.find((c) => ${who}); const s = v.webContents.session; const had = (await s.cookies.get({})).map((c) => c.name).join(); await s.fetch("${S}/peek"); return had; })()`;
const outputHas = await app.main(asks(`c === ${W}.contentView.children.at(-1)`));
const outputSent = peeks.at(-1);
const personHas = await app.main(asks(`c.webContents.session === electron.session.fromPartition("kiso-person")`));
check(outputHas === "" && outputSent === "", `the output view's partition holds no cookie, and its request to the person's site carries none (${JSON.stringify([outputHas, outputSent])})`);
check(personHas === "who" && peeks.at(-1) === "who=person", `control: the person's partition holds it and sends it (${JSON.stringify([personHas, peeks.at(-1)])})`);

await app.quit(true);
await app.exited;
site.close();
verdict();
