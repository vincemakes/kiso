// ADR-0062 § 14 test 25 (S3 at its edge): a line typed under an approval at the moment the approval is answered elsewhere is
// admitted exactly once, and the approval decided once, whichever lands first.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { clientFor, scratch, checker, launchApp, waitUntil, sleep } from "./lib.mjs";

const { check, verdict } = checker("approvals-ui");
const ok = { events: [{ type: "text_delta", text: "Ok." }, { type: "stop", reason: "end_turn" }] };
const shell = (callId, command) => ({ type: "tool_call_end", callId, name: "shell", input: { command } });
const data = scratch("approvals-data");
const app = await launchApp({ data, workspace: scratch("approvals-ws"), env: { KISO_WEB_SESSION: "w", KISO_WEB_MODE: "default" }, fauxScript: [{ events: [shell("b1", "touch staged.txt"), { type: "stop", reason: "tool_use" }] }, ok, ok, { events: [shell("c1", "touch sent.txt"), { type: "stop", reason: "tool_use" }] }, ok, { events: [shell("a1", "npm install"), { type: "stop", reason: "tool_use" }] }, ok, ok] });
const q = (js) => app.evaluate(js);
const s = clientFor(app.host()).session("w");
const key = (await fetch(`${app.host().origin}/desk/history`, { headers: { authorization: `Bearer ${app.host().token}` } }).then((r) => r.json())).current.key;
const log = () => { try { return readFileSync(join(data, "projects", key, "w.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l)).map((l) => ({ ...l.event, runId: l.runId })); } catch { return []; } }; // none yet before the first line
const lines = (text) => log().filter((e) => e.type === "user_input" && e.content === text).length;
const open = () => log().filter((e) => e.type === "permission_requested" && !log().some((d) => d.type === "permission_decided" && d.decisionId === e.decisionId));
const type = (text) => q(`(() => { const el = document.querySelector('[data-kind=composer] textarea'); el.focus(); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(el, ${JSON.stringify(text)}); el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); return true; })()`);
const idle = async () => (await waitUntil(async () => !(await s.state()).running, 15_000), await sleep(500));

// the race staged: the line meets a run that is closing (the host answers "closed") while that run has not ended (a new run is refused,
// in_flight); the line waits for the run to end and is admitted once, never left in the box. A real "closed" comes only once the run has
// decided to end, so its tool here is quick (a slow one, like npm install on a CI runner, outlasts the 10 s a closing run is given)
// and names that run, as the host does: the page waits for the run that closes, and joins any other
await q(`window.__kiso.send("Install again.")`); // first: its runs take a fixed share of the script (b1, ok, then the line's run)
await waitUntil(async () => (await app.count("[data-kind=ask]")) === 1 && open().length === 1, 15_000); // the page shows the approval: the line is a steer
await q(`(() => { const f = window.fetch; let once = true; window.fetch = (u, o) => (once && o?.method === "POST" && /\\/steer$/.test(String(u)) ? ((once = false), Promise.resolve(new Response(JSON.stringify({ code: "closed", message: "the run is closing", runId: ${JSON.stringify(open()[0].runId)} }), { status: 409, headers: { "content-type": "application/json" } }))) : f(u, o)); return true; })()`);
await type("Use the lockfile.").then(() => sleep(500)).then(() => s.approve(open()[0].decisionId, true));
await waitUntil(() => lines("Use the lockfile.") > 0, 15_000).then(idle);
const box = await q(`document.querySelector('[data-kind=composer] textarea').value`);
check(lines("Use the lockfile.") === 1 && box === "", `a line that meets a closing run waits for it to end and is admitted once; nothing is left in the box (admitted ${lines("Use the lockfile.")}, box ${JSON.stringify(box)})`);
// a line sent as a new run while a run is live, before the page has seen it start (the host answers in_flight): it joins the run as a
// steer and is admitted once, never bounced back into the box
await q(`window.__kiso.send("Touch it.")`);
await waitUntil(async () => (await app.count("[data-kind=ask]")) === 1 && open().length === 1, 15_000).then(() => q(`window.__kiso.send("Also note it in the log.").then(() => true)`));
await s.approve(open()[0].decisionId, true).then(() => waitUntil(() => lines("Also note it in the log.") > 0, 15_000)).then(idle);
check(lines("Also note it in the log.") === 1 && (await q(`document.querySelector('[data-kind=composer] textarea').value`)) === "", `a send that meets a live run is taken as a steer, admitted once (admitted ${lines("Also note it in the log.")})`);
await q(`window.__kiso.send("Install the dependencies.")`);
await waitUntil(async () => (await app.count("[data-kind=ask]")) === 1 && open().length === 1, 15_000);
await Promise.all([s.approve(open()[0].decisionId, true).catch(() => undefined), type("Then run the tests.")]); // the race
await waitUntil(() => lines("Then run the tests.") > 0, 15_000).then(idle); // the approval first: the line is handed back and sent as the next run
check(lines("Then run the tests.") === 1, "the line typed while the approval resolves is admitted exactly once");
check(log().filter((e) => e.type === "permission_decided" && e.decisionId === log().filter((r) => r.type === "permission_requested").at(-1)?.decisionId).length === 1, "the approval is decided once, by whichever landed first");

await app.close();
verdict();
