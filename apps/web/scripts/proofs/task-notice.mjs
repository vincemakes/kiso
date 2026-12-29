// A background task's end in the conversation (2026-12-21): one quiet line for each task that ended, however many end in one notice; a failure's
// words are red and it has its exit code; a long name is cut. Real commands first, then a hand-made log for the kinds a proof cannot make
// here: an agent, a stopped task, one kiso lost track of, one that is ready.
import { copyFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checker, launchApp, pageUrl, scratch, sleep, waitUntil } from "./lib.mjs";

const { check, verdict } = checker("task-notice");
const stop = (reason) => ({ type: "stop", reason });
const bg = (callId, command, description) => ({ type: "tool_call_end", callId, name: "shell", input: { command, background: true, description } });
const say = (text) => ({ events: [{ type: "text_delta", text }, stop("end_turn")] });
const LONG = "Check every package of the workspace, one after another"; // 390 px has no room for it
const data = scratch("tn-data");
const app = await launchApp({ data, workspace: scratch("tn-ws"), env: { KISO_WEB_SESSION: "real", KISO_WEB_MODE: "full-access", KISO_WEB_MIN_FG_MS: "0" }, fauxScript: [
	{ events: [bg("a", "sleep 1", "Build the site"), bg("b", "sleep 1; exit 2", "Run the tests"), bg("c", "sleep 1", LONG), stop("tool_use")] }, say("Three commands are running."), say("The site is built; the tests failed."),
] });
const q = (js) => app.evaluate(js);
const lines = async () => JSON.parse(await q(`JSON.stringify([...document.querySelectorAll("[data-kind=notice]")].map((n) => [...n.children].map((c) => c.textContent).join(" ")))`));
await q(`window.__kiso.send("Build it, test it, check it.")`);
await waitUntil(async () => (await app.count("[data-kind=footer]")) === 1, 20_000);
await sleep(2_500);
await q(`window.__kiso.send("How did it go?")`);
await waitUntil(async () => (await app.count("[data-kind=footer]")) === 2, 20_000);
const real = (await lines()).sort();
check(real.join("|") === [`Background task failed: Run the tests · exit 2`, `Background task finished: Build the site`, `Background task finished: ${LONG}`].sort().join("|"), `three commands that ended have a line each, by name (${real.join(" | ")})`);
const look = JSON.parse(await q(`(() => { const css = (e) => { const s = getComputedStyle(e); return s.fontSize + " " + s.color; }; const ink = (v) => { const e = document.body.appendChild(Object.assign(document.createElement("i"), { style: "color:var(" + v + ")" })); const c = getComputedStyle(e).color; e.remove(); return c; };
	const rows = [...document.querySelectorAll("[data-kind=notice]")]; const bad = rows.find((r) => r.classList.contains("fail")); const good = rows.find((r) => !r.classList.contains("fail"));
	return JSON.stringify({ good: [...good.children].map(css), bad: [...bad.children].map(css), marks: document.querySelectorAll("[data-kind=notice] :is(svg, img)").length, mute: ink("--mute"), ink2: ink("--ink2"), red: ink("--red") }); })()`));
check(look.good.join() === `13px ${look.mute},13px ${look.ink2}` && look.bad.join() === `13px ${look.red},13px ${look.ink2},13px ${look.mute}` && look.marks === 0, `13px, quiet, no mark; of a failure only the words are red (${JSON.stringify(look)})`);
await app.shotBoth("notice-commands");
await app.cdp("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
await sleep(300);
check(await q(`document.documentElement.scrollWidth <= 390 && [...document.querySelectorAll("[data-kind=notice]")].every((n) => n.getBoundingClientRect().height < 24) && [...document.querySelectorAll("[data-kind=notice] .name")].some((n) => n.scrollWidth > n.clientWidth)`), "on a phone each stays one line and the long name is cut");
await app.shot("notice-phone-light");
await app.cdp("Emulation.clearDeviceMetricsOverride");
const dir = join(data, "projects", readdirSync(join(data, "projects"))[0]);
const tag = (id, status, more = "") => `<kiso-task id="${id}" ${more}status="${status}" duration="8s"/>`;
const events = [
	{ type: "user_input", content: "What became of them?" },
	{ type: "user_input", source: "system", via: { kind: "tasks", items: [["t1", "exited"], ["t2", "failed"], ["t3", "stopped"], ["t4", "unknown"], ["t5", "ready"]].map(([taskId, transition]) => ({ taskId, transition })) },
		content: [tag("t1", "exited", 'kind="agent" role="reviewer" '), "The answer quotes a tag:", tag("t9", "failed"), tag("t2", "failed", 'kind="agent" role="writer" '), tag("t3", "stopped"), tag("t4", "unknown"), tag("t5", "ready"), "Runtime notice — not the user."].join("\n") },
	{ type: "text_delta", text: "One finished, one failed." }, stop("end_turn"), { type: "terminal", outcome: { kind: "completed" } },
];
writeFileSync(join(dir, "kinds.jsonl"), events.map((event, seq) => JSON.stringify({ runId: "r0", ts: Date.now() + seq, event: { ...event, seq } })).join("\n") + "\n");
copyFileSync(join(dir, "real.meta.json"), join(dir, "kinds.meta.json"));
await app.restart();
await app.cdp("Page.navigate", { url: "about:blank" }); // the address differs only after its #, which would load nothing
await app.cdp("Page.navigate", { url: pageUrl(app.host(), { session: "kinds" }) });
await waitUntil(async () => (await lines().catch(() => [])).length === 5, 15_000);
const kinds = (await lines()).join("|");
check(kinds === "Background agent finished: reviewer|Background agent failed: writer|Background task stopped|Lost track of background task|Background task ready", `an agent by its role, stopped, lost and ready each say so, and a tag inside an agent's answer is not a notice (${kinds})`);
await app.shotBoth("notice-kinds");
await app.close();
// ended while steps go on: the quiet form folds the ends in with the steps, counted on the group's line, a failure too; with every step shown they stay lines
const sh = (callId, command) => ({ events: [{ type: "tool_call_end", callId, name: "shell", input: { command } }, stop("tool_use")] });
const fold = await launchApp({ steps: "off", data: scratch("tn-fold"), workspace: scratch("tn-fold-ws"), env: { KISO_WEB_SESSION: "fold", KISO_WEB_MODE: "full-access", KISO_WEB_MIN_FG_MS: "0" }, fauxScript: [
	{ events: [bg("a", "sleep 0.3", "Build the site"), bg("b", "sleep 0.3; exit 2", "Run the tests"), stop("tool_use")] }, sh("c", "sleep 4"), sh("d", "echo ok"), say("Built; the tests fail."),
] });
const drawn = async () => JSON.parse(await fold.evaluate(`JSON.stringify({ order: [...document.querySelector("[data-kind=process]").children].map((e) => e.dataset.kind).join(), label: document.querySelector("[data-kind=group] .lab").textContent, rows: [...document.querySelectorAll("[data-kind=group] .pb-in > *")].map((r) => r.dataset.kind === "notice" ? [...r.children].map((c) => c.textContent).join(" ").trim() : "step"), marks: document.querySelectorAll("[data-kind=notice] .s-ic svg").length })`));
await fold.evaluate(`window.__kiso.send("Build and test it.")`);
await waitUntil(async () => (await fold.count("[data-kind=footer]")) === 1, 20_000);
const shut = await drawn();
check(shut.order === "group" && shut.label === "Ran 4 commands, 2 background tasks ended (1 failed)" && shut.rows.length === 0, `two ends among the steps leave one line, the failure counted (${JSON.stringify(shut)})`);
await fold.shotBoth("notice-folded");
await fold.click("[data-kind=group] .ph");
await sleep(400);
const open = await drawn();
check(open.rows.slice(0, 3).join() === "step,step,step" && open.rows.at(-1) === "step" && open.rows.slice(3, -1).sort().join("|") === "Background task failed: Run the tests · exit 2|Background task finished: Build the site" && open.marks === 2, `opened, each end is a row where it came, with its mark (${JSON.stringify(open)})`);
await fold.shotBoth("notice-fold-open");
await fold.cdp("Network.setCookie", { name: "kiso-steps", value: "on", url: pageUrl(fold.host(), {}) });
await fold.cdp("Page.navigate", { url: "about:blank" });
await fold.cdp("Page.navigate", { url: pageUrl(fold.host(), { session: "fold" }) });
await waitUntil(async () => (await fold.count(".grp:not(.quiet)").catch(() => 0)) === 2, 15_000);
const every = await drawn();
check(every.order === "group,notice,notice,group" && every.marks === 0, `with every step shown, they stand on their own lines as before (${JSON.stringify(every)})`);
await fold.close();
verdict();
process.exit(process.exitCode ?? 0);
