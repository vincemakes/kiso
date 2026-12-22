// Finding RS-5: an action cut off by a crash takes one verdict. Two pages answer it (the page's real store, twice, no browser,
// against a real host that was killed while a command ran): the page whose answer lost is told which one stands and starts nothing;
// two equal answers say nothing; what refuses the resume, or the verdict itself, is never lost.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "vite";
import { scratch, checker, launch, clientFor, waitUntil } from "./lib.mjs";

const { check, verdict } = checker("verdicts");
const outDir = scratch("vd-store");
await build({ configFile: false, logLevel: "error", ssr: { noExternal: true }, build: { ssr: new URL("../../src/renderer/state/store.ts", import.meta.url).pathname, outDir, rollupOptions: { output: { entryFileNames: "store.mjs" } } } });
Object.assign(globalThis, { requestAnimationFrame: (f) => setTimeout(f, 16), addEventListener() {}, removeEventListener() {}, dispatchEvent() {}, document: { hidden: false, addEventListener() {}, removeEventListener() {} } });
const { openSession } = await import(pathToFileURL(join(outDir, "store.mjs")).href);

const real = globalThis.fetch;
let token = "";
/** What the next POST of an action meets instead of the host, by action; and every POST the pages made, with its status. */
let stub = {};
let posts = [];
globalThis.fetch = async (url, init = {}) => {
	const action = String(url).split("/").at(-1);
	if (init.method !== "POST") return real(url, { ...init, headers: { ...init.headers, authorization: `Bearer ${token}` } });
	const instead = stub[action];
	delete stub[action];
	const r = instead !== undefined ? await instead() : await real(url, { ...init, headers: { ...init.headers, authorization: `Bearer ${token}` } });
	posts.push(`${action} ${r.status}`);
	return r;
};
const json = (status, body) => async () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const says = (ms, text) => ({ events: [{ type: "delay", ms }, { type: "text_delta", text }, { type: "stop", reason: "end_turn" }] });
const cut = { events: [{ type: "tool_call_end", callId: "c", name: "shell", input: { command: "sleep 4" } }, { type: "stop", reason: "tool_use" }] };
const lost = (label) => `Your answer was not used: "${label}" was already chosen for this action.`;

/** Two pages on a Work whose command was cut off by a kill, on the host started after it. */
async function cutOff(ms) {
	[stub, posts] = [{}, []];
	const [data, workspace] = [scratch("vd-data"), scratch("vd-ws")];
	const env = { KISO_WEB_MODE: "full-access" };
	const fauxScript = [cut, says(ms, "Went on."), says(0, "A second run.")];
	const first = await launch({ data, workspace, fauxScript, env });
	token = first.token;
	await clientFor(first).session("vd").run("go");
	const log = () => readFileSync(join(data, "projects", readdirSync(join(data, "projects"))[0], "vd.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l).event);
	await waitUntil(async () => (await clientFor(first).session("vd").replay()).events.some((e) => e.type === "tool_execution_started"), 10_000, 50);
	first.child.kill("SIGKILL");
	await new Promise((r) => first.child.once("exit", r));
	const host = await launch({ data, workspace, fauxScript, env: { ...env, KISO_WEB_FAUX_SKIP: "vd" } });
	token = host.token;
	const [a, b] = [0, 1].map(() => openSession({ baseUrl: `${host.origin}/v1/sessions`, sessionId: "vd", key: null }));
	for (const p of [a, b]) p.attach();
	const api = clientFor(host).session("vd");
	const [u] = (await api.state()).uncertain;
	if (u === undefined || !(await waitUntil(() => a.loaded() && b.loaded(), 10_000, 20))) throw new Error("no action was cut off");
	const over = () => waitUntil(async () => { const s = await api.state(); return !s.running && s.openRun === null; }, 15_000, 50);
	const facts = () => ({ verdicts: log().filter((e) => e.type === "tool_execution_resolved").map((e) => e.resolution), ends: log().filter((e) => e.type === "terminal").length });
	const close = async () => {
		for (const p of [a, b]) p.detach();
		host.child.kill("SIGTERM");
		await new Promise((r) => (host.child.exitCode !== null || host.child.signalCode !== null ? r() : host.child.once("exit", r)));
	};
	return { a, b, id: u.executionId, over, facts, close };
}
const give = (p, id, resolution) => p.verdict(id, resolution).then(() => "", (e) => `rejected: ${e.code ?? e}`);
const resumes = () => posts.filter((p) => p.startsWith("resume"));

{
	const { a, b, id, over, facts, close } = await cutOff(0);
	const ends = await Promise.all([give(a, id, "abandoned"), give(b, id, "rerun")]);
	await over();
	const { verdicts, ends: runs } = facts();
	const told = [a.message(), b.message()];
	const want = verdicts[0] === "abandoned" ? [null, lost("Skip it")] : [lost("Run it again"), null];
	check(verdicts.length === 1 && JSON.stringify(told) === JSON.stringify(want) && ends.join("") === "", `opposite answers at once: one on the log (${verdicts}), only the page that lost is told (${JSON.stringify(told)}${ends.join("")})`);
	check(resumes().length === 1 && runs === 1, `and it starts nothing: one resume, one run (${resumes()}; ${runs} ended)`);
	await close();
}
{
	const { a, b, id, over, facts, close } = await cutOff(3000);
	await give(a, id, "rerun");
	const end = await give(b, id, "abandoned");
	check(b.message() === lost("Run it again") && a.message() === null && end === "", `the opposite answer while the run already goes on: told, not refused (${JSON.stringify(b.message())}${end}; ${posts})`);
	await over();
	check(JSON.stringify(facts()) === '{"verdicts":["rerun"],"ends":1}' && resumes().length === 1, `one verdict, one run, one resume (${JSON.stringify(facts())}, ${resumes()})`);
	await close();
}
{
	const { a, b, id, over, facts, close } = await cutOff(1500);
	const ends = await Promise.all([give(a, id, "rerun"), give(b, id, "rerun")]);
	check(a.message() === null && b.message() === null && ends.join("") === "", `the same answer from both at once: neither page is told anything (${JSON.stringify([a.message(), b.message()])}${ends.join("")}; ${posts})`);
	await over();
	const before = JSON.stringify(facts());
	const late = await give(b, id, "rerun");
	await over();
	check(b.message() === null && late === "" && before === '{"verdicts":["rerun"],"ends":1}' && JSON.stringify(facts()) === before, `and again once the run is over: nothing said, no second run (${before} then ${JSON.stringify(facts())}; ${JSON.stringify(b.message())}${late}; ${posts})`);

	// replies the host did not give here: what the page makes of each
	const meets = async (replies) => {
		[stub, posts] = [replies, []];
		const end = await give(a, "x", "rerun");
		return `${a.message()}${end}`;
	};
	const mine = json(200, { remaining: 0, resolution: "rerun" });
	const [going, old] = [await meets({ uncertain: mine, resume: json(409, { code: "in_flight", message: "a run is live" }) }), await meets({ uncertain: json(200, { remaining: 0 }), resume: json(202, { runId: "r" }) })];
	check(going === "null", `my answer stands and another page resumed first: nothing is said (${going})`);
	check(old === "null" && resumes().length === 1, `a host from before the field: the run is resumed as before, nothing is said (${old}, ${resumes()})`);
	const locked = await meets({ uncertain: mine, resume: json(409, { code: "locked", message: "held" }) });
	check(locked === "Your answer is saved. Another kiso process has this Work now.", `my answer stands and another process took the Work: said in words (${locked})`);
	const refused = await meets({ uncertain: json(409, { code: "locked", message: "held by another kiso process" }) });
	check(refused === "held by another kiso process" && resumes().length === 0, `the verdict itself is refused: the host's words, nothing resumed (${refused})`);
	await close();
}
verdict();
process.exit(); // the pages' timers
