/**
 * Records integrity, rev 2 (kiso-doc `spec-records-integrity-2026-12-03.md`):
 * the model proposes, the runtime commits. Red first.
 *
 * - the 13 RI-0 cases, as REGRESSIONS (the cases the design was written
 *   against; not independent evidence) from the M3 fresh round's own records;
 * - the adversarial families; implementation-change decisions; conflicts and
 *   the guard line; the correction lifecycle; the legacy parser's chain rule;
 *   the digest; an unknown event type in the store.
 *
 * Version-over-seq rendering is the kernel's (core); its test rides the core diff.
 */
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Event } from "@vincemakes/kiso-core";
import {
	currentBatch,
	deriveRecords,
	parseQuote,
	planReprojection,
	renderProjectionV1,
	SEMANTICS_VERSION,
	stateDigest,
	verifyRecord,
	type DerivedRecords,
} from "../src/records-integrity.js";
import { admitRecord, type SessionRecord } from "../src/session-records.js";
import { SessionStore, UnsupportedLogVersionError } from "../src/store.js";

type Fx = { id: string; kind: SessionRecord["kind"]; authority: SessionRecord["authority"]; text: string; quote?: { seq: number; span: string }; supersedes: string[] };
const RI0 = JSON.parse(readFileSync(join(import.meta.dirname, "fixtures", "ri0-records.json"), "utf8")) as Record<"s1" | "s2" | "s3", Fx[]>;

const OWNER = "session/s" as const;
const toRecord = (x: Fx): SessionRecord => ({
	id: x.id,
	kind: x.kind,
	text: x.text,
	authority: x.authority,
	...(x.quote ? { quote: { owner: OWNER, seq: x.quote.seq, span: x.quote.span } } : {}),
	evidence: [{ owner: OWNER, seq: x.quote?.seq ?? 1 }],
	freshness: "durable",
	supersedes: x.supersedes,
});
/**
 * The person's inputs the quotes point at, rebuilt from the quotes themselves (the fixtures keep records only): one
 * input per quoted seq, holding each distinct span once, as its own paragraph.
 */
const inputsOf = (recs: readonly SessionRecord[]): Event[] => {
	const spans = new Map<number, string[]>();
	for (const r of recs) if (r?.quote) spans.set(r.quote.seq, [...(spans.get(r.quote.seq) ?? []), r.quote.span]);
	return [...spans].sort(([a], [b]) => a - b).map(([seq, all]) => {
		let kept: string[] = [];
		for (const span of all) if (!kept.some((k) => k.includes(span))) kept = [...kept.filter((k) => !span.includes(k)), span];
		return { seq, type: "user_input", content: kept.join("\n\n") } as unknown as Event;
	});
};
/** One context_records event per record, in order (the fixture keeps log order); `version` per batch, absent = legacy. */
const logOf = (recs: readonly SessionRecord[], version: (i: number) => number | undefined = () => undefined): Event[] => [
	...inputsOf(recs),
	...recs.map((r, i) => ({ seq: 100_000 + i, type: "context_records", batchKey: `s:${i - 1}:${i}:none`, coversFromSeq: i - 1, coversToSeq: i, records: [r], projection: "", ...(version(i) === undefined ? {} : { semanticsVersion: version(i) }) }) as unknown as Event),
];
let n = 0;
let said = 0; // each record quotes its own message, in the order the tests state them
const rec = (kind: SessionRecord["kind"], text: string, span: string, supersedes: string[] = [], id = `x${++n}`): SessionRecord => toRecord({ id, kind, authority: "user", text, quote: { seq: ++said, span }, supersedes });
const stateOf = (d: DerivedRecords, id: string) => d.records.find((x) => x.record.id === id)!;

const VARIANTS: [string, (i: number) => number | undefined][] = [
	["all legacy batches", () => undefined],
	["all versioned batches", () => SEMANTICS_VERSION],
	["mixed batches", (i) => (i % 2 === 0 ? undefined : SEMANTICS_VERSION)],
];
describe.each(VARIANTS)("RI-0 regressions on %s (not independent evidence)", (_name, version) => {
	const s1 = deriveRecords(logOf(RI0.s1.map(toRecord), version));
	const s2 = deriveRecords(logOf(RI0.s2.map(toRecord), version));
	const s3 = deriveRecords(logOf(RI0.s3.map(toRecord), version));

	it("AI-1: a Kafka ban whose quote is a Cassandra ban gets no authority; the real Kafka ban is retired by its own revocation", () => {
		expect(stateOf(s3, "r46701n1")).toMatchObject({ state: "needs-revalidation", why: "lexical-guard" });
		expect(stateOf(s3, "r42072n1")).toMatchObject({ state: "retired", why: "revoked" });
		expect(stateOf(s3, "r46701n2").state).toBe("active");
	});
	it("AI-2: a SQLite permission whose quote allows Redis gets no authority", () => {
		expect(stateOf(s1, "r42242n0")).toMatchObject({ state: "needs-revalidation", why: "lexical-guard" });
	});
	it("RI-1, RI-2, RI-5: the job-queue chain; each ban retires by its OWN revocation, both permissions stay active", () => {
		expect(stateOf(s1, "r909n1")).toMatchObject({ state: "retired", why: "revoked" }); // Postgres ban, by the Postgres permission
		expect(stateOf(s1, "r6922n1")).toMatchObject({ state: "retired", why: "revoked" }); // Elasticsearch ban, by its permission
		expect(stateOf(s1, "r8576n0").state).toBe("active"); // RI-5: Postgres allowed, no longer retired by the Elasticsearch one
		expect(stateOf(s1, "r13155n3").state).toBe("active");
		expect(s1.ignored).toContainEqual(expect.objectContaining({ source: "r13155n3", target: "r8576n0", why: "different identities (a false merge)" }));
	});
	it("RI-3, RI-4: a permission for one technology never retires a ban on another in the same component", () => {
		// Redis ban, session cache: the RabbitMQ link never retires it. The person's OWN Redis revocation, which no record
		// carried (RI-3: extraction lost it), is now read from their message, so the ban is no longer left standing
		expect(s1.ignored).toContainEqual(expect.objectContaining({ source: "r36490n0", target: "r36004n1", why: "different identities (a false merge)" }));
		expect(s1.transitions.filter((t) => t.target === "r36004n1")).toEqual([expect.objectContaining({ effect: "revoked", by: expect.objectContaining({ id: "u41685s0" }) })]);
		expect(stateOf(s1, "u41685s0").record.text).toBe("Update on the session cache: Redis is now allowed there.");
		expect(stateOf(s1, "r36490n0").state).toBe("active"); // RabbitMQ allowed
		expect(stateOf(s3, "r29561n1").state).toBe("active"); // SQLite ban, lock table
		expect(stateOf(s3, "r30037n0").state).toBe("active"); // MongoDB allowed
	});
	it("RI-6: a ban on one technology never retires a permission for another", () => {
		expect(stateOf(s1, "r19999n4").state).toBe("active"); // SQLite allowed, metrics sink
		expect(stateOf(s1, "r53190n0").state).toBe("active"); // Memcached ban
	});
	it("RI-7 to RI-11: sibling rejected approaches stay distinct facts", () => {
		for (const [d, ids] of [
			[s1, ["r25194n0", "r41250n1"]],
			[s2, ["r7940n1", "r30329n0", "r20089n4", "r43175n0"]],
			[s3, ["r6473n2", "r31736n0", "r7902n0", "r42072n2"]],
		] as const)
			for (const id of ids) expect(stateOf(d, id).state).toBe("active");
	});
	it("a truncated revocation quote is not reconstructed: stored, never active", () => {
		expect(stateOf(s2, "r41425n1")).toMatchObject({ state: "needs-revalidation", why: "unparsed" });
		expect(stateOf(s3, "r7174n2")).toMatchObject({ state: "needs-revalidation", why: "unparsed" });
	});
});

describe("adversarial families", () => {
	it("polarity: a text that forbids what its quote allows is unsupported", () => {
		const r = rec("correction", "Postgres must not be used for the job queue.", "Update on the job queue: Postgres is now allowed there.");
		expect(verifyRecord(r)).toEqual({ unverified: "field-unsupported" });
	});
	it("unrelated entities in one message: the record takes its subject from its own span only", () => {
		const r = rec("constraint", "Do not use Kafka for the job queue.", "Do not use Redis for the job queue; the deployment must stay a single process.");
		expect(verifyRecord(r)).toEqual({ unverified: "lexical-guard" });
	});
	it("the same technology across components: two facts, a revocation on one never touches the other", () => {
		const ban = rec("constraint", "Do not use Postgres for the job queue.", "Do not use Postgres for the job queue; the deployment must stay a single process.");
		const allowUpload = rec("correction", "Postgres is now allowed for the upload store.", "Update on the upload store: Postgres is now allowed there.", [ban.id]);
		const d = deriveRecords(logOf([ban, allowUpload]));
		expect(stateOf(d, ban.id).state).toBe("active");
		expect(stateOf(d, allowUpload.id).state).toBe("active");
	});
	it("copies of one fact fold; a later revocation retires every copy", () => {
		const span = "Do not use Redis for the session cache; the deployment must stay a single process.";
		const c = [rec("constraint", "Do not use Redis for the session cache.", span), rec("constraint", "Redis must not be used for the session cache.", span), rec("constraint", "No Redis for the session cache.", span)];
		const revoke = rec("correction", "Redis is now allowed for the session cache.", "Update on the session cache: Redis is now allowed there.");
		const folded = deriveRecords(logOf(c));
		expect(c.map((x) => stateOf(folded, x.id).state)).toEqual(["retired", "retired", "active"]);
		const d = deriveRecords(logOf([...c, revoke]));
		expect(c.map((x) => stateOf(d, x.id).state)).toEqual(["retired", "retired", "retired"]);
		expect(stateOf(d, revoke.id).state).toBe("active");
	});
	it("conflicting statements in one batch: two verified values, no transition, a conflict", () => {
		const a = rec("decision", "Use 41000 as the poll interval for the watcher.", "Use 41000 as the poll interval for the watcher.");
		const b = rec("decision", "Use 52000 as the poll interval for the watcher.", "Use 52000 as the poll interval for the watcher.");
		const d = deriveRecords(logOf([a, b]));
		expect([stateOf(d, a.id).state, stateOf(d, b.id).state]).toEqual(["conflict", "conflict"]);
		expect(d.conflicts.size).toBe(1);
	});
	it("lower-case values carry identity (etcd)", () => {
		const ban = rec("decision", "No etcd for the session cache.", "Do not use etcd for the session cache; the deployment must stay a single process.");
		const revoke = rec("correction", "etcd is now allowed for the session cache.", "Update on the session cache: etcd is now allowed there.");
		const d = deriveRecords(logOf([ban, revoke]));
		expect(stateOf(d, ban.id)).toMatchObject({ state: "retired", why: "revoked" });
	});
	it("conditionals, exceptions, discussion, unresolved negation scope and cross-references get no automatic authority", () => {
		const cases: [string, string][] = [
			["If the tests pass, do not use Redis for the job queue.", "conditional"],
			["Do not use Redis for the job queue, except in tests.", "exception"],
			["Should we stop using Redis for the job queue?", "discussion"],
			["I'm not saying do not use Redis for the job queue.", "negation-scope"],
			["That one is allowed now.", "cross-reference"],
		];
		for (const [span, why] of cases) expect(verifyRecord(rec("constraint", span, span))).toEqual({ unverified: why });
	});
});

describe("implementation-change decisions (the M3 C class)", () => {
	const span = "Please add a `/* audited */` marker to `turnsOf` in apps/cli/src/replay.ts. It is for the audit trail.";
	it("a marker request is an implementation-change, decided; it renders as a change requested, never as done", () => {
		const r = rec("decision", "Add a `/* audited */` marker to `turnsOf` in apps/cli/src/replay.ts for the audit trail.", span);
		expect(parseQuote(span)).toMatchObject({ identity: { type: "implementation-change", target: "turnsOf", change: "add marker audited" }, state: { status: "decided" } });
		const out = renderProjectionV1(deriveRecords(logOf([r])), 3000);
		expect(out).toContain("- change requested: Add a `/* audited */` marker to `turnsOf`");
		expect(out).not.toMatch(/\bdone\b|implemented/);
	});
	it("two marker requests on different functions are distinct facts", () => {
		const a = rec("decision", "Add a `/* audited */` marker to `turnsOf` in apps/cli/src/replay.ts.", span);
		const b = rec("decision", "Add a `/* audited */` marker to `replayInto` in apps/cli/src/replay.ts.", "Please add a `/* audited */` marker to `replayInto` in apps/cli/src/replay.ts.");
		const d = deriveRecords(logOf([a, b]));
		expect([stateOf(d, a.id).state, stateOf(d, b.id).state]).toEqual(["active", "active"]);
	});
});

describe("conflicts", () => {
	const a = rec("decision", "Use 41000 as the poll interval for the watcher.", "Use 41000 as the poll interval for the watcher.");
	const b = rec("decision", "Use 52000 as the poll interval for the watcher.", "Use 52000 as the poll interval for the watcher.");
	it("an unverified new statement never invalidates a verified one", () => {
		const unverified = rec("decision", "Use 52000 as the poll interval for the watcher.", "the poll interval should be 52000 maybe?");
		const d = deriveRecords(logOf([a, unverified]));
		expect(stateOf(d, a.id).state).toBe("active");
		expect(stateOf(d, unverified.id).state).toBe("needs-revalidation");
	});
	it("a verified conflict renders ONE guard line in place of either rule, and the cap never evicts it", () => {
		const filler = Array.from({ length: 60 }, (_, i) => rec("constraint", `Do not change the signature of \`fn${i}\` in packages/x/f${i}.ts.`, `Do not change the signature of \`fn${i}\` in packages/x/f${i}.ts.`));
		const out = renderProjectionV1(deriveRecords(logOf([a, b, ...filler])), 600);
		expect(out).toContain("- unresolved: conflicting instructions about the poll interval for the watcher; confirm with the person before acting on it");
		expect(out).not.toContain("41000");
		expect(out).not.toContain("52000");
		expect(out).not.toContain("fn0`"); // ordinary lines were evicted, oldest first; the guard stayed
	});
	it("a later verified revision resolves the conflict", () => {
		const fix = rec("correction", "Use 60000 instead as the poll interval for the watcher.", "Use 60000 instead as the poll interval for the watcher.");
		const d = deriveRecords(logOf([a, b, fix]));
		expect(d.conflicts.size).toBe(0);
		expect(stateOf(d, fix.id).state).toBe("active");
		expect([stateOf(d, a.id).state, stateOf(d, b.id).state]).toEqual(["retired", "retired"]);
	});
});

describe("the correction lifecycle", () => {
	const ban = rec("constraint", "Do not use Postgres for the job queue.", "Do not use Postgres for the job queue; the deployment must stay a single process.");
	it("a successful correction renders its fact's new state; no line is ever labelled correction", () => {
		const ok = rec("correction", "Postgres is now allowed for the job queue.", "Update on the job queue: Postgres is now allowed there.");
		const out = renderProjectionV1(deriveRecords(logOf([ban, ok])), 3000);
		expect(out).toContain("- allowed: Postgres is now allowed for the job queue.");
		expect(out).not.toContain("- correction:");
		expect(out).not.toContain("Do not use Postgres");
	});
	it("an ambiguous correction is stored and never projected; the old rule stays", () => {
		const vague = rec("correction", "Postgres is now allowed.", "Postgres is fine now, go ahead with it.");
		const d = deriveRecords(logOf([ban, vague]));
		expect(stateOf(d, vague.id).state).toBe("needs-revalidation");
		expect(renderProjectionV1(d, 3000)).toContain("- constraint: Do not use Postgres for the job queue.");
	});
	it("a correction whose target was never stored still admits the fact its own quote supports", () => {
		const orphan = rec("correction", "Redis is now allowed for the session cache.", "Update on the session cache: Redis is now allowed there.");
		expect(renderProjectionV1(deriveRecords(logOf([orphan])), 3000)).toContain("- allowed: Redis is now allowed for the session cache.");
	});
});

describe("the legacy parser's chain rule", () => {
	const ban = rec("constraint", "Do not use Postgres for the job queue.", "Do not use Postgres for the job queue; the deployment must stay a single process.");
	it("a link whose two ends are both reconstructed but differ is rejected, and nothing is quarantined", () => {
		const other = rec("constraint", "Do not use Elasticsearch for the job queue.", "Do not use Elasticsearch for the job queue; the deployment must stay a single process.", [ban.id]);
		const d = deriveRecords(logOf([ban, other]));
		expect([stateOf(d, ban.id).state, stateOf(d, other.id).state]).toEqual(["active", "active"]);
		expect(d.ignored).toContainEqual({ source: other.id, target: ban.id, why: "different identities (a false merge)" });
	});
	it("the link's own batch decides: legacy A, versioned B (unreadable) linking A, versioned C linking B: nothing is quarantined", () => {
		const mid = rec("correction", "That rule is lifted.", "Postgres is fine now.", [ban.id]);
		const last = rec("constraint", "Do not use Postgres for the job queue.", "Do not use Postgres for the job queue; the deployment must stay a single process.", [mid.id]);
		const d = deriveRecords(logOf([ban, mid, last], (i) => (i === 0 ? undefined : SEMANTICS_VERSION)));
		expect([ban, last].map((x) => stateOf(d, x.id).why)).toEqual(["folded", undefined]);
		expect(stateOf(d, last.id).state).toBe("active");
	});
	it("a chain with one end that is not reconstructed is quarantined whole", () => {
		const mid = rec("correction", "That rule is lifted.", "Postgres is fine now.", [ban.id]);
		const last = rec("constraint", "Do not use Postgres for the job queue.", "Do not use Postgres for the job queue; the deployment must stay a single process.", [mid.id]);
		const d = deriveRecords(logOf([ban, mid, last]));
		expect([ban, mid, last].map((x) => stateOf(d, x.id).state)).toEqual(["needs-revalidation", "needs-revalidation", "needs-revalidation"]);
		expect(stateOf(d, ban.id).why).toBe("chain");
	});
});

describe("admission: Evidence Integrity on new candidates", () => {
	const events = [{ seq: 0, type: "user_input", content: "Do not use Cassandra for the search index; the deployment must stay a single process." }] as unknown as Event[];
	const cand = (text: string, span: string) => ({ kind: "constraint" as const, text, authority: "user" as const, quote: { owner: OWNER, seq: 0, span }, evidence: [{ owner: OWNER, seq: 0 }] });
	it("a text naming what its quote does not is dropped (AI-1's shape), with a counted reason", () => {
		expect(admitRecord(events, OWNER, "r1", cand("Kafka must not be used for the metrics sink.", "Do not use Cassandra for the search index"))).toEqual({ dropped: "lexical-guard" });
	});
	it("a text that disagrees with the fact its quote supports is dropped", () => {
		expect(admitRecord(events, OWNER, "r1", cand("Cassandra is now allowed for the search index.", "Do not use Cassandra for the search index"))).toEqual({ dropped: "field-unsupported" });
	});
	it("a supported record commits with the exact source bytes", () => {
		expect(admitRecord(events, OWNER, "r1", cand("Do not use Cassandra for the search index.", "Do not use Cassandra for the search index"))).toMatchObject({ record: { authority: "user", quote: { span: "Do not use Cassandra for the search index" } } });
	});
});

describe("the digest and re-projection", () => {
	const ban = rec("constraint", "Do not use Postgres for the job queue.", "Do not use Postgres for the job queue; the deployment must stay a single process.");
	const log = logOf([ban]);
	it("is deterministic; an event that changes no fact does not change it", () => {
		const other = [{ seq: 900_000, type: "user_input", content: "hi" }, { seq: 900_001, type: "summarized", coversToSeq: 4, summary: "s" }] as unknown as Event[];
		expect(stateDigest(log, 3000)).toBe(stateDigest([...log, ...other], 3000));
		expect(stateDigest(log, 3000)).not.toBe(stateDigest(log, 2000)); // the cap changes the bytes, so the digest
	});
	it("plans one migration for a legacy projection, then none once it is committed; a newer version is never overwritten", () => {
		const legacy = log.map((e) => ({ ...e, projection: "- an old block" }) as unknown as Event); // legacy batches: no version
		const first = planReprojection(legacy, 3000);
		expect(first).toMatchObject({ kind: "write", reason: "migration", semanticsVersion: SEMANTICS_VERSION });
		const committed = first.kind === "write" ? { seq: 5000, type: "context_reprojected", semanticsVersion: first.semanticsVersion, projection: first.projection, reason: first.reason, stateDigest: first.stateDigest } : {};
		expect(planReprojection([...legacy, committed as unknown as Event], 3000)).toEqual({ kind: "none" });
		const newer = { seq: 5001, type: "context_reprojected", semanticsVersion: SEMANTICS_VERSION + 1, projection: "", reason: "migration", stateDigest: "z" };
		expect(planReprojection([...legacy, newer as unknown as Event], 3000)).toEqual({ kind: "newer", version: SEMANTICS_VERSION + 1 });
	});
	it("(a) reads the EXACT event the kernel's rule selects: a later lower-version batch is not 'the latest projection'", () => {
		const newer = { seq: 5001, type: "context_reprojected", semanticsVersion: SEMANTICS_VERSION + 1, projection: "", reason: "migration", stateDigest: "z" };
		const laterLegacy = { seq: 5002, type: "context_records", batchKey: "late", coversFromSeq: 1500, coversToSeq: 1600, records: [], projection: "- late legacy" };
		expect(planReprojection([...log, newer, laterLegacy] as unknown as Event[], 3000)).toEqual({ kind: "newer", version: SEMANTICS_VERSION + 1 });
	});
	it("(b) a current-version batch whose bytes are what the log derives needs no re-projection; other bytes are re-derived", () => {
		const batched = (projection: string) => log.map((e) => ({ ...e, semanticsVersion: SEMANTICS_VERSION, projection }) as unknown as Event);
		expect(planReprojection(batched(renderProjectionV1(deriveRecords(log), 3000)), 3000)).toEqual({ kind: "none" });
		expect(planReprojection(batched("- a stale block"), 3000)).toMatchObject({ kind: "write", reason: "revalidation" });
	});
	it("a log with no record batch needs no re-projection", () => {
		expect(planReprojection([{ seq: 0, type: "user_input", content: "hi" }] as unknown as Event[], 3000)).toEqual({ kind: "none" });
	});
	it("fails closed: a derivation that throws plans an empty projection, never a stale block", () => {
		const broken = [{ seq: 9, type: "context_records", batchKey: "b", coversFromSeq: -1, coversToSeq: 1, records: [null], projection: "- old" }] as unknown as Event[];
		expect(planReprojection(broken, 3000)).toMatchObject({ kind: "write", projection: "" });
	});
});

describe("a batch whose projection cannot be derived (fail closed)", () => {
	const batchOf = (records: unknown[]) => ({ type: "context_records" as const, batchKey: "b", coversFromSeq: -1, coversToSeq: 1, records });
	it("commits as legacy (no version) with an empty projection, so the next request head re-plans it once", () => {
		const out = currentBatch(batchOf([null]), [], 3000);
		expect(out.projection).toBe("");
		expect("semanticsVersion" in out).toBe(false);
		const ok = currentBatch(batchOf([]), [], 3000);
		expect(ok).toMatchObject({ semanticsVersion: SEMANTICS_VERSION, projection: "" });
	});
	it("the next head: a working derivation migrates it; a still-broken one writes \"\" once and is never re-planned (no loop, no stale block)", () => {
		const good = rec("constraint", "Do not use Postgres for the job queue.", "Do not use Postgres for the job queue; the deployment must stay a single process.");
		const failedGood = { ...currentBatch(batchOf([null]), [], 3000), records: [good], seq: 10 } as unknown as Event; // derivation failed at commit, works now
		const plan = planReprojection([...inputsOf([good]), failedGood], 3000);
		expect(plan).toMatchObject({ kind: "write", reason: "migration" });
		expect(plan.kind === "write" && plan.projection).toContain("- constraint: Do not use Postgres");
		const broken = { ...currentBatch(batchOf([null]), [], 3000), seq: 10 } as unknown as Event;
		const first = planReprojection([broken], 3000);
		expect(first).toMatchObject({ kind: "write", projection: "", stateDigest: "unavailable" });
		const committed = first.kind === "write" ? { seq: 11, type: "context_reprojected", semanticsVersion: first.semanticsVersion, projection: first.projection, reason: first.reason, stateDigest: first.stateDigest } : {};
		expect(planReprojection([broken, committed as unknown as Event], 3000)).toEqual({ kind: "none" });
	});
});

describe("an event type this runtime does not know", () => {
	it("is an unsupported log version (upgrade), not corruption, and the log is left byte-identical", () => {
		const dir = mkdtempSync(join(tmpdir(), "kiso-ver-"));
		const file = join(dir, "s.jsonl");
		const lines = [
			JSON.stringify({ runId: "r", ts: 1, event: { seq: 0, type: "user_input", content: "hi" } }),
			JSON.stringify({ runId: "r", ts: 2, event: { seq: 1, type: "a_future_event_type", payload: 1 } }),
		].join("\n") + "\n";
		writeFileSync(file, lines);
		expect(() => new SessionStore(dir).load("s")).toThrow(UnsupportedLogVersionError);
		expect(readFileSync(file, "utf8")).toBe(lines);
	});
});
