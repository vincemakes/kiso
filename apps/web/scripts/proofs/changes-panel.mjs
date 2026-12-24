// The Workbench's Changes on a real repository, on a branch two commits ahead of its base: it opens on the whole branch, a file a command made
// among them; its menu gives the uncommitted files and the latest run's own edits; lines carry numbers, a sign and code colours, and the
// unchanged ones between two parts are counted; a file's header folds it and stays in view; a click in the Overview lands on that file; a
// branch with 300 more files opens without reading them all; what a new commit changed is read again; and a file's views have their names.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checker, launchApp, png, scratch, sleep, waitUntil } from "./lib.mjs";

const { check, verdict } = checker("changes-panel");
for (const name of Object.keys(process.env)) if (name.startsWith("GIT_")) delete process.env[name];
const ws = join(scratch("cp-ws"), "shop");
const git = (...args) => execFileSync("git", ["-c", "user.name=p", "-c", "user.email=p@x", ...args], { cwd: ws, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
const put = (path, text) => (mkdirSync(join(ws, path, ".."), { recursive: true }), writeFileSync(join(ws, path), text));
const row = (head, tail) => `import { fetchInvoice } from "./api.js";\n${head}\n\n${Array.from({ length: 24 }, (_, i) => `export const COLUMN_${i + 1} = ${i * 12};`).join("\n")}\n\nexport function InvoiceRow({ invoice }: Props) {\n${tail}\n\t\t\t<td>{invoice.number}</td>\n\t\t\t<td>{due}</td>\n\t\t</tr>\n\t);\n}\n`;
mkdirSync(ws);
git("init", "-q", "-b", "main");
put("src/invoices/InvoiceRow.tsx", row('import { money } from "./format.js";', "\tconst due = invoice.dueAt.toString();\n\treturn (\n\t\t<tr>"));
put("src/invoices/api.ts", "export const url = '/invoices';\nexport const pages = 1;\n");
put("docs/invoices.md", "# Invoices\n\nDates are shown as they are stored.\n");
put("src/styles/table.css", "td { padding: 4px; }\n");
git("add", "."), git("commit", "-qm", "base"), git("checkout", "-qb", "invoice-dates");
put("src/invoices/InvoiceRow.tsx", row('import { money, shortDate } from "./format.js";', "\t// a date people can read, in their own order\n\tconst due = shortDate(invoice.dueAt);\n\tconst late = invoice.paidAt === null && invoice.dueAt < Date.now();\n\treturn (\n\t\t<tr data-late={late}>"));
git("commit", "-qam", "show a short date");
put("src/invoices/shortDate.ts", "const DAY = 86400000;\n\n/**\n * A date for a person: today, or the day in their own order.\n */\nexport function shortDate(at: number): string {\n\tconst days = Math.round((at - Date.now()) / DAY);\n\tif (days === 0) return \"today\";\n\treturn new Date(at).toLocaleDateString();\n}\n");
put("public/logo.png", png(30, 20, [[183, 121, 31]]));
git("add", "."), git("commit", "-qm", "add shortDate");
put("src/styles/table.css", "td { padding: 4px; }\ntr[data-late] { color: crimson; }\n");

const call = (callId, name, input) => ({ events: [{ type: "tool_call_end", callId, name, input }, { type: "stop", reason: "tool_use" }] });
const say = (text) => ({ events: [{ type: "text_delta", text }, { type: "stop", reason: "end_turn" }] });
const app = await launchApp({ data: scratch("cp-data"), workspace: ws, env: { KISO_WEB_MODE: "full-access", KISO_WEB_SESSION: "cp" }, fauxScript: [
	call("c1", "read_file", { path: "docs/invoices.md" }),
	call("c2", "edit_file", { path: "docs/invoices.md", edits: [{ oldText: "Dates are shown as they are stored.", newText: "Dates are short: today, or the day in your own order.\nA late invoice is red." }] }),
	call("c3", "shell", { command: "echo 'export const made = true;' > src/invoices/made.ts" }),
	say("Dates are short now, and a late invoice is red."),
	say("Committed."),
] });
const q = (js) => app.evaluate(js);
const card = (path, sel = "") => `document.querySelector('[data-change="${path}"]${sel === "" ? "" : ` ${sel}`}')`;
const read = (path) => waitUntil(async () => (await q(`${card(path)}?.dataset.read ?? ''`)) !== "", 10_000);
const cards = () => q("[...document.querySelectorAll('.chg-list > [data-change]')].map((e) => e.dataset.change).join()");
/** how far a card's top is under the top of the list it scrolls in */
const offset = (path) => q(`Math.round(${card(path)}.getBoundingClientRect().top - document.querySelector('.chg-list').getBoundingClientRect().top) + 0`);
const asked = () => q("performance.getEntriesByType('resource').filter((e) => e.name.includes('diff=')).length");
const ROW = "src/invoices/InvoiceRow.tsx";
await app.cdp("Emulation.setDeviceMetricsOverride", { width: 1500, height: 900, deviceScaleFactor: 2, mobile: false });
await q(`window.__kiso.send("show short dates")`);
await waitUntil(async () => (await app.count("[data-kind=footer]")) === 1 && (await app.count("[data-field=changes-row]")) === 1, 30_000);

/** Cards whose shadow (2 px to the left, 1 px up) a box they stand in cuts off at an edge they are inside: a clip lets it out by its margin, a scroller by none. */
const cut = () => q(`[...document.querySelectorAll(".r-sec, .chg-h .cpill, .chg-list > .diff")].flatMap((e) => { const r = e.getBoundingClientRect(), out = []; for (let a = e.parentElement; a; a = a.parentElement) { const c = getComputedStyle(a), b = a.getBoundingClientRect(), m = c.overflowX === "clip" ? parseFloat(c.overflowClipMargin) || 0 : 0; const [x, y] = [b.left - m, b.top - m]; if (c.overflowX !== "visible" && b.width > 0 && ((r.left >= x && r.left - 2 < x - 0.25) || (r.top >= y && r.top - 1 < y - 0.25))) out.push(e.className.split(" ")[0] + " in " + a.className.split(" ")[0]); } return out; }).join()`);
check((await cut()) === "", `the Overview's cards keep their shadows whole (${await cut()})`);
// from the Overview: that file, in the whole branch
/** A click on a changed file in the Overview, once it is listed there. */
const pick = async (path) => {
	const at = `[...document.querySelectorAll('[data-field=change]')].find((e) => e.title === '${path}')`;
	await waitUntil(async () => (await app.count("[data-field=changes-row]")) === 1);
	if ((await app.count("[data-field=change]")) === 0) await app.click("[data-field=changes-row]");
	if (!(await waitUntil(() => q(`${at} !== undefined`), 10_000))) throw new Error(`${path} is not in the Overview`);
	await q(`${at}.click()`);
};
await pick("src/invoices/made.ts");
check(await read("src/invoices/made.ts") && (await q("document.querySelector('[data-panel-body=diff]').dataset.scope")) === "branch" && /1\+ export const made = true;/.test(await q(`${card("src/invoices/made.ts")}.textContent`)), "a click in the Overview on a file a command made opens Changes on the whole branch, with its line");
const all = ["docs/invoices.md", "public/logo.png", ROW, "src/invoices/made.ts", "src/invoices/shortDate.ts", "src/styles/table.css"];
check((await cards()) === all.join() && (await app.text(".chg-h .way")) === "invoice-dates → main", "every changed file of the branch has its card, in the order of the paths, and the row says from where to where");
const total = await app.text("[data-act=changes-scope] .sum");
check(total === (await q("document.querySelector('[data-field=changes-row] .r-mt').textContent")), `with the Overview's own total (${total})`);

// a file's lines, after a turn of the wheel: scrolled by a script, the list still holds the file gone to and goes back to it when a card draws late
await app.cdp("Input.dispatchMouseEvent", { type: "mouseWheel", ...(await q("(({ left, top }) => ({ x: left + 60, y: top + 60 }))(document.querySelector('.chg-list').getBoundingClientRect())")), deltaX: 0, deltaY: -9000 });
await Promise.all([ROW, "src/invoices/shortDate.ts", "public/logo.png"].map(read));
const text = await q(`[...${card(ROW)}.querySelectorAll('.l, .gap')].map((e) => e.textContent).join('\\n')`);
check(text.includes('2- import { money } from "./format.js";\n2+ import { money, shortDate } from "./format.js";') && /\n21 unchanged lines\n/.test(text) && text.includes("30- \tconst due = invoice.dueAt.toString();\n30+ \t// a date people can read"), "lines have their number and their sign, and the unchanged ones between two parts are counted");
const kinds = await q(`(() => { const of = (p) => [...new Set([...document.querySelectorAll('[data-change="' + p + '"] [data-tok]')].map((e) => e.dataset.tok))].sort().join(); return of('${ROW}') + '/' + of('src/invoices/shortDate.ts') + '/' + [...document.querySelectorAll('[data-change="src/invoices/shortDate.ts"] .l')].slice(2, 5).every((l) => l.querySelectorAll('[data-tok]').length === 1 && l.querySelector('[data-tok=com]') !== null); })()`);
check(kinds === "com,kw,num,str/com,kw,num,str/true", `in the code's colours, a block comment's lines each as one (${kinds})`);
check((await q(`${card("public/logo.png")}.dataset.read`)) === "binary" && (await waitUntil(() => q(`(${card("public/logo.png", ".pic img")}?.naturalWidth ?? 0) === 30`))), "a changed picture is shown as the picture");
await app.shot("changes-panel-light");
check((await cut()) === "", `the Workbench's cards keep their shadows whole (${await cut()})`);
await app.cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }] });
await sleep(300);
await app.shot("changes-panel-dark");
// every word's contrast on what it stands on, in both looks
const LOW = `(() => { const rgb = (c) => { const x = document.createElement('canvas').getContext('2d'); x.fillStyle = c; x.fillRect(0, 0, 1, 1); return [...x.getImageData(0, 0, 1, 1).data]; }; const lum = (c) => c.slice(0, 3).map((v) => (v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4).reduce((n, v, i) => n + v * [0.2126, 0.7152, 0.0722][i], 0); const under = (e) => { for (; e; e = e.parentElement) { const c = rgb(getComputedStyle(e).backgroundColor); if (c[3] === 255) return c; } return [255, 255, 255]; }; const low = []; for (const e of document.querySelectorAll('.chg-list :is(.l > *, .l [data-tok], .gap, .sum *, .fpath > *, .pnote)')) { if (e.textContent.trim() === '') continue; const [a, b] = [lum(rgb(getComputedStyle(e).color)), lum(under(e))].sort((x, y) => y - x); const r = (a + 0.05) / (b + 0.05); if (r < 4.5) low.push((e.dataset.tok ?? e.className ?? e.tagName) + ' ' + r.toFixed(2)); } return [...new Set(low)].join(', '); })()`;
const dark = await q(LOW);
await app.cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "light" }] });
await sleep(300);
const light = await q(LOW);
check(light === "" && dark === "", `every word in a card reads at 4.5 to 1 or more, in light and in dark (${light} / ${dark})`);

// a header stays while its lines scroll, and folds them
await app.cdp("Emulation.setDeviceMetricsOverride", { width: 1500, height: 560, deviceScaleFactor: 2, mobile: false });
await q(`document.querySelector('.chg-list').scrollTop = ${card(ROW)}.offsetTop - document.querySelector('.chg-list').offsetTop + 200`);
await sleep(200);
check((await q(`Math.round(${card(ROW, ".h")}.getBoundingClientRect().top - document.querySelector('.chg-list').getBoundingClientRect().top) + 0`)) <= 0 && (await offset(ROW)) < -100, "a card's header stays in view while its lines scroll");
await q(`${card(ROW, "[data-act=fold-file]")}.click()`);
check(await waitUntil(async () => (await q(`${card(ROW)}.querySelectorAll('.l').length`)) === 0) && (await q(`${card(ROW, "[data-act=fold-file]")}.ariaExpanded`)) === "false", "a click on it folds the card");
await app.cdp("Emulation.setDeviceMetricsOverride", { width: 1500, height: 900, deviceScaleFactor: 2, mobile: false });

// the menu
await app.click("[data-act=changes-scope]");
const menu = await q("[...document.querySelectorAll('[data-scope-row]')].map((e) => e.textContent + (e.ariaChecked === 'true' ? '*' : '')).join('|')");
check(menu === "BranchEverything since it left main · 6 files*|UncommittedNot in a commit yet · 3 files|Latest runWhat Kiso edited last · 1 file", `one menu, three views, each with what it holds (${menu})`);
await sleep(300);
await app.shot("changes-panel-menu");
await app.click("[data-scope-row=uncommitted]");
check(await waitUntil(async () => (await cards()).split(",").sort().join() === "docs/invoices.md,src/invoices/made.ts,src/styles/table.css"), "Uncommitted: the three files that are in no commit");
await app.click("[data-act=changes-scope]");
await app.click("[data-scope-row=run]");
check(await waitUntil(async () => (await cards()) === "docs/invoices.md") && /a change made by a command is not shown/.test(await app.text(".chg-list")), "Latest run: the one file its edit changed, and what this view leaves out");
await q(`[...document.querySelectorAll('.ptabs [data-act=tab-new]'), document.querySelector('[data-act=tab-new]')].at(-1).click()`);
await waitUntil(async () => (await app.count("[data-open=changes]")) === 1);
// the row shows the lines; the file count is in its name, as a screen reader says it
check((await q(`document.querySelector("[data-open=changes]").getAttribute("aria-label")`)).startsWith("Changes, 6 files"), "the start page counts what Changes opens on, the branch's six files");
await app.click(".ptab[data-what=changes]");
check(await waitUntil(async () => (await q("document.querySelector('[data-panel-body=diff]')?.dataset.scope")) === "run"), "a view chosen in the tab is kept while another tab is in front");

// the key in a header opens the file itself; its views have their names
await q(`${card("docs/invoices.md", "[data-act=open-file]")}.click()`);
const modes = () => q("[...document.querySelectorAll('.tabpane:not([style*=\"none\"]) .modes [data-mode]')].map((b) => b.textContent).join()");
check(await waitUntil(async () => (await modes()) === "Preview,Text,Changes" && (await q("document.querySelector('.mdprev h1')?.textContent")) === "Invoices"), `the key opens the file: a document's Preview, Text and Changes (${await modes()})`);

// a narrow panel
await app.cdp("Emulation.setDeviceMetricsOverride", { width: 900, height: 860, deviceScaleFactor: 2, mobile: false });
await q("document.querySelector('.win').dataset.side === '1' && document.querySelector('[data-act=sidebar]').click()");
await app.click("[data-act=panel-close]");
await pick(ROW);
await read(ROW);
await sleep(900);
const wide = await q("(() => { const l = document.querySelector('.chg-list'); return l.scrollWidth - l.clientWidth; })()");
check(wide <= 0 && (await offset(ROW)) <= 2, `a narrow panel wraps its lines, and nothing scrolls sideways (${wide})`);
await app.shot("changes-panel-narrow");
await app.cdp("Emulation.setDeviceMetricsOverride", { width: 1500, height: 900, deviceScaleFactor: 2, mobile: false });

// 300 more files: listed, and read only where they are seen; the Overview lands far down
for (let i = 0; i < 300; i++) put(`gen/part-${String(i).padStart(3, "0")}.ts`, `export const part = ${i};\nexport const next = ${i + 1};\n`);
git("add", "gen"), git("commit", "-qm", "generate the parts");
await q("performance.clearResourceTimings()");
await q("performance.setResourceTimingBufferSize(5000)");
await q(`window.__kiso.send("commit them")`);
await waitUntil(async () => (await app.count("[data-kind=footer]")) === 2, 30_000);
await app.click("[data-act=changes-scope]"), await app.click("[data-scope-row=branch]");
check(await waitUntil(async () => (await app.count(".chg-list > [data-change]")) === 300) && (await app.text("[data-act=more-cards]")) === "Show 6 more", "after the run the branch's 306 files: 300 listed, the rest one click away");
await sleep(1500);
const seen = await asked();
check(seen > 0 && seen < 30, `only those in view were read (${seen} of 306)`);
await app.click("[data-act=panel-close]");
await waitUntil(async () => (await app.count("[data-field=changes-row]")) === 1);
if ((await app.count("[data-field=change]")) === 0) await app.click("[data-field=changes-row]");
await app.click("[data-act=more-changes]");
const FAR = "gen/part-150.ts";
await pick(FAR);
await read(FAR);
await sleep(800);
check(Math.abs(await offset(FAR)) <= 2 && (await asked()) < 60, `a click on a file far down lands on it (${await offset(FAR)} px off the top), the ones before it unread (${await asked()} read)`);

// what is on the disk now, on the refresh key
put(FAR, "export const part = 'changed';\n");
await app.click("[data-act=changes-refresh]");
check(await waitUntil(async () => /'changed'/.test(await q(`${card(FAR)}.textContent`)), 10_000), "the refresh key reads a file in view again");

// read again while the list is scrolled down: the card read under a card just above the view stays where it is, and those not read yet keep their room
const NEXT = "gen/part-151.ts", L = "document.querySelector('.chg-list')";
await app.cdp("Input.dispatchMouseEvent", { type: "mouseWheel", ...(await q(`(({ left, top }) => ({ x: left + 60, y: top + 60 }))(${L}.getBoundingClientRect())`)), deltaX: 0, deltaY: 40 });
await sleep(300);
await q(`${L}.scrollTop += ${card(FAR)}.getBoundingClientRect().bottom - ${L}.getBoundingClientRect().top - 20`);
await sleep(800);
const rooms = () => q(`[...${L}.querySelectorAll(':scope > [data-change]:not([data-read])')].slice(0, 50).map((e) => e.offsetHeight).join()`);
const [was, roomsWere] = [await offset(NEXT), await rooms()];
for (let i = 0; i < 300; i++) put(`gen/part-${String(i).padStart(3, "0")}.ts`, Array.from({ length: 40 }, (_, k) => `export const line${k} = ${i};`).join("\n"));
await app.click("[data-act=changes-refresh]");
await sleep(2000);
check((await offset(NEXT)) === was && (await rooms()) === roomsWere, `after the refresh the file read stays at ${was} px (${await offset(NEXT)}), the unread above keep their room`);
await q(`${L}.scrollTop -= 300`);
check(await waitUntil(async () => /line39/.test(await q(`${card(FAR)}.textContent`)), 5_000), "the card above shows what was read once its top is back in view");
// held with its top above the view, it still opens the unchanged lines asked for at once; and a card that runs past the view's bottom has
// nothing under it to push: it shows a new reading at once
git("add", "gen"), git("commit", "-qm", "forty lines");
const lines = (i, v, n = 40) => Array.from({ length: n }, (_, k) => `export const line${k} = ${k === 0 || k === 39 || n > 40 ? `"${v}"` : i};`).join("\n");
for (const i of [150, 152, 153]) put(`gen/part-${i}.ts`, lines(i, "a"));
put(NEXT, lines(151, "a", 120));
await app.click("[data-act=changes-scope]"), await app.click("[data-scope-row=uncommitted]");
await waitUntil(async () => (await app.count(".chg-list > [data-change]")) === 4);
await read(FAR);
await q(`${L}.scrollTop += ${card(FAR)}.getBoundingClientRect().top - ${L}.getBoundingClientRect().top + 40`);
await sleep(800);
put(FAR, lines(150, "b"));
await app.click("[data-act=changes-refresh]");
await sleep(1500);
await q(`${card(FAR, "[data-gap]")}.click()`);
check(await waitUntil(async () => /line20 = 150/.test(await q(`${card(FAR)}.textContent`)), 3_000), "a card held above the view opens the unchanged lines at once");
await q(`${L}.scrollTop += ${card(NEXT)}.getBoundingClientRect().top - ${L}.getBoundingClientRect().top + 100`);
await sleep(800);
const [at, past] = [await offset(NEXT), await q(`${card(NEXT)}.getBoundingClientRect().bottom > ${L}.getBoundingClientRect().bottom`)];
put(NEXT, lines(151, "c", 120));
await app.click("[data-act=changes-refresh]");
check(past && (await waitUntil(async () => /"c"/.test(await q(`${card(NEXT)}.textContent`)), 5_000)) && (await offset(NEXT)) === at, `a card past both edges of the view shows the new reading at once, where it was (${at} px)`);
await app.close();
verdict();
