// The Workbench's start page in the app as it is by default. What is drawn, read from the window server at the screen's
// own pixels: the start field's focus ring as wide on each of its four sides, and the front tab's edge there on all four, as wide as with
// nothing clipped. What the field opens: a file it finds (in the Files tab), else a site; and the Browser tile's empty page tab, its address bar in focus.
// SHOTS=<dir> keeps the pictures, and opens the real example.com. Opens a window: run it on a machine nobody is using.
import { execFileSync } from "node:child_process";
import { copyFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { checker, says, scratch, sleep, start, waitUntil } from "./lib.mjs";

const { check, verdict } = checker("start field");
const site = createServer((req, res) => res.writeHead(200, { "content-type": "text/html" }).end(`<title>site</title><body style="font:20px system-ui;padding:40px">A site, opened from the field</body>`));
await new Promise((ok) => site.listen(0, "127.0.0.1", ok));
const S = `http://127.0.0.1:${site.address().port}`;
const home = scratch("startfield");
const work = scratch("startfield-work");
for (const name of ["README.md", "index.ts", "notes.example.net.txt"]) writeFileSync(join(work, name), "a file\n");
const app = await start({ home, workspace: work, script: [says("Seen.")] });
const W = "electron.BaseWindow.getAllWindows()[0]";
// no request leaves this machine: every address but the proof's own answers here (the pictures are of the real sites)
if (!process.env.SHOTS) await app.main(`(electron.session.fromPartition("kiso-person").protocol.handle("https", (r) => new Response("<title>stood in</title>" + r.url, { headers: { "content-type": "text/html" } })), 0)`);

const front = (sel) => `document.querySelector('.tabpane:not([style*="none"]) ${sel}')`;
const fill = (field, text) => app.eval(`(() => { const el = ${front(`[data-field=${field}]`)}; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ${JSON.stringify(text)}); el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
const enter = (field) => app.eval(`${front(`[data-field=${field}]`)}?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))`);
/** the start page: what the right side shows with no tab in it ("+" opens a menu, not a start page) */
const newTab = async () => {
	await app.eval(`[...document.querySelectorAll(".ptabs [data-act=tab-close]")].forEach((b) => b.click())`);
	await waitUntil(async () => (await app.count("[data-kind=panel]")) === 0);
	await app.eval(`document.querySelector("[data-act=workbench]").click()`);
	await waitUntil(() => app.eval(`${front("[data-field=start]")} !== null`));
};
const shown = () => app.eval(`document.querySelector(".ptab.on")?.dataset.what + " " + (${front("[data-path]")}?.dataset.path ?? ${front("[data-field=url]")}?.value ?? "")`);
const views = () => app.main(`${W}.contentView.children.length`);

const keep = (name, file) => process.env.SHOTS && copyFileSync(file, join(process.env.SHOTS, `${name}.png`));
/** the window as drawn: `at(x, y)` is the colour of one of the screen's pixels, `s` of them to one of the page's */
const shot = async (name) => {
	const file = join(home, "shot.png");
	const wid = (await app.main(`${W}.getMediaSourceId()`)).split(":")[1];
	execFileSync("screencapture", ["-x", "-o", `-l${wid}`, file]);
	keep(name, file);
	await app.main(`(() => { const i = electron.nativeImage.createFromPath(${JSON.stringify(file)}); globalThis.shot = { b: i.toBitmap(), w: i.getSize().width }; return 0; })()`);
	const s = (await app.main("globalThis.shot.w")) / (await app.main(`${W}.getContentBounds().width`));
	/** the colours along a line across an edge, from `out` page pixels outside it to `inside` within */
	const across = (r, side, out, inside) => app.main(`(() => { const { b, w } = globalThis.shot; const r = ${JSON.stringify(r)}, s = ${s}; const line = []; const mx = Math.round((r.x + r.width / 2) * s), my = Math.round((r.y + r.height / 2) * s);
		const edge = { left: r.x, right: r.x + r.width, top: r.y, bottom: r.y + r.height }.${side}; const dir = ${side === "left" || side === "top" ? 1 : -1}; const e = Math.round(edge * s) + (dir < 0 ? -1 : 0);
		for (let k = -Math.round(${out} * s); k < Math.round(${inside} * s); k++) { const p = e + dir * k; const [x, y] = ${side === "left" || side === "right"} ? [p, my] : [mx, p]; const o = (y * w + x) * 4; line.push([b[o + 2], b[o + 1], b[o]]); } return line; })()`);
	return { s, across };
};
const SIDES = ["top", "right", "bottom", "left"];
const rect = (sel) => app.eval(`(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; })()`);
const blue = ([r, , b]) => b - r > 100;
const near = (a, b) => a.every((v, i) => Math.abs(v - b[i]) <= 2);

await app.send("hello");
await waitUntil(async () => (await app.count("[data-act=workbench]")) === 1, 30_000);
await app.eval(`document.querySelector("[data-act=workbench]").click()`);
await sleep(900);

for (const theme of ["light", "dark"]) {
	await app.main(`(electron.nativeTheme.themeSource = "${theme}", ${W}.focus(), 0)`);
	await app.eval(`document.activeElement.blur()`);
	await sleep(500);
	await shot(`new-tab-${theme}`);
	await app.eval(`${front("[data-field=start]")}.focus()`);
	await sleep(500);
	const field = await shot(`focused-field-${theme}`);
	const f = await rect(".startfield");
	const ring = [];
	for (const side of SIDES) ring.push((await field.across(f, side, 4, 5)).filter(blue).length);
	check(ring.every((n) => n === Math.round(2 * field.s)), `${theme}: the focus ring is 2 px on each side (${SIDES.map((side, i) => `${side} ${ring[i] / field.s}`).join(", ")})`);
	// the front tab's edge, against the same tab in a strip that clips nothing
	const edges = async (name) => { const p = await shot(name); const r = await rect(".ptab.on"); const all = []; for (const side of SIDES) all.push(await p.across(r, side, 2, 0)); return { r, all }; };
	const drawn = await edges(`tab-strip-${theme}`);
	await app.eval(`document.querySelector(".ptabs").style.overflow = "visible"`);
	await sleep(300);
	const free = await edges(`tab-strip-unclipped-${theme}`);
	await app.eval(`document.querySelector(".ptabs").style.overflow = ""`);
	const whole = SIDES.map((_, i) => drawn.all[i].every((c, k) => near(c, free.all[i][k])));
	check(whole.every(Boolean), `${theme}: the front tab's edge is whole on each side (${SIDES.map((side, i) => `${side} ${whole[i] ? "whole" : "cut"}`).join(", ")})`);
	const plus = await rect("[data-act=tab-new]");
	check(drawn.r.x - (await rect(".pv-h")).x === 6 && plus.x - (drawn.r.x + drawn.r.width) === 2, `${theme}: the strip stands where it did: 6 px in, + 2 px after the last tab`);
}

// what the field opens
check((await app.eval(`${front("[data-field=start]")}.placeholder`)) === "Open a file or a web address", "the field says it opens a file or a web address");
const opens = async (typed, want, name) => {
	await newTab();
	await fill("start", typed);
	await enter("start");
	const ok = await waitUntil(async () => (await shown()) === want, 5_000);
	check(ok, `${typed} opens ${want}${ok ? "" : ` (got ${await shown()})`}`);
	if (name) for (const theme of ["dark", "light"]) (await app.main(`(electron.nativeTheme.themeSource = "${theme}", 0)`), await sleep(1_500), await shot(`${name}-${theme}`));
};
// Enter comes at once, before the folder's files are known: the field waits for them rather than guess
await opens("README.md", "files README.md");
await opens("index.ts", "files index.ts");
await opens("example.net", "files notes.example.net.txt");
await opens("https://example.com", "page https://example.com/", "site");
await opens("example.org", "page https://example.org/");
await opens("example.org/path", "page https://example.org/path");
await opens(`${S}/one`, `page ${S}/one`);
for (const typed of ["missing.md", "file:///etc/hosts", "javascript:alert(1)", app.origin]) {
	await newTab();
	await fill("start", typed);
	await enter("start");
	await sleep(700);
	check((await shown()).startsWith("start "), `${typed} opens nothing`);
}
await newTab();
await fill("start", "example.net");
check(await waitUntil(async () => (await app.count(`.tabpane:not([style*="none"]) .tree [data-site="https://example.net/"]`)) === 1), "a name that is a file's and may be a site's: the site is offered under the file");
await fill("start", "");

// the Browser tile
const n = await views();
check((await app.eval(`[...${front(".go")}.children].map((b) => b.dataset.open).join()`)) === "changes,page,files,term", "Changes, Browser, Files, Terminal");
await app.eval(`${front("[data-open=page]")}?.click()`);
check(await waitUntil(async () => (await shown()) === "page " && (await app.eval(`document.activeElement === ${front("[data-field=url]")}`)), 3_000), "Browser opens a page tab, its address empty and in focus");
check((await views()) === n, "an empty page tab has no view: main is asked for nothing");
await shot("empty-page-tab-light");
if ((await shown()) === "page ") {
	await fill("url", "example.com/typed");
	await enter("url");
}
check(await waitUntil(async () => (await shown()) === "page https://example.com/typed" && (await views()) === n + 1, 5_000), "an address typed there opens in the tab");

await app.quit(true);
await app.exited;
site.close();
verdict();
