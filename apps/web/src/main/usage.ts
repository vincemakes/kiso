import { canonicalizeUsage } from "@vincemakes/kiso-runtime";
import type { Event } from "@vincemakes/kiso-core";
import { cacheRate, type UsageFrame, type UsageNumbers } from "../shared/frames.js";

/**
 * The run's usage, read off the durable log — `usage` is not on the wire.
 *
 * The same two rules the terminal's ledger states (apps/cli chat.ts,
 * turnUsageLedger): a CALL is its LATEST report (a gateway may report one
 * request twice), a RUN is the sum over its calls, and an unmeasured term
 * makes the sum unmeasured. `stop` ends a call; `terminal` ends the run.
 * The input is the canonical FRESH count, so the cache rate
 * cache / (fresh + cache) can never pass 100%.
 */

const sum = (a: number | null, b: number | null): number | null => (a === null || b === null ? null : a + b);

function fold(a: UsageNumbers | null, b: UsageNumbers | null): UsageNumbers | null {
	if (a === null) return b;
	if (b === null) return a;
	return { fresh: sum(a.fresh, b.fresh), output: sum(a.output, b.output), cacheRead: sum(a.cacheRead, b.cacheRead), costUsd: sum(a.costUsd, b.costUsd), known: a.known && b.known };
}

/** One durable usage event as numbers; `route` is the adapter identity the
 *  canonical mapping keys on ("openai-compat", "anthropic", "adapter"). */
export function callNumbers(route: string, ev: Extract<Event, { type: "usage" }>): UsageNumbers {
	const c = canonicalizeUsage(route, ev);
	return { fresh: c.input, output: c.output, cacheRead: ev.cacheRead === null ? null : c.cacheRead, costUsd: c.costUsd, known: ev.known };
}

/** Where the run holding `seq` starts: just after the terminal before it, found by walking back (a run, not the log). The log's seq is its index. */
function runStartBefore(events: readonly Event[], seq: number): number {
	for (let i = Math.min(seq, events.length) - 1; i >= 0; i--) if (events[i]!.type === "terminal") return i + 1;
	return 0;
}

interface Run {
	/** the calls that have stopped, and the latest report of the one that has not */
	settled: UsageNumbers | null;
	inFlight: UsageNumbers | null;
	calls: number;
}
const newRun = (): Run => ({ settled: null, inFlight: null, calls: 0 });

interface Read extends Run {
	readonly route: string;
	/** how many events of the log are read, and the last of them: another object there is another log, or this one read afresh */
	upTo: number;
	last: Event | undefined;
	readonly frames: Map<number, UsageFrame>;
	readonly totals: Map<number, UsageFrame["turn"] | null>;
}

const turnOf = (run: Run): UsageFrame["turn"] | null => {
	const turn = fold(run.settled, run.inFlight);
	return turn === null ? null : { ...turn, cacheRate: cacheRate(turn.fresh, turn.cacheRead), calls: run.calls };
};

/**
 * The usage frames of the Works being watched, each log read once and then only where it has grown (finding #60: an open walked a run
 * again for every usage report in it). Read from the start again when the log is another one (shorter, or a session rebuilt because
 * another process wrote to it) and when the Work's route is (its history is priced on the route it has now). Kept only while someone
 * watches the Work.
 */
export class UsageIndex {
	readonly #reads = new Map<string, Read>();
	readonly #watchers = new Map<string, number>();

	/** Someone watches the Work; what is returned ends that. With its last watcher gone nothing of it is kept. */
	watch(sessionId: string): () => void {
		this.#watchers.set(sessionId, (this.#watchers.get(sessionId) ?? 0) + 1);
		return () => {
			const left = (this.#watchers.get(sessionId) ?? 1) - 1;
			if (left > 0) return void this.#watchers.set(sessionId, left);
			this.#watchers.delete(sessionId);
			this.#reads.delete(sessionId);
		};
	}

	/** The frame for the usage event at `seq`: the call, and the run so far. */
	frameAt(sessionId: string, events: readonly Event[], seq: number, route: string): UsageFrame | null {
		return this.#read(sessionId, events, route).frames.get(seq) ?? null;
	}

	/** The run that ended at the terminal `seq`: its totals. */
	totalsAt(sessionId: string, events: readonly Event[], seq: number, route: string): UsageFrame["turn"] | null {
		return this.#read(sessionId, events, route).totals.get(seq) ?? null;
	}

	/** How many Works are kept. */
	get size(): number {
		return this.#reads.size;
	}

	#read(sessionId: string, events: readonly Event[], route: string): Read {
		let read = this.#reads.get(sessionId);
		if (read === undefined || read.route !== route || read.upTo > events.length || read.last !== events[read.upTo - 1]) {
			read = { route, upTo: 0, last: undefined, frames: new Map(), totals: new Map(), ...newRun() };
			if (this.#watchers.has(sessionId)) this.#reads.set(sessionId, read); // asked with nobody watching, it answers and is let go
		}
		for (; read.upTo < events.length; read.upTo++) {
			const ev = (read.last = events[read.upTo]!);
			if (ev.type === "stop") {
				read.settled = fold(read.settled, read.inFlight);
				read.inFlight = null;
			} else if (ev.type === "usage") {
				if (read.inFlight === null) read.calls += 1;
				read.inFlight = callNumbers(route, ev);
				read.frames.set(ev.seq, { seq: ev.seq, window: null, call: read.inFlight, turn: turnOf(read)! });
			} else if (ev.type === "terminal") {
				read.totals.set(ev.seq, turnOf(read));
				Object.assign(read, newRun());
			}
		}
		return read;
	}
}

const CALL_OUTPUT = new Set(["thinking", "text_start", "text_delta", "tool_call_start", "tool_call_end"]);

/** The run's decode rate as the terminal times one call (TPS-1), summed: each call from its first output event to its last usage
 *  report (tool time falls between calls), output over the summed time; null under 0.5 s or with no output ("0 tok/s" is no measurement). */
export function runRate(events: readonly Event[], terminalSeq: number, output: number | null, at: (seq: number) => number): number | null {
	const start = runStartBefore(events, terminalSeq) - 1;
	let [ms, first, last] = [0, -1, -1];
	for (let i = start + 1; i < events.length; i++) {
		const ev = events[i]!;
		if (ev.seq > terminalSeq) break; // its run only, not the rest of the log (finding #60)
		if (CALL_OUTPUT.has(ev.type) && first < 0) first = ev.seq;
		else if (ev.type === "usage" && first >= 0) last = ev.seq;
		if (ev.type === "stop" || ev.seq === terminalSeq) [ms, first, last] = [ms + (first >= 0 && last >= 0 ? Math.max(0, at(last) - at(first)) : 0), -1, -1];
	}
	const rate = output === null || ms < 500 ? 0 : Math.round(output / (ms / 1000));
	return rate > 0 ? rate : null;
}
