/**
 * 0.58.0 release isolation for session records (NOT the records integrity
 * fix; kiso-doc `spec-records-integrity-2026-12-03.md` § 7, option b): the
 * main model never receives a records block on ANY path, while extraction
 * keeps writing its batches as before.
 *
 * - a new batch stores `projection: ""` (an explicit empty string clears an
 *   earlier block in the kernel's projection; an omitted field would not);
 * - a log that already holds a non-empty projection (written by unreleased
 *   main, e.g. dogfood and evaluation stores) sends no block either: not on
 *   a run with no new batch, not on a cold resume, not on a summary request;
 * - records off is unchanged: with no stored projection the request is the
 *   very object the kernel built.
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createFauxProvider, type FauxScript } from "@vincemakes/kiso-evals";
import { defineTool, projectMessages, type Adapter, type AdapterEvent, type Event, type StreamOptions } from "@vincemakes/kiso-core";
import { createAgent, SessionStore } from "../src/index.js";
import { EXTRACTOR_SYSTEM } from "../src/records-extract.js";
import { PROJECTION_HEADER } from "../src/session-records.js";
import { stripRecordProjections, withoutRecordProjections } from "../src/records-isolation.js";

const VALID_SUMMARY = ["## Goal", "g", "## Constraints", "c", "## User requests", "u", "## Files and changes", "f", "## Errors and fixes", "none", "## Current work", "w", "## Next steps", "n"].join("\n");
const BIG = "line of source text\n".repeat(2_000);
const LEGACY = `${PROJECTION_HEADER}\n\n- constraint: Never use Redis for session state.`;
const readFile = defineTool({ name: "read_file", description: "read", parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] }, execute: async () => ({ content: BIG, isError: false }) });
const usage = (inputTokens: number) => ({ type: "usage" as const, inputTokens, outputTokens: 200, cacheRead: inputTokens - 100, cacheWrite: null, known: true });
const call = (callId: string, billed: number) => ({ events: [{ type: "tool_call_end" as const, callId, name: "read_file", input: { path: `${callId}.ts` } }, usage(billed), { type: "stop" as const, reason: "tool_use" as const }] });
const say = (text: string) => ({ events: [{ type: "text_delta" as const, text }, { type: "stop" as const, reason: "end_turn" as const }] });

/** A plain history; `legacy` adds a checkpoint and a context_records batch holding a NON-EMPTY projection, as unreleased main wrote them. */
async function seed(store: SessionStore, legacy: boolean): Promise<void> {
	let seq = 0;
	const put = (e: Record<string, unknown>) => store.append("s", "r1", { seq: seq++, ...e } as Event);
	await put({ type: "user_input", content: "Never use Redis for session state. Work through the repo." });
	for (let i = 0; i < 5; i++) {
		await put({ type: "tool_call_end", callId: `s${i}`, name: "read_file", input: { path: `f${i}.ts` } });
		await put({ type: "stop", reason: "tool_use" });
		await put({ type: "tool_result", callId: `s${i}`, content: i < 4 ? "short" : BIG, isError: false });
	}
	await put({ type: "text_delta", text: "read them all" });
	await put({ type: "stop", reason: "end_turn" });
	await put({ type: "terminal", outcome: { kind: "completed" } });
	if (legacy) {
		const covers = seq - 1;
		await put({ type: "summarized", coversToSeq: covers, summary: VALID_SUMMARY });
		await put({ type: "context_records", batchKey: `s:-1:${covers}:${covers + 1}`, coversFromSeq: -1, coversToSeq: covers, records: [], projection: LEGACY });
	}
}

function router(main: FauxScript, answers: string[]) {
	const faux = createFauxProvider(main);
	const requests: StreamOptions[] = [];
	const adapter: Adapter = {
		stream(opts) {
			if (opts.systemPrompt !== EXTRACTOR_SYSTEM) return requests.push(opts), faux.stream(opts);
			const a = answers.shift() ?? "[]";
			return {
				async *[Symbol.asyncIterator](): AsyncIterator<AdapterEvent> {
					yield { seq: 0, type: "text_delta", text: a };
					yield { seq: 0, type: "stop", reason: "end_turn" };
				},
			};
		},
	};
	return { adapter, requests };
}

async function open(dir: string, main: FauxScript, answers: string[], records: boolean | undefined, legacy?: boolean) {
	const store = new SessionStore(dir);
	if (legacy !== undefined) await seed(store, legacy);
	const r = router(main, answers);
	const agent = createAgent({
		model: "faux",
		store,
		tools: [readFile],
		adapter: r.adapter,
		systemPrompt: "you are a test agent",
		contextPolicy: { tiers: { windowTokens: 200_000 }, ...(records !== undefined ? { records: { enabled: records } } : {}) },
	});
	const s = await agent.session({ id: "s" });
	const drive = async (input: string) => {
		for await (const _ of s.run(input)) void _;
		await new Promise((res) => setTimeout(res, 20)); // let an overlapped extraction settle
	};
	return { ...r, s, agent, store, drive, events: () => store.load("s").map((x) => x.event) };
}
const dirOf = () => mkdtempSync(join(tmpdir(), "kiso-iso-"));
const carriesBlock = (reqs: readonly StreamOptions[]) =>
	reqs.some((r) => r.messages.some((m) => m.role === "user" && typeof m.content === "string" && (m.content.includes(PROJECTION_HEADER) || m.content.includes("- constraint:"))));
const batches = (events: readonly Event[]) => events.filter((e): e is Event & { type: "context_records" } => e.type === "context_records");
const constraint = JSON.stringify([{ kind: "constraint", text: "no Redis for session state", authority: "user", quote: "Never use Redis for session state.", evidence: [0] }]);

describe("release isolation: records ON, a new session", () => {
	it("extraction still commits its records, the batch stores an explicit empty projection, and no request carries a block", async () => {
		const t = await open(dirOf(), [call("c1", 155_000), say(VALID_SUMMARY), say("done"), say("again"), say("third")], [constraint], true, false);
		await t.drive("continue");
		await t.drive("more");
		const b = batches(t.events());
		expect(b).toHaveLength(1);
		expect(b[0]!.records).toEqual([expect.objectContaining({ kind: "constraint", authority: "user" })]); // extraction unchanged
		expect(b[0]!.projection).toBe(""); // explicit "", never an omitted field
		expect(t.requests.length).toBeGreaterThan(2);
		expect(carriesBlock(t.requests)).toBe(false);
	});
});

describe("release isolation: a log that already holds a non-empty projection", () => {
	for (const records of [true, false, undefined]) {
		it(`records ${String(records)}: a run with no new batch sends no block, and the session's projected messages hold none`, async () => {
			const t = await open(dirOf(), [say("ok"), say("ok again")], [], records, true);
			expect(projectMessages(t.events()).some((m) => m.role === "user" && m.content === LEGACY)).toBe(true); // the kernel alone would render it
			await t.drive("go on");
			await t.drive("and again");
			// records off: no batch can arrive, so the stored block is the latest the kernel would render; records on: the
			// run-end extraction may commit a new batch (it stores ""), and the first request precedes it either way
			if (records !== true) expect(batches(t.events())).toHaveLength(1);
			expect(carriesBlock(t.requests)).toBe(false);
			expect(t.s.projected().some((m) => m.role === "user" && m.content === LEGACY)).toBe(false);
		});
	}

	it("a cold resume (a new process opening the stored log) sends no block, on the run and on a summary request", async () => {
		const dir = dirOf();
		const first = await open(dir, [say("ok")], [], true, true);
		await first.drive("first process");
		await first.agent.close();
		// a new agent over the same directory: nothing carried in memory
		const t = await open(dir, [say("a"), say("b"), say(VALID_SUMMARY)], [], true);
		await t.drive("resumed");
		await t.drive("more");
		await t.s.summarize({ keepRounds: 1 }); // the summary request (in-band, on the projected messages)
		expect(t.events().filter((e) => e.type === "summarized").length).toBe(2);
		expect(carriesBlock(t.requests)).toBe(false);
		expect(carriesBlock(first.requests)).toBe(false);
	});
});

describe("release isolation: records off is unchanged", () => {
	it("with no stored projection, the wrapper hands the adapter the very request object the kernel built", () => {
		const seen: StreamOptions[] = [];
		const inner: Adapter = { stream: (o) => (seen.push(o), (async function* () {})()) };
		const events = [{ seq: 0, type: "user_input", content: "hi" }] as unknown as Event[];
		const opts: StreamOptions = { model: "m", messages: [{ role: "user", content: "hi" }, { role: "user", content: "program text", source: "system" }] };
		void withoutRecordProjections(inner, () => events).stream(opts);
		expect(seen[0]).toBe(opts); // identity: byte-identical by construction
		const msgs = projectMessages(events);
		expect(stripRecordProjections(msgs, events)).toBe(msgs);
	});

	it("a records-off session's requests equal the kernel's own projection, request for request", async () => {
		const t = await open(dirOf(), [say("ok"), say("ok again")], [], undefined, false);
		await t.drive("go on");
		await t.drive("and again");
		const last = t.requests.at(-1)!;
		const before = t.events().filter((e) => e.seq < (t.events().filter((x) => x.type === "user_input").at(-1)!.seq + 1));
		expect(last.messages).toEqual(projectMessages(before));
	});
});

// Regression set asked for at the #568 review: the strip removes ONLY a stored record projection.
describe("release isolation: what is never removed", () => {
	const BOOT = "Lease bootstrap: the work's starting state.";
	const ev = (list: Record<string, unknown>[]) => list.map((e, seq) => ({ seq, ...e })) as unknown as Event[];

	it("a context_bootstrap message stays, even when its bytes equal a stored record projection", () => {
		const events = ev([
			{ type: "context_bootstrap", meta: {}, projection: LEGACY },
			{ type: "user_input", content: "hi" },
			{ type: "context_records", batchKey: "k", coversFromSeq: -1, coversToSeq: 1, records: [], projection: LEGACY },
		]);
		const msgs = [{ role: "user" as const, content: LEGACY, source: "system" as const }, { role: "user" as const, content: "hi" }];
		expect(stripRecordProjections(msgs, events)).toEqual(msgs);
	});

	it("a person's own message stays, even when it repeats a stored projection word for word; other program text stays", () => {
		const events = ev([
			{ type: "user_input", content: LEGACY },
			{ type: "context_records", batchKey: "k", coversFromSeq: -1, coversToSeq: 0, records: [], projection: LEGACY },
		]);
		const person = { role: "user" as const, content: LEGACY };
		const other = { role: "user" as const, content: "some other program text", source: "system" as const };
		const block = { role: "user" as const, content: LEGACY, source: "system" as const };
		expect(stripRecordProjections([person, other, block], events)).toEqual([person, other]);
	});

	it("a lease session with a stored projection: the first request opens with the bootstrap and carries no records block", async () => {
		const dir = dirOf();
		const store = new SessionStore(dir);
		let seq = 0;
		const put = (e: Record<string, unknown>) => store.append("s", "r1", { seq: seq++, ...e } as Event);
		await put({ type: "context_bootstrap", meta: { leaseId: "L1" }, projection: BOOT });
		await put({ type: "user_input", content: "Never use Redis for session state." });
		await put({ type: "text_delta", text: "ok" });
		await put({ type: "stop", reason: "end_turn" });
		await put({ type: "terminal", outcome: { kind: "completed" } });
		await put({ type: "summarized", coversToSeq: 4, summary: VALID_SUMMARY });
		await put({ type: "context_records", batchKey: "s:0:4:5", coversFromSeq: 0, coversToSeq: 4, records: [], projection: LEGACY });
		await store.closeAll();
		const t = await open(dir, [say("hello")], [], true);
		await t.drive("start the work");
		expect(t.requests[0]!.messages[0]).toEqual({ role: "user", content: BOOT, source: "system" });
		expect(carriesBlock(t.requests)).toBe(false);
	});
});

describe("release isolation: the other paths into a request", () => {
	it("records off, a manual compaction of a log holding a stored projection: the summary request carries no block", async () => {
		const t = await open(dirOf(), [say("a"), say("b"), say(VALID_SUMMARY)], [], false, true);
		await t.drive("one");
		await t.drive("two");
		await t.s.summarize({ keepRounds: 1 });
		expect(t.events().filter((e) => e.type === "summarized")).toHaveLength(2);
		expect(carriesBlock(t.requests)).toBe(false);
	});

	it("resume() of an interrupted run on a log holding a stored projection sends no block", async () => {
		const dir = dirOf();
		const store = new SessionStore(dir);
		await seed(store, true);
		const next = store.load("s").length;
		await store.append("s", "r2", { seq: next, type: "user_input", content: "keep going" } as Event); // the run died before any answer
		await store.closeAll();
		const t = await open(dir, [say("resumed")], [], true);
		for await (const _ of t.s.resume()) void _;
		expect(t.requests.length).toBeGreaterThan(0);
		expect(carriesBlock(t.requests)).toBe(false);
	});
});

describe("records integrity wiring: effective history and the isolation read the kernel's own rule", () => {
	const base = [
		{ seq: 0, type: "user_input", content: "first" },
		{ seq: 1, type: "text_delta", text: "a" },
		{ seq: 2, type: "stop", reason: "end_turn" },
		{ seq: 3, type: "user_input", content: "second" },
		{ seq: 4, type: "text_delta", text: "b" },
		{ seq: 5, type: "stop", reason: "end_turn" },
		{ seq: 6, type: "summarized", coversToSeq: 2, summary: "the checkpoint" },
	];
	const legacy = { seq: 7, type: "context_records", batchKey: "k7", coversFromSeq: -1, coversToSeq: 2, records: [], projection: "- legacy block" };
	const reproj = { seq: 8, type: "context_reprojected", semanticsVersion: 1, projection: "- v1 block", reason: "migration", stateDigest: "d" };
	const lower = { seq: 9, type: "context_records", batchKey: "k9", coversFromSeq: 2, coversToSeq: 5, records: [], projection: "- later legacy block" };
	const logs = [[...base, legacy], [...base, legacy, reproj], [...base, legacy, reproj, lower]].map((l) => l as unknown as Event[]);

	it("parity: effective history and the kernel agree on which block renders, on every log shape", async () => {
		const { parityMismatches } = await import("../src/effective-history.js");
		const { renderedRecordsEvent } = await import("@vincemakes/kiso-core");
		for (const events of logs) {
			expect(parityMismatches(events)).toEqual([]);
			const shown = projectMessages(events).flatMap((m) => (m.role === "user" && m.source === "system" ? [m.content] : []));
			expect(shown).toEqual([renderedRecordsEvent(events)!.projection]);
		}
		expect(renderedRecordsEvent(logs[2]!)).toMatchObject({ type: "context_reprojected", semanticsVersion: 1, stateDigest: "d" }); // the exact event, never "the latest"
	});

	it("a context_reprojected is inert for the conversation: never a message of its own, only the selected block", () => {
		const without = projectMessages(logs[0]!).filter((m) => !(m.role === "user" && m.source === "system"));
		for (const events of logs.slice(1)) {
			const msgs = projectMessages(events);
			expect(msgs.filter((m) => !(m.role === "user" && m.source === "system"))).toEqual(without);
			expect(msgs.filter((m) => m.role === "user" && m.source === "system")).toHaveLength(1);
		}
	});

	it("while the isolation is in force, a re-projected block is stripped too", () => {
		for (const events of logs.slice(1)) expect(stripRecordProjections(projectMessages(events), events).some((m) => m.role === "user" && m.source === "system")).toBe(false);
	});
});
