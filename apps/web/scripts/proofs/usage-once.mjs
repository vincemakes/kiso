// Opening a long Work reads each run's usage once (finding #60): every usage and end-of-run frame is, byte for byte, what reading the
// run again for each frame gave. Those readings are kept here, as they were, as the reference. No browser.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { SessionStore } from "@vincemakes/kiso-runtime";
import { callNumbers, runRate, UsageIndex } from "../../dist/main/usage.js";
import { cacheRate } from "../../dist/shared/frames.js";
import { checker, clientFor, launch, scratch, waitUntil } from "./lib.mjs";

const { check, verdict } = checker("usage-once");
// the reference
const runStart = (events, seq) => { for (let i = Math.min(seq, events.length) - 1; i >= 0; i--) if (events[i].type === "terminal") return i + 1; return 0; };
const sum = (a, b) => (a === null || b === null ? null : a + b);
const fold = (a, b) => (a === null ? b : b === null ? a : { fresh: sum(a.fresh, b.fresh), output: sum(a.output, b.output), cacheRead: sum(a.cacheRead, b.cacheRead), costUsd: sum(a.costUsd, b.costUsd), known: a.known && b.known });
/** the frame of a usage event, or the totals of a terminal: its run walked from the start */
function then(events, seq, route) {
	let [settled, inFlight, calls] = [null, null, 0];
	const turn = () => ((t) => (t === null ? null : { ...t, cacheRate: cacheRate(t.fresh, t.cacheRead), calls }))(fold(settled, inFlight));
	for (let i = runStart(events, seq); i <= seq; i++) {
		const ev = events[i];
		if (ev.type === "terminal") return turn();
		if (ev.type === "stop") [settled, inFlight] = [fold(settled, inFlight), null];
		else if (ev.type === "usage") {
			if (inFlight === null) calls += 1;
			inFlight = callNumbers(route, ev);
			if (i === seq) return { seq, window: null, call: inFlight, turn: turn() };
		}
	}
}
const OUTPUT = new Set(["thinking", "text_start", "text_delta", "tool_call_start", "tool_call_end"]);
function rateThen(events, terminalSeq, output, at) {
	const start = runStart(events, terminalSeq) - 1;
	let [ms, first, last] = [0, -1, -1];
	for (let i = start + 1; i < events.length; i++) {
		const ev = events[i];
		if (ev.seq <= start || ev.seq > terminalSeq) continue;
		if (OUTPUT.has(ev.type) && first < 0) first = ev.seq;
		else if (ev.type === "usage" && first >= 0) last = ev.seq;
		if (ev.type === "stop" || ev.seq === terminalSeq) [ms, first, last] = [ms + (first >= 0 && last >= 0 ? Math.max(0, at(last) - at(first)) : 0), -1, -1];
	}
	const rate = output === null || ms < 500 ? 0 : Math.round(output / (ms / 1000));
	return rate > 0 ? rate : null;
}

// logs with every shape a run's usage takes, from a fixed seed
let seed = 60;
const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
const maybe = (p, v, w) => (rnd() < p ? v : w);
const usage = (over = {}) => ({ type: "usage", inputTokens: maybe(0.1, null, 900 + Math.floor(rnd() * 99)), outputTokens: maybe(0.1, null, 100 + Math.floor(rnd() * 99)), cacheRead: maybe(0.1, null, Math.floor(rnd() * 9000)), cacheWrite: 0, known: rnd() > 0.1, ...over });
const end = { type: "terminal", outcome: { kind: "completed" } };
const number = (events) => events.map((e, seq) => ({ ...e, seq }));
/** one run: calls reported not at all, once or twice, before or after their stop; a steer inside it; cut off (no terminal) now and then */
const run = () => [{ type: "user_input", content: "go" }, ...Array.from({ length: Math.floor(rnd() * 7) }, () => [{ type: "thinking", text: "t" }, ...maybe(0.2, [{ type: "user_input", content: "a steer" }], []), ...maybe(0.2, [], [usage()]), ...maybe(0.2, [usage()], []), ...maybe(0.1, [], [{ type: "stop", reason: "tool_use" }]), ...maybe(0.1, [usage()], []), { type: "tool_result", callId: "c", content: "ok", isError: false }]).flat(), ...maybe(0.15, [], [end])];
const LOGS = Array.from({ length: 300 }, () => number(Array.from({ length: 1 + Math.floor(rnd() * 5) }, run).flat()));
const ends = (log) => log.filter((e) => e.type === "terminal");
const at = (seq) => seq * 400 + (seq % 7) * 30;

// the rate: its run only, and the same number
const reads = (log, seq) => { let past = 0; runRate(new Proxy(log, { get: (t, k) => (Number(k) > seq + 1 && (past += 1), t[k]) }), seq, 500, at); return past; };
const long = number(Array.from({ length: 200 }, run).flat());
check(reads(long, ends(long)[0].seq) === 0, `the first run's rate reads nothing of the runs after it (${reads(long, ends(long)[0].seq)} events read past it, of ${long.length})`);
const rates = LOGS.flatMap((log) => ends(log).flatMap((e) => [null, 0, 37, 5000].map((out) => [runRate(log, e.seq, out, at), rateThen(log, e.seq, out, at)])));
check(rates.every(([a, b]) => a === b) && rates.some(([a]) => a !== null) && rates.some(([a]) => a === null), `the rate is the number it was (${rates.length} compared, ${rates.filter(([a, b]) => a !== b).length} differ, ${rates.filter(([a]) => a !== null).length} not null)`);

// the frames: an index asked as the host asks it
const R = "openai-compat";
const asked = (log) => log.filter((e) => e.type === "usage" || e.type === "terminal");
const tally = { n: 0, differ: 0, none: 0 };
const same = (index, id, log, ev, route = R) => {
	const [now, was] = [ev.type === "usage" ? index.frameAt(id, log, ev.seq, route) : index.totalsAt(id, log, ev.seq, route), then(log, ev.seq, route)];
	tally.n += 1;
	if (was === null) tally.none += 1;
	const ok = JSON.stringify(now) === JSON.stringify(was);
	if (!ok) tally.differ += 1;
	return ok;
};
const told = (label) => (check(tally.n > 0 && tally.differ === 0, `${label} (${tally.n} frames, ${tally.differ} differ, ${tally.none} with no usage)`), Object.assign(tally, { n: 0, differ: 0, none: 0 }));
const shuffled = (a) => a.map((x) => [rnd(), x]).sort((x, y) => x[0] - y[0]).map(([, x]) => x);
const index = new UsageIndex();
const keep = (id) => index.watch(id); // what is asked below is kept from one question to the next, as in the host
LOGS.forEach((log, i) => (keep(`o${i}`), asked(log).forEach((e) => same(index, `o${i}`, log, e))));
check(tally.none > 0, `some of the logs' runs reported no usage at all (${tally.none})`);
told("in the order of the log");
LOGS.forEach((log, i) => (keep(`r${i}`), shuffled(asked(log)).forEach((e) => same(index, `r${i}`, log, e))));
told("in any order, as two pages that open at once ask");
for (const [i, log] of LOGS.entries()) { keep(`g${i}`); const live = []; for (const e of log) (live.push(e), (e.type === "usage" || e.type === "terminal") && same(index, `g${i}`, live, e)); }
told("while the log grows, an event at a time");
// a Work rebuilt (another process wrote to it): the same events as new objects, and more of them; a log cut shorter; another log altogether
keep("rebuilt");
for (const [i, log] of LOGS.entries()) {
	const more = number([...structuredClone(log), ...run(), ...run()]);
	for (const l of [log, more, number(structuredClone(log).slice(0, log.length >> 1)), LOGS[(i + 1) % LOGS.length], log]) asked(l).forEach((e) => same(index, "rebuilt", l, e));
}
told("a Work rebuilt after another process wrote to it, a shorter log, another log");
const changed = number([{ type: "user_input", content: "one" }, usage(), { type: "stop", reason: "end_turn" }, end, { type: "user_input", content: "taken back" }, { ...end, outcome: { kind: "aborted" } }, { type: "user_input_replaced", replaces: 4, content: null }, { type: "user_input", content: "two" }, usage(), { type: "compacted", cleared: [] }, { type: "microcompacted", beforeSeq: 2 }, { type: "summarized", coversToSeq: 3, summary: "what was said" }, usage(), { type: "stop", reason: "end_turn" }, end]);
keep("changed");
asked(changed).forEach((e) => same(index, "changed", changed, e));
told("a Work with a line taken back and a compaction in it");
const flips = LOGS.slice(0, 50).map((log, i) => (keep(`f${i}`), ["anthropic", R, "anthropic"].every((route) => asked(log).every((e) => same(index, `f${i}`, log, e, route)))));
check(flips.every(Boolean) && LOGS.some((log) => asked(log).some((e) => JSON.stringify(then(log, e.seq, "anthropic")) !== JSON.stringify(then(log, e.seq, R)))), "the two routes price the same history differently");
told("a Work whose model is switched, and switched back");
let touched = 0;
const spy = new Proxy(long, { get: (t, k) => (Number.isInteger(Number(k)) && (touched += 1), t[k]) });
const once = new UsageIndex();
const [one, two] = [once.watch("w"), once.watch("w")];
asked(long).forEach((e) => (e.type === "usage" ? once.frameAt("w", spy, e.seq, R) : once.totalsAt("w", spy, e.seq, R)));
check(touched <= long.length + asked(long).length, `the log is read once for all of its ${asked(long).length} frames (${touched} reads of ${long.length} events)`);
one();
const during = once.size;
two();
check(during === 1 && once.size === 0, `kept while someone watches the Work, and no longer (${during}, then ${once.size})`);
// asked with nobody watching: before the first watcher, after the last, for a Work never watched
for (const id of ["w", "never"]) asked(LOGS[0]).forEach((e) => same(once, id, LOGS[0], e));
check(once.size === 0, `asked with nobody watching, it answers and keeps nothing (${once.size} kept)`);
told("with nobody watching");

// the host: a Work opened, written to by another process while it is watched, then run here
const data = scratch("usage-once");
const host = await launch({ data, workspace: scratch("usage-once-ws"), env: { KISO_WEB_MODE: "full-access" }, fauxScript: Array.from({ length: 3 }, (_, i) => ({ events: [{ type: "text_delta", text: "ok" }, { type: "usage", inputTokens: 500 + i, outputTokens: 20, cacheRead: 100, cacheWrite: 0, known: true }, { type: "stop", reason: "end_turn" }] })) });
const work = clientFor(host).session("w");
const idle = () => waitUntil(async () => ((s) => !s.running && s.highWater >= 0)(await work.state()), 15_000);
await work.run("first");
await idle();
const dir = join(data, "projects", readdirSync(join(data, "projects"))[0]);
const log = () => readFileSync(join(dir, "w.jsonl"), "utf8").trimEnd().split("\n").map((l) => JSON.parse(l).event);
/** watch from the start until every frame of the log as it is now has come */
const watch = async (act = async () => {}) => {
	const [got, ctl] = [new Map(), new AbortController()];
	const reading = (async () => { for await (const ev of work.events({ after: -1, signal: ctl.signal })) if (ev.kind === "frame" && (ev.event === "usage" || ev.event === "run_usage")) got.set(ev.data.seq, ev.data); })().catch(() => undefined);
	const all = () => waitUntil(() => asked(log()).filter((e) => then(log(), e.seq, "adapter") !== null).every((e) => got.has(e.seq)), 15_000);
	await all();
	await act();
	await all();
	ctl.abort();
	await reading;
	const events = log();
	const bad = asked(events).filter((e) => { const was = then(events, e.seq, "adapter"); const { tokPerSec: _, ...now } = got.get(e.seq) ?? {}; return JSON.stringify(now) !== JSON.stringify(was === null ? {} : e.type === "terminal" ? { seq: e.seq, ...was } : was); });
	return { n: asked(events).length, bad: bad.map((e) => e.seq) };
};
const others = async () => {
	const store = new SessionStore(dir);
	let seq = log().length;
	for (const e of [...run(), usage(), { type: "stop", reason: "end_turn" }, end].filter((x, i, a) => x.type !== "terminal" || i === a.length - 1)) await store.append("w", "other", { ...e, seq: seq++, ...(e.type === "user_input" ? { source: "user" } : {}) });
	await store.closeAll();
};
const first = await watch(others);
check(first.bad.length === 0 && first.n > 2, `the host's frames, with another process's run written while the Work is watched (${first.n} frames, wrong: ${first.bad})`);
const second = await watch(async () => (await work.run("second"), await idle()));
check(second.bad.length === 0 && second.n > first.n, `and then a run of its own (${second.n} frames, wrong: ${second.bad})`);
host.child.kill("SIGTERM");
verdict();
process.exit(process.exitCode ?? 0);
