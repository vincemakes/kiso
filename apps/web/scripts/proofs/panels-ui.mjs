// The Workbench in a browser tab: the header's key and the start page, Changes (the run's diff), Files (the tree, the changed mark, folded
// folders; a file opens in its own tab), the Terminal (a background task's log), a local page (a dev server's address found in the log,
// loaded in a sandboxed frame, a refused address; each page tab keeps its frame), "Show the model", two pages of one folder, the half and
// full widths, and no diff or terminal tiles in the stream (thumbnails are for what a step made).
import { createServer } from "node:http";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { scratch, checker, launchApp, png, waitUntil, sleep } from "./lib.mjs";

const { check, verdict } = checker("panels-ui");
let hits = 0;
const dev = createServer((req, res) => {
	hits += 1;
	res.writeHead(200, { "content-type": "text/html" });
	res.end("<h1>preview-ok</h1>");
});
await new Promise((r) => dev.listen(0, "127.0.0.1", r));
const devUrl = `http://localhost:${dev.address().port}/`;
const call = (callId, name, input) => ({ type: "tool_call_end", callId, name, input });
const stop = { type: "stop", reason: "tool_use" };
const workspace = scratch("pn-ws");
writeFileSync(join(workspace, "README.md"), "# Title\n\n1. one\n2. two\n3. three\n\nSome *words*.\n");
mkdirSync(join(workspace, "node_modules"));
mkdirSync(join(workspace, "src"));
writeFileSync(join(workspace, "shot.png"), png(30, 20, [[183, 121, 31]]));
writeFileSync(join(workspace, "logo.svg"), '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="teal"/></svg>');
writeFileSync(join(workspace, "note.txt"), "first words\n");
for (const name of ["a", "b"]) writeFileSync(join(workspace, `${name}.html`), `<!doctype html><h1>${name}</h1>`);
// Open in hands a file to the Mac's doors: here a program that writes down what it was given, in place of the system's, and that has no
// app for any file, as `open` says it
const heard = join(scratch("pn-opener"), "heard.txt");
const opener = join(scratch("pn-bin"), "opener.sh");
writeFileSync(opener, `#!/bin/sh\nprintf '%s\\n' "$@" > "${heard}"\n[ "$1" = open ] && echo "No application knows how to open $(basename "$2") (Error Domain=X Code=-10814)" >&2 && exit 1\nexit 0\n`, { mode: 0o755 });
const away = scratch("pn-away");
writeFileSync(join(away, "secret.md"), "secret");
const app = await launchApp({ data: scratch("pn-data"), workspace, env: { KISO_WEB_MODE: "full-access", KISO_WEB_MIN_FG_MS: "0", KISO_WEB_SESSION: "pn", KISO_WEB_OPENER: opener }, fauxScript: [
	{ events: [call("c0", "read_file", { path: "README.md" }), stop] },
	{ events: [call("c1", "edit_file", { path: "README.md", edits: [{ oldText: "1. one\n2. two\n3. three", newText: "1. first\n2. second" }] }), stop] },
	{ events: [call("c2", "shell", { command: `echo "  Local:   ${devUrl}"; sleep 20`, foregroundMs: 300 }), stop] },
	{ events: [{ type: "text_delta", text: "Done." }, { type: "stop", reason: "end_turn" }] },
	{ events: [call("r3", "read_file", { path: "a.html" }), stop] },
	{ events: [call("c3", "write_file", { path: "a.html", content: "<!doctype html><h1>a again</h1>" }), stop] },
	{ events: [{ type: "text_delta", text: "Changed." }, { type: "stop", reason: "end_turn" }] },
] });
const q = (js) => app.evaluate(js);
await app.click("[data-act=sidebar]"); // it opens at first: these widths were measured with it closed
await q(`window.__kiso.send("edit the readme and start the dev server")`);
check(await waitUntil(async () => (await app.count("[data-kind=footer]")) > 0 && (await app.count("[data-field=task]")) === 1, 40_000), "a run edits a file and starts a background command");
const geo = () => q(`(() => { const r = (s) => document.querySelector(s)?.getBoundingClientRect(); const m = r('.main'), c = r('.chat'), p = r('.panel'); return JSON.stringify({ mainRight: Math.round(m.right), chatRight: Math.round(c.right) + (c.width > 0 ? 8 : 0), panelLeft: p ? Math.round(p.left) : null, mainLeft: Math.round(m.left), width: innerWidth }); })()`).then(JSON.parse);
check((await app.count("[data-kind=panel]")) === 0, "the Workbench is closed at first");
const front = (sel) => `document.querySelector('.tabpane:not([style*="none"]) ${sel}')`;
const tabs = () => q("[...document.querySelectorAll('.ptabs .ptab')].map((e) => e.dataset.what).join()");
const type = async (field, text) => {
	await q(`(() => { const el = ${front(`[data-field=${field}]`)}; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ${JSON.stringify(text)}); el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
	await sleep(400);
	await q(`${front(`[data-field=${field}]`)}?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))`);
	await sleep(300);
};
/** "+" opens a menu: the entry of that kind in it */
const menu = async (kind) => (await app.click("[data-act=tab-new]"), await waitUntil(async () => (await app.count(`[data-menu=tab-new] [data-open=${kind}]`)) === 1), await app.click(`[data-menu=tab-new] [data-open=${kind}]`));
const openFile = async (name) => {
	await menu("files");
	await type("files-filter", name);
	await waitUntil(async () => (await app.count(`[data-found="${name}"]`)) === 1);
	await app.click(`[data-found="${name}"]`);
	return waitUntil(async () => (await q(`${front("[data-panel-body=open]")}?.dataset.path`)) === name);
};
await app.click("[data-act=workbench]");
const entries = () => q("[...document.querySelectorAll('[data-panel-body=start] .go [data-open]')].map((e) => e.dataset.open).join()");
check(await waitUntil(async () => (await entries()) === "changes,files,term,tasks") && (await tabs()) === "start", "the header's key opens a start page with its entries: the running task has one of its own");
check((await app.count("[data-panel-body=start] [data-open=outputs]")) === 0, "nothing is listed as made: the run only edited a file");
check((await app.count(".go kbd")) === 0, "in a browser the entries show no keys: they are the browser's own");
check(await app.evaluate(`document.querySelector("[data-field=start]").placeholder === "Open a file or a local address" && document.querySelector("[data-open=page]") === null`), "a browser's field opens files and local addresses, and there is no Browser tile");
await app.shot("workbench-start");
await app.click("[data-open=changes]");
check(await waitUntil(async () => (await app.count("[data-change='README.md']")) === 1) && (await tabs()) === "changes", "the start page turns into Changes: the file the run edited");
check(/\+2 −3/.test(await app.text("[data-change='README.md'] .h")) && (await app.text("[data-change='README.md']")).includes("- 1. one"), "with its added and removed lines");
check((await app.count("[data-act=changes-scope]")) === 0 && (await app.text(".chg-h")) === "Latest run+2 −3", "in a folder without git the latest run is the only view, with no menu");
let g = await geo();
await waitUntil(async () => { g = await geo(); return g.panelLeft !== null && Math.abs(g.chatRight - g.panelLeft) <= 2; }, 5000);
check(g.panelLeft !== null && Math.abs(g.chatRight - g.panelLeft) <= 2 && g.panelLeft >= g.mainLeft + (g.mainRight - g.mainLeft) * 0.49, "the Workbench is half the Work's width, beside it; the Work does not go under it");
await sleep(600);
await app.shot("workbench-changes");
await app.click("[data-act=panel-full]");
await sleep(900);
g = await geo();
check(g.panelLeft === g.mainLeft, "full screen: it covers the Work, up to the rail");
await app.click("[data-act=panel-full]");
await menu("files");
check(await waitUntil(async () => (await app.count("[data-entry]")) >= 3) && (await tabs()) === "changes,files", "the menu's Files opens the folder's tree");
check((await q(`document.querySelector('[data-entry="node_modules"]').classList.contains('shut')`)) && (await app.click('[data-entry="node_modules"]'), await waitUntil(async () => (await app.text("[data-kind=file-why]"))?.includes("does not open this folder"))), "dependencies are a row that does not open, and a click says why");
check((await q(`document.querySelector('[data-entry="README.md"]').dataset.mark`)) === "M", "the file the run changed is marked");
await q(`document.querySelector('[data-entry="README.md"]').click()`);
check(await waitUntil(async () => (await q(`document.querySelector('.mdprev h1')?.textContent`)) === "Title") && (await tabs()) === "changes,files", "a file opens beside the tree in the same tab, markdown drawn");
await q(`document.querySelector('[data-entry="README.md"]').click()`);
check((await tabs()) === "changes,files", "the same file again: no second tab");
await menu("tasks");
check(await waitUntil(async () => (await q(`document.querySelector('[data-panel-body=tasks] [data-status=running] [data-log=task]')?.textContent ?? ''`)).includes(devUrl), 15_000), "the menu's Background tasks: the running task on top, its log open");
await menu("term");
check(await waitUntil(async () => (await app.count("[data-panel-body=term]")) === 1) && (await tabs()) === "changes,files,tasks,term", "the Terminal has a tab of its own: the run's commands");
// the start page is what an empty right side shows: every tab closed, the Workbench opened again
while ((await app.count(".ptabs .ptab")) > 0) await app.click(".ptab.on [data-act=tab-close]");
await app.click("[data-act=workbench]");
check(await waitUntil(async () => (await q(`${front("[data-local]")}?.dataset.local`)) === devUrl), "the start page lists the dev server's address found in the log");
await q(`${front("[data-local]")}.click()`);
check(await waitUntil(async () => (await q(`document.querySelector('[data-frame]')?.dataset.frame ?? ''`)) === devUrl && (await q(`document.querySelector('.ptab.on')?.textContent`)) === devUrl.replace(/^https?:\/\//, ""), 10_000), "it loads in a page tab named by its address");
check((await q(`document.querySelector('[data-frame]').getAttribute('sandbox')`)).split(" ").sort().join() === "allow-forms,allow-same-origin,allow-scripts" && await waitUntil(async () => hits > 0, 8000), "in a sandboxed frame, and the server was reached (the page's policy allows the frame)");
check((await app.count("[data-act=annotate]")) === 0 && (await app.count("[data-attachment=comments]")) === 0, "in a browser the page's bar has no Annotate: only the desktop app's view can be commented on");
await type("url", "https://example.com");
check((await app.count(".pnote.warn")) === 1 && (await q(`document.querySelector('[data-frame]').dataset.frame`)) === devUrl, "an address that is not on this computer is refused and the page stays");
await type("url", `localhost:${await q("location.port")}`);
check((await app.count(".pnote.warn")) === 1 && (await q(`document.querySelector('[data-frame]').dataset.frame`)) === devUrl, "this app's own address is refused too");
await app.shot("workbench-page");
await menu("term");
await app.click(".ptab.on [data-act=tab-close]");
check(await waitUntil(async () => (await app.count("[data-frame]")) === 1 && (await tabs()) === "page"), "a tab closes; the other stays, its frame kept");
// "Show the model": into the box, nothing sent
const box = () => q(`document.querySelector('[data-kind=composer] textarea').value`);
const turns = () => app.count("[data-kind=footer]");
const before = await turns();
await app.click(`.ptab[data-what=page]`);
await q(`${front("[data-act=show-model]")}.click()`);
check(await waitUntil(async () => (await box()) === devUrl), "a page goes to the box as its address");
await app.click("[data-act=panel-full]");
await openFile("README.md");
await q(`${front("[data-act=show-model]")}.click()`);
check(await waitUntil(async () => (await box()).endsWith("@README.md ")) && (await q(`document.querySelector('.panel').classList.contains('half')`)), "a file goes as its path; a full Workbench makes room for the box");
await q(`${front("[data-act=open-in]")}.click()`);
check((await q("[...document.querySelectorAll('.cmenu [data-door]')].map((e) => e.dataset.door + ':' + e.textContent).join()")) === "open:Default app,reveal:Show in Finder,save:Save a copy,copy:Copy path", "Open in: the default app, Finder, a copy and the path");
await q(`document.querySelector('.cmenu [data-door=reveal]').click()`);
check(await waitUntil(() => existsSync(heard) && readFileSync(heard, "utf8") === `reveal\n${realpathSync(workspace)}/README.md\n`), "Show in Finder hands the file's real path to the door");
await q(`${front("[data-act=open-in]")}.click()`);
await q(`document.querySelector('.cmenu [data-door=open]').click()`);
check(await waitUntil(async () => (await q(`document.querySelector('[data-kind=open-in-refused]')?.textContent`)) === "Not opened: No application knows how to open README.md."), "an opener that fails says why, in the panel");
await app.shotBoth("open-in-refused");
// Save a copy keeps a name in any script: the download really gets it (a report in Chinese, a space, a quote, an emoji)
const named = "\u62a5\u544a 'v1' \"x\" \u{1f600}.md", downloads = scratch("pn-downloads");
writeFileSync(join(workspace, named), "# named");
await app.cdp("Page.setDownloadBehavior", { behavior: "allow", downloadPath: downloads });
await q(`Object.assign(document.createElement('a'), { href: '/desk/fs/save?path=' + encodeURIComponent(${JSON.stringify(named)}), download: ${JSON.stringify(named)} }).click()`);
// Chrome makes a double quote "_" in any download's name, as Windows allows none; the plain form would have made every other mark "_" too
check(await waitUntil(() => readdirSync(downloads).includes(named.replace('"x"', "_x_"))), `Save a copy keeps the file's own name (got ${JSON.stringify(readdirSync(downloads))})`);
const saved = (path) => q(`fetch('/desk/fs/save?path=${path}').then(async (r) => r.status + ':' + (r.ok ? await r.text() : ''))`);
symlinkSync(join(away, "secret.md"), join(workspace, "out.md"));
check((await saved("README.md")).startsWith("200:# Title") && (await saved("out.md")) === "403:" && (await q(`fetch('/desk/output-open', { method: 'POST', body: JSON.stringify({ path: 'out.md', door: 'open' }) }).then((r) => r.status)`)) === 403, "a copy is the file's bytes; a link out of the folder is refused to both doors");
for (const name of ["shot.png", "logo.svg"]) {
	await openFile(name);
	await q(`${front("[data-act=show-model]")}.click()`);
}
// what the page shows, for a check that fails
const shown = () => q(`JSON.stringify({ attached: [...document.querySelectorAll('[data-attachment=image] img')].map((i) => i.src.slice(0, 15)), note: document.querySelector('[data-kind=attach-note]')?.textContent ?? null, lightbox: !!document.querySelector('[data-kind=lightbox]'), sent: document.querySelectorAll('[data-picture]').length, front: document.querySelector('.ptab.on')?.title ?? null, footers: document.querySelectorAll('[data-kind=footer]').length, old: ${front("iframe.pageview")}?.dataset.old ?? null })`);
let saw = "";
check(await waitUntil(async () => JSON.parse((saw = await shown())).attached.join() === "data:image/png;,data:image/png;"), `a picture is attached as a pasted one; an SVG is drawn to a PNG (${saw})`);
check((await turns()) === before, "nothing was sent");
await app.shot("workbench-show");
// two pages of one folder share a preview server: closing one tab leaves the other's running
const frameOf = () => q(`${front("iframe.pageview")}?.dataset.frame ?? ''`);
const served = [];
for (const name of ["b.html", "a.html"]) {
	await openFile(name);
	await waitUntil(async () => (await frameOf()).endsWith(`/${name}`));
	served.push(await frameOf());
}
const reached = (url) => fetch(url).then((r) => r.status, () => "closed");
await sleep(500);
check((await reached(served[1])) === 200, "another page of the folder in the Files tab is served at once");
// the model writes the file in view (a.html: b.html's tab is closed): its page is loaded again. It reads it first: a write over a
// file it has not read is refused, and nothing would change
await q(`${front("iframe.pageview")}.dataset.old = "1"`);
await app.click("[data-act=send]"); // the two pictures shown above go with the line
check(await waitUntil(async () => readFileSync(join(workspace, "a.html"), "utf8").includes("a again") && (await turns()) === before + 1 && (await q(`${front("iframe.pageview")} !== null && ${front("iframe.pageview")}.dataset.old === undefined`)), 20_000), `a file the model writes is read again in its tab, its page loaded anew (${(saw = await shown())})`);
await app.click("[data-picture]");
await app.click("[data-act=lb-show]");
check(await waitUntil(async () => (saw = await shown(), !JSON.parse(saw).lightbox && JSON.parse(saw).attached.length === 1)), `the large view shows the model its picture too, and closes (${saw})`);
// a file changed or deleted by something else: read again when its tab comes back to the front
const body = () => q(`${front("[data-panel-body=open]")}?.textContent ?? ''`);
await openFile("note.txt");
check(await waitUntil(async () => (await body()).includes("first words")), "a text file opens");
await menu("changes");
await menu("tasks");
await app.click(".ptab[data-what=files]");
check(await waitUntil(() => q("(() => { const t = document.querySelector('.ptabs .ptab.on'), a = t.getBoundingClientRect(), s = t.parentElement.getBoundingClientRect(); const all = [...t.parentElement.children].map((e) => { const r = e.getBoundingClientRect(), cut = Math.max(s.left - r.left, r.right - s.right), key = getComputedStyle(e.querySelector('.ptab-x')).visibility === 'visible'; return { cut, key }; }); return t.parentElement.scrollWidth > s.width && a.left >= s.left - 1 && a.right <= s.right + 1 && all.some((x) => x.cut > 2) && all.every((x) => (x.cut > 2 ? !x.key : x.cut > 0 || x.key)); })()")), "a strip that scrolls shows the whole tab in front; a tab cut at the edge has no close key to press");
writeFileSync(join(workspace, "note.txt"), "second words\n");
await menu("term");
await app.click(".ptab[data-what=files]");
check(await waitUntil(async () => (await body()).includes("second words")), "changed on disk: the tab shows the new content when it comes back");
rmSync(join(workspace, "note.txt"));
await menu("term");
await app.click(".ptab[data-what=files]");
check(await waitUntil(async () => (await body()).includes("not available") && !(await body()).includes("second words")), "deleted: the tab stays and says the file is not available");
const open = await app.count(".ptabs .ptab");
await app.click("[data-act=panel-close]");
check(await waitUntil(async () => (await app.count("[data-kind=panel]")) === 0 && (await geo()).chatRight === (await geo()).mainRight), "closing the Workbench gives the width back");
check(await waitUntil(async () => (await reached(served[0])) === "closed"), "and closes the previews");
await app.click("[data-act=workbench]");
check(await waitUntil(async () => (await app.count(".ptabs .ptab")) === open), "its tabs are kept for the header's key");
check((await app.count("[data-thumb=diff], [data-thumb=term], .mt")) === 0, "no diff or terminal tiles in the stream: Changes and the Terminal open from the Workbench and the rail");
await app.close();
dev.close();
verdict();
