// Opening a long Work reads each run's usage once (finding #60): every usage and end-of-run frame is, byte for byte, what reading the
// run again for each frame gave. Those readings are kept here, as they were, as the reference. No browser.
import { runRate } from "../../dist/main/usage.js";
import { checker } from "./lib.mjs";

const { check, verdict } = checker("usage-once");
// the reference
const runStart = (events, seq) => { for (let i = Math.min(seq, events.length) - 1; i >= 0; i--) if (events[i].type === "terminal") return i + 1; return 0; };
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
verdict();
