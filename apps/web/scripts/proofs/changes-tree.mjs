// The rest of the Workbench's Changes: the changed files as a folder tree beside the cards, and over them in a narrow panel; its filter; the
// unchanged lines between two parts, opened on a click and still open after a refresh; a changed picture, drawn as it is on the disk now; and
// Commit… and Create PR in the panel's row, which open the dialogs the Overview opens.
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checker, launchApp, png, scratch, sleep, waitUntil } from "./lib.mjs";

const { check, verdict } = checker("changes-tree");
for (const name of Object.keys(process.env)) if (name.startsWith("GIT_")) delete process.env[name];
const ID = { GIT_AUTHOR_NAME: "p", GIT_AUTHOR_EMAIL: "p@x", GIT_COMMITTER_NAME: "p", GIT_COMMITTER_EMAIL: "p@x" };
const ws = join(scratch("ct-ws"), "shop");
mkdirSync(ws);
const git = (...args) => execFileSync("git", args, { cwd: ws, encoding: "utf8", env: { ...process.env, ...ID }, stdio: ["ignore", "pipe", "ignore"] }).trim();
const put = (path, text) => (mkdirSync(join(ws, path, ".."), { recursive: true }), writeFileSync(join(ws, path), text));
const rows = (change = {}) => `${Array.from({ length: 60 }, (_, i) => change[i + 1] ?? `export const row${i + 1} = ${i + 1};`).join("\n")}\n`;
const LONG = "src/invoices/rows.ts";
const PIC = "public/images/logo.png";
git("init", "-q", "-b", "main");
put(LONG, rows());
put("big.txt", "a line of words\n".repeat(20_000));
put(PIC, png(300, 160, [[120, 130, 150]]));
put("src/styles/table.css", "td { padding: 4px; }\n");
put("docs/invoices.md", "# Invoices\n\nDates are shown as they are stored.\n");
git("add", "."), git("commit", "-qm", "base");
const bare = scratch("ct-origin");
execFileSync("git", ["init", "-q", "--bare", "-b", "main", bare]);
git("remote", "add", "origin", bare), git("push", "-q", "origin", "main"), git("checkout", "-qb", "invoice-dates");
put(LONG, rows({ 5: "export const row5 = 'five';", 30: "export const row30 = 'thirty';", 55: "export const row55 = 'fifty-five';" }));
put("src/invoices/shortDate.ts", "export const shortDate = (at: number) => new Date(at).toLocaleDateString();\n");
put(PIC, png(300, 160, [[183, 121, 31], [47, 107, 255]]));
put("src/styles/table.css", "td { padding: 4px; }\ntr[data-late] { color: crimson; }\n");
put("docs/invoices.md", "# Invoices\n\nDates are short.\n");
put("big.txt", `first\n${"a line of words\n".repeat(19_998)}last\n`);
git("add", "."), git("commit", "-qm", "short dates");
put("README.md", "# Shop\n");

const bin = scratch("ct-bin");
writeFileSync(join(bin, "gh"), '#!/bin/sh\n[ "$1 $2" = "auth status" ] && exit 0\nexit 1\n'), chmodSync(join(bin, "gh"), 0o755);
const app = await launchApp({ data: scratch("ct-data"), workspace: ws, env: { ...ID, PATH: `${bin}:${process.env.PATH}`, KISO_WEB_SESSION: "ct" }, fauxScript: [{ events: [{ type: "text_delta", text: "Dates are short now." }, { type: "stop", reason: "end_turn" }] }] });
const q = (js) => app.evaluate(js);
const size = (width, height = 900) => app.cdp("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile: false });
const look = (value) => app.cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value }] });
const card = (path, sel = "") => `document.querySelector('[data-change="${path}"]${sel === "" ? "" : ` ${sel}`}')`;
const read = (path) => waitUntil(async () => (await q(`${card(path)}?.dataset.read ?? ''`)) !== "", 10_000);
const offset = (path) => q(`Math.round(${card(path)}.getBoundingClientRect().top - document.querySelector('.chg-list').getBoundingClientRect().top) + 0`);
const tree = () => q("[...document.querySelectorAll('.ct-rows > :is([data-dir], [data-go])')].map((e) => e.textContent.trim()).join('|')");
const go = (path) => q(`document.querySelector('[data-go="${path}"]').click()`);
const gone = (sel) => waitUntil(async () => (await app.count(sel)) === 0);
const find = (text) => q(`(() => { const el = document.querySelector('[data-field=find-change]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ${JSON.stringify(text)}); el.dispatchEvent(new Event('input', { bubbles: true })); el.focus(); })()`);
const key = async (name, code) => { for (const type of ["keyDown", "keyUp"]) await app.cdp("Input.dispatchKeyEvent", { type, key: name, code: name, windowsVirtualKeyCode: code }); };

await size(1760);
await q(`window.__kiso.send("show short dates")`);
await waitUntil(async () => (await app.count("[data-kind=footer]")) === 1 && (await app.count("[data-field=changes-row]")) === 1, 30_000);
await app.click("[data-act=workbench]");
await waitUntil(async () => (await app.count("[data-open=changes]")) === 1);
await app.click("[data-open=changes]");

// the tree
const FULL = "README.mdnew +1|big.txt+2 −2|docs|invoices.md+1 −1|public/images|logo.png|src|invoices|rows.ts+3 −3|shortDate.tsnew +1|styles|table.css+1";
check(await waitUntil(async () => (await tree()) === FULL), `the changed files as their folders, beside the cards and in their order; a folder with one folder in it shares its row (${await tree()})`);
check((await waitUntil(() => q("(() => { const [l, t] = ['.chg-list', '.ctree'].map((s) => document.querySelector(s).getBoundingClientRect()); return l.right <= t.left && t.right <= innerWidth; })()"))) && (await app.text(".ct-h")) === "Changed files 7", "the tree stands to the right of the cards, with how many there are");
await q("document.querySelector('[data-dir=\"src/\"]').click()");
check(await waitUntil(async () => (await tree()).endsWith("|src3")), "a folder folds, and says how many files it holds");
await q("document.querySelector('[data-dir=\"src/\"]').click()");
await size(1760, 620);
await go("src/invoices/shortDate.ts");
await read("src/invoices/shortDate.ts");
await sleep(500);
const end = "(() => { const l = document.querySelector('.chg-list'); return l.scrollHeight - l.scrollTop - l.clientHeight <= 2; })()";
const top = await offset("src/invoices/shortDate.ts");
check((Math.abs(top) <= 2 || (top > 0 && top < 420 && (await q(end)))) && (await q("document.querySelector('.ct-rows .on').dataset.go")) === "src/invoices/shortDate.ts", `a click on a file goes to its card, and the tree marks it (${top} px under the top, the list at its end)`);
await size(1760);

// the filter
await find("INVOICES/");
check(await waitUntil(async () => (await tree()) === "src/invoices|rows.ts+3 −3|shortDate.tsnew +1") && (await app.text(".ct-h")) === "Changed files 2 of 7" && (await app.count(".chg-list > [data-change]")) === 7, "the filter finds by any part of the path, whatever its case; the cards stay");
await sleep(200);
await app.shot("changes-tree-filter");
await key("Enter", 13);
check(await waitUntil(async () => Math.abs(await offset(LONG)) <= 2), "Enter goes to the first one found");
await find("nothing like it");
check(await waitUntil(async () => /No changed file matches/.test(await app.text(".ctree"))), "no match says so");
await key("Escape", 27);
check(await waitUntil(async () => (await tree()) === FULL), "Esc clears the filter");

// the unchanged lines
await read(LONG);
const numbers = () => q(`[...${card(LONG)}.querySelectorAll('.l, .gap')].map((e) => e.matches('.gap') ? '~' + e.dataset.gap : e.querySelector('i').textContent).join()`);
const span = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i).join();
const part = (n) => `${span(n - 3, n)},${span(n, n + 3)}`;
check((await numbers()) === [part(5), "~9", part(30), "~34", part(55)].join(), "two gaps between the three parts");
await q(`${card(LONG, '[data-gap="9"]')}.click()`);
check(await waitUntil(async () => (await numbers()) === [part(5), span(9, 26), part(30), "~34", part(55)].join()), `a click on one shows its 18 lines with their numbers; the other stays shut (${await numbers()})`);
await sleep(300);
await app.shot("changes-tree-gap");
put(LONG, rows({ 5: "export const row5 = 5.5;", 30: "export const row30 = 'thirty';", 55: "export const row55 = 'fifty-five';" }));
await app.click("[data-act=changes-refresh]");
check(await waitUntil(async () => /5\.5/.test(await q(`${card(LONG)}.textContent`)), 10_000) && (await numbers()) === [part(5), span(9, 26), part(30), "~34", part(55)].join(), "the file changed and was read again: its lines are new, and what was opened still is");
await (await go("big.txt"), read("big.txt"));
// clicked while a refresh still reads the file's parts: their answer, held back here, comes after the whole file's and must not take the words away
await q(`(() => { const f = window.fetch; window.fetch = async (u, o) => { const late = window.fresh && /diff=big\\.txt/.test(u) && !/whole/.test(u), r = await f(u, o); window.fresh ||= /desk.git/.test(u) && !/diff=/.test(u); if (late) { window.held = (window.held ?? 0) + 1; await new Promise((k) => setTimeout(k, 700)); setTimeout(() => (window.gave = (window.gave ?? 0) + 1), 100); } return r; }; document.querySelector('[data-act=changes-refresh]').click(); })()`);
check((await waitUntil(() => q("window.held === 1"))) && (await q(`${card("big.txt", ".gap")}.click()`), await waitUntil(() => q("window.gave === 2"))) && /19992 unchanged lines\. Too large/.test(await q(`${card("big.txt", ".gap")}.textContent`)) && (await q(`${card("big.txt", ".gap")}.disabled`)), "in a file too large to show whole, the gap says so and the changed parts stay");
await app.click("[data-act=changes-refresh]");
check(await waitUntil(() => q(`!${card("big.txt", ".gap")}.disabled`), 10_000), "a refresh lets it be asked again");

// the picture
await go(PIC);
check(await waitUntil(() => q(`(${card(PIC, ".pic img")}?.naturalWidth ?? 0) === 300`), 10_000), "a changed picture is drawn");
await sleep(600);
await app.shot("changes-tree-picture");

// light and dark, the words' contrast in the tree and its row
await go(LONG);
await sleep(500);
await app.shot("changes-tree-light");
const LOW = `(() => { const rgb = (c) => { const x = document.createElement('canvas').getContext('2d'); x.fillStyle = c; x.fillRect(0, 0, 1, 1); return [...x.getImageData(0, 0, 1, 1).data]; }; const lum = (c) => c.slice(0, 3).map((v) => (v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4).reduce((n, v, i) => n + v * [0.2126, 0.7152, 0.0722][i], 0); const under = (e) => { const c = rgb(getComputedStyle(e).backgroundColor); if (c[3] === 255 || e.parentElement === null) return c; const u = under(e.parentElement), a = c[3] / 255; return u.map((v, i) => i === 3 ? 255 : c[i] * a + v * (1 - a)); }; return [...document.querySelectorAll('.ctree :is(b, .ct-h, button > span, .sum *), .gap')].filter((e) => { const [a, b] = [lum(rgb(getComputedStyle(e).color)), lum(under(e))].sort((x, y) => y - x); return (a + 0.05) / (b + 0.05) < 4.5; }).map((e) => e.textContent).join(); })()`;
const light = await q(LOW);
await look("dark");
await sleep(300);
await app.shot("changes-tree-dark");
const dark = await q(LOW);
await look("light");
check(light === "" && dark === "", `every word in the tree reads at 4.5 to 1 or more, in light and in dark (${light} / ${dark})`);

// shut and open where there is room; over the cards where there is none
await q("document.querySelector('.chg-list').scrollTop = 40");
const at = await q("document.querySelector('.chg-list').scrollTop");
await app.click("[data-act=change-tree]");
check(await gone(".ctree") && (await q("document.querySelector('.chg-list').scrollTop")) === at, "the key shuts the tree, and the cards stay where they were");
await app.click("[data-act=tab-new]");
await waitUntil(async () => (await app.count("[data-open=files]")) === 1);
await key("Escape", 27); // the "+" menu, opened and shut again
await app.click(".ptab[data-what=changes]");
await waitUntil(async () => (await app.count(".chg-list")) === 1);
check((await app.count(".ctree")) === 0, "it stays shut while another tab was in front");
await app.click("[data-act=change-tree]");
check(await waitUntil(async () => (await app.count(".ctree:not(.over)")) === 1), "and opens again");
await size(1000, 860);
check(await gone(".ctree"), "in a panel under 640 px the tree is shut");
await sleep(600);
await app.click("[data-act=change-tree]");
check(await waitUntil(async () => (await app.count(".ctree.over")) === 1) && (await q("document.activeElement.dataset.field")) === "find-change" && (await q("(() => { const h = document.querySelector('.chg-h'), p = document.querySelector('.panel').getBoundingClientRect(), t = document.querySelector('.ctree').getBoundingClientRect(); return h.scrollWidth <= h.clientWidth && t.left >= p.left && t.right <= p.right; })()")), "its key opens it over the cards, ready to type in; the row above keeps to one line");
await sleep(300);
await app.shot("changes-tree-narrow");
await key("Escape", 27);
check(await gone(".ctree"), "Esc shuts it");
await app.click("[data-act=change-tree]");
await waitUntil(async () => (await app.count(".ctree")) === 1);
await go("src/styles/table.css");
check(await gone(".ctree") && (await read("src/styles/table.css")), "a file chosen there shuts it and shows its card");
await app.click("[data-act=change-tree]");
await waitUntil(async () => (await app.count(".ctree")) === 1);
await q("document.querySelector('.chg-list').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))");
check(await gone(".ctree"), "so does a press beside it");

// the two dialogs
check((await app.text(".chg-h [data-act=commit]")) === "Commit…" && (await app.count(".chg-h [data-act=create-pr]")) === 0, "with files in no commit the row has Commit…");
await app.click(".chg-h [data-act=commit]");
check(await waitUntil(async () => (await app.count("[data-commit-file]")) === 2) && git("log", "-1", "--format=%s") === "short dates", "it opens the commit dialog, and nothing is committed yet");
await q(`(() => { const el = document.querySelector('[data-field=commit-message]'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(el, 'the rest'); el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
await app.click("[data-act=git-confirm]");
check(await waitUntil(async () => (await app.count(".chg-h [data-act=create-pr]")) === 1, 20_000) && git("status", "--porcelain") === "" && git("log", "-1", "--format=%s") === "the rest", "after its confirm all is committed, and the row has Create PR");
await app.click(".chg-h [data-act=create-pr]");
check(await waitUntil(async () => (await app.count("[data-field=pr-title]")) === 1), "which opens the pull request dialog");
await app.click("[data-act=git-cancel]");
check(await gone("[data-kind=git-dialog]") && execFileSync("git", ["branch", "--list"], { cwd: bare, encoding: "utf8" }).trim() === "* main", "Cancel pushes nothing");

// a phone: keys a finger can hit
await app.cdp("Emulation.setTouchEmulationEnabled", { enabled: true });
await app.cdp("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
await sleep(600);
await app.click("[data-act=change-tree]");
check(await waitUntil(() => q("(() => { const all = [...document.querySelectorAll('.ct-rows > button, .chg-act')]; return all.length > 5 && all.every((e) => e.getBoundingClientRect().height >= 44) && document.documentElement.scrollWidth <= innerWidth; })()")), "on a phone the tree's rows and the row's key are 44 px high, and nothing runs off the side");
await sleep(300);
await app.shot("changes-tree-phone");
await app.close();
verdict();
