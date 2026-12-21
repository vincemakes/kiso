/**
 * E1 (1.2.0) — slice 1, the schema gate (work-order §6; proposal §1.1 as
 * adopted by the R1 ruling "adopt as-is, keep ts, per-round additive").
 *
 * The record shape is the 1.2.0 field-set lock: a canonical record is
 * accepted, and every deviation (extra field, missing field, bad enum,
 * wrong schemaVersion, malformed seqRange) is rejected. The
 * closed-field-set gate (ruling R1a) is bidirectional: the test
 * enumerates the spec'd keys as a const, so a new type field without a
 * const entry — or a const entry without a type field — goes red. R1a
 * also pins the hash/fingerprint algorithms to the schemaVersion: a
 * version bump without a pinned hash spec is impossible by construction.
 */

import { describe, expect, it } from "vitest";
import {
	HASH_SPEC_BY_VERSION,
	TRACE_RECORD_FIELDS,
	TRACE_RECORD_FIELDS_V1,
	TRACE_RECORD_FIELDS_V3,
	TRACE_SCHEMA_VERSION,
	TRACE_SEGMENT_FIELDS,
	hashSpecFor,
	validateTraceLine,
	validateTraceRecord,
} from "../src/trace/record.js";
import { RENT_LINE_FIELDS } from "../src/trace/rent.js";
import type { TraceRecord } from "../src/trace/record.js";

/** A fully populated canonical record — every optional field present
 *  (lineageLink and, since TUI2-R3v2 ③, purpose), so its key set is
 *  exactly the type's full key set. A sample that omitted an optional
 *  field would make the bidirectional gate blind to it. */
const canonicalRecord: TraceRecord = {
	schemaVersion: TRACE_SCHEMA_VERSION,
	kind: "request",
	requestId: "9f3a7c11-6b3e-4f2a-9d0e-1c2b3a4d5e6f",
	runId: "run-0143",
	requestIndex: 0,
	retryAttempt: 0,
	provider: "openai-compat",
	model: "deepseek-chat",
	adapterVersion: "0.1.40",
	systemPromptHash: "a".repeat(64),
	toolSchemaHash: "b".repeat(64),
	contextHash: "c".repeat(64),
	contextManifest: [
		{ role: "system", seqRange: null, estTokens: 210, freshness: "cache_read" },
		{ role: "tools", seqRange: null, estTokens: 88, freshness: "cache_read" },
		{ role: "turn", seqRange: [1, 12], estTokens: 140, freshness: "cache_read" },
		{ role: "current_turn", seqRange: [13, 13], estTokens: 41, freshness: "fresh" },
	],
	segmentHashes: ["e".repeat(64), "f".repeat(64), "1".repeat(64), "2".repeat(64)],
	stablePrefixFingerprint: "d".repeat(64),
	freshInput: 41,
	cacheRead: 12410,
	cacheWrite: null,
	output: 320,
	// E2 — the canonical block formalizes the quartet (the validator pins
	// the equality); the cost is table v1 at the record's own route
	canonical: {
		input: 41,
		cacheRead: 12410,
		cacheWrite: null,
		output: 320,
		reasoning: null,
		costUsd: (41 * 0.27 + 320 * 1.1 + 12410 * 0.027) / 1e6,
		pricingTableId: "builtin",
		pricingTableVersion: 1,
	},
	// E3 — the rent ledger: one line per surface — the composed base
	// prompt, extension appends, each tool's serialized spec, the request
	// envelope — chars + the chars/4 estimate (R6). R9: an absent
	// surface is an absent line.
	rent: [
		{ surface: "system:base", chars: 1597, estTokens: 400 },
		{ surface: "system:ext:task", chars: 394, estTokens: 99 },
		{ surface: "tool:read_file", chars: 712, estTokens: 178 },
		{ surface: "tool:shell", chars: 383, estTokens: 96 },
		{ surface: "envelope", chars: 50, estTokens: 13 },
	],
	latencyMs: 2841.5,
	ttftMs: 402,
	toolCalls: ["read_file", "write_file"],
	outcome: "ok",
	purpose: "safer-options",
	usageKnown: true,
	servedModel: "deepseek-flash",
	// SMK0400-F1 (v7): every optional field present, so the gate sees it
	providerError: { code: "rate_limit", status: 429, message: "slow down" },
	// v8: the stage timings, the wait note and the provider's request id
	timing: { sentMs: 2, headersMs: 840, status: 200, firstByteMs: 841, firstKeepAliveMs: 900, lastKeepAliveMs: 3900, keepAliveCount: 3, firstModelEventMs: 4210, endedBy: "done" },
	wait: { attempt: 2, retryReason: "no response", waitedMs: 128_400 },
	providerRequestId: "req_0142",
	lineageLink: {
		parentSessionId: "session-0142",
		parentRunId: "run-0142",
		parentInvocationSeq: 7,
		role: "user",
	},
	ts: 1_753_400_000_000,
};

const canonicalSegment = canonicalRecord.contextManifest[3]!;

const copy = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

/** A structural copy widened to a plain object so the tests can delete
 *  required fields and inject unknown ones — the compile-time closed set
 *  rejects those on the typed record, which is exactly the point. */
const looseCopy = (v: TraceRecord): Record<string, unknown> => copy(v) as unknown as Record<string, unknown>;

describe("E1 slice 1 — the record schema gate (proposal §1.1)", () => {
	it("canonical record: accepted, and stable across a JSON round-trip", () => {
		expect(validateTraceRecord(canonicalRecord)).toBe(true);
		expect(validateTraceRecord(copy(canonicalRecord))).toBe(true);
	});

	it("every required field missing is rejected", () => {
		// TUI2-R3v2 ③: `purpose` joins `lineageLink` as an OPTIONAL field —
		// absent on every run request, present on a side query. F33-1 adds
		// `usageKnown` on the same terms: v5 writers record it, and v1-v4
		// sidecars have none, which a consumer must read as unknown.
		// DECLARED SUPERSESSION (TRACE-F1): `servedModel` joins them at v6.
		// It is the SERVER's statement, so a provider that says nothing
		// leaves it absent — that absence is a fact, not a missing field.
		for (const key of TRACE_RECORD_FIELDS) {
			// DECLARED SUPERSESSION (SMK0400-F1): `providerError` joins them at
			// v7 — present only on a provider_error record.
			if (key === "lineageLink" || key === "purpose" || key === "usageKnown" || key === "servedModel" || key === "providerError" || key === "timing" || key === "wait" || key === "providerRequestId") continue;
			const broken = looseCopy(canonicalRecord);
			delete broken[key];
			expect(validateTraceRecord(broken), `missing ${key}`).toBe(false);
		}
		// the optional fields may be absent
		const noLineage = looseCopy(canonicalRecord);
		delete noLineage.lineageLink;
		expect(validateTraceRecord(noLineage)).toBe(true);
		const noPurpose = looseCopy(canonicalRecord);
		delete noPurpose.purpose;
		expect(validateTraceRecord(noPurpose), "a run request carries no purpose").toBe(true);
		const noUsageKnown = looseCopy(canonicalRecord);
		delete noUsageKnown.usageKnown;
		expect(validateTraceRecord(noUsageKnown), "a v1-v4 sidecar carries no usageKnown").toBe(true);
	});

	it("TUI2-R3v2 ③: `purpose`, when present, must be a NON-EMPTY string", () => {
		expect(validateTraceRecord({ ...canonicalRecord, purpose: "safer-options" })).toBe(true);
		expect(validateTraceRecord({ ...canonicalRecord, purpose: "" }), "an empty marker marks nothing").toBe(false);
		expect(validateTraceRecord({ ...canonicalRecord, purpose: 7 })).toBe(false);
	});

	it("extra unknown fields are rejected (the closed field set)", () => {
		const withExtra = looseCopy(canonicalRecord);
		withExtra.bogus = true;
		expect(validateTraceRecord(withExtra)).toBe(false);
		const segmentWithExtra = { ...canonicalSegment, extras: 1 };
		expect(validateTraceRecord({ ...canonicalRecord, contextManifest: [segmentWithExtra] })).toBe(false);
	});

	it("bad enum values are rejected", () => {
		// the compile-time closed set rejects these on the typed record —
		// widened to a plain object, the runtime validator must too
		const withBadOutcome = looseCopy(canonicalRecord);
		withBadOutcome.outcome = "partial";
		expect(validateTraceRecord(withBadOutcome)).toBe(false);
		const withBadKind = looseCopy(canonicalRecord);
		withBadKind.kind = "response";
		expect(validateTraceRecord(withBadKind)).toBe(false);
		const badFreshness = looseCopy(canonicalRecord);
		(badFreshness.contextManifest as Array<Record<string, unknown>>)[3]!.freshness = "stale";
		expect(validateTraceRecord(badFreshness)).toBe(false);
		const badRole = looseCopy(canonicalRecord);
		(badRole.contextManifest as Array<Record<string, unknown>>)[3]!.role = "round";
		expect(validateTraceRecord(badRole)).toBe(false);
	});

	it("schemaVersion is pinned to the current version", () => {
		// the probe is always ONE PAST the current version — it moved 4 -> 5
		// for `purpose`, 5 -> 6 when F33-1 took 5 for `usageKnown`, and
		// DECLARED SUPERSESSION (TRACE-F1): 6 -> 7 now that v6 is written.
		// DECLARED SUPERSESSION (SMK0400-F1): 7 -> 8 now that v7 is written.
		// DECLARED SUPERSESSION (stage timings): 8 -> 9 now that v8 is written.
		// What it pins is unchanged: a version no writer produces is refused.
		expect(validateTraceRecord({ ...canonicalRecord, schemaVersion: 9 })).toBe(false);
		const noVersion = looseCopy(canonicalRecord);
		delete noVersion.schemaVersion;
		expect(validateTraceRecord(noVersion)).toBe(false);
	});

	it("SMK0400-F1 (v7): providerError is closed, coded, integer-statused and capped", () => {
		const note = (e: unknown) => validateTraceRecord({ ...canonicalRecord, providerError: e });
		expect(note({ code: "network", message: "the stream ended" }), "status is optional").toBe(true);
		expect(note({ code: "", message: "x" }), "an empty code").toBe(false);
		expect(note({ code: "network", message: "x", status: 4.5 }), "a status is an integer").toBe(false);
		expect(note({ code: "network", message: "x", extra: 1 }), "closed keys").toBe(false);
		expect(note({ code: "network", message: "x".repeat(301) }), "the cap").toBe(false);
		// a v6 record never carries it — the field set of ITS generation
		expect(validateTraceRecord({ ...canonicalRecord, schemaVersion: 6 }), "a v6 record with the v7 field").toBe(false);
		const v6 = looseCopy(canonicalRecord);
		delete v6.providerError;
		delete v6.timing;
		delete v6.wait;
		delete v6.providerRequestId;
		expect(validateTraceRecord({ ...v6, schemaVersion: 6 }), "a v6 record as a v6 writer wrote it").toBe(true);
	});

	it("v8: timing, wait and providerRequestId are closed, typed and absent from older generations", () => {
		const timing = (t: unknown) => validateTraceRecord({ ...canonicalRecord, timing: t });
		expect(timing({ endedBy: "stall" }), "every stage optional").toBe(true);
		expect(timing({ firstByteMs: 3 }), "endedBy required").toBe(false);
		expect(timing({ endedBy: "deadline", firstKeepAliveMs: 1, lastKeepAliveMs: 9, keepAliveCount: 2 }), "kept alive to the deadline").toBe(true);
		expect(timing({ endedBy: "done", keepAliveCount: 1.5 }), "a count is an integer").toBe(false);
		expect(timing({ endedBy: "done", keepAliveCount: 0 }), "none came: absent, never zero").toBe(false);
		expect(timing({ endedBy: "timeout" }), "a known end only").toBe(false);
		expect(timing({ endedBy: "done", sentMs: -1 }), "no negative stage").toBe(false);
		expect(timing({ endedBy: "done", status: 200.5 }), "an integer status").toBe(false);
		expect(timing({ endedBy: "done", extra: 1 }), "closed keys").toBe(false);
		const wait = (w: unknown) => validateTraceRecord({ ...canonicalRecord, wait: w });
		expect(wait({ attempt: 1, waitedMs: 0 }), "no reason on the first attempt").toBe(true);
		expect(wait({ attempt: 0, waitedMs: 0 }), "attempts count from 1").toBe(false);
		expect(wait({ attempt: 2, waitedMs: 5, retryReason: "" }), "a stated reason is non-empty").toBe(false);
		expect(validateTraceRecord({ ...canonicalRecord, providerRequestId: "" }), "an empty id").toBe(false);
		const v7 = looseCopy(canonicalRecord);
		expect(validateTraceRecord({ ...v7, schemaVersion: 7 }), "a v7 record with the v8 fields").toBe(false);
		delete v7.timing;
		delete v7.wait;
		delete v7.providerRequestId;
		expect(validateTraceRecord({ ...v7, schemaVersion: 7 }), "a v7 record as a v7 writer wrote it").toBe(true);
	});

	it("the closed-field-set gate is bidirectional (R1a): type fields and the spec'd const agree exactly", () => {
		// A field added to the type but not the const → the typed canonical
		// record carries it → key sets diverge → red. A const entry without
		// a type field → the sample cannot carry it → red.
		expect(Object.keys(canonicalRecord).sort()).toEqual([...TRACE_RECORD_FIELDS].sort());
		expect(Object.keys(canonicalSegment).sort()).toEqual([...TRACE_SEGMENT_FIELDS].sort());
		// E3 — the rent line's closed set is pinned the same way
		expect(Object.keys(canonicalRecord.rent[0]!).sort()).toEqual([...RENT_LINE_FIELDS].sort());
		// dedupe guard: the consts must not repeat a key (a duplicate entry
		// would mask a removed field)
		expect(new Set(TRACE_RECORD_FIELDS).size).toBe(TRACE_RECORD_FIELDS.length);
		expect(new Set(TRACE_SEGMENT_FIELDS).size).toBe(TRACE_SEGMENT_FIELDS.length);
		expect(new Set(RENT_LINE_FIELDS).size).toBe(RENT_LINE_FIELDS.length);
	});

	it("R1a: schemaVersion pins the hash and fingerprint algorithms", () => {
		expect(HASH_SPEC_BY_VERSION[TRACE_SCHEMA_VERSION]).toEqual({
			algorithm: "sha-256",
			output: "full-hex",
		});
		expect(hashSpecFor(TRACE_SCHEMA_VERSION)).toEqual({ algorithm: "sha-256", output: "full-hex" });
		// a version with no pinned algorithm cannot be used — the probe is
		// ONE PAST the current version (4 -> 5 for `purpose`, 5 -> 6 when
		// F33-1 pinned v5 for `usageKnown`; DECLARED SUPERSESSION, TRACE-F1:
		// 6 -> 7 now that v6 is pinned; SMK0400-F1: 7 -> 8 now that v7 is;
		// stage timings: 8 -> 9 now that v8 is).
		// The rule it pins is unchanged: a version with no pinned algorithm
		// cannot be written.
		expect(() => hashSpecFor(9)).toThrow(/no hash spec pinned/i);
		// and the record's hashes are sha-256 full-hex by construction
		const HEX_64 = /^[0-9a-f]{64}$/;
		for (const key of ["systemPromptHash", "toolSchemaHash", "contextHash", "stablePrefixFingerprint"] as const) {
			expect(canonicalRecord[key], key).toMatch(HEX_64);
		}
	});

	it("seqRange is a thin pointer: null, or [a, b] with 0 ≤ a ≤ b integers", () => {
		// the manifest is swapped to one segment — segmentHashes must mirror it 1:1
		const ONE_SEG = { ...canonicalRecord, contextManifest: [canonicalSegment], segmentHashes: ["e".repeat(64)] };
		expect(validateTraceRecord({ ...ONE_SEG, contextManifest: [{ ...canonicalSegment, seqRange: null }] })).toBe(true);
		expect(validateTraceRecord({ ...ONE_SEG, contextManifest: [{ ...canonicalSegment, seqRange: [7, 7] }] })).toBe(true);
		expect(validateTraceRecord({ ...canonicalRecord, contextManifest: [{ ...canonicalSegment, seqRange: [5, 3] }] })).toBe(false);
		expect(validateTraceRecord({ ...canonicalRecord, contextManifest: [{ ...canonicalSegment, seqRange: [1.5, 3] }] })).toBe(false);
		expect(validateTraceRecord({ ...canonicalRecord, contextManifest: [{ ...canonicalSegment, seqRange: [-1, 3] }] })).toBe(false);
		expect(validateTraceRecord({ ...canonicalRecord, contextManifest: [{ ...canonicalSegment, seqRange: [1, 2, 3] }] })).toBe(false);
	});

	it("segmentHashes mirrors the manifest 1:1 (R4b's analysis data)", () => {
		expect(validateTraceRecord(canonicalRecord)).toBe(true); // 4 segments, 4 hashes
		// a misaligned list is rejected — it would corrupt the break derivation
		expect(validateTraceRecord({ ...canonicalRecord, segmentHashes: canonicalRecord.segmentHashes.slice(0, 3) })).toBe(false);
		expect(validateTraceRecord({ ...canonicalRecord, segmentHashes: [...canonicalRecord.segmentHashes, "a".repeat(64)] })).toBe(false);
		expect(validateTraceRecord({ ...canonicalRecord, segmentHashes: ["not-hex"] })).toBe(false);
	});

	it("numeric fields are typed", () => {
		expect(validateTraceRecord({ ...canonicalRecord, latencyMs: "fast" })).toBe(false);
		expect(validateTraceRecord({ ...canonicalRecord, requestIndex: -1 })).toBe(false);
		expect(validateTraceRecord({ ...canonicalRecord, requestIndex: 1.5 })).toBe(false);
		expect(validateTraceRecord({ ...canonicalRecord, retryAttempt: "2" })).toBe(false);
		expect(validateTraceRecord({ ...canonicalRecord, contextManifest: [{ ...canonicalSegment, estTokens: 12.5 }] })).toBe(false);
		expect(validateTraceRecord({ ...canonicalRecord, ttftMs: null })).toBe(false); // locked: number, 0 = unknown
		expect(validateTraceRecord({ ...canonicalRecord, ts: "2026-08-12" })).toBe(false);
	});

	it("the usage quartet honors the provider-raw nulls", () => {
		// the canonical block must move with the quartet it formalizes
		const c = canonicalRecord.canonical;
		expect(validateTraceRecord({ ...canonicalRecord, cacheWrite: 0, canonical: { ...c, cacheWrite: 0 } })).toBe(true);
		expect(validateTraceRecord({ ...canonicalRecord, freshInput: null })).toBe(false); // locked: number, never faked but never null
		expect(validateTraceRecord({ ...canonicalRecord, cacheRead: "12" })).toBe(false);
		expect(validateTraceRecord({ ...canonicalRecord, output: undefined })).toBe(false);
	});

	it("toolCalls and lineageLink are shaped", () => {
		expect(validateTraceRecord({ ...canonicalRecord, toolCalls: [1] })).toBe(false);
		expect(validateTraceRecord({ ...canonicalRecord, toolCalls: ["read_file", "read_file"] })).toBe(true);
		const lineageBroken = looseCopy(canonicalRecord);
		delete (lineageBroken.lineageLink as Record<string, unknown>).parentInvocationSeq;
		expect(validateTraceRecord(lineageBroken)).toBe(false);
		expect(validateTraceRecord({ ...canonicalRecord, lineageLink: { ...canonicalRecord.lineageLink!, parentInvocationSeq: 7.5 } })).toBe(false);
	});

	it("the ledger line kinds validate (header / request / run_end / crash)", () => {
		// R1d-1: schemaVersion literals are constant references — the shape
		// the WRITER emits is the constant, never a hard-coded number
		const header = { schemaVersion: TRACE_SCHEMA_VERSION, kind: "header", sessionId: "s", kisoVersion: "1.2.0", createdAt: 1_753_400_000_000 };
		const runEnd = { schemaVersion: TRACE_SCHEMA_VERSION, kind: "run_end", runId: "run-0143", ts: 1_753_400_000_000, lastRequestIndex: 4 };
		const crash = { schemaVersion: TRACE_SCHEMA_VERSION, kind: "crash", ts: 1_753_400_000_000, note: "no run_end" };
		expect(validateTraceLine(header)).toBe(true);
		expect(validateTraceLine(runEnd)).toBe(true);
		expect(validateTraceLine(crash)).toBe(true);
		expect(validateTraceLine(canonicalRecord)).toBe(true);
		expect(validateTraceLine({ kind: "bogus" })).toBe(false);
		expect(validateTraceLine({ ...header, extra: 1 })).toBe(false);
		expect(validateTraceLine({ ...runEnd, lastRequestIndex: "4" })).toBe(false);
	});

	it("R1d-1 generation-compat: a v1 sidecar record reads as defaults, never a crash", () => {
		// the incumbent 1.2.0 shape — the current record minus the canonical
		// AND the rent blocks, schemaVersion 1 (the literal is the POINT:
		// this is the old generation, byte-for-byte what a 1.2.0 writer
		// emitted)
		const v1 = looseCopy(canonicalRecord);
		delete v1.canonical;
		delete v1.rent;
		// TUI2-R3v2 ③: a v1 sidecar predates side queries, so it cannot
		// carry a purpose — every request in it WAS a run request. F33-1:
		// nor can it carry usageKnown — a v1 writer had no way to say, and
		// that silence is exactly what a consumer must read as unknown.
		delete v1.purpose;
		delete v1.usageKnown;
		// TRACE-F1: nor servedModel — a v1 writer never read the server's id
		// off the wire. The closed set bites on MEMBERSHIP, not just
		// presence: a field from a later generation in an older record is a
		// record that could not have been written.
		delete v1.servedModel;
		delete v1.providerError; // SMK0400-F1: a v7 field, never in an older record
		delete v1.timing; // v8 fields, never in an older record
		delete v1.wait;
		delete v1.providerRequestId;
		v1.schemaVersion = 1;
		expect(validateTraceRecord(v1)).toBe(true); // accepted — readers derive defaults
		expect(validateTraceLine(v1)).toBe(true);
		// the v1 closed set still bites: an extra key is rejected
		expect(validateTraceRecord({ ...v1, bogus: 1 })).toBe(false);
		// v1 header lines validate too (the per-kind shapes are identical)
		expect(
			validateTraceLine({ schemaVersion: 1, kind: "header", sessionId: "s", kisoVersion: "1.2.0", createdAt: 1_753_400_000_000 }),
		).toBe(true);
	});

	it("R2-1: generation-compat — a v2 sidecar (the 1.3.0 shape) reads as defaults, never a crash", () => {
		// the E2 incumbent — the current record minus the rent block,
		// schemaVersion 2 (the literal is the POINT: this is the old
		// generation, byte-for-byte what a 0.2.0 writer emitted)
		const v2 = looseCopy(canonicalRecord);
		delete v2.rent;
		delete v2.purpose; // TUI2-R3v2 ③: predates side queries
		delete v2.usageKnown; // F33-1: predates the marker; silence = unknown
		delete v2.servedModel;
		delete v2.providerError; // SMK0400-F1: a v7 field, never in an older record // TRACE-F1: predates reading the served id
		delete v2.timing; // v8 fields, never in an older record
		delete v2.wait;
		delete v2.providerRequestId;
		v2.schemaVersion = 2;
		expect(validateTraceRecord(v2)).toBe(true); // accepted — readers derive defaults
		expect(validateTraceLine(v2)).toBe(true);
		// the v2 closed set still bites: the rent block is a v3 feature,
		// and an extra key is rejected
		expect(validateTraceRecord({ ...v2, rent: canonicalRecord.rent })).toBe(false);
		expect(validateTraceRecord({ ...v2, bogus: 1 })).toBe(false);
	});

	it("E2: the canonical block is validated (shape + quartet equality + cost consistency)", () => {
		const c = canonicalRecord.canonical;
		// shape — the schema's invariants machine-checked
		expect(validateTraceRecord({ ...canonicalRecord, canonical: { ...c, input: -1 } })).toBe(false);
		expect(validateTraceRecord({ ...canonicalRecord, canonical: { ...c, costUsd: -0.01 } })).toBe(false);
		expect(validateTraceRecord({ ...canonicalRecord, canonical: { ...c, pricingTableVersion: 2 } })).toBe(false); // unpinned
		expect(validateTraceRecord({ ...canonicalRecord, canonical: { ...c, reasoning: 17 } })).toBe(true); // reserved, usable
		// quartet equality — the block formalizes the raw quartet; a
		// divergence means the derivation drifted (a future bug)
		expect(validateTraceRecord({ ...canonicalRecord, canonical: { ...c, input: 42 } })).toBe(false);
		expect(validateTraceRecord({ ...canonicalRecord, canonical: { ...c, cacheRead: 12411 } })).toBe(false);
		expect(validateTraceRecord({ ...canonicalRecord, canonical: { ...c, output: 321 } })).toBe(false);
		// cost consistency — recomputed from the components × the version's
		// pinned table, at the record's own route (validator epsilon 1e-6:
		// drift below a micro-dollar is arithmetic, above is corruption)
		const exact = (41 * 0.27 + 320 * 1.1 + 12410 * 0.027) / 1e6;
		expect(validateTraceRecord({ ...canonicalRecord, canonical: { ...c, costUsd: 1 } })).toBe(false);
		expect(validateTraceRecord({ ...canonicalRecord, canonical: { ...c, costUsd: exact + 1e-5 } })).toBe(false);
		expect(validateTraceRecord({ ...canonicalRecord, canonical: { ...c, costUsd: exact + 1e-7 } })).toBe(true); // within epsilon
	});

	it("the closed-field-set gate spans all EIGHT generations (R1d-1, R2-1)", () => {
		// MOVED (TUI2-R3v2 ③, the safer-options seam adjudicated 2026-08-18):
		// the v4 generation adds `purpose`. MOVED again (F33-1): v5 adds
		// `usageKnown`. MOVED again (TRACE-F1): v6 adds `servedModel`. The
		// additive discipline is the property this case exists for and it is
		// unchanged — each generation is the previous one plus its new
		// field, in order.
		// MOVED again (SMK0400-F1): v7 adds `providerError`.
		// MOVED again (stage timings): v8 adds `timing`, `wait` and `providerRequestId`.
		expect(TRACE_RECORD_FIELDS).toEqual([...TRACE_RECORD_FIELDS_V1, "canonical", "rent", "purpose", "usageKnown", "servedModel", "providerError", "timing", "wait", "providerRequestId"]);
		expect(TRACE_RECORD_FIELDS_V3).toEqual([...TRACE_RECORD_FIELDS_V1, "canonical", "rent"]);
		expect(new Set(TRACE_RECORD_FIELDS_V1).size).toBe(TRACE_RECORD_FIELDS_V1.length);
	});

	it("E3: the rent block validates (shape + the chars/4 cross-check, R6)", () => {
		expect(validateTraceRecord(canonicalRecord)).toBe(true); // rent present on v3
		// a v3 record without the block is rejected
		const noRent = looseCopy(canonicalRecord);
		delete noRent.rent;
		expect(validateTraceRecord(noRent)).toBe(false);
		// the line shape: closed fields, non-negative integer chars, the
		// estTokens cross-check (R6), non-empty surface (R9: lines exist
		// only for surfaces that exist)
		const r = canonicalRecord.rent;
		expect(validateTraceRecord({ ...canonicalRecord, rent: [{ ...r[0]!, extras: 1 }] })).toBe(false);
		expect(validateTraceRecord({ ...canonicalRecord, rent: [{ ...r[0]!, chars: -1 }] })).toBe(false);
		expect(validateTraceRecord({ ...canonicalRecord, rent: [{ ...r[0]!, chars: 12.5 }] })).toBe(false);
		expect(validateTraceRecord({ ...canonicalRecord, rent: [{ ...r[0]!, estTokens: r[0]!.estTokens + 1 }] })).toBe(false); // ≠ ceil(chars/4)
		expect(validateTraceRecord({ ...canonicalRecord, rent: [{ ...r[0]!, surface: "" }] })).toBe(false);
		expect(validateTraceRecord({ ...canonicalRecord, rent: "nope" })).toBe(false);
		// the schema pins the LINE, not the multiset — a duplicate surface
		// is the writer's business, never a schema crash
		expect(validateTraceRecord({ ...canonicalRecord, rent: [r[0]!, r[0]!] })).toBe(true);
	});
});
