/**
 * A log read in pieces is the log read whole.
 *
 * `load` used to read the file into one buffer, decode it into one string and parse that. It now reads pieces, so the peak
 * memory is not several copies of the log. The old parser is the ORACLE here: for the same bytes the two must give the same
 * records and the same committed size, or the same error class with the same message (the message holds the position).
 */

import { spawn } from "node:child_process";
import { appendFileSync, mkdtempSync, readdirSync, readFileSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { isKisoEvent, type Event } from "@vincemakes/kiso-core";
import { parseCommitted, readCommitted, SessionStore, StoreCorruptionError, UnsupportedLogVersionError, type StoreRecord } from "../src/store.js";

// what happens to the file between two reads of one load, and which descriptors are open
const during = vi.hoisted(() => ({ read: null as null | ((n: number, bytes: number) => void), reads: 0, open: new Set<number>() }));
vi.mock("node:fs", async (original) => {
	const fs = await original<typeof import("node:fs")>();
	return {
		...fs,
		openSync: (...a: Parameters<typeof fs.openSync>) => { const fd = fs.openSync(...a); during.open.add(fd); return fd; },
		closeSync: (fd: number) => { during.open.delete(fd); fs.closeSync(fd); },
		readSync: ((...a: Parameters<typeof fs.readSync>) => { const n = fs.readSync(...a); during.read?.(++during.reads, n); return n; }) as typeof fs.readSync,
	};
});
afterEach(() => { during.read = null; during.reads = 0; });

// ── the oracle ──────────────────────────────────────────────────────────
// COPIED UNCHANGED from store.ts as it was at 8f3b3322, and never to be "fixed", tidied or brought up to date: it is the record
// of what opening a log did. If kiso is ever meant to read a log differently, say so in a case of its own, beside this copy.
// (A new event type is the one thing to add to its table: the copy must know the types the runtime knows.)
const KNOWN_EVENT_TYPES: Readonly<Record<Event["type"], true>> = {
	assistant_start: true, assistant_end: true, text_start: true, text_delta: true, text_end: true, tool_call_start: true, tool_call_input_delta: true,
	tool_call_end: true, tool_result: true, thinking: true, stop: true, usage: true, user_input: true, compacted: true,
	tool_execution_started: true, tool_execution_succeeded: true, tool_execution_failed: true, tool_execution_resolved: true,
	permission_requested: true, permission_decided: true, permission_expired: true, uncertain_pending: true, microcompacted: true,
	summarized: true, context_records: true, context_reprojected: true, model_output_abandoned: true, user_input_replaced: true, terminal: true,
};

function unknownEventType(v: unknown): string | null {
	if (typeof v !== "object" || v === null) return null;
	const r = v as Record<string, unknown>;
	if (typeof r.runId !== "string" || typeof r.ts !== "number" || typeof r.event !== "object" || r.event === null) return null;
	const t = (r.event as Record<string, unknown>).type;
	return typeof t === "string" && !Object.hasOwn(KNOWN_EVENT_TYPES, t) ? t : null;
}

function isRecord(value: unknown): value is StoreRecord {
	if (typeof value !== "object" || value === null) return false;
	const v = value as Record<string, unknown>;
	return typeof v.runId === "string" && typeof v.ts === "number" && isKisoEvent(v.event);
}

function oldParse(raw: string): StoreRecord[] {
	const lines = raw.split("\n");
	const nonEmpty: number[] = [];
	for (let i = 0; i < lines.length; i++) {
		if (lines[i] !== "") nonEmpty.push(i);
	}
	// round 2: a line WITHOUT a trailing newline is NOT committed — whether
	// or not it happens to parse. load and append must agree: append's
	// torn-tail repair truncates exactly what load refuses to return.
	const tolerantTail = !raw.endsWith("\n");
	const records: StoreRecord[] = [];
	for (let k = 0; k < nonEmpty.length; k++) {
		const line = lines[nonEmpty[k]!]!;
		const isLast = k === nonEmpty.length - 1;
		if (isLast && tolerantTail) break; // uncommitted — drop it
		let parsed: unknown;
		try {
			parsed = JSON.parse(line);
		} catch {
			throw new StoreCorruptionError(`line ${nonEmpty[k]! + 1} is not JSON`);
		}
		if (!isRecord(parsed)) {
			const unknown = unknownEventType(parsed);
			if (unknown !== null) throw new UnsupportedLogVersionError(unknown, nonEmpty[k]! + 1);
			throw new StoreCorruptionError(`line ${nonEmpty[k]! + 1} is not a session record`);
		}
		records.push(parsed);
	}

	for (let i = 0; i < records.length; i++) {
		const seq = records[i]!.event.seq;
		if (seq !== i) {
			throw new StoreCorruptionError(`seq discontinuity: expected ${i}, got ${seq}`);
		}
	}
	return records;
}

function oldLoad(raw: Buffer): { records: StoreRecord[]; committed: number } {
	return { records: oldParse(raw.toString("utf8")), committed: raw.lastIndexOf(0x0a) + 1 };
}
// ────────────────────────────────────────────────────────────────────────

const outcome = (read: () => unknown): unknown => {
	try {
		return read();
	} catch (err) {
		return { name: (err as Error).name, message: (err as Error).message, type: (err as { eventType?: string }).eventType };
	}
};

/** Read `raw` in pieces of `size`, or of the sizes `next` gives. */
const inPieces = (raw: Buffer, size: number, next: () => number = () => size) => {
	const end = raw.lastIndexOf(0x0a) + 1;
	return readCommitted((into, at) => raw.copy(into, 0, at, Math.min(end, at + Math.max(1, Math.min(into.length, next())))), end, size);
};

/** A small seeded generator, so a failure can be run again. */
const seeded = (seed: number) => {
	let s = seed;
	return (below: number): number => ((s = (s * 1103515245 + 12345) % 2147483648), s % below);
};
const SEED = Number(process.env.PIECES_SEED ?? Date.now() % 1_000_000);

function same(raw: Buffer, label: string, sizes: readonly number[] = [1, 7, 64 * 1024, 1024 * 1024]): void {
	const old = outcome(() => oldLoad(raw));
	for (const size of sizes) expect(outcome(() => inPieces(raw, size)), `${label}, pieces of ${size}`).toEqual(old);
	const rnd = seeded(SEED);
	expect(outcome(() => inPieces(raw, 512, () => 1 + rnd(512))), `${label}, random pieces, PIECES_SEED=${SEED}`).toEqual(old);
	expect(outcome(() => parseCommitted(raw.toString("utf8"))), `${label}, parseCommitted`).toEqual(outcome(() => oldParse(raw.toString("utf8"))));
}

const ev = (seq: number, event: Record<string, unknown> = { type: "text_delta", text: `t${seq}` }) => JSON.stringify({ runId: "r", ts: 1000 + seq, event: { seq, ...event } });
const log = (...lines: string[]) => Buffer.from(lines.map((l) => `${l}\n`).join(""));
const wide = (seq: number) => ev(seq, { type: "text_delta", text: "caf\u00e9 \u7f13\u5b58 \ud83d\ude80 \u2014 ".repeat(6) });

const CASES: Readonly<Record<string, Buffer>> = {
	"an empty file": Buffer.alloc(0),
	"one newline": Buffer.from("\n"),
	"one record": log(ev(0)),
	"one record, no newline": Buffer.from(ev(0)),
	"garbage, no newline": Buffer.from("garb"),
	"a torn last line": Buffer.concat([log(ev(0), ev(1)), Buffer.from(ev(2).slice(0, 20))]),
	"a last line whole but without its newline": Buffer.concat([log(ev(0), ev(1)), Buffer.from(ev(2))]),
	"garbage in the middle": log(ev(0), "garbage", ev(2)),
	"garbage last, with its newline": log(ev(0), ev(1), "garbage"),
	"JSON that is no record": log(ev(0), "{\"a\":1}", ev(2)),
	"a seq gap": log(ev(0), ev(2), ev(3)),
	"a seq gap, then garbage: the garbage is named": log(ev(0), ev(2), ev(3), "garbage"),
	"a seq gap, then a newer kiso's event": log(ev(0), ev(5), ev(6, { type: "from_the_future" })),
	"two gaps: the first is named": log(ev(0), ev(2), ev(9)),
	"a newer kiso's event": log(ev(0), ev(1, { type: "from_the_future" }), ev(2)),
	"empty lines count in the position": log("", ev(0), "", "", "garbage"),
	"empty lines are skipped": log("", ev(0), "", ev(1), ""),
	"CRLF": Buffer.from(`${ev(0)}\r\n${ev(1)}\r\n`),
	"a line of only CR": Buffer.from(`${ev(0)}\n\r\n${ev(1)}\n`),
	"a byte-order mark": Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), log(ev(0))]),
	"characters of two, three and four bytes": log(wide(0), wide(1), wide(2)),
	"bytes that are not UTF-8": Buffer.concat([Buffer.from(`${ev(0).slice(0, -3)}`), Buffer.from([0xff, 0xe7, 0xbc]), Buffer.from("\"}}\n"), log(ev(1))]),
	"a record larger than a piece": log(ev(0), ev(1, { type: "text_delta", text: "\u7f13x".repeat(400_000) }), ev(2)),
};

describe("read in pieces, a log gives what it gave whole", () => {
	for (const [name, raw] of Object.entries(CASES)) {
		it(name, () => {
			// a piece of one byte over the megabyte-long record says nothing the others do not
			same(raw, name, raw.length > 1_000_000 ? [997, 64 * 1024, 1024 * 1024] : undefined);
		});
	}

	it("the cases cover both kinds of error, and records", () => {
		const seen = new Set(Object.values(CASES).map((raw) => (outcome(() => oldLoad(raw)) as { name?: string }).name));
		expect(seen).toEqual(new Set([undefined, "StoreCorruptionError", "UnsupportedLogVersionError"]));
		expect(() => inPieces(CASES["a seq gap"]!, 7)).toThrow(StoreCorruptionError);
		expect(() => inPieces(CASES["a newer kiso's event"]!, 7)).toThrow(UnsupportedLogVersionError);
	});

	it("a log cut at every byte", () => {
		const raw = log(ev(0), wide(1), "", ev(2));
		for (let cut = 0; cut <= raw.length; cut++) same(raw.subarray(0, cut), `cut at ${cut}`, [1, 7, 64]);
	});

	it("a log with bytes changed at random", () => {
		const rnd = seeded(SEED);
		const whole = log(...Array.from({ length: 12 }, (_, i) => (i % 3 === 0 ? wide(i) : ev(i))));
		for (let round = 0; round < 400; round++) {
			const raw = Buffer.from(whole);
			for (let k = 0; k <= rnd(3); k++) raw[rnd(raw.length)] = [0x0a, 0x0d, 0x00, 0xff, 0x22, 0x7b, rnd(256)][rnd(7)]!;
			same(raw, `round ${round}`, [7, 64]);
		}
	});

	it("the logs of older versions", () => {
		const dir = join(dirname(fileURLToPath(import.meta.url)), "fixtures", "sessions");
		const files = readdirSync(dir).filter((f) => f.endsWith(".jsonl"));
		expect(files.length).toBeGreaterThan(5);
		for (const f of files) same(readFileSync(join(dir, f)), f, [61, 4096, 1024 * 1024]);
	});

	it("a log whose writer was killed with SIGKILL", async () => {
		const root = mkdtempSync(join(tmpdir(), "kiso-pk-"));
		const path = join(root, "s.jsonl");
		// 5-byte writes, so the kill lands inside a record
		const script = `const fs=require("fs");const fd=fs.openSync(${JSON.stringify(path)},"a");for(let s=0;;s++){const l=JSON.stringify({runId:"r",ts:s,event:{seq:s,type:"text_delta",text:"\u7f13\u5b58 "+s}})+"\\n";const b=Buffer.from(l);for(let i=0;i<b.length;i+=5)fs.writeSync(fd,b.subarray(i,i+5));}`;
		const child = spawn(process.execPath, ["-e", script], { stdio: "ignore" });
		await vi.waitFor(() => expect(readFileSync(path).length).toBeGreaterThan(20_000), 10_000);
		child.kill("SIGKILL");
		await new Promise((r) => child.once("exit", r));
		const raw = readFileSync(path);
		same(raw, "killed writer", [7, 997, 64 * 1024]);
		expect(new SessionStore(root).load("s")).toEqual(oldLoad(raw).records);
	}, 30_000);
});

describe("load, while the file changes under it", () => {
	const MB = 1024 * 1024;
	/** Enough records for three pieces, and a torn tail when asked for. */
	const world = (torn = "") => {
		const root = mkdtempSync(join(tmpdir(), "kiso-pw-"));
		const path = join(root, "s.jsonl");
		const pad = "x".repeat(4000);
		const line = (seq: number): string => `${ev(seq, { type: "text_delta", text: `${seq} ${pad}` })}\n`;
		const count = Math.ceil((2.5 * MB) / line(100).length);
		writeFileSync(path, Array.from({ length: count }, (_, i) => line(i)).join("") + torn);
		return { store: new SessionStore(root), path, line, count };
	};

	it("records appended by another process during the read wait for the next load", () => {
		const { store, path, line, count } = world();
		during.read = (n) => void (n === 3 && appendFileSync(path, line(count) + line(count + 1)));
		expect(store.load("s")).toHaveLength(count);
		expect(during.reads).toBeGreaterThan(3); // the append came between two pieces
		during.read = null;
		expect(store.load("s")).toHaveLength(count + 2);
	});

	it("a torn tail repaired and written over during the read never joins two records' halves", () => {
		const { store, path, line, count } = world();
		const committed = readFileSync(path).length;
		// the tail crosses a piece's edge: its first half would be read before the repair, and the other process's bytes after it
		appendFileSync(path, ev(count, { type: "text_delta", text: "y".repeat(1.5 * MB) }).slice(0, -9));
		let pieces = 0;
		during.read = (_n, bytes) => {
			if (bytes <= 64 * 1024 || ++pieces < 3) return; // 64 KB: the look for the last newline
			during.read = null;
			truncateSync(path, committed);
			appendFileSync(path, Array.from({ length: 600 }, (_, i) => line(count + i)).join(""));
		};
		const got = store.load("s");
		expect(pieces).toBe(3);
		expect(got.filter((r) => /y.*x/.test((r.event as { text: string }).text)).length, "records made of two halves").toBe(0);
		expect(got).toHaveLength(count);
		expect(store.load("s")).toHaveLength(count + 600);
	});

	it("a file cut short during the read gives the records before the cut, as one whole read did", () => {
		const { store, path, line } = world();
		const keep = Array.from({ length: 300 }, (_, i) => line(i)).join("").length; // in the second piece
		during.read = (n) => void (n === 2 && truncateSync(path, keep + 9));
		expect(store.load("s")).toHaveLength(300);
		during.read = null;
		expect(store.load("s")).toHaveLength(300);
	});

	it("a throw leaves no descriptor open, and the next load reads again", () => {
		const { store, path, line, count } = world();
		const before = new Set(during.open);
		writeFileSync(path, `${line(0)}garbage\n${line(2)}`);
		expect(() => store.load("s")).toThrow(/line 2 is not JSON/);
		expect(during.open).toEqual(before);
		writeFileSync(path, Array.from({ length: count }, (_, i) => line(i)).join(""));
		expect(store.load("s")).toHaveLength(count);
		expect(during.open).toEqual(before);
	});

	it("a log longer than the longest string opens (it could not before)", () => {
		const { store, path, count } = world();
		const raw = readFileSync(path);
		// the engine's own limit is about 512 MB; here it is 2 MB
		const real = Buffer.prototype.toString;
		const limited = vi.spyOn(Buffer.prototype, "toString").mockImplementation(function (this: Buffer, ...args) {
			const out = real.apply(this, args as never);
			if (out.length > 2 * MB) throw new RangeError("Cannot create a string longer than the limit");
			return out;
		});
		try {
			expect(() => oldLoad(raw)).toThrow(/longer than the limit/);
			expect(store.load("s").length).toBe(count);
		} finally {
			limited.mockRestore();
		}
	});
});
