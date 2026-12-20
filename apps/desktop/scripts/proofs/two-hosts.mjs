// Two real host processes over one kiso home (kiso web and the app): concurrent changes lose nothing, a stricter tier set in one
// applies to the next action in the other, and a Work deleted in one does not come back.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checker, clientFor, launch, scratch, waitUntil } from "../../../web/scripts/proofs/lib.mjs";

const { check, verdict } = checker("two-hosts");
const end = { type: "stop", reason: "end_turn" };
const say = (text) => ({ events: [{ type: "text_delta", text }, end] });
const shell = (id, command) => ({ events: [{ type: "tool_call_end", callId: id, name: "shell", input: { command } }, { type: "stop", reason: "tool_use" }] });
const home = scratch("two-home");
const ws = scratch("two-ws");
const file = () => JSON.parse(readFileSync(join(home, "desktop.json"), "utf8"));
writeFileSync(join(home, "desktop.json"), JSON.stringify({ mode: "full-access" }));
const levels = { effort: { levels: ["low", "high"], default: "high" } };
const models = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`m${i}`, { kind: "openai-compat", model: `mock-${i}`, baseUrl: "http://127.0.0.1:9/v1", ...levels }]));
writeFileSync(join(home, "config.json"), JSON.stringify({ model: "m0", models }));

const WORKS = 12;
const a = await launch({ data: home, workspace: ws, fauxScript: Array.from({ length: WORKS }, (_, i) => say(`Work ${i}.`)) });
const b = await launch({ data: home, workspace: ws, fauxScript: [shell("s1", "echo > started.txt; sleep 2; echo one > one.txt"), shell("s2", "echo two > two.txt"), say("Done.")] });
const post = (host, path, body) => fetch(`${host.origin}${path}`, { method: "POST", headers: { authorization: `Bearer ${host.token}` }, body: JSON.stringify(body) });
check(a.pid !== b.pid, "two host processes, one home");

// changes at the same moment, in both
await Promise.all(Array.from({ length: 80 }, (_, i) => post(i % 2 ? a : b, "/desk/settings", { session: `tier-${i}`, mode: "plan" })));
const tiers = Object.keys(file().tiers ?? {}).length;
check(tiers === 80, `80 Works given a tier at once, half in each host: ${tiers} kept`);
await Promise.all(Array.from({ length: 40 }, (_, i) => post(i % 2 ? a : b, "/desk/settings", { profile: `m${i}`, effort: "low", session: `model-${i}` })));
const works = Object.keys(file().works ?? {}).length;
const efforts = Object.keys(JSON.parse(readFileSync(join(home, "preferences.json"), "utf8")).effort ?? {}).length;
check(works === 40 && efforts === 40, `40 Works given a model and an effort at once: ${works} models and ${efforts} remembered efforts kept`);

// a stricter tier, set in one while the other runs
const run = clientFor(b).session("w-tier");
await run.run("go");
await waitUntil(() => existsSync(join(ws, "started.txt")), 10_000);
await post(a, "/desk/settings", { mode: "default" });
await waitUntil(() => existsSync(join(ws, "one.txt")), 10_000);
const asked = await waitUntil(async () => (await run.state()).pendingApprovals?.length > 0 || existsSync(join(ws, "two.txt")), 10_000);
check(asked && existsSync(join(ws, "one.txt")) && !existsSync(join(ws, "two.txt")), "full access taken away in one host: the other's next command waits for the person");

// deleted in one while the other saves
for (let i = 0; i < WORKS; i++) {
	const work = clientFor(a).session(`gone-${i}`);
	await work.run("hello");
	await waitUntil(async () => !(await work.state()).running, 8_000);
}
let saving = true;
const saves = (async () => { for (let i = 0; saving; i++) await Promise.all([0, 1, 2, 3].map((k) => post(b, "/desk/settings", { session: `busy-${i}-${k}`, mode: "plan" }))); })();
const statuses = [];
for (let i = 0; i < WORKS; i++) statuses.push((await post(a, "/desk/work", { session: `gone-${i}`, act: "delete" })).status);
saving = false;
await saves;
check(statuses.every((s) => s === 200), `${WORKS} Works deleted in one host while the other saves`);
const back = [];
for (const host of [a, b]) for (let i = 0; i < WORKS; i++) if ((await fetch(`${host.origin}/v1/sessions/gone-${i}/state`, { headers: { authorization: `Bearer ${host.token}` } })).status !== 404) back.push(i);
check(back.length === 0 && (file().deleted ?? []).length === WORKS, `none comes back in either host (back: ${back.length}; deletions kept: ${(file().deleted ?? []).length})`);
check(!existsSync(join(home, "desktop.json.lock")) && !existsSync(join(home, "preferences.json.lock")), "no lock is left behind");
for (const host of [a, b]) host.child.kill("SIGKILL");
verdict();
