#!/usr/bin/env node
/**
 * Cross-session History v1 — the free latency check (spec rev 0.1 § 14.2).
 * Times `recall({ query, scope: "project" })` through the built handler, cold
 * (the evidence cache deleted, so every session is rebuilt from its log) and
 * warm (every cache valid), and prints the median and P95 of each.
 *
 *   npm run build && node scripts/project-recall-timing.mjs [options]
 *
 *   --sessions 100,1000     synthetic folder sizes (default 100,1000)
 *   --median-kb 1024        median raw log size; sizes are log-normal (sigma 1), capped at 32 MB
 *   --cold-runs 3           cold queries per folder (each deletes the cache first)
 *   --warm-runs 30          warm queries per folder (distinct queries, after one warm-up)
 *   --real <folder>         also time a real session folder; it is cloned to a temporary folder first (the
 *                           cache is never written into it) and only counts and times are printed, never content
 *   --keep                  keep the temporary folders
 *
 * The synthetic logs are generated (a pseudo-word vocabulary, no real content) with the shape of a coding
 * session: a person's line, a streamed reply in small deltas, streamed thinking, a streamed tool call and
 * its result. A few dozen templates span the size distribution; each session is a copy-on-write clone of
 * one with a unique closing line appended, so a 10,000-session folder costs little disk.
 *
 * The bars (§ 14.2): warm median < 500 ms, warm P95 <= 2 s; the cold rebuild is reported only. Local only:
 * never part of `npm run check`.
 */
import { appendFileSync, constants, copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { recallProject } from "../packages/runtime/dist/recall.js";

const args = process.argv.slice(2);
const opt = (name, fallback) => {
	const i = args.indexOf(`--${name}`);
	return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : fallback;
};
const SIZES = opt("sessions", "100,1000").split(",").map(Number).filter((n) => n > 0); // "--sessions 0": the real folder only
const MEDIAN = Number(opt("median-kb", "1024")) * 1024;
const COLD_RUNS = Number(opt("cold-runs", "3"));
const WARM_RUNS = Number(opt("warm-runs", "30"));
const REAL = opt("real", undefined);
const KEEP = args.includes("--keep");
const MAX = 32 * 1024 * 1024;

// ── deterministic generation ──────────────────────────────────────────────
function prng(seed) {
	let a = seed >>> 0;
	return () => {
		a = (a + 0x6d2b79f5) >>> 0;
		let t = a;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}
const SYL = ["ka", "lo", "mi", "ne", "ru", "sa", "to", "vi", "zu", "pe", "da", "fo", "gi", "ha", "ju", "be", "co", "xa", "yo", "wi"];
const rand = prng(7);
const VOCAB = Array.from({ length: 4000 }, (_, i) => {
	let w = "";
	for (let n = 2 + (i % 3), k = i + 1; n > 0; n -= 1, k = Math.floor(k / SYL.length) + 7 * n) w += SYL[k % SYL.length];
	return `${w}${i % 7 === 0 ? i : ""}`;
});
/** Zipf-ish: rank r drawn with weight 1/(r+1). */
const CUMULATIVE = [];
VOCAB.reduce((s, _, i) => (CUMULATIVE[i] = s + 1 / (i + 1)), 0);
function word(r) {
	const x = r() * CUMULATIVE[CUMULATIVE.length - 1];
	let lo = 0;
	let hi = CUMULATIVE.length - 1;
	while (lo < hi) {
		const mid = (lo + hi) >> 1;
		if (CUMULATIVE[mid] < x) lo = mid + 1;
		else hi = mid;
	}
	return VOCAB[lo];
}
const words = (r, n) => Array.from({ length: n }, () => word(r)).join(" ");

/** A synthetic log of about `target` bytes; returns its lines. */
function template(seed, target, start) {
	const r = prng(seed);
	const lines = [];
	let seq = 0;
	let bytes = 0;
	let ts = start;
	const push = (event) => {
		const line = `${JSON.stringify({ runId: `run${seed}`, ts: (ts += 50), event: { ...event, seq: seq++ } })}\n`;
		lines.push(line);
		bytes += line.length;
	};
	for (let turn = 0; bytes < target; turn += 1) {
		push({ type: "user_input", content: words(r, 20 + Math.floor(r() * 30)) });
		for (let i = 0; i < 160; i += 1) push({ type: "thinking", text: ` ${words(r, 2)}` });
		const callId = `c${turn}`;
		push({ type: "tool_call_start", callId, name: "read_file" });
		const path = `src/${word(r)}/${word(r)}.ts`;
		const input = JSON.stringify({ path });
		for (let i = 0; i < input.length; i += 4) push({ type: "tool_call_input_delta", callId, inputJsonDelta: input.slice(i, i + 4) });
		push({ type: "tool_call_end", callId, name: "read_file", input: { path } });
		push({ type: "stop", reason: "tool_use" });
		push({ type: "tool_result", callId, invocationSeq: seq - 2, content: words(r, 40 + Math.floor(r() * 80)), isError: false });
		for (let i = 0; i < 70; i += 1) push({ type: "text_delta", text: ` ${words(r, 2)}` });
		push({ type: "stop", reason: "end_turn" });
		push({ type: "terminal", outcome: { kind: "completed" } });
	}
	return { lines, seq };
}

/** Log-normal quantile (sigma 1) for p in (0,1), capped. */
function sizeAt(p) {
	// Acklam-free approximation of the normal quantile, adequate for spreading templates
	const z = Math.sqrt(2) * erfinv(2 * p - 1);
	return Math.min(MAX, Math.max(8 * 1024, Math.round(MEDIAN * Math.exp(z))));
}
function erfinv(x) {
	const a = 0.147;
	const ln = Math.log(1 - x * x);
	const t = 2 / (Math.PI * a) + ln / 2;
	return Math.sign(x) * Math.sqrt(Math.sqrt(t * t - ln / a) - t);
}

function buildFolder(n) {
	const root = mkdtempSync(join(tmpdir(), `kiso-recall-timing-${n}-`));
	const tdir = join(root, ".templates");
	mkdirSync(tdir);
	const TEMPLATES = Math.min(48, n);
	const made = [];
	for (let k = 0; k < TEMPLATES; k += 1) {
		const target = sizeAt((k + 0.5) / TEMPLATES);
		const { lines, seq } = template(1000 + k, target, Date.UTC(2026, 0, 1));
		const path = join(tdir, `t${k}.jsonl`);
		writeFileSync(path, lines.join(""));
		made.push({ path, seq });
	}
	for (let i = 0; i < n; i += 1) {
		const t = made[Math.floor(prng(i + 1)() * made.length)];
		const id = `s${String(i).padStart(5, "0")}`;
		const file = join(root, `${id}.jsonl`);
		copyFileSync(t.path, file, constants.COPYFILE_FICLONE);
		const ts = Date.UTC(2026, 0, 1) + i * 60_000;
		appendFileSync(
			file,
			`${JSON.stringify({ runId: "tail", ts, event: { type: "user_input", content: `closing note marker${i} for ${id}`, seq: t.seq } })}\n` +
				`${JSON.stringify({ runId: "tail", ts: ts + 1, event: { type: "terminal", outcome: { kind: "completed" }, seq: t.seq + 1 } })}\n`,
		);
	}
	rmSync(tdir, { recursive: true, force: true });
	return root;
}

// ── measuring ─────────────────────────────────────────────────────────────
const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor((xs.length - 1) / 2)];
const p95 = (xs) => [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.ceil(0.95 * xs.length) - 1)];
const ms = (x) => `${x.toFixed(0)} ms`;
const mb = (b) => `${(b / 1024 / 1024).toFixed(1)} MB`;

function folderBytes(dir, pick) {
	let total = 0;
	let count = 0;
	for (const f of readdirSync(dir)) {
		if (!pick(f)) continue;
		total += statSync(join(dir, f)).size;
		count += 1;
	}
	return { total, count };
}

function queries(n) {
	const r = prng(99);
	const out = [];
	for (let i = 0; out.length < WARM_RUNS + 1; i += 1) {
		const shape = i % 5;
		if (shape === 0) out.push(VOCAB[3000 + Math.floor(r() * 900)]); // rare
		else if (shape === 1) out.push(VOCAB[Math.floor(r() * 20)]); // common
		else if (shape === 2) out.push(`${VOCAB[Math.floor(r() * 200)]} ${VOCAB[1000 + Math.floor(r() * 2000)]}`);
		else if (shape === 3) out.push(`${VOCAB[Math.floor(r() * 50)]} ${VOCAB[500 + Math.floor(r() * 500)]} ${VOCAB[2000 + Math.floor(r() * 1900)]}`);
		else out.push(`marker${Math.floor(r() * n)}`); // one session's own line
	}
	return out;
}

function time(root, query) {
	const host = { store: { root }, live: () => undefined };
	const t0 = performance.now();
	const r = recallProject(host, [], { query, scope: "project" });
	const dt = performance.now() - t0;
	if (r.isError || !r.content.includes("across")) throw new Error(`unexpected result for ${query}`);
	return dt;
}

function measure(label, root) {
	const logs = folderBytes(root, (f) => f.endsWith(".jsonl"));
	const qs = queries(logs.count);
	const cold = [];
	let rss = process.memoryUsage().rss;
	for (let i = 0; i < COLD_RUNS; i += 1) {
		rmSync(join(root, "history"), { recursive: true, force: true });
		cold.push(time(root, qs[i % qs.length]));
		rss = Math.max(rss, process.memoryUsage().rss);
	}
	const cache = folderBytes(join(root, "history"), (f) => f.endsWith(".evidence.jsonl"));
	time(root, qs[0]); // warm-up
	const warm = qs.slice(1, WARM_RUNS + 1).map((q) => {
		const t = time(root, q);
		rss = Math.max(rss, process.memoryUsage().rss);
		return t;
	});
	const bar = median(warm) < 500 && p95(warm) <= 2000 ? "within the 14.2 bars" : "OVER the 14.2 bars";
	console.log(
		[
			`${label}: ${logs.count} sessions, logs ${mb(logs.total)} (median ${mb(median(readdirSync(root).filter((f) => f.endsWith(".jsonl")).map((f) => statSync(join(root, f)).size)))}), evidence cache ${mb(cache.total)} (${((100 * cache.total) / logs.total).toFixed(1)}% of the logs)`,
			`  cold (cache rebuilt): median ${ms(median(cold))}, P95 ${ms(p95(cold))} over ${cold.length} run${cold.length === 1 ? "" : "s"}`,
			`  warm:                 median ${ms(median(warm))}, P95 ${ms(p95(warm))} over ${warm.length} queries — ${bar}`,
			`  peak RSS ${mb(rss)}`,
		].join("\n"),
	);
}

const made = [];
try {
	for (const n of SIZES) {
		const t0 = performance.now();
		const root = buildFolder(n);
		made.push(root);
		console.log(`[generated ${n} sessions in ${ms(performance.now() - t0)}]`);
		measure(`synthetic ${n}`, root);
	}
	if (REAL !== undefined) {
		const root = mkdtempSync(join(tmpdir(), "kiso-recall-timing-real-"));
		made.push(root);
		for (const f of readdirSync(REAL)) {
			if (f.endsWith(".jsonl") || f.endsWith(".meta.json")) copyFileSync(join(REAL, f), join(root, f), constants.COPYFILE_FICLONE);
		}
		measure("real folder (counts only)", root);
	}
} finally {
	if (!KEEP) for (const root of made) rmSync(root, { recursive: true, force: true });
	else console.log(`kept: ${made.length} folder(s) under the temporary directory`);
}
