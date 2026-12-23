// The quiet form, the default: while live a group is one line saying what runs now (a described command by its description, as
// written; "· N running" with it), and none of its rows is in the page; ended, today's counts. Opened by hand: one frame of rows, verbs in the past, reads
// that stand together as one row, a failure red with its reason, output only once a row is opened, kept through a close. A long
// group shows its last 30 rows. The switch in Settings turns every step back on at once.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { scratch, checker, launchApp, waitUntil, sleep } from "./lib.mjs";

const { check, verdict } = checker("quiet-ui");
const call = (callId, name, input) => ({ type: "tool_call_end", callId, name, input });
const say = (text) => ({ type: "text_delta", text });
const workspace = scratch("quiet-ws");
mkdirSync(join(workspace, "src"));
writeFileSync(join(workspace, "src", "backoff.ts"), "export const wait = (n: number) => 500 * 2 ** n;\n");
writeFileSync(join(workspace, "src", "backoff.test.ts"), "test('it grows', () => {});\n");
const app = await launchApp({ steps: "off", data: scratch("quiet-data"), workspace, env: { KISO_WEB_MODE: "full-access", KISO_WEB_MIN_FG_MS: "0", KISO_WEB_SESSION: "quiet" }, fauxScript: [
	{ events: [say("I'll find where the wait is computed, then add a limit."), call("c1", "read_file", { path: "src/backoff.ts" }), call("c2", "read_file", { path: "src/backoff.test.ts" }), call("c3", "write_file", { path: "src/limit.ts", content: "export const MAX = 30_000;\n" }), call("c4", "shell", { command: "sleep 2; echo 42 tests passed", description: "Run the retry tests", foregroundMs: 5000 }), call("c5", "shell", { command: "echo 'no permission to push' >&2; exit 1", description: "Push the branch" }), { type: "stop", reason: "tool_use" }] },
	{ events: [{ type: "delay", ms: 400 }, { type: "thinking", text: "Both ran." }, { type: "delay", ms: 1500 }, say("The wait now stops at 30 seconds."), { type: "stop", reason: "end_turn" }] },
	{ events: [...Array.from({ length: 35 }, (_, i) => call(`l${i}`, "list_dir", { path: "src" })), { type: "stop", reason: "tool_use" }] },
	{ events: [say("Listed."), { type: "stop", reason: "end_turn" }] },
] });
const q = (js) => app.evaluate(js);
const group = () => q("(() => { const g = document.querySelector('[data-kind=group]'); return { folded: g.dataset.folded, quiet: g.classList.contains('quiet'), expanded: g.querySelector('.ph').getAttribute('aria-expanded'), label: g.querySelector('.lab').textContent, steps: g.querySelectorAll('.step').length }; })()");
await q(`window.__lines = new Set(); window.__open = new Set(); new MutationObserver(() => { const l = document.querySelector('[data-kind=live]'); if (l && window.__lines.add(l.textContent) && window.__last !== l.textContent) (window.__last = l.textContent), (window.__turns ??= []).push(l.textContent + (l.parentElement.querySelector(":scope > .s-ic [data-kind=busy]") ? "" : " (no mark)")); window.__open.add(document.querySelectorAll('.step').length); }).observe(document.getElementById('root'), { subtree: true, childList: true, characterData: true }); true`);
await q(`window.__kiso.send("the retry waits forever, fix it")`);
check(await waitUntil(async () => (await app.count("[data-kind=footer]")) === 1, 30_000), "the run ends");
const lines = await q("[...window.__lines]");
// a read's line lives for milliseconds and a slow runner can miss it; the write's and the described command's last
check(lines.some((l) => l.startsWith("Run the retry tests")) && lines.some((l) => l.startsWith("Writing limit.ts")) && lines.some((l) => l.endsWith("· 2 running")) && !lines.some((l) => /^Running the retry/.test(l)), `live, what runs now: a step by its verb and file, a described command by its description as written, how many run with it (${lines.join(" | ")})`);
// a moving mark, then what is done now: the last step stays while the model has said nothing, then "Thinking"; never "Working"
const turns = await q("window.__turns"), push = turns.findIndex((l) => l.startsWith("Push the branch"));
check(push > 0 && turns[push + 1] === "Thinking" && !turns.some((l) => l.startsWith("Working") || l.endsWith("(no mark)")), `a moving mark beside what is done now, and Thinking after it (${turns.join(" | ")})`);
check((await q("[...window.__open].join()")) === "0", "live, no row of the group was ever in the page");
let g = await group();
check(g.folded === "true" && g.quiet && g.steps === 0 && g.label === "Read 2 files, created a file, ran 2 commands (1 failed)", `ended: today's counts, failures with them, and still no row in the page (${JSON.stringify(g)})`);
await app.click("[data-kind=group] .ph");
await sleep(300);
const rows = () => q("[...document.querySelectorAll('.grp.quiet .pb-in > :not(.think)')].map((r) => r.querySelector('.s-row').textContent + '|' + (r.querySelector('.s-err')?.textContent ?? '') + '|' + (r.querySelector('.s-out') ? 'out' : '') + '|' + (r.querySelector('.s-row').getAttribute('aria-expanded') ?? ''))");
const [reads, wrote, ran, failed] = await rows();
check((await group()).expanded === "true" && (await q("getComputedStyle(document.querySelector('.grp.quiet .pb-in')).borderRadius")) === "12px", "opened by hand: aria-expanded, one frame round its rows");
check(reads.startsWith("Readbackoff.ts, backoff.test.ts") && (await app.count("[data-kind=reads]")) === 1, `two reads that stand together are one row naming the files (${reads})`);
check(wrote.startsWith("Createdsrc/limit.ts+1") && ran.startsWith("Run the retry tests") && ran.endsWith("||false"), `past verbs, a described command by its description alone, no output until opened (${wrote} / ${ran})`);
check(failed.includes("exit 1:") && failed.includes("no permission to push") && !failed.includes("non-idempotent") && (await q("getComputedStyle(document.querySelector('.step.failed .s-name')).color")) === (await q("getComputedStyle(document.querySelector('.s-err')).color")), `a failure is red and says why without a click, without the note written for the model (${failed})`);
await app.shot("quiet-1-opened");
await q("document.querySelectorAll('.grp.quiet .pb-in > *')[2].querySelector('.s-row').click()");
await sleep(200);
check((await rows())[2].endsWith("out|true") && (await app.text(".s-out")).includes("42 tests passed"), "a row opened shows its output, with aria-expanded");
await app.click("[data-kind=group] .ph");
check((await app.count(".pw.shut .step")) > 0 && (await waitUntil(async () => (await group()).steps === 0, 2_000, 20)), "closed again: its rows fold away (0fr), then none of them is in the page");
await app.click("[data-kind=group] .ph");
await sleep(200);
check((await rows())[2].endsWith("out|true"), "opened again, the row opened before is still open");
await q(`window.__kiso.send("list it all")`);
check(await waitUntil(async () => (await app.count("[data-kind=footer]")) === 2, 30_000), "a run of 35 steps ends");
await q("[...document.querySelectorAll('[data-kind=group] .ph')].at(-1).click()");
await sleep(300);
check((await app.text("[data-act=earlier]")) === "Show 5 earlier steps" && (await q("document.querySelectorAll('[data-kind=group]')[1].querySelectorAll('.step').length")) === 30, "a long group: its last 30 rows, the rest behind one button");
await app.click("[data-act=earlier]");
check((await q("document.querySelectorAll('[data-kind=group]')[1].querySelectorAll('.step').length")) === 35, "the button shows them all");
await app.click("[data-act=settings]");
await waitUntil(async () => (await app.count("[data-act=steps]")) === 1);
check((await q("document.querySelector('[data-act=steps]').getAttribute('aria-checked')")) === "false", "Settings: every step is off at first");
await app.click("[data-act=steps]");
await app.click("[data-act=settings-back]");
await waitUntil(async () => (await app.count("[data-kind=group]")) === 2);
g = await group();
check(!g.quiet && g.steps === 5 && (await app.count(".s-out")) > 0 && (await app.count(".grp .pb-in [data-kind=reads]")) === 0, `the switch on: no frame, every step with its output, as before, at once (${JSON.stringify(g)})`);
check((await q("document.cookie")).includes("kiso-steps=on"), "kept on this device");
await app.close();
verdict();
