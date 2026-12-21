// The row under the box (owner 2026-12-18): on the left the folder, where the Work runs ("Local": nothing else to choose yet) and the
// branch; on the right the tier and then the model with its effort, on home and in a conversation alike. No branch outside a git
// repository; the branch's menu copies it. Narrower, "Local" is its icon and the row stays one line; on a phone the folder is its icon
// too, and the jump to the latest line stands over the box.
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { scratch, checker, launchApp, waitUntil, sleep } from "./lib.mjs";

const { check, verdict } = checker("composer-row");
const ID = { GIT_AUTHOR_NAME: "p", GIT_AUTHOR_EMAIL: "p@x", GIT_COMMITTER_NAME: "p", GIT_COMMITTER_EMAIL: "p@x" };
const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, ...ID } });
const said = { events: [{ type: "text_delta", text: "Done." }, { type: "stop", reason: "end_turn" }] };
/** a scratch home with one model, as a person's has: the faux script still answers */
const seeded = (label) => { const data = scratch(label); writeFileSync(join(data, "config.json"), JSON.stringify({ model: "ds", models: { ds: { kind: "openai-compat", model: "deepseek-flash", baseUrl: "http://127.0.0.1:9/v1", apiKeyEnv: "ROW_KEY" } } })); return data; };
const LINE = "[...document.querySelectorAll('[data-kind=settings] > *')].map((e) => e.querySelector('[data-act]')?.dataset.act ?? e.className).join()";

// a folder that is not a git repository: no branch, and nothing else changes
{
	const app = await launchApp({ data: seeded("row-data"), workspace: scratch("row-plain"), env: { KISO_WEB_SESSION: "row", ROW_KEY: "k" }, fauxScript: [said] });
	await waitUntil(async () => (await app.count("[data-kind=home] :is([data-act=folder], [data-act=model])")) === 2, 30_000);
	await sleep(500);
	const line = await app.evaluate(LINE);
	check(line === "folder,cpill where,sgap,tier,model" && (await app.text("[data-field=where]")) === "Local", `not a repository: folder, Local, then the tier and the model; no branch (${line})`);
	await app.close();
}
const ws = join(scratch("row-repo"), "weather-cli");
execFileSync("mkdir", [ws]);
git(ws, "init", "-q", "-b", "feat/retry-backoff");
writeFileSync(join(ws, "a.txt"), "a\n");
git(ws, "add", ".");
git(ws, "commit", "-q", "-m", "a");
const app = await launchApp({ data: seeded("row-data2"), workspace: ws, env: { KISO_WEB_SESSION: "row2", ROW_KEY: "k" }, fauxScript: [said, { events: [{ type: "text_delta", text: "A line of the answer.\n\n".repeat(40) }, { type: "stop", reason: "end_turn" }] }] });
const q = (js) => app.evaluate(js);
const box = (sel) => q(`(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom }; })()`);
await app.cdp("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
await waitUntil(async () => (await app.count("[data-kind=home] :is([data-act=branch], [data-act=model])")) === 2, 30_000); // each comes with an answer of its own
check((await app.evaluate(LINE)) === "folder,cpill where,branch,sgap,tier,model" && (await app.text("[data-field=branch]")) === "feat/retry-backoff" && (await app.count("[data-kind=home] .box [data-act=model]")) === 0, `home, a repository: folder, Local and the branch on the left, the tier and the model on the right; the model has left the box (${await app.evaluate(LINE)})`);
await q(`window.__kiso.send("hi")`);
await waitUntil(async () => (await app.count("[data-kind=footer]")) > 0 && (await app.count("[data-kind=home]")) === 0, 30_000);
await sleep(400);
const [sl, folder, model] = [await box("[data-kind=settings]"), await box("[data-kind=settings] [data-act=folder]"), await box("[data-kind=settings] [data-act=model]")];
check(/^folder,cpill where,branch,sgap,(latest,)?tier,model$/.test(await q(LINE)) && folder.l - sl.l < 12 && sl.r - model.r < 12, `a conversation: the same row, folder at its left end and the model at its right (${await q(LINE)})`);
await app.click("[data-act=branch]");
check((await q("[...document.querySelectorAll('.cmenu .cm-i')].map((e) => e.textContent).join()")) === "Copy branch name" && (await box(".cmenu")).b <= (await box("[data-act=branch]")).t, "the branch's menu opens above it and copies it");
await app.click("[data-act=branch]");
await app.click("[data-act=folder]");
check(/Copy path/.test(await q("[...document.querySelectorAll('.cmenu .cm-i')].map((e) => e.textContent).join()")), "a conversation's folder cannot change: its menu shows and copies it");
await app.click("[data-act=folder]");
check((await q("document.querySelectorAll('[data-kind=settings] .where').length")) === 1 && (await app.count("[data-kind=settings] [data-act=where]")) === 0, "Local is a word, not a button: there is nowhere else to run yet");
const oneLine = () => q("(() => { const s = document.querySelector('[data-kind=settings]'); const tops = [...s.children].filter((e) => e.offsetWidth > 0).map((e) => Math.round(e.getBoundingClientRect().top + e.getBoundingClientRect().height / 2)); return s.scrollWidth <= s.clientWidth + 1 && Math.max(...tops) - Math.min(...tops) <= 2; })()");
await q(`document.documentElement.style.setProperty("--pick-b", "4000px")`);
await app.click("[data-act=workbench]");
await sleep(900);
const narrowest = await q("Math.round(document.querySelector('.work > .chat').getBoundingClientRect().width)");
check(narrowest === 240 && (await oneLine()), `with the Workbench at its widest the conversation is 240 px and its row is still one line (${narrowest})`);
await app.click("[data-act=workbench]");
await q(`document.documentElement.style.removeProperty("--pick-b")`);
await app.cdp("Emulation.setDeviceMetricsOverride", { width: 760, height: 800, deviceScaleFactor: 1, mobile: false });
await sleep(600);
check((await q("getComputedStyle(document.querySelector('.where > span')).display")) === "none" && (await oneLine()), "at 760 px Local is its icon and the row is still one line");
await app.cdp("Emulation.setDeviceMetricsOverride", { width: 390, height: 800, deviceScaleFactor: 2, mobile: true });
await app.cdp("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
await sleep(800);
check((await q("getComputedStyle(document.querySelector('[data-kind=settings] [data-act=folder] > span')).display")) === "none" && (await oneLine()), "on a phone the folder is its icon too, and the row is one line");
await q(`window.__kiso.send("again")`);
await waitUntil(async () => (await app.count("[data-kind=footer]")) > 1, 30_000);
await q("document.querySelector('.scroll').scrollTop = 0");
const latest = await waitUntil(async () => (await app.count("[data-act=latest]")) === 1, 5000);
check(latest && (await box("[data-act=latest]")).b < (await box("[data-kind=composer] .box")).t, "on a phone the jump to the latest line stands over the box, not in the row");
await app.close();
verdict();
