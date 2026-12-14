// The same Work open in two tabs, an approval answered from both at once: it takes effect once. The command ran once, the log holds
// one decision, and both tabs see the card go and the run finish. Then opposite answers (RS-3: the tab that lost is told which one
// stood, the other is told nothing) and a waiting line in each (RS-4: taking one back leaves the other's to be read).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { scratch, checker, launchApp, waitUntil, clientFor } from "./lib.mjs";

const { check, verdict } = checker("two-tabs");
const workspace = scratch("tt-ws");
const app = await launchApp({ data: scratch("tt-data"), workspace, env: { KISO_WEB_MODE: "default", KISO_WEB_SESSION: "tt" }, fauxScript: [
	{ events: [{ type: "tool_call_end", callId: "t1", name: "shell", input: { command: "echo ran >> runs.txt" } }, { type: "stop", reason: "tool_use" }] },
	{ events: [{ type: "text_delta", text: "Done." }, { type: "stop", reason: "end_turn" }] },
	{ events: [{ type: "tool_call_end", callId: "t2", name: "shell", input: { command: "echo twice >> runs.txt" } }, { type: "stop", reason: "tool_use" }] },
	{ events: [{ type: "text_delta", text: "Settled." }, { type: "stop", reason: "end_turn" }] },
	{ events: [{ type: "text_delta", text: "Working." }, { type: "delay", ms: 6000 }, { type: "text_delta", text: " Busy." }, { type: "stop", reason: "end_turn" }] },
	{ events: [{ type: "text_delta", text: "Read it." }, { type: "stop", reason: "end_turn" }] },
	{ events: [{ type: "text_delta", text: "Going." }, { type: "delay", ms: 6000 }, { type: "text_delta", text: " Cut." }, { type: "stop", reason: "end_turn" }] },
	{ events: [{ type: "text_delta", text: "Both." }, { type: "stop", reason: "end_turn" }] },
] });
const host = app.host();
const other = await app.chrome.open(`${host.origin}/#session=tt`);
await app.evaluate(`window.__kiso.send("run it")`);
const tabs = [app, other];
/** Each tab in front in turn (a tab behind draws nothing), until `pred` holds for it. */
const inEach = async (pred) => {
	const seen = [];
	for (const t of tabs) seen.push((await t.front(), await waitUntil(() => pred(t), 20_000)));
	return seen.every(Boolean);
};
check(await inEach(async (t) => (await t.count("[data-act=allow]")) === 1), "both tabs show the approval card");
// each tab records what its answer got back, then both answer in the same moment
const record = "window.__answers = []; const f = window.fetch; window.fetch = (...a) => f(...a).then((r) => (String(a[0]).includes('/approv') && window.__answers.push(r.status), r)); true";
await Promise.all(tabs.map((t) => t.evaluate(record)));
await Promise.all(tabs.map((t) => t.click("[data-act=allow]")));
check(await inEach(async (t) => (await t.text("[data-kind=footer]")) !== null), "the run finishes, in both tabs");
const answers = (await Promise.all(tabs.map((t) => t.evaluate("JSON.stringify(window.__answers)")))).map((a) => JSON.parse(a));
check(answers.every((a) => a.length === 1), `both tabs sent their answer (statuses ${JSON.stringify(answers)})`);
check(await inEach(async (t) => (await t.count("[data-kind=ask]")) === 0 && (await t.text("[data-kind=answer]")) === "Done."), "no card is left in either tab, and both show the answer");
check(await inEach(async (t) => (await t.count("[data-kind=message]")) === 0 || !/fail|error/i.test(await t.text("[data-kind=message]"))), "the tab whose answer came second shows no error");
const log = (await clientFor(host).session("tt").replay()).events;
check(log.filter((e) => e.type === "permission_decided").length === 1 && log.filter((e) => e.type === "permission_requested").length === 1, "the log holds one request and one decision");
check(readFileSync(join(workspace, "runs.txt"), "utf8") === "ran\n", "the command ran once");

// opposite answers in the same moment
await app.evaluate(`window.__kiso.send("again")`);
check(await inEach(async (t) => (await t.count("[data-act=allow]")) === 1), "the second approval shows in both tabs");
await Promise.all([app.click("[data-act=allow]"), other.click("[data-act=deny]")]);
const said = () => Promise.all(tabs.map((t) => t.evaluate("window.__kiso.message()")));
await waitUntil(async () => (await said()).some((m) => m !== null), 4_000, 50);
const told = await said();
const decisions = async () => (await clientFor(host).session("tt").replay()).events.filter((e) => e.type === "permission_decided").map((e) => e.decision);
const stood = (await decisions())[1];
check((await decisions()).length === 2 && told[stood === "approved" ? 0 : 1] === null && told[stood === "approved" ? 1 : 0] === `Your answer was not used: this was already ${stood === "approved" ? "allowed" : "denied"} on another page.`, `opposite answers: one decision (${stood}), and only the tab that lost is told (${JSON.stringify(told)})`);
check(await inEach(async (t) => (await t.evaluate("document.body.textContent.includes('Settled.')"))), "the run finishes in both tabs");
// a reply without the field (a host from before it) says nothing; one that says null does. In the tab that was told nothing yet
const winner = tabs[stood === "approved" ? 0 : 1];
const answered = (reply) => winner.evaluate(`(async () => { const f = window.fetch; window.fetch = (...a) => (String(a[0]).endsWith('/approve') ? Promise.resolve(new Response(${JSON.stringify(JSON.stringify(reply))}, { status: 200 })) : f(...a)); try { await window.__kiso.approve('d', true); } finally { window.fetch = f; } return window.__kiso.message(); })()`);
const [untold, closed] = [await answered({ needsResume: false }), await answered({ needsResume: false, verdict: null })];
check(untold === null && closed === "Your answer was not used: the run had already ended.", `a reply with no verdict field: no message; with null: told (${JSON.stringify([untold, closed])})`);

/** Send, then wait until both tabs show the model's first words. `running` is true before the run's first request, and a line added
 *  in that moment is read at once instead of waiting; after the first words nothing is read until the model's delay is over. */
const begin = async (line, words) => {
	await app.evaluate(`window.__kiso.send(${JSON.stringify(line)})`);
	check(await inEach((t) => t.evaluate(`window.__kiso.state.turns.at(-1)?.user === ${JSON.stringify(line)} && document.body.textContent.includes(${JSON.stringify(words)})`)), `"${line}" is past its first request, in both tabs`);
};
const lastUsers = async () => JSON.stringify(await Promise.all(tabs.map((t) => t.evaluate("window.__kiso.state.turns.slice(-2).map((x) => x.user)"))));
// a waiting line in each; one is taken back
await begin("work", "Working.");
await app.evaluate(`window.__kiso.steer("from the first")`);
await other.evaluate(`window.__kiso.steer("from the second")`);
const waits = (t) => waitUntil(async () => (await t.count("[data-kind=pending-steer]")) === 1, 3_000, 50);
await other.front();
await waits(other);
await other.click("[data-act=pending-cancel]");
check(await waitUntil(async () => (await other.evaluate("document.querySelector('textarea').value")) === "from the second", 3_000, 50), "the line taken back is in that tab's box");
check(await inEach(async (t) => (await t.evaluate("document.body.textContent.includes('Read it.')"))), "the run reads what still waits");
const read = (await clientFor(host).session("tt").replay()).events.filter((e) => e.type === "user_input").map((e) => e.content);
check(JSON.stringify(read) === JSON.stringify(["run it", "again", "work", "from the first"]), `the other tab's line was read, the one taken back was not (${JSON.stringify(read)})`);
// Send now stops the step, which would drop every waiting line: the other tab's goes with it, in order
await begin("more", "Going.");
await app.evaluate(`window.__kiso.steer("one")`);
await other.evaluate(`window.__kiso.steer("two")`);
await other.evaluate("window.__kiso.sendNow()");
check(await inEach(async (t) => (await t.evaluate("window.__kiso.state.turns.at(-1)?.user")) === "one\n\ntwo"), `Send now in one tab sends the line waiting in the other too (the last turns: ${await lastUsers()})`);
await other.close();
await app.close();
verdict();
