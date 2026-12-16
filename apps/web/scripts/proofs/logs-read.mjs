// What the host reads of its folder's logs: at its start only the end of each (whether a run was left open); and a log that cannot be
// read is named once, never a failed start. No browser.
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SessionStore } from "@vincemakes/kiso-runtime";
import { createSessionService } from "@vincemakes/kiso-server";
import { openRunsOf } from "../../dist/main/logs.js";
import { checker, clientFor, launch, scratch, waitUntil } from "./lib.mjs";

const { check, verdict } = checker("logs-read");
const faux = [{ events: [{ type: "text_delta", text: "ok" }, { type: "stop", reason: "end_turn" }] }];
const [data, ws] = [scratch("lr-data"), scratch("lr-ws")];
const write = (dir, id, events) => writeFileSync(join(dir, `${id}.jsonl`), events.map(([runId, e], seq) => JSON.stringify({ runId, ts: 1.7e12 + seq, event: { ...e, seq } })).join("\n") + "\n");
const done = { type: "terminal", outcome: { kind: "completed" } };
const work = (title) => [["r1", { type: "user_input", content: title }], ["r1", { type: "text_delta", text: "Done." }], ["r1", { type: "stop", reason: "end_turn" }], ["r1", done]];
const start = () => launch({ data, workspace: ws, fauxScript: faux });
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
await stop(host);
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
verdict();
process.exit(process.exitCode ?? 0);
