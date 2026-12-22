// Finding #54: "Send now" takes the waiting lines back, stops the run and sends them, in three requests. Whatever happens between two
// of them, every line it took back ends in a run or in the box. The page's real store runs here twice (two pages, no browser) against a
// real host; what another page or the host does in between is put exactly there, before the request it must come before.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "vite";
import { scratch, checker, launch, clientFor, waitUntil, sleep } from "./lib.mjs";

const { check, verdict } = checker("send-now");
const outDir = scratch("sn-store");
await build({ configFile: false, logLevel: "error", ssr: { noExternal: true }, build: { ssr: new URL("../../src/renderer/state/store.ts", import.meta.url).pathname, outDir, rollupOptions: { output: { entryFileNames: "store.mjs" } } } });
Object.assign(globalThis, { requestAnimationFrame: (f) => setTimeout(f, 16), addEventListener() {}, removeEventListener() {}, dispatchEvent() {}, document: { hidden: false, addEventListener() {}, removeEventListener() {} } });
const { openSession } = await import(pathToFileURL(join(outDir, "store.mjs")).href);

const real = globalThis.fetch;
let token = "";
/** Run once, right before the next POST of `action`; with `reply`, the host never sees that POST and the page reads `reply`. */
let before = null;
let origin = "";
globalThis.fetch = async (url, init = {}) => {
	if (before !== null && init.method === "POST" && String(url).endsWith(`/${before.action}`)) {
		const { run, reply } = before;
		before = null;
		await run();
		if (reply !== undefined) return reply;
	}
	return real(String(url).startsWith("/") ? origin + url : url, { ...init, headers: { ...init.headers, authorization: `Bearer ${token}` } });
};
const says = (ms, text) => ({ events: [{ type: "delay", ms }, { type: "text_delta", text }, { type: "stop", reason: "end_turn" }] });
// the model writes before it waits: once a page shows it, the first request is out and nothing more is read until the wait is over
const slow = (ms) => ({ events: [{ type: "text_delta", text: "Going." }, { type: "delay", ms }, { type: "stop", reason: "end_turn" }] });
const shell = (input) => ({ events: [{ type: "tool_call_end", callId: "c", name: "shell", input }, { type: "stop", reason: "tool_use" }] });

/** Two pages on one Work, both past the model's first words of the run "more". */
async function pages(fauxScript, env = {}, first = "Going.") {
	const data = scratch("sn-data");
	const workspace = scratch("sn-ws");
	const host = await launch({ data, workspace, fauxScript, env: { KISO_WEB_MODE: "full-access", ...env } });
	token = host.token;
	origin = host.origin;
	const open = () => openSession({ baseUrl: `${host.origin}/v1/sessions`, sessionId: "sn", key: null });
	const [a, b] = [open(), open()];
	for (const p of [a, b]) p.attach();
	await waitUntil(() => a.loaded() && b.loaded(), 10_000, 20);
	await a.send("more");
	const shows = (p) => JSON.stringify(p.state.turns).includes(first);
	if (!(await waitUntil(() => shows(a) && shows(b), 20_000, 20))) throw new Error("the first words never came");
	const api = clientFor(host).session("sn");
	const inputs = async () => (await api.replay()).events.filter((e) => e.type === "user_input" && e.source !== "system").flatMap((e) => (typeof e.content === "string" ? [e.content] : e.content.map((c) => c.text)));
	const close = async () => {
		for (const p of [a, b]) p.detach();
		host.child.kill("SIGTERM");
		await new Promise((r) => (host.child.exitCode !== null || host.child.signalCode !== null ? r() : host.child.once("exit", r)));
	};
	// the words the model is given for the tool call: the session's own log (the wire carries no tool output)
	const result = async () => {
		const key = (await real(`${host.origin}/desk/history`, { headers: { authorization: `Bearer ${host.token}` } }).then((r) => r.json())).current.key;
		return String(readFileSync(join(data, "projects", key, "sn.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l).event).find((e) => e.type === "tool_result")?.content ?? "");
	};
	return { a, b, api, inputs, result, workspace, close };
}
const boxed = (p) => p.view.back?.text ?? null;
const now = (p) => p.sendNow().then(() => "done", (e) => `rejected: ${e.code ?? e}`);

{
	const { a, b, inputs, close } = await pages([slow(1500), says(0, "Both.")]);
	await a.steer("one");
	await b.steer("two");
	check(a.pending().length === 1 && b.pending().length === 1, "each page shows its own waiting line");
	await now(b);
	const sent = await inputs();
	check(JSON.stringify(sent) === '["more","one\\n\\ntwo"]' && boxed(a) === null && boxed(b) === null, `nothing in between: both lines are the next run's, in order (${JSON.stringify(sent)})`);
	await close();
}
{
	// a line can be on the list before the page has read the first line of the run it joins, which takes no waiting line with it
	const { a, api, close } = await pages([says(0, "Going."), slow(1500)]);
	await waitUntil(async () => !(await api.state()).running, 5_000, 20);
	before = { action: "steer", run: async () => (await api.run("next"), await waitUntil(() => JSON.stringify(a.state.turns.at(-1)).includes("Going.") && a.state.turns.at(-1).user === "next", 5_000, 20)) };
	await a.steer("added");
	check(a.pending().length === 1, `a line added as a run starts stays on the list while it waits (${a.pending().length} waiting)`);
	await close();
}
for (const what of ["another page's run", "a task's end"]) {
	const woken = what === "a task's end";
	const script = woken ? [shell({ command: "sleep 1", background: true }), slow(3000), says(11_500, "Woken."), says(0, "Then yours.")] : [slow(1500), says(11_500, "Theirs."), says(0, "Then yours.")];
	const { a, b, api, inputs, close } = await pages(script, woken ? { KISO_WEB_TASK_WAKE: "on" } : {});
	if (woken) await sleep(1500); // the task ends inside the step that is stopped
	await a.steer("one");
	await b.steer("two");
	if (!woken) before = { action: "run", run: async () => { while ((await api.run("theirs").catch(() => null)) === null) await sleep(20); } };
	const t0 = Date.now();
	const end = await now(b);
	const took = Date.now() - t0;
	await waitUntil(async () => (await inputs()).includes("two"), 15_000);
	const sent = (await inputs()).filter((x) => x !== "more" && x !== "theirs");
	check(JSON.stringify(sent) === '["one","two"]' && boxed(b) === null, `${what} starts first and outlasts the wait: that run reads both lines, in order, once (${end} in ${took} ms; read ${JSON.stringify(sent)}; box ${JSON.stringify(boxed(b))}; said ${JSON.stringify(b.message())})`);
	await close();
}
{
	const { a, b, api, inputs, close } = await pages([{ events: [{ type: "text_delta", text: "Going." }, { type: "delay", ms: 1000 }, ...shell({ command: "echo hi > f" }).events] }, says(0, "Read them.")], { KISO_WEB_MODE: "default" });
	await a.steer("one");
	await b.steer("two");
	const ask = async () => (await api.state()).pendingApprovals[0];
	before = { action: "abort", run: () => waitUntil(ask, 10_000, 20) };
	await now(b);
	check(/waiting for your answer/.test(b.message() ?? "") && b.pending().length === 2, `an approval opens before the stop: the page says so and the lines wait in the run (${JSON.stringify(b.message())}, ${b.pending().length} waiting)`);
	await api.approve((await ask()).decisionId, true);
	await waitUntil(async () => (await inputs()).includes("two"), 5_000);
	const sent = await inputs();
	check(JSON.stringify(sent) === '["more","one","two"]', `once it is answered the run reads both, in order (${JSON.stringify(sent)}; box ${JSON.stringify(boxed(b))})`);
	await close();
}
{
	// a line that finds no run, and then a new one already waiting at an approval: it joins that run, and decides nothing in it
	const { a, api, inputs, close } = await pages([says(0, "Going."), shell({ command: "echo hi > f" }), says(0, "Read it.")], { KISO_WEB_MODE: "default" });
	await waitUntil(async () => !(await api.state()).running, 5_000, 20);
	const ask = async () => (await api.state()).pendingApprovals[0];
	before = { action: "run", run: async () => (await api.run("theirs"), await waitUntil(ask, 10_000, 20)) };
	await a.steer("late");
	await sleep(500);
	const open = await ask();
	const decided = (await api.replay()).events.filter((e) => e.type === "permission_decided").length;
	check(open !== undefined && decided === 0 && a.pending().length === 1, `a line that joins a run waiting at an approval waits too, and the approval stays open (${decided} decided, ${a.pending().length} waiting)`);
	if (open !== undefined) await api.approve(open.decisionId, true);
	await waitUntil(async () => (await inputs()).includes("late"), 5_000);
	check(JSON.stringify(await inputs()) === '["more","theirs","late"]' && boxed(a) === null, `once it is allowed the run reads the line, once (${JSON.stringify(await inputs())})`);
	await close();
}
{
	const { a, b, inputs, close } = await pages([slow(1500), says(0, "Mine.")]);
	await b.steer("two");
	before = { action: "abort", run: () => a.steer("late") };
	await now(b);
	await waitUntil(() => boxed(a) !== null, 5_000);
	const sent = await inputs();
	check(boxed(a) === "late" && boxed(b) === null && JSON.stringify(sent) === '["more","two"]', `the other page's line arrives after the take-back: it is back in that page's box (${JSON.stringify(boxed(a))}; sent ${JSON.stringify(sent)})`);
	await close();
}
{
	// neither place takes them: the box, in order, with what was attached
	const { a, b, inputs, close } = await pages([slow(1500)]);
	const picture = { type: "image", sourceType: "base64", data: "aGk=", mediaType: "image/png" };
	await a.steer("one");
	await b.steer([{ type: "text", text: "two" }, picture]);
	before = { action: "run", run: () => Promise.reject(new TypeError("offline")) };
	await now(b);
	check(boxed(b) === "one\n\ntwo" && b.view.back.attached.length === 1 && (await inputs()).length === 1, `no run can take them: both are back in the box, in order, with the picture (${JSON.stringify(boxed(b))})`);
	await close();
}
// Send now while something can be moved to the background: it is, and the lines are read in that same run; nothing is stopped
const stops = async (api) => (await api.replay()).events.filter((e) => e.type === "terminal" && e.outcome.kind === "aborted").length;
const going = (input) => ({ events: [{ type: "text_delta", text: "Going." }, ...shell(input).events] });
// the gate: the command wrote "begun", so its execution is registered as one that can be moved (a step shows running before that)
const begun = (workspace) => waitUntil(() => existsSync(join(workspace, "begun")), 15_000, 50);
for (const [what, input, said] of [
	["a running command", { command: "touch begun; sleep 20" }, "moved to the background by the person"],
	["a wait for a ready line", { command: "touch begun; sleep 20; echo listening", background: true, readyWhen: "listening" }, "moved on by the person"],
]) {
	const { a, api, inputs, result: said_, workspace, close } = await pages([going(input), says(0, "Read it.")]);
	check(await begun(workspace), `${what}: it has started and can be moved`);
	await a.steer("one");
	await now(a);
	await waitUntil(async () => (await inputs()).includes("one"), 8_000, 50);
	const [sent, stopped, result] = [await inputs(), await stops(api), await said_()];
	check(JSON.stringify(sent) === '["more","one"]' && stopped === 0 && result.includes(said) && boxed(a) === null, `${what}: Send now moves it to the background and the same run reads the line; nothing stopped (read ${JSON.stringify(sent)}, ${stopped} stopped, result ${JSON.stringify(result.slice(0, 80))})`);
	await close();
}
{
	// the step ended between the click and the host's answer: the line is a waiting steer of a live run, so nothing is stopped
	const { a, api, inputs, close } = await pages([going({ command: "sleep 3" }), says(0, "Read it.")]);
	await waitUntil(() => a.state.turns.at(-1).items.some((i) => i.kind === "step" && i.status === "running"), 5_000, 20);
	await a.steer("one");
	before = { action: "background", run: async () => undefined, reply: new Response('{"moved":[]}', { status: 200 }) };
	await now(a);
	await waitUntil(async () => (await inputs()).includes("one"), 8_000, 50);
	const [sent, stopped] = [await inputs(), await stops(api)];
	check(JSON.stringify(sent) === '["more","one"]' && stopped === 0 && boxed(a) === null, `nothing moved while the page still shows the step running: no stop, the line is read at the next safe point (read ${JSON.stringify(sent)}, ${stopped} stopped)`);
	await close();
}
{
	// a host without the route: today's Send now, the step stopped and the line sent as the next run
	const { a, api, inputs, close } = await pages([going({ command: "sleep 20" }), says(0, "Read it.")]);
	await waitUntil(() => a.state.turns.at(-1).items.some((i) => i.kind === "step" && i.status === "running"), 5_000, 20);
	await a.steer("one");
	before = { action: "background", run: async () => undefined, reply: new Response("{}", { status: 404 }) };
	await now(a);
	await waitUntil(async () => (await inputs()).includes("one"), 8_000, 50);
	const [sent, stopped] = [await inputs(), await stops(api)];
	check(JSON.stringify(sent) === '["more","one"]' && stopped === 1 && boxed(a) === null, `an older host (no route): the step is stopped and the line sent as the next run, as before (read ${JSON.stringify(sent)}, ${stopped} stopped)`);
	await close();
}
verdict();
process.exit(); // the pages' timers
