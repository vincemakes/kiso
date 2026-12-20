// What the desktop walk-through of 2026-12-20 found, each as the person met it: a run that writes two new files, edits one and runs a
// command in a git folder. Its changed lines are one number everywhere (the run's line, Changes, the start page, the Overview), a new
// file has no empty last line and is "new" in Files, the start page's Terminal counts the commands, code is coloured in its Source,
// a Work that finished unread is read once it is opened (whether or not the window has the focus), and the row under the composer
// never overlaps itself, down to the desktop window's narrowest (420 px), with the Workbench open or not.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checker, clientFor, launchApp, scratch, sleep, waitUntil } from "./lib.mjs";

const { check, verdict } = checker("walk-fixes");
const ID = { GIT_AUTHOR_NAME: "p", GIT_AUTHOR_EMAIL: "p@x", GIT_COMMITTER_NAME: "p", GIT_COMMITTER_EMAIL: "p@x" };
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")));
const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", env: { ...env, ...ID } }).trim();
const ws = scratch("wf-ws");
git(ws, "init", "-q", "-b", "main");
writeFileSync(join(ws, "app.js"), '// A tiny greeter\nfunction greet(name) {\n  return "Hello, " + name;\n}\n\nfunction farewell(name) {\n  return "Goodbye, " + name;\n}\n\nconsole.log(greet("world"));\n');
git(ws, "add", ".");
git(ws, "commit", "-qm", "init");
const page = `<!DOCTYPE html>\n<html lang="en">\n<head>\n  <meta charset="utf-8">\n  <title>Walk test</title>\n  <style>\n    h1 { color: blue; }\n  </style>\n</head>\n<body>\n  <h1>Hello from Kiso</h1>\n  <p>A small page.</p>\n</body>\n</html>\n`;
const readme = "# Walk test\n\nA tiny greeter and a page.\n\n- `index.html`\n- `README.md`\n- `app.js`\n";
const call = (callId, name, input) => ({ events: [{ type: "tool_call_end", callId, name, input }, { type: "stop", reason: "tool_use" }] });
const say = (text) => ({ events: [{ type: "text_delta", text }, { type: "stop", reason: "end_turn" }] });
const data = scratch("wf-data");
// a model with a name as long as a person's (the faux script still answers)
writeFileSync(join(data, "config.json"), JSON.stringify({ model: "co", models: { co: { kind: "openai-compat", model: "deepseek/deepseek-v4.1-flash", baseUrl: "http://127.0.0.1:9/v1", apiKeyEnv: "WF_KEY" } } }));
const app = await launchApp({ data, workspace: ws, env: { ...ID, KISO_WEB_MODE: "full-access", KISO_WEB_MIN_FG_MS: "0", KISO_WEB_SESSION: "walk", WF_KEY: "k" }, fauxScript: [
	say("Other done."),
	call("w1", "write_file", { path: "index.html", content: page }),
	call("w2", "write_file", { path: "README.md", content: readme }),
	call("r1", "read_file", { path: "app.js" }),
	call("e1", "edit_file", { path: "app.js", edits: [{ oldText: '  return "Hello, " + name;\n}\n\nfunction farewell(name) {\n  return "Goodbye, " + name;', newText: '  return "Hi, " + name + "!";' }] }),
	call("s1", "shell", { command: "node app.js && ls" }),
	say(Array.from({ length: 60 }, (_, i) => `Line ${i + 1} of a long answer.`).join("\n\n")),
] });
const q = (js) => app.evaluate(js);
const other = clientFor(app.host()).session("other");
await other.run("Another Work");
await waitUntil(async () => !(await other.state()).running);
await q(`window.__kiso.send("make a page and a readme, edit app.js, run it")`);
check(await waitUntil(async () => (await app.count("[data-kind=footer]")) === 1, 40_000), "the run ends");

// one number for the run's changed lines (index.html 14, README.md 7, app.js +1 −5)
const want = "+22 −5";
const runLine = await q(`[...document.querySelectorAll('[data-turn]')].at(-1).querySelector('[data-field=delta]')?.textContent.trim() ?? ''`);
check(runLine === want, `the run's line says ${want} (${runLine})`);
const rail = () => q(`document.querySelector('[data-field=changes-row] .r-mt, .r-sec .r-mt')?.textContent.trim() ?? ''`);
let saw = "";
check(await waitUntil(async () => (saw = await rail()) === want, 10_000), `the Overview's Changes say the same, new files counted (${saw})`);
await app.click("[data-act=workbench]");
await waitUntil(async () => (await app.count("[data-open=changes]")) === 1);
const tile = (what) => q(`document.querySelector('[data-open=${what}]')?.textContent ?? ''`);
check((saw = await tile("changes")).endsWith(want), `the start page's Changes too (${saw})`);
check(/1 command/.test((saw = await tile("term"))), `the start page's Terminal counts the run's command, not "Nothing run yet" (${saw})`);
await app.click("[data-open=changes]");
await waitUntil(async () => (await app.count("[data-change='index.html']")) === 1);
const head = (p) => q(`document.querySelector('[data-change="${p}"] .h')?.textContent ?? ''`);
const last = (p) => q(`[...document.querySelectorAll('[data-change="${p}"] .a')].at(-1)?.textContent ?? ''`);
check((await head("index.html")).includes("+14") && (await head("README.md")).includes("+7") && !/^\+?\s*$/.test(await last("index.html")), `a new file's lines are its lines, no empty one after the last (${await head("index.html")} / ${await head("README.md")} / last "${await last("index.html")}")`);
// Files: new files are new, the edited one changed
await app.click("[data-act=tab-new]");
await app.click("[data-open=files]");
await waitUntil(async () => (await app.count("[data-entry]")) >= 3);
const mark = (n) => q(`document.querySelector('[data-entry="${n}"] span')?.textContent ?? ''`);
check((await mark("index.html")) === "new" && (await mark("README.md")) === "new" && (await mark("app.js")) === "changed", `Files: the new files say new, the edited one changed (${await mark("index.html")}, ${await mark("app.js")})`);
// code is coloured in its Source, and reads the same
await q(`document.querySelector('[data-entry="app.js"]').click()`);
await waitUntil(async () => (await app.count("[data-panel-body=open]")) > 0);
await q(`[...document.querySelectorAll('.tabpane:not([style*="none"]) button')].find((b) => b.textContent.trim() === "Source")?.click()`);
const src = () => q(`(() => { const p = document.querySelector('.tabpane:not([style*="none"]) pre.log'); return p === null ? null : { text: p.textContent, kinds: [...new Set([...p.querySelectorAll('[data-tok]')].map((s) => s.dataset.tok))].sort().join() }; })()`);
let code = null;
await waitUntil(async () => (code = await src()) !== null && code.text.includes("Hi, "), 8000);
check(code?.text === readFileSync(join(ws, "app.js"), "utf8") && code.kinds === "com,kw,str", `app.js is drawn coloured: comments, keywords and strings, its text unchanged (${code?.kinds})`);
await app.shot("walk-code");

// the row under the composer: nothing overlaps, nothing leaves the row, at every width
await q(`document.querySelector('.scroll').scrollTop = 0; document.querySelector('.scroll').dispatchEvent(new Event('scroll'))`);
const overlaps = () => q(`(() => {
	const s = document.querySelector('[data-kind=composer] .sline') ?? document.querySelector('.sline');
	if (s === null) return 'no row';
	const row = s.getBoundingClientRect();
	if (row.width < 100) return '';
	const leaves = [...s.querySelectorAll('.cpill, .latest, .where')].filter((e) => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden' && getComputedStyle(e).position !== 'absolute');
	const r = leaves.map((e) => [e.dataset.act ?? e.className, e.getBoundingClientRect()]);
	const out = r.filter(([, b]) => b.left < row.left - 0.5 || b.right > row.right + 0.5).map(([n]) => n + ' leaves the row');
	for (let i = 0; i < r.length; i++) for (let j = i + 1; j < r.length; j++) if (!r[i][1].width || !r[j][1].width || r[i][1].right <= r[j][1].left + 0.5 || r[j][1].right <= r[i][1].left + 0.5 || r[i][0] === r[j][0]) continue; else out.push(r[i][0] + ' / ' + r[j][0]);
	return out.join('; ') + (document.querySelector('.latest') === null ? ' (no Latest)' : '');
})()`);
const bad = [], widths = [];
for (const bench of [true, false])
	for (const width of [420, 480, 560, 640, 760, 900, 1100]) {
		await app.cdp("Emulation.setDeviceMetricsOverride", { width, height: 760, deviceScaleFactor: 1, mobile: false });
		await sleep(250);
		if (bench && (await app.count("[data-kind=panel]")) === 0) await app.click("[data-act=workbench]");
		if (!bench && (await app.count("[data-kind=panel]")) > 0) await q(`document.querySelector('[data-act=panel-close]')?.click()`);
		await sleep(250);
		const o = await overlaps();
		widths.push(`${width}${bench ? "+b" : ""}:${await q("Math.round(document.querySelector('.chat')?.getBoundingClientRect().width ?? 0)")}`);
		if (o.replace(" (no Latest)", "") !== "") bad.push(`${width}${bench ? "+bench" : ""}: ${o}`);
		if (width === 420 && bench) await app.shot("walk-row-420");
	}
// the Workbench's edge dragged as far as it goes: the conversation at its narrowest
await app.cdp("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
if ((await app.count("[data-kind=panel]")) === 0) await app.click("[data-act=workbench]");
await sleep(400);
const edge = await q(`(() => { const r = document.querySelector('.edge-bench').getBoundingClientRect(); return { x: r.x + r.width / 2, y: 400 }; })()`);
for (const [type, x] of [["mouseMoved", edge.x], ["mousePressed", edge.x], ...[-100, -200, -400, -800].map((d) => ["mouseMoved", edge.x + d]), ["mouseReleased", 0]]) await app.cdp("Input.dispatchMouseEvent", { type, x, y: edge.y, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1 });
await sleep(400);
widths.push(`dragged:${await q("Math.round(document.querySelector('.chat').getBoundingClientRect().width)")}`);
const dragged = await overlaps();
if (dragged.replace(" (no Latest)", "") !== "") bad.push(`dragged: ${dragged}`);
// the empty box's placeholder is one line at the narrowest column, not a wrapped second line clipped under it
const ph = await q(`(() => { const t = document.querySelector('.comp:not(.inline) .box textarea'), c = getComputedStyle(t), one = parseFloat(c.lineHeight) + parseFloat(c.paddingTop) + parseFloat(c.paddingBottom); const ph = t.parentElement.querySelector(':scope > .cph'); return { ell: ph !== null && getComputedStyle(ph).textOverflow === 'ellipsis' && getComputedStyle(ph).display === 'block' && ph.scrollWidth > ph.clientWidth && Math.round(ph.getBoundingClientRect().height) <= Math.round(one) + 1, empty: t.value === '', h: Math.round(t.getBoundingClientRect().height), s: t.scrollHeight, one: Math.round(one) }; })()`);
check(ph.ell && ph.empty && ph.h <= ph.one + 1 && ph.s <= ph.one + 1, `the placeholder is one line in the narrowest column (ellipsis ${ph.ell}, height ${ph.h}, scroll ${ph.s}, one line ${ph.one})`);
await app.shot("walk-row-dragged");
// home's row at the window's narrowest
await app.cdp("Emulation.setDeviceMetricsOverride", { width: 420, height: 760, deviceScaleFactor: 1, mobile: false });
await app.click("[data-act=new]");
await waitUntil(async () => (await app.count("[data-kind=home] [data-act=model]")) === 1);
const home = await overlaps();
if (home.replace(" (no Latest)", "") !== "") bad.push(`home 420: ${home}`);
check(bad.length === 0, `the composer's row never overlaps or leaves itself, 420 to 1100 px, Workbench open or not (${bad.join(" | ") || "none"}; chat widths ${widths.join(" ")})`);
await app.cdp("Emulation.clearDeviceMetricsOverride", {});

// finished unread, opened with the window out of focus: read once opened
writeFileSync(join(data, "desktop.json"), JSON.stringify({ ...JSON.parse(readFileSync(join(data, "desktop.json"), "utf8")), unread: ["other"] }));
check(await waitUntil(async () => (await app.count(`.item[data-work="other"] .dot.blue`)) === 1, 15_000), "a Work that finished out of sight has its blue dot");
await q("document.hasFocus = () => false");
await app.click(`.item[data-work="other"]`);
await waitUntil(async () => (await app.text("[data-kind=me]")) === "Another Work");
await sleep(1500);
await app.click("[data-act=new]");
const marked = () => JSON.parse(readFileSync(join(data, "desktop.json"), "utf8")).unread?.includes("other") === true;
check(await waitUntil(async () => !marked() && (await app.count(`.item[data-work="other"] .dot.blue`)) === 0, 8000), `opened, it is read: no dot once the person leaves it, and desktop.json forgets it (marked: ${marked()})`);
await app.close();
verdict();
process.exit(process.exitCode ?? 0);
