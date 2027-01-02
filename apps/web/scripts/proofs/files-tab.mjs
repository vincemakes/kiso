// The right side's "+" menu and its Files tab, in a browser. The menu: no keys shown (they are the browser's), arrows move through it,
// Esc and a press outside shut it. Files: a level read when opened; a file that may hold keys says why it does not open; the filter says
// what it leaves out; a run's new file is marked in the tree read again, its folders still open and its scroll place kept; a file's
// view is kept when another is opened and it comes back; the tree hides, and in a narrow panel the tree and the file take turns.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checker, launchApp, scratch, sleep, waitUntil } from "./lib.mjs";

const { check, verdict } = checker("files-tab");
const ws = scratch("ft-ws");
const put = (path, text) => (mkdirSync(join(ws, path, ".."), { recursive: true }), writeFileSync(join(ws, path), text));
put("README.md", "# Bakery\n\nOrders and pickups.\n");
for (let i = 0; i < 40; i++) put(`src/part-${String(i).padStart(2, "0")}.ts`, `export const part = ${i};\n`);
put(".env", "TOKEN=DECOY\n");
put("notes/a.md", "a\n");
put(".gitignore", "dist\n");
put("dist/out.js", "1\n");
put("chime.flac", "f");
const git = (...a) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: ws });
git("init", "-q"), git("add", "-A"), git("commit", "-qm", "start");
const say = (text) => ({ events: [{ type: "text_delta", text }, { type: "stop", reason: "end_turn" }] });
const write = { events: [{ type: "tool_call_end", callId: "w", name: "write_file", input: { path: "src/part-zz.ts", content: "export const last = 1;\n" } }, { type: "tool_call_end", callId: "w2", name: "write_file", input: { path: "notes/b.md", content: "b\n" } }, { type: "stop", reason: "tool_use" }] };
const app = await launchApp({ data: scratch("ft-data"), workspace: ws, env: { KISO_WEB_SESSION: "ft", KISO_WEB_MODE: "full-access" }, fauxScript: [say("Hi."), write, say("Added.")] });
const q = (js) => app.evaluate(js);
const key = (name) => q(`document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "${name}", bubbles: true }))`);
const menu = () => app.count("[data-menu=tab-new]");
await q(`window.__kiso.send("hello")`);
await waitUntil(async () => (await app.count("[data-act=workbench]")) === 1, 20_000);
await app.click("[data-act=workbench]");
await waitUntil(async () => (await app.count(".ptab.on")) === 1);

await app.click("[data-act=tab-new]");
check(await waitUntil(async () => (await menu()) === 1) && (await app.count("[data-menu=tab-new] kbd")) === 0, "\"+\" opens a menu, with no keys shown in a browser");
const focused = () => q(`document.activeElement.dataset.open ?? ""`);
const first = await focused();
await key("ArrowDown");
check(first === "changes" && (await focused()) === "files", `its first entry has the focus, and the arrows move through it (${first}, ${await focused()})`);
await key("Escape");
check(await waitUntil(async () => (await menu()) === 0), "Esc shuts it");
await app.click("[data-act=tab-new]");
await waitUntil(async () => (await menu()) === 1);
await q(`document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }))`);
check(await waitUntil(async () => (await menu()) === 0), "a press outside shuts it");
await app.click("[data-act=tab-new]");
await waitUntil(async () => (await menu()) === 1);
await app.click("[data-menu=tab-new] [data-open=files]");

check(await waitUntil(async () => (await app.count('[data-entry="src"]')) === 1) && (await app.count('[data-entry^="src/"]')) === 0, "Files lists the top; a folder's files are read when it is opened");
await app.click('[data-entry=".env"]');
check(await waitUntil(async () => (await app.text("[data-kind=file-why]")) === "Kiso never opens this: it may hold keys or passwords."), "a file that may hold keys says why it does not open");
await q(`(() => { const el = document.querySelector("[data-field=files-filter]"); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, "out.js"); el.dispatchEvent(new Event("input", { bubbles: true })); })()`);
check(await waitUntil(async () => (await app.text("[data-kind=files-none]")) === "No file by that name. Files git ignores are not searched."), "a file git ignores is not found, and the filter says so");
await q(`(() => { const el = document.querySelector("[data-field=files-filter]"); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, ""); el.dispatchEvent(new Event("input", { bubbles: true })); })()`);

await app.click('[data-entry="notes"]');
await waitUntil(async () => (await app.count('[data-entry="notes/a.md"]')) === 1);
await app.click('[data-entry="notes"]'); // read once, then shut while the run writes into it
await app.click('[data-entry="src"]');
await waitUntil(async () => (await app.count('[data-entry^="src/"]')) === 40);
await q(`document.querySelector(".ft").scrollTop = 300`);
const top = await q(`document.querySelector(".ft").scrollTop`);
await q(`window.__kiso.send("add the last part")`);
check(await waitUntil(async () => (await q(`document.querySelector('[data-entry="src/part-zz.ts"]')?.dataset.mark ?? ""`)) === "A", 20_000), "the run's new file is in the tree read again, marked A");
check((await app.count('[data-entry="src"] .dot')) === 1 && (await q(`document.querySelector(".ft").scrollTop`)) === top && top > 0, `its folder has a dot, is still open, and the tree is where it was (${top})`);
await app.click('[data-entry="notes"]');
check(await waitUntil(async () => (await app.count('[data-entry="notes/b.md"]')) === 1), "a folder shut while the run wrote into it shows the new file when it is opened again");

await app.click('[data-entry="README.md"]');
await waitUntil(async () => (await app.count(".mdprev h1")) === 1);
const row = () => q(`(() => { const h = document.querySelectorAll("[data-panel-body=files] .fvh"); const r = h[0].getBoundingClientRect(), keys = ["show-model", "open-in", "files-tree"].every((k) => { const b = h[0].querySelector("[data-act=" + k + "]")?.getBoundingClientRect(); return b && b.top >= r.top && b.bottom <= r.bottom && b.right <= r.right + 1; }); return h.length === 1 && r.height <= 44 && keys && h[0].querySelector(".modes [data-mode]") !== null && document.querySelector("[data-panel-body=files] .pill.show") === null && h[0].querySelector(".fp b").scrollWidth <= h[0].querySelector(".fp b").clientWidth; })()`);
check(await row(), "the file's header is one row: its path, the view switch, Show Kiso, Open in and the tree's key, the name whole");
await q(`[...document.querySelectorAll('[data-panel-body=files] .modes [data-mode]')].find((b) => b.textContent === "Text").click()`);
await waitUntil(async () => (await app.count(".mdprev")) === 0);
await app.click('[data-entry="src/part-00.ts"]');
await waitUntil(async () => (await q(`document.querySelector("[data-panel-body=open]")?.dataset.path`)) === "src/part-00.ts");
await app.click('[data-entry="README.md"]');
check(await waitUntil(async () => (await q(`document.querySelector("[data-panel-body=open]")?.dataset.path`)) === "README.md") && (await sleep(500), (await app.count(".mdprev")) === 0), "back at a file, its view is the one it was left in");
await app.click('[data-entry="chime.flac"]');
check(await waitUntil(async () => (await q(`document.querySelector("[data-panel-body=open]")?.dataset.mode`)) === "audio", 5_000), "a .flac plays as a sound, as an .mp3 does");
await app.click('[data-entry="README.md"]'), await waitUntil(async () => (await q(`document.querySelector("[data-panel-body=open]")?.dataset.path`)) === "README.md");

await app.cdp("Emulation.setDeviceMetricsOverride", { width: 1500, height: 900, deviceScaleFactor: 1, mobile: false });
await sleep(600);
await app.click("[data-act=files-tree]");
check(await waitUntil(() => q(`getComputedStyle(document.querySelector(".ftree")).display === "none"`)), "the tree hides");
await app.click("[data-act=files-tree]");
await app.cdp("Emulation.setDeviceMetricsOverride", { width: 760, height: 800, deviceScaleFactor: 1, mobile: false });
await sleep(600);
const shown = () => q(`[getComputedStyle(document.querySelector(".ftree")).display, getComputedStyle(document.querySelector(".fv")).display].join()`);
const narrow = await shown();
check(await row(), "and one row in a narrow panel too");
await app.click("[data-act=files-tree]");
check(narrow === "none,flex" && (await waitUntil(async () => (await shown()) === "flex,none")), `a narrow panel shows the file, or the tree, one at a time (${narrow}, ${await shown()})`);
await app.click('[data-entry="src/part-01.ts"]');
check(await waitUntil(async () => (await shown()) === "none,flex"), "a file chosen there takes the tree's place");
await app.close();
verdict();
