// What the host reads of its folder's logs: at its start only the end of each (whether a run was left open), for the list only the logs
// that changed since the last one; and a log that cannot be read is named once and costs its own row, never the start or the list. No browser.
import { appendFileSync, readFileSync, readdirSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { Worker } from "node:worker_threads";
import { SessionStore } from "@vincemakes/kiso-runtime";
import { createSessionService } from "@vincemakes/kiso-server";
import { openRunsOf } from "../../dist/main/logs.js";
import { checker, clientFor, launch, scratch, waitUntil } from "./lib.mjs";

const { check, verdict } = checker("logs-read");
const faux = [{ events: [{ type: "tool_call_end", callId: "l", name: "list_sessions", input: {} }, { type: "stop", reason: "tool_use" }] }, { events: [{ type: "text_delta", text: "ok" }, { type: "stop", reason: "end_turn" }] }];
const [data, ws] = [scratch("lr-data"), scratch("lr-ws")];
const write = (dir, id, events) => writeFileSync(join(dir, `${id}.jsonl`), events.map(([runId, e], seq) => JSON.stringify({ runId, ts: 1.7e12 + seq, event: { ...e, seq } })).join("\n") + "\n");
const done = { type: "terminal", outcome: { kind: "completed" } };
const work = (title) => [["r1", { type: "user_input", content: title }], ["r1", { type: "text_delta", text: "Done." }], ["r1", { type: "stop", reason: "end_turn" }], ["r1", done]];
const start = (script = faux.slice(1)) => launch({ data, workspace: ws, fauxScript: script, env: { KISO_WEB_SESSIONS: "on", KISO_WEB_MODE: "full-access" } });
const list = async (host, fresh = "") => {
	const get = () => fetch(`${host.origin}/desk/history?fresh=${fresh}`, { headers: { authorization: `Bearer ${host.token}` } }).then((r) => r.json());
	await get();
	await waitUntil(async () => !(await get()).scanning, 10_000, 20);
	return get();
};
const stop = async (host) => (host.child.kill("SIGTERM"), await new Promise((r) => (host.child.exitCode !== null || host.child.signalCode !== null ? r() : host.child.once("exit", r))));

// one damaged log among five
const first = await start();
await clientFor(first).session("w1").run("Work one");
await waitUntil(async () => !(await clientFor(first).session("w1").state()).running);
await stop(first);
const key = readdirSync(join(data, "projects"))[0];
const dir = join(data, "projects", key);
for (const n of ["two", "three", "four", "five"]) write(dir, `w-${n}`, work(`Work ${n}`));
const damaged = join(dir, "w-three.jsonl");
const good = readFileSync(damaged, "utf8");
writeFileSync(damaged, good.split("\n").with(1, '{"broken":true}').join("\n"));
const host = await start().catch((e) => (check(false, `the host starts with a damaged log in its folder (${e.message.trim().slice(0, 120)})`), verdict(), process.exit(1)));
check(true, "the host starts with a damaged log in its folder");
check(host.openRuns.length === 0, "no run is open");
const shown = async (on = host) => (await list(on, key)).works.map((w) => (w.unreadable !== undefined ? `(${w.title})` : w.title)).sort().join();
check((await shown()) === "(w-three),Work five,Work four,Work one,Work two", `the four others are listed, and the damaged one as a Work that cannot be read (${await shown()})`);
// it changes and still cannot be read; the host is asked again and again
for (let i = 0; i < 2; i++) (appendFileSync(damaged, "{}\n"), await shown());
check(host.said().split(damaged).length === 2, `it is named once, not at every list (${host.said().trim()})`);
// seen at once: a name, a line taken back, another process's run, a file put in place of one with an older time, one gone, one repaired
const line = (id, events) => { const n = readFileSync(join(dir, `${id}.jsonl`), "utf8").trimEnd().split("\n").length; appendFileSync(join(dir, `${id}.jsonl`), events.map(([runId, e], i) => JSON.stringify({ runId, ts: 1.7e12, event: { ...e, seq: n + i } })).join("\n") + "\n"); };
writeFileSync(join(dir, "w-two.meta.json"), JSON.stringify({ name: "A name of its own" }));
check((await shown()).includes("A name of its own"), "a rename shows in the next list");
line("w-four", [["r1", { type: "user_input_replaced", replaces: 0, content: null }], ["r2", { type: "user_input", content: "Asked instead" }], ["r2", done]]);
check((await shown()).includes("Asked instead") && !(await shown()).includes("Work four"), "so does a line taken back, and what was asked after it");
const other = new SessionStore(dir);
await other.append("w-five", "r9", { seq: 4, type: "user_input", content: "from another process", source: "user" });
await other.closeAll();
check((await list(host, key)).works.find((w) => w.id === "w-five").runs === 2, "so does another process's run");
const five = join(dir, "w-five.jsonl");
utimesSync(five, 1.7e9, 1.7e9); // a whole second, so the two times are really one
await shown();
const before = statSync(five);
writeFileSync(join(dir, "put"), readFileSync(five, "utf8").replace("Work five", "Work FIVE"));
utimesSync(join(dir, "put"), 1.7e9, 1.7e9);
renameSync(join(dir, "put"), five);
check(statSync(five).size === before.size && statSync(five).mtimeMs === before.mtimeMs && (await shown()).includes("Work FIVE"), "so does another log of the same size and time in its place");
rmSync(join(dir, "w-two.jsonl"));
writeFileSync(damaged, good);
check((await shown()) === "Asked instead,Work FIVE,Work one,Work three", `and one that is gone, and one repaired (${await shown()})`);
writeFileSync(damaged, good.split("\n").with(1, '{"broken":true}').join("\n"));
await stop(host);
// what a model is told of the other Works is as before: none that cannot be read
// its answer comes a moment after the tool's result, as on a slow machine: the run is still open when the result is in the log
const teller = await start([faux[0], { events: [{ type: "delay", ms: 1500 }, ...faux[1].events] }]);
await clientFor(teller).session("w1").run("Which others?");
const answer = () => readFileSync(join(dir, "w1.jsonl"), "utf8").trimEnd().split("\n").map((l) => JSON.parse(l).event).find((e) => e.type === "tool_result")?.content;
await waitUntil(() => answer() !== undefined, 10_000);
check(String(answer()).includes("Work FIVE") && !String(answer()).includes("w-three"), `list_sessions names the Works that can be read (${String(answer()).split("\n").length - 1})`);
await waitUntil(async () => !(await clientFor(teller).session("w1").state()).running); // stopped only once its run has ended, or READY below finds it open
await stop(teller);
// its end damaged too, and a run left open in another
writeFileSync(damaged, `${good}{"broken":true}\n`);
write(dir, "w-five", work("Work five").slice(0, -1));
const again = await start();
check(JSON.stringify(again.openRuns) === JSON.stringify([{ sessionId: "w-five", runId: "r1" }]), `READY names the run left open (${JSON.stringify(again.openRuns)})`);
await waitUntil(() => again.said().includes(damaged), 2000);
check(again.said().split(damaged).length === 2, `the log it could not read is named, once (${again.said().trim()})`);
await stop(again);

// the end of a log says what the runtime's own reading of all of it says, on logs of every shape the runtime writes
let seed = 61;
const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
const gen = scratch("lr-gen");
const store = new SessionStore(gen);
for (let k = 0; k < 400; k++) {
	const runs = Array.from({ length: 1 + Math.floor(rnd() * 4) }, (_, r) => `r${r}`);
	// long lines, so the last run often begins before the first piece read; records of a run after its terminal; a torn last line
	const log = runs.flatMap((run, r) => [[run, { type: "user_input", content: "go" }], ...Array.from({ length: Math.floor(rnd() * 12) }, () => [run, { type: "text_delta", text: "\u00e9".repeat(rnd() < 0.1 ? 50_000 : 30) }]), ...(r < runs.length - 1 || rnd() < 0.6 ? [[run, done], ...(rnd() < 0.2 ? [[run, { type: "compacted", cleared: [] }]] : [])] : [])]);
	write(gen, `g${k}`, log);
	const path = join(gen, `g${k}.jsonl`);
	if (rnd() < 0.3) writeFileSync(path, `${readFileSync(path, "utf8")}{"runId":"torn","ts":1,"event":{"type":"text`);
}
const whole = createSessionService({ store, open: () => Promise.reject(new Error("nothing is opened here")) }).openRuns();
check(whole.length > 50 && whole.length < 350 && JSON.stringify(openRunsOf(store)) === JSON.stringify(whole), `400 logs: their ends alone say the same open runs as the whole logs (${whole.length} with one)`);

// a failure that passes and leaves the log as it was (too many open files, a disk away for a moment): asked again at the next list
const [failing, failer] = [join(scratch("lr-fail"), "failing"), join(scratch("lr-fail"), "failer.mjs")];
writeFileSync(failer, `import fs from "node:fs"; import { syncBuiltinESMExports } from "node:module"; import { isMainThread } from "node:worker_threads"; const open = fs.openSync; fs.openSync = (p, ...a) => { if (!isMainThread && String(p).endsWith("w-four.jsonl") && fs.existsSync(${JSON.stringify(failing)})) throw Object.assign(new Error("EMFILE: too many open files"), { code: "EMFILE" }); return open(p, ...a); }; syncBuiltinESMExports();`);
writeFileSync(failing, "");
const busy = await launch({ data, workspace: ws, fauxScript: faux.slice(1), env: { NODE_OPTIONS: `--import ${failer}` } });
check((await shown(busy)).includes("(w-four)"), `a log that cannot be opened for a moment says so (${await shown(busy)})`);
rmSync(failing);
check(await waitUntil(async () => (await shown(busy)).includes("Asked instead"), 12_000), `and is read once it can be, though nothing in the folder changed (${await shown(busy)})`);
check(busy.said().split("w-four.jsonl").length === 2 && busy.said().split("w-three.jsonl").length === 2, "each is named once");
await stop(busy);

// the list's worker, with what it opens written down: its rows are the runtime's own list, and only a changed log is read for them
const folder = scratch("lr-list");
for (let i = 0; i < 8; i++) write(folder, `l${i}`, [...work(`Task ${i}`), ...(i % 3 === 0 ? [["r2", { type: "user_input", content: "more" }], ["r2", done]] : [])]);
writeFileSync(join(folder, "l1.meta.json"), JSON.stringify({ name: "Named", forkedFrom: { session: "l0", afterSeq: 3, at: 1, title: "Task 0" } }));
writeFileSync(join(folder, "l2.meta.json"), JSON.stringify({ startedBy: "key/l0" }));
writeFileSync(join(folder, "empty.jsonl"), "");
const [opened, tracer] = [join(scratch("lr-trace"), "opened"), join(scratch("lr-trace"), "tracer.mjs")];
writeFileSync(tracer, `import fs from "node:fs"; import { syncBuiltinESMExports } from "node:module"; const open = fs.openSync; fs.openSync = (p, ...a) => (String(p).endsWith(".jsonl") && fs.appendFileSync(${JSON.stringify(opened)}, p + "\\n"), open(p, ...a)); syncBuiltinESMExports();`);
const worker = new Worker(new URL("../../dist/main/history-worker.js", import.meta.url), { execArgv: ["--import", tracer] });
const pass = async () => {
	writeFileSync(opened, "");
	const { metas } = await new Promise((r) => (worker.once("message", r), worker.postMessage({ dir: folder })));
	const byId = (rows) => JSON.stringify([...rows].sort((x, y) => x.id.localeCompare(y.id)).map((m) => Object.fromEntries(Object.entries(m).sort())));
	return { same: byId(metas) === byId(new SessionStore(folder).list()), read: readFileSync(opened, "utf8").split("\n").filter((l) => l !== "").map((p) => basename(p, ".jsonl")).sort().join() };
};
const file = (id) => join(folder, `${id}.jsonl`);
const steps = [
	["the first list", () => {}, "empty,l0,l1,l2,l3,l4,l5,l6,l7"],
	["nothing changed", () => {}, ""],
	["one grew", () => appendFileSync(file("l4"), `${JSON.stringify({ runId: "r3", ts: 1.8e12, event: { type: "user_input", content: "again", seq: 4 } })}\n`), "l4"],
	["one was renamed", () => writeFileSync(join(folder, "l5.meta.json"), JSON.stringify({ name: "Five" })), "l5"],
	["one shrank", () => writeFileSync(file("l0"), `${readFileSync(file("l0"), "utf8").split("\n").slice(0, 4).join("\n")}\n`), "l0"],
	["one was replaced", () => (write(folder, "put", work("Another")), renameSync(file("put"), file("l3"))), "l3"],
	["one was deleted", () => rmSync(file("l6")), ""],
	["and came back as another", () => write(folder, "l6", work("Task 6, anew")), "l6"],
];
for (const [what, change, want] of steps) {
	change();
	const { same, read } = await pass();
	check(same && read === want, `${what}: the runtime's own list, reading ${read === "" ? "no log" : read} (${same}, ${want === read})`);
}
await worker.terminate();
verdict();
process.exit(process.exitCode ?? 0);
