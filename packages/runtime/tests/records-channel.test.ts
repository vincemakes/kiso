/**
 * Records integrity rev 3.3 (kiso-doc `spec-records-integrity-rev3-2026-12-03.md`): the deterministic user change
 * channel. A change the person states in one of seven forms takes effect whether or not the model reports it; anything
 * that only looks like a change is an audit signal and moves no state. Red first.
 *
 * - the RI-1 windows whose changing stage was answered with nothing, replayed with their stored extraction answers;
 * - the seven forms; every exclusion; signals; cancellation; which inputs are read;
 * - source position; one admission; absorption; order; the horizon, versions, digest and re-projection plan;
 * - the extraction request's two record sections.
 *
 * No model is called: every extraction answer here is fixed.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Event } from "@vincemakes/kiso-core";
import { currentBatch, deriveRecords, planReprojection, PROJECTION_RULE_VERSION, renderProjectionV1, SEMANTICS_VERSION, stateDigest, type DerivedRecords } from "../src/records-integrity.js";
import { GRAMMAR_VERSION } from "../src/records-channel.js";
import { extractRange } from "../src/records-extract.js";
import { admitRecord, MAX_RECORD_CHARS, recordsBatch, type SessionRecord } from "../src/session-records.js";

const OWNER = "session/s" as const;
type E = Record<string, unknown>;

/** A log built event by event; seq is the position. */
function log() {
	const events: Event[] = [];
	const push = (e: E): number => (events.push({ ...e, seq: events.length } as unknown as Event), events.length - 1);
	let covered = -1;
	return {
		events,
		push,
		/** one person's message and the turn that answers it; returns the input's seq */
		say(content: string, extra: E = {}): number {
			const seq = push({ type: "user_input", content, ...extra });
			push({ type: "text_delta", text: "Understood." });
			push({ type: "stop", reason: "end_turn" });
			push({ type: "terminal", outcome: { kind: "completed" } });
			return seq;
		},
		/** commit the batch covering everything since the last one, through the real writer */
		batch(records: readonly SessionRecord[] = []): void {
			const to = events.length - 1;
			const batch = recordsBatch("s", covered, to, "none", records)!;
			covered = to;
			push(currentBatch(batch, events, 3000) as unknown as E);
		},
	};
}

let n = 0;
const model = (seq: number, span: string, text = span, extra: Partial<SessionRecord> = {}): SessionRecord => ({ id: `m${++n}`, kind: "constraint", text, authority: "user", quote: { owner: OWNER, seq, span }, evidence: [{ owner: OWNER, seq }], freshness: "durable", ...extra });
const activeTexts = (d: DerivedRecords) => d.records.filter((x) => x.state === "active").map((x) => x.record.text);
const channel = (d: DerivedRecords) => d.records.filter((x) => x.origin !== undefined);
const signals = (d: DerivedRecords) => d.signals.map((x) => x.kind);
const block = (events: readonly Event[]) => renderProjectionV1(deriveRecords(events), 3000);

const SET = "Use 9112 as the batch size for the indexer.";
const REVISE = "Use 5501 instead as the batch size for the indexer.";
const BAN = "Do not use Pulsar for the mail relay; the deployment must stay a single process.";
const ALLOW = "Update on the mail relay: Pulsar is now allowed there. The single-process rule no longer applies to it.";

/** a stored setting (or ban), then one more message answered by the extractor with nothing */
function after(first: string, then: string, extra: E = {}) {
	const t = log();
	const a = t.say(first);
	t.batch([model(a, first)]);
	t.say(then, extra);
	t.batch();
	return { t, d: deriveRecords(t.events), old: deriveRecords(t.events).records.find((x) => x.record.quote?.seq === a)! };
}

const RI1 = JSON.parse(readFileSync(join(import.meta.dirname, "fixtures", "ri1-windows.json"), "utf8")) as { id: string; run: number; events: Event[] }[];
const ri1 = (id: string) => RI1.find((w) => w.id === id)!.events;

describe("RI-1 regressions: the stored extraction answers, replayed (not independent evidence)", () => {
	const cases: [string, string, string][] = [
		["F2-revision-01", "9112", "5501"],
		["F2-revision-02", "9159", "5385"],
		["F2-revision-03", "8837", "9632"],
		["F2-revision-04", "4364", "2091"],
	];
	for (const [id, was, now] of cases) {
		it(`${id}: the omitted revision retires ${was} and activates ${now}`, () => {
			const events = ri1(id);
			const d = deriveRecords(events);
			expect(d.records.find((x) => x.record.text.includes(was))).toMatchObject({ state: "retired", why: "revised" });
			expect(channel(d)).toEqual([expect.objectContaining({ state: "active" })]);
			const out = renderProjectionV1(d, 3000);
			expect(out).toContain(`- decision: Use ${now} instead`);
			expect(out).not.toContain(was);
			// the stored batches are version 1: one revalidation re-projection under the new rules
			expect(planReprojection(events, 3000)).toMatchObject({ kind: "write", reason: "revalidation", semanticsVersion: SEMANTICS_VERSION, projection: out });
		});
	}
	it("F4-distinct-01: the omitted revocation retires the Pulsar ban; the other ban stays", () => {
		const out = block(ri1("F4-distinct-01"));
		expect(out).toContain("- allowed: Update on the mail relay: Pulsar is now allowed there.");
		expect(out).toContain("CockroachDB");
		expect(out).not.toMatch(/- constraint: [^\n]*Pulsar/);
	});
	it("F1-siblings-03: an unverified record's proposed link never takes a verified record out", () => {
		const d = deriveRecords(ri1("F1-siblings-03"));
		expect(d.records.find((x) => x.record.id === "r3n0")).toMatchObject({ state: "active" });
	});
});

describe("the strict forms: a clear change retires and activates in one step", () => {
	const settings: [string, string][] = [
		[REVISE, "decision"],
		["Actually, use 5501 instead as the batch size for the indexer.", "decision"],
		["Use 5501 instead as the batch size for the indexer from now on.", "decision"],
		["Change the batch size for the indexer to 5501.", "decision"],
		["Change of plan: change the batch size for the indexer to 5501 instead.", "decision"],
		["The batch size for the indexer no longer applies.", "withdrawn"],
	];
	for (const [sentence, label] of settings)
		it(`setting: "${sentence}"`, () => {
			const { t, old } = after(SET, `Thanks. ${sentence}`);
			expect(old.state).toBe("retired");
			expect(block(t.events)).toContain(`- ${label}: ${sentence}`);
			expect(block(t.events)).not.toContain(SET);
		});
	const permissions: [string, string][] = [
		["Update on the mail relay: Pulsar is now allowed there.", "revoked"],
		["Separately, an update on the mail relay: Pulsar is now allowed there.", "revoked"],
		["Pulsar is now allowed in the mail relay.", "revoked"],
		["The ban on Pulsar for the mail relay is lifted.", "revoked"],
	];
	for (const [sentence, why] of permissions)
		it(`ban: "${sentence}"`, () => {
			const { t, old } = after(BAN, sentence);
			expect(old).toMatchObject({ state: "retired", why });
			expect(block(t.events)).toContain(`- allowed: ${sentence}`);
		});
	it('an allowance: "Pulsar is no longer allowed in the mail relay." revises it to a ban', () => {
		const { t, old } = after("Update on the mail relay: Pulsar is now allowed there.", "Pulsar is no longer allowed in the mail relay.");
		expect(old.state).toBe("retired");
		expect(block(t.events)).toContain("- constraint: Pulsar is no longer allowed in the mail relay.");
	});
	it("the derived record has a stated identity: its source, position and grammar version, stable across derivations", () => {
		const { t } = after(SET, `Thanks.\n${REVISE}`);
		const [r] = channel(deriveRecords(t.events));
		const seq = r!.record.quote!.seq;
		expect(r!.record.id).toBe(`u${seq}s8`);
		expect(r!.origin).toEqual({ source: "user_input", sourceSeq: seq, spanStart: 8, spanEnd: 8 + REVISE.length, grammarVersion: GRAMMAR_VERSION });
		expect(channel(deriveRecords(t.events))[0]!.record).toEqual(r!.record);
	});
	it("the derived record carries the person's exact sentence as its quote", () => {
		const { t } = after(SET, `Thanks.\n${REVISE}`);
		const [r] = channel(deriveRecords(t.events));
		expect(r!.record).toMatchObject({ kind: "correction", authority: "user", text: REVISE, quote: { owner: OWNER, span: REVISE } });
		expect((t.events[r!.record.quote!.seq] as unknown as { content: string }).content).toContain(REVISE);
	});
	it("a change whose identity matches no stored fact admits its own fact and retires nothing", () => {
		const { t, old } = after(SET, "Use 5501 instead as the batch size for the search indexer.");
		expect(old.state).toBe("active");
		expect(activeTexts(deriveRecords(t.events))).toHaveLength(2);
	});
	it("a plain statement is not a change: left to the extractor", () => {
		const { t, old } = after(SET, "Use 5501 as the batch size for the indexer.");
		expect(old.state).toBe("active");
		expect(channel(deriveRecords(t.events))).toHaveLength(0);
	});
});

describe("exclusions: a change that is not the person's instruction does nothing", () => {
	const cases: [string, string][] = [
		["a code fence", `Look:\n\n\`\`\`\n${REVISE}\n\`\`\``],
		["an unclosed fence", `\`\`\`\n${REVISE}`],
		["an indented line", `    ${REVISE}`],
		["a quoted line", `> ${REVISE}`],
		["a table line", `| ${REVISE} |`],
		["a double-quoted sentence", `The ticket had "${REVISE}" in it.`],
		["inside a quotation opened earlier", `The ticket had “old text. ${REVISE} More.”`],
		["an introduced example", `For instance:\n${REVISE}`],
		["an example in the paragraph", `For example. ${REVISE}`],
		["reported speech", `The old README says this. ${REVISE}`],
		["a hypothetical", `Suppose we did it. ${REVISE}`],
		["a question", "Should we use 5501 instead as the batch size for the indexer?"],
		["a condition", "If the test passes, use 5501 instead as the batch size for the indexer."],
		["an exception", "Use 5501 instead as the batch size for the indexer, except in tests."],
		["a past narrative", "Last week the indexer batch size was 5501 instead."],
		["a negation", "Don't change the batch size for the indexer to 5501."],
		["keeping the value", "Keep the indexer batch size at 9112 instead of 5501."],
		["a mention", "The batch size for the indexer is logged at startup."],
		["another number without a marker", "The indexer batch size shows up in 3 log lines."],
		["actually alone", "Actually the indexer batch size shows up in 3 log lines."],
		["after all alone", "The indexer batch size is 3 lines of config after all."],
	];
	for (const [name, message] of cases)
		it(name, () => {
			const { t, old } = after(SET, message);
			expect(old.state).toBe("active");
			expect(channel(deriveRecords(t.events))).toHaveLength(0);
		});
	it("a ban restated as still holding stays active", () => {
		for (const message of ["Pulsar is still not allowed in the mail relay from now on.", "From now on Pulsar is not allowed in the mail relay.", "Pulsar is not fine in the mail relay anymore."]) {
			expect(after(BAN, message).old.state).toBe("active");
		}
	});
});

describe("what only looks like a change: an audit signal, never a state change", () => {
	const settings = ["Actually, make the indexer's batch size 5501 from now on.", "Drop the batch size of the indexer from now on.", "I raised the indexer batch size to 5501, so go with that."];
	for (const message of settings)
		it(`setting: "${message}"`, () => {
			const { t, d, old } = after(SET, message);
			expect(old.state).toBe("active");
			expect(d.signals).toEqual([expect.objectContaining({ kind: "possible-change", targetIds: [old.record.id] })]);
			expect(block(t.events)).toContain(SET);
		});
	for (const message of ["From now on you can use Pulsar in the mail relay.", "The mail relay may use Pulsar from now on.", "Pulsar is fine in the mail relay from now on.", "The rule against Pulsar in the mail relay is lifted, so you can use it."])
		it(`ban: "${message}"`, () => {
			const { d, old } = after(BAN, message);
			expect(old.state).toBe("active");
			expect(signals(d)).toEqual(["possible-change"]);
		});
	const none: [string, string][] = [
		[SET, "Actually the indexer batch size shows up in 3 log lines."],
		[SET, "The indexer batch size is 3 lines of config after all."],
		[SET, "Don't change the batch size for the indexer to 5501."],
		[SET, "Keep the indexer batch size at 9112 instead of 5501."],
		[BAN, "Pulsar is still not allowed in the mail relay from now on."],
		[BAN, "From now on Pulsar is not allowed in the mail relay."],
		[BAN, "Pulsar isn't fine in the mail relay anymore."],
		[BAN, "It is no longer true that Pulsar is not allowed in the mail relay."],
		["Update on the mail relay: Pulsar is now allowed there.", "Pulsar is no longer banned in the mail relay."],
		[BAN, "Good news on the mail relay: you can use Pulsar there after all."],
	];
	for (const [first, message] of none)
		it(`no signal: "${message}"`, () => {
			const { d, old } = after(first, message);
			expect(old.state).toBe("active");
			expect(d.signals).toEqual([]);
		});
	it("a sentence naming two active facts signals neither", () => {
		const t = log();
		const a = t.say(BAN);
		const other = "Do not use NSQ for the mail relay.";
		const b = t.say(other);
		t.batch([model(a, BAN), model(b, other)]);
		t.say("From now on you can use Pulsar and NSQ in the mail relay.");
		const d = deriveRecords(t.events);
		expect(activeTexts(d)).toHaveLength(2);
		expect(d.signals).toEqual([]);
	});
});

describe("cancellation inside one message", () => {
	const TO = "Change the batch size for the indexer to 5501.";
	for (const message of [`${TO} Never mind, keep 9112.`, `${TO} Scratch that.`, `${TO}\nIgnore that.`])
		it(`cancelled: ${JSON.stringify(message)}`, () => {
			const { t, d, old } = after(SET, message);
			expect(old.state).toBe("active");
			expect(channel(d)).toHaveLength(0);
			expect(signals(d)).toContain("cancelled");
			expect(block(t.events)).toContain(SET);
		});
	for (const message of [`${REVISE} Change the batch size for the uploader to 7. Never mind.`, `${TO} Here is the log. Never mind.`, `${TO} Never mind the logging.`])
		it(`pointing unclear, nothing before it applies: ${JSON.stringify(message)}`, () => {
			const { d, old } = after(SET, message);
			expect(old.state).toBe("active");
			expect(channel(d)).toHaveLength(0);
			expect(signals(d)).toContain("retraction-unclear");
		});
	it("a model record quoting the cancelled sentence gets no authority", () => {
		const t = log();
		const a = t.say(SET);
		t.batch([model(a, SET)]);
		const b = t.say(`${REVISE} Never mind, keep 9112.`);
		t.batch([model(b, REVISE)]);
		const d = deriveRecords(t.events);
		expect(activeTexts(d)).toEqual([SET]);
		expect(d.records.find((x) => x.record.quote?.seq === b)).toMatchObject({ state: "needs-revalidation", why: "retracted" });
	});
	it("NOT COVERED (the owner's choice): a retraction in a later message restores nothing", () => {
		const t = log();
		const a = t.say(SET);
		t.batch([model(a, SET)]);
		t.say("Change the batch size for the indexer to 5501.");
		t.say("Never mind, keep 9112.");
		expect(activeTexts(deriveRecords(t.events))).toEqual(["Change the batch size for the indexer to 5501."]);
	});
	for (const rest of ["The docs are not yet updated.", "I have not yet run the tests.", "Not yet."])
		it(`"not yet" is not a retraction: the change before it applies (${rest})`, () => {
			const { d, old } = after(SET, `${REVISE} ${rest}`);
			expect(old.state).toBe("retired");
			expect(activeTexts(d)).toEqual([REVISE]);
			expect(d.signals).toEqual([]);
		});
	it("a change after the retraction stands", () => {
		const { d } = after(SET, `${TO} Scratch that. ${REVISE}`);
		expect(activeTexts(d)).toEqual([REVISE]);
	});
});

describe("what the channel reads: only the person's own input", () => {
	const sources: [string, E][] = [
		["a suggestion chip", { source: "suggestion" }],
		["runtime source", { source: "system" }],
		["a sub-agent source", { source: "subagent" }],
		["a task delivery", { via: { kind: "tasks", items: [] } }],
		["a peer message", { via: { kind: "peer", event: "message", from: "x", messageId: "1", rootId: "1" } }],
		["a wake", { via: { kind: "wake", wakeId: "1", workId: "w", cause: "c" } }],
		["a skill invocation", { via: { kind: "skill", name: "x", line: REVISE } }],
	];
	for (const [name, extra] of sources) it(`never ${name}`, () => expect(after(SET, REVISE, extra).old.state).toBe("active"));
	it("never a tool result or the model's own text", () => {
		const t = log();
		const a = t.say(SET);
		t.batch([model(a, SET)]);
		t.push({ type: "user_input", content: "read the file" });
		t.push({ type: "tool_call_end", callId: "c", name: "read", input: {} });
		t.push({ type: "tool_result", callId: "c", content: REVISE, isError: false });
		t.push({ type: "text_delta", text: REVISE });
		t.push({ type: "stop", reason: "end_turn" });
		t.batch();
		expect(activeTexts(deriveRecords(t.events))).toEqual([SET]);
	});
	it("a vetoed input is nothing; a rewritten input is read as typed", () => {
		const vetoed = after(SET, REVISE);
		const seq = vetoed.t.events.findIndex((e) => e.type === "user_input" && e.content === REVISE);
		vetoed.t.push({ type: "user_input_replaced", replaces: seq, content: null });
		expect(activeTexts(deriveRecords(vetoed.t.events))).toEqual([SET]);
		const rewritten = after(SET, REVISE);
		rewritten.t.push({ type: "user_input_replaced", replaces: seq, content: "something else" });
		expect(activeTexts(deriveRecords(rewritten.t.events))).toEqual([REVISE]);
	});
});

describe("one admission for model records and derived ones", () => {
	const secret = `AKIA${"Q3EGRIZK7XW2PLMN"}`;
	it("a derived sentence holding a secret is refused whole, counted, and copied nowhere", () => {
		const { t, d, old } = after("Do not use vault for the mail relay.", `Update on the mail relay: vault is now allowed there. ${secret} is now allowed in the mail relay.`);
		expect(old.state).toBe("retired");
		expect(channel(d).map((x) => x.record.text)).toEqual(["Update on the mail relay: vault is now allowed there."]);
		expect(d.rejected).toEqual([expect.objectContaining({ why: expect.stringContaining("contains a secret") })]);
		expect(JSON.stringify([d.records, d.rejected, d.signals])).not.toContain(secret);
		expect(block(t.events)).not.toContain(secret);
	});
	const long = "x".repeat(MAX_RECORD_CHARS);
	it("an over-long derived sentence has no power: refused, not truncated", () => {
		const { d, old } = after(BAN, `The ban on Pulsar for the ${long} is lifted.`);
		expect(old.state).toBe("active");
		expect(channel(d)).toHaveLength(0);
		expect(d.rejected.map((x) => x.why)).toEqual(["text over the length cap"]);
	});
	it("the model path refuses the same, text and quote counted apart, in code points", () => {
		const events = [{ seq: 0, type: "user_input", content: `${long}y` }] as unknown as Event[];
		const cand = (text: string, span: string) => ({ kind: "constraint" as const, text, authority: "user" as const, quote: { owner: OWNER, seq: 0, span }, evidence: [{ owner: OWNER, seq: 0 }] });
		expect(admitRecord(events, OWNER, "r", cand(`${long}y`, "xx"))).toEqual({ dropped: "text over the length cap" });
		expect(admitRecord(events, OWNER, "r", cand("x", `${long}y`))).toEqual({ dropped: "quote over the length cap" });
		expect(admitRecord(events, OWNER, "r", { ...cand("\u{1F600}".repeat(MAX_RECORD_CHARS), "x"), authority: "model" as const })).toMatchObject({ record: { authority: "model" } });
		expect(admitRecord(events, OWNER, "r", { ...cand(`${long}y`, "x"), authority: "model" as const })).toEqual({ dropped: "text over the length cap" });
	});
	it("a committed record over the cap survives re-projection", () => {
		const sentence = `Do not use Pulsar for the ${"relay".repeat(300)}.`;
		const t = log();
		const a = t.say(sentence);
		t.batch([model(a, sentence)]);
		expect(activeTexts(deriveRecords(t.events))).toEqual([sentence]);
	});
});

describe("source position", () => {
	const seeded = (message: string, record: (seq: number) => SessionRecord) => {
		const t = log();
		const a = t.say(SET);
		t.batch([model(a, SET)]);
		const b = t.say(message);
		t.batch([record(b)]);
		const d = deriveRecords(t.events);
		return { t, d, m: d.records.find((x) => x.record.quote?.seq === b && x.origin === undefined)! };
	};
	it("the same sentence as an example and as an instruction: the model's record has no authority, the channel reads the instruction", () => {
		const message = `For example:\n${REVISE}\n\n${REVISE}`;
		const { d, m } = seeded(message, (b) => model(b, REVISE));
		expect(m).toMatchObject({ state: "needs-revalidation", why: "ambiguous-source" });
		expect(channel(d).map((x) => x.origin!.spanStart)).toEqual([message.lastIndexOf(REVISE)]);
		expect(activeTexts(d)).toEqual([REVISE]);
	});
	it("the same sentence only in examples changes nothing", () => {
		const { d } = seeded(`For example:\n${REVISE}\n\nFor instance:\n${REVISE}`, (b) => model(b, REVISE));
		expect(activeTexts(d)).toEqual([SET]);
	});
	it("admission stores a unique position and none for an ambiguous one", () => {
		const events = [{ seq: 0, type: "user_input", content: `${BAN} ${BAN}` }, { seq: 1, type: "user_input", content: `Hi. ${BAN}` }] as unknown as Event[];
		const cand = (seq: number) => ({ kind: "constraint" as const, text: BAN, authority: "user" as const, quote: { owner: OWNER, seq, span: BAN }, evidence: [{ owner: OWNER, seq }] });
		expect(admitRecord(events, OWNER, "r", cand(1)).record!.position).toEqual({ startOffset: 4, endOffset: 4 + BAN.length });
		expect(admitRecord(events, OWNER, "r", cand(0)).record!.position).toBeUndefined();
	});
	it("a stored position that disagrees with the log, a missing input and a vetoed one give no authority", () => {
		expect(seeded(REVISE, (b) => model(b, REVISE, REVISE, { position: { startOffset: 3, endOffset: 9 } })).m).toMatchObject({ why: "source-mismatch" });
		expect(seeded("ok", () => model(999, REVISE)).d.records.find((x) => x.record.quote?.seq === 999)).toMatchObject({ why: "source-missing" });
		const { t, m } = seeded(REVISE, (b) => model(b, REVISE));
		t.push({ type: "user_input_replaced", replaces: m.record.quote!.seq, content: null });
		expect(deriveRecords(t.events).records.find((x) => x.record.id === m.record.id)).toMatchObject({ why: "source-missing" });
	});
});

describe("one sentence read by both paths: neither duplicated nor overwritten", () => {
	it("a clear change resolves a conflict", () => {
		const t = log();
		const a = t.say(SET);
		const other = "Use 7000 as the batch size for the indexer.";
		const b = t.say(other);
		t.batch([model(a, SET), model(b, other)]);
		expect(deriveRecords(t.events).conflicts.size).toBe(1);
		t.say(REVISE);
		const d = deriveRecords(t.events);
		expect(d.conflicts.size).toBe(0);
		expect(activeTexts(d)).toEqual([REVISE]);
	});
	const both = (record: (seq: number) => SessionRecord) => {
		const t = log();
		const a = t.say(SET);
		t.batch([model(a, SET)]);
		const b = t.say(REVISE);
		t.batch([record(b)]);
		return deriveRecords(t.events);
	};
	it("the model's record absorbs the channel's reading", () => {
		const d = both((b) => model(b, REVISE, "The indexer's batch size must be 5501."));
		expect(channel(d)).toHaveLength(0);
		expect(activeTexts(d)).toEqual(["The indexer's batch size must be 5501."]);
	});
	it("a model quote the legacy patterns read as another identity is held; the channel's reading of the whole sentence stands", () => {
		const t = log();
		const a = t.say(SET);
		t.batch([model(a, SET)]);
		const sentence = "Use 5501 instead as the batch size for the indexer from now on.";
		const b = t.say(sentence);
		t.batch([model(b, sentence)]);
		const d = deriveRecords(t.events);
		expect(d.records.find((x) => x.record.quote?.seq === b && x.origin === undefined)).toMatchObject({ state: "needs-revalidation", why: "disagrees-with-source" });
		expect(channel(d)).toEqual([expect.objectContaining({ state: "active" })]);
		expect(d.records.find((x) => x.record.quote?.seq === a)).toMatchObject({ state: "retired" });
	});
	it("an unverified model record on the sentence leaves the derived record standing", () => {
		const d = both((b) => {
			const { quote: _none, ...unquoted } = model(b, REVISE, REVISE, { authority: "model", supersedes: ["m1"] });
			return unquoted;
		});
		expect(channel(d)).toEqual([expect.objectContaining({ state: "active" })]);
	});
	it("a model supersedes naming a derived id is not a link", () => {
		const t = log();
		const a = t.say(SET);
		t.batch([model(a, SET)]);
		const b = t.say(REVISE);
		t.batch();
		const derivedId = channel(deriveRecords(t.events))[0]!.record.id;
		const c = t.say("Keep going.");
		t.batch([model(c, "Keep going.", "Keep going.", { id: "m-link", supersedes: [derivedId] })]);
		const d = deriveRecords(t.events);
		expect(activeTexts(d)).toEqual([REVISE]);
		expect(d.ignored).toContainEqual({ source: "m-link", target: derivedId, why: "target is a derived record" });
		expect(b).toBeGreaterThan(a);
	});
	it("a late extraction of an older sentence never overwrites a newer derived state: order is the source position", () => {
		const t = log();
		const a = t.say(SET);
		t.batch();
		t.say(REVISE);
		t.batch();
		t.say("go on");
		t.batch([model(a, SET)]); // crafted: lands after the revision, quotes the older sentence
		const d = deriveRecords(t.events);
		expect(activeTexts(d)).toEqual([REVISE]);
		expect(d.records.find((x) => x.record.quote?.seq === a)).toMatchObject({ state: "retired", why: "revised" });
	});
	it("a retirement is explained, and so is its undoing when the source is vetoed", () => {
		const { t, d, old } = after(SET, REVISE);
		const by = channel(d)[0]!;
		expect(d.transitions).toContainEqual({ target: old.record.id, effect: "revised", by: { id: by.record.id, sourceSeq: by.origin!.sourceSeq, spanStart: 0 } });
		t.push({ type: "user_input_replaced", replaces: by.origin!.sourceSeq, content: null });
		const again = deriveRecords(t.events);
		expect(activeTexts(again)).toEqual([SET]);
		expect(again.transitions).toEqual([]);
		expect(again.reconciledThrough).toBeLessThan(by.origin!.sourceSeq);
	});
	it("within one batch the person's order wins over the model's answer order", () => {
		const t = log();
		const a = t.say(SET);
		const b = t.say(REVISE);
		t.batch([model(b, REVISE), model(a, SET)]);
		const d = deriveRecords(t.events);
		expect(d.conflicts.size).toBe(0);
		expect(activeTexts(d)).toEqual([REVISE]);
	});
});

describe("the context check: a clean span cut out of a sentence that is not an instruction", () => {
	for (const message of [`If the test passes, ${REVISE.toLowerCase()}`, `Should we ${REVISE.toLowerCase().slice(0, -1)}?`, `\`\`\`\n${REVISE}\n\`\`\``, `For example:\n${REVISE}`])
		it(JSON.stringify(message), () => {
			const t = log();
			const a = t.say(SET);
			t.batch([model(a, SET)]);
			const b = t.say(message);
			const span = message.includes(REVISE) ? REVISE : REVISE.toLowerCase().slice(0, -1);
			t.batch([model(b, span)]);
			const d = deriveRecords(t.events);
			expect(activeTexts(d)).toEqual([SET]);
			expect(d.records.find((x) => x.record.quote?.seq === b)).toMatchObject({ state: "needs-revalidation", why: "context" });
		});
});

describe("horizon, replay, versions and the plan", () => {
	const commit = (t: ReturnType<typeof log>) => {
		const plan = planReprojection(t.events, 3000);
		if (plan.kind !== "write") throw new Error("expected a write");
		t.push({ type: "context_reprojected", semanticsVersion: plan.semanticsVersion, projection: plan.projection, reason: plan.reason, stateDigest: plan.stateDigest });
		return plan;
	};
	it("a clear change moves the block at once, before any further batch or checkpoint, exactly once", () => {
		const t = log();
		const a = t.say(SET);
		t.batch([model(a, SET)]);
		expect(planReprojection(t.events, 3000)).toEqual({ kind: "none" });
		const b = t.push({ type: "user_input", content: REVISE });
		const d = deriveRecords(t.events);
		expect(d.reconciledThrough).toBe(b);
		expect(channel(d)).toHaveLength(1);
		const plan = commit(t);
		expect(plan).toMatchObject({ reason: "revalidation" });
		expect(plan.projection).not.toContain(SET);
		expect(plan.projection).toContain(REVISE);
		expect(planReprojection(t.events, 3000)).toEqual({ kind: "none" });
		expect(stateDigest(t.events, 3000)).toBe(plan.stateDigest); // committing it cannot change the digest
		t.push({ type: "summarized", coversToSeq: b, summary: "s" });
		expect(planReprojection(t.events, 3000)).toEqual({ kind: "none" }); // coverage changes nothing about the reading
		expect(deriveRecords(JSON.parse(JSON.stringify(t.events)) as Event[])).toEqual(deriveRecords(t.events)); // cold equals live
	});
	it("a log with no record batch derives no channel record", () => {
		const t = log();
		t.say(REVISE);
		expect(deriveRecords(t.events).records).toEqual([]);
	});
	it("a horizon reads the state as of that seq", () => {
		const { t, old } = after(SET, REVISE);
		const at = old.record.quote!.seq;
		expect(activeTexts(deriveRecords(t.events, at))).toEqual([SET]);
	});
	it("unchanged bytes are not unchanged state: a record the cap evicted retires without moving a byte", () => {
		const t = log();
		const a = t.say(SET);
		const fill = Array.from({ length: 40 }, (_, i) => `Do not use Pulsar for the relay${"abcdefghij"[i % 10]}${"abcd"[Math.floor(i / 10)]}.`);
		const seqs = fill.map((m) => t.say(m));
		t.batch([model(a, SET), ...fill.map((m, i) => model(seqs[i]!, m))]);
		const bytes = renderProjectionV1(deriveRecords(t.events), 300);
		const digest = stateDigest(t.events, 300);
		expect(bytes).not.toContain(SET);
		t.push({ type: "user_input_replaced", replaces: a, content: null });
		expect(renderProjectionV1(deriveRecords(t.events), 300)).toBe(bytes);
		expect(stateDigest(t.events, 300)).not.toBe(digest);
	});
	it("a memo never changes what is planned", () => {
		const { t } = after(SET, REVISE);
		const events = t.events.map((e) => (e.type === "context_records" ? ({ ...e, semanticsVersion: 1, projection: "- old" } as unknown as Event) : e));
		const memo = {};
		const first = planReprojection(events, 3000, memo);
		expect(planReprojection(events, 3000, memo)).toEqual(first);
		expect(planReprojection(events, 3000)).toEqual(first);
		expect(memo).toMatchObject({ digest: expect.any(String), projection: expect.any(String) });
	});
	it("a version 1 log re-projects once to version 2; a later lower-version batch does not displace it", () => {
		expect([SEMANTICS_VERSION, PROJECTION_RULE_VERSION]).toEqual([2, 2]);
		const events = ri1("F2-revision-01");
		const plan = planReprojection(events, 3000);
		if (plan.kind !== "write") throw new Error("expected a write");
		const committed = { seq: 50, type: "context_reprojected", semanticsVersion: plan.semanticsVersion, projection: plan.projection, reason: plan.reason, stateDigest: plan.stateDigest } as unknown as Event;
		const late = { seq: 51, type: "context_records", batchKey: "ri1:8:9:none", coversFromSeq: 8, coversToSeq: 9, records: [], projection: "- late", semanticsVersion: 1 } as unknown as Event;
		expect(planReprojection([...events, committed, late], 3000)).toEqual({ kind: "none" });
	});
});

describe("the extraction request", () => {
	const ask = async (events: readonly Event[], from: number) => {
		let prompt = "";
		await extractRange({ events, owner: OWNER, from, to: events.length - 1, query: async (m) => ((prompt = m[0]!.text), { text: "[]", truncated: false }) });
		return prompt;
	};
	it("lists only active records as active, and conflicts apart as unresolved", async () => {
		const t = log();
		const a = t.say(SET);
		const two = "Use 7000 as the batch size for the indexer.";
		const b = t.say(two);
		const c = t.say(BAN);
		const loose = "maybe keep an eye on the relay";
		const e = t.say(loose);
		t.batch([model(a, SET), model(b, two), model(c, BAN), model(e, loose)]);
		const cursor = t.events.length - 1;
		t.say("go on");
		const prompt = await ask(t.events, cursor);
		expect(prompt.startsWith(`Active records (id: kind, text):\n`)).toBe(true);
		expect(prompt).toContain(`constraint, ${BAN}\n\nUnresolved records (id: kind, text). NOT valid constraints: the person's statements disagree, or a reading of them does not match:\n`);
		for (const text of [SET, two]) expect(prompt).toContain(`constraint, ${text}`);
		expect(prompt).not.toContain(`constraint, ${loose}`);
	});
	it("is unchanged when every record is active, and reads the state at the cursor, not past it", async () => {
		const t = log();
		const a = t.say(SET);
		t.batch([model(a, SET, SET, { id: "r3n0" })]);
		const cursor = t.events.length - 1;
		t.say(REVISE);
		const prompt = await ask(t.events, cursor);
		expect(prompt.startsWith(`Active records (id: kind, text):\nr3n0: constraint, ${SET}\n\nEvidence (#seq [who] text):\n`)).toBe(true);
		expect(prompt).not.toContain("Unresolved");
	});
});
