/**
 * Legacy logs of the retired session records. Nothing writes a records event
 * any more; these are hand-written logs in the shapes the feature left behind,
 * and they must keep working:
 *
 * - a log holding a non-empty `context_records.projection`, and one holding a
 *   `context_reprojected` of a higher semantics version on top of it, loads,
 *   resumes and takes new events;
 * - no request carries either block (the kernel no longer renders one: ADR-0063
 *   Amendment 6): not on a run, not on a cold resume, not on a summary request,
 *   not on resume() of an interrupted run, not on a follow-up;
 * - a `context_bootstrap` still opens the first request, and a person's own
 *   message that repeats a stored projection word for word is still sent;
 * - every request equals the kernel's own projection of the log;
 * - no session appends a records event, whatever its log holds.
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createFauxProvider, type FauxScript } from "@vincemakes/kiso-evals";
import { defineTool, projectMessages, type Adapter, type AdapterEvent, type Event, type StreamOptions } from "@vincemakes/kiso-core";
import { createAgent, SessionStore } from "../src/index.js";

const VALID_SUMMARY = ["## Goal", "g", "## Constraints", "c", "## User requests", "u", "## Files and changes", "f", "## Errors and fixes", "none", "## Current work", "w", "## Next steps", "n"].join("\n");
const BIG = "line of source text\n".repeat(2_000);
/** The header the retired writer put on every block, byte for byte. */
const PROJECTION_HEADER =
	"Session records: program-derived context kept from earlier in this session, not a new request from the person.\n" +
	"Priority: the person's newest words > newer records > older records > the checkpoint summary > your own inference.";
const LEGACY = `${PROJECTION_HEADER}\n\n- constraint: Never use Redis for session state.`;
const REPROJECTED = `${PROJECTION_HEADER}\n\n- constraint: Never use Memcached for session state.`;
const readFile = defineTool({ name: "read_file", description: "read", parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] }, execute: async () => ({ content: BIG, isError: false }) });
const usage = (inputTokens: number) => ({ type: "usage" as const, inputTokens, outputTokens: 200, cacheRead: inputTokens - 100, cacheWrite: null, known: true });
const call = (callId: string, billed: number) => ({ events: [{ type: "tool_call_end" as const, callId, name: "read_file", input: { path: `${callId}.ts` } }, usage(billed), { type: "stop" as const, reason: "tool_use" as const }] });
const say = (text: string) => ({ events: [{ type: "text_delta" as const, text }, { type: "stop" as const, reason: "end_turn" as const }] });

type Shape = "plain" | "records" | "reprojected";
/** A plain history; `records` adds a checkpoint and a context_records batch holding a NON-EMPTY projection; `reprojected` adds a
 *  context_reprojected of a higher semantics version, holding another, on top of it. */
async function seed(store: SessionStore, shape: Shape): Promise<void> {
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
	if (shape === "plain") return;
	const covers = seq - 1;
	await put({ type: "summarized", coversToSeq: covers, summary: VALID_SUMMARY });
	await put({ type: "context_records", batchKey: `s:-1:${covers}:${covers + 1}`, coversFromSeq: -1, coversToSeq: covers, records: [{ kind: "constraint", text: "no Redis for session state" }], projection: LEGACY });
	if (shape === "reprojected") await put({ type: "context_reprojected", semanticsVersion: 7, projection: REPROJECTED, reason: "migration", stateDigest: "d" });
}

async function open(dir: string, main: FauxScript, shape?: Shape) {
	const store = new SessionStore(dir);
	if (shape !== undefined) await seed(store, shape);
	const faux = createFauxProvider(main);
	const requests: StreamOptions[] = [];
	const adapter: Adapter = { stream: (opts) => (requests.push(opts), faux.stream(opts)) };
	const agent = createAgent({ model: "faux", store, tools: [readFile], adapter, systemPrompt: "you are a test agent", contextPolicy: { tiers: { windowTokens: 200_000 } } });
	const s = await agent.session({ id: "s" });
	const drive = async (input: string) => {
		for await (const _ of s.run(input)) void _;
	};
	return { adapter, requests, s, agent, store, drive, events: () => store.load("s").map((x) => x.event) };
}
const dirOf = () => mkdtempSync(join(tmpdir(), "kiso-iso-"));
const carriesBlock = (reqs: readonly StreamOptions[]) =>
	reqs.some((r) => r.messages.some((m) => m.role === "user" && typeof m.content === "string" && (m.content.includes(PROJECTION_HEADER) || m.content.includes("- constraint:"))));
const recordsEvents = (events: readonly Event[]) => events.filter((e) => e.type === "context_records" || e.type === "context_reprojected");
const stored = (shape: Shape) => (shape === "plain" ? 0 : shape === "records" ? 1 : 2);

describe("legacy records: a log that holds a stored projection keeps working", () => {
	for (const shape of ["records", "reprojected"] as const) {
		it(`${shape}: it loads, runs and takes new events; no request carries a block, and nothing new is written`, async () => {
			const t = await open(dirOf(), [say("ok"), say("ok again")], shape);
			const before = t.events().length;
			expect(projectMessages(t.events()).some((m) => m.role === "user" && m.source === "system")).toBe(false); // the kernel renders no block
			await t.drive("go on");
			await t.drive("and again");
			expect(t.events().length).toBeGreaterThan(before);
			expect(t.events().at(-1)!.type).toBe("terminal");
			expect(recordsEvents(t.events())).toHaveLength(stored(shape)); // only the seeded ones
			expect(t.requests).toHaveLength(2);
			expect(carriesBlock(t.requests)).toBe(false);
			expect(t.s.projected().some((m) => m.role === "user" && (m.content === LEGACY || m.content === REPROJECTED))).toBe(false);
		});

		it(`${shape}: a cold resume (a new process opening the stored log) sends no block, on the run and on a summary request`, async () => {
			const dir = dirOf();
			const first = await open(dir, [say("ok")], shape);
			await first.drive("first process");
			await first.agent.close();
			// a new agent over the same directory: nothing carried in memory
			const t = await open(dir, [say("a"), say("b"), say(VALID_SUMMARY)]);
			await t.drive("resumed");
			await t.drive("more");
			await t.s.summarize({ keepRounds: 1 }); // the summary request (in-band, on the projected messages)
			expect(t.events().filter((e) => e.type === "summarized").length).toBe(2);
			expect(recordsEvents(t.events())).toHaveLength(stored(shape));
			expect(carriesBlock(t.requests)).toBe(false);
			expect(carriesBlock(first.requests)).toBe(false);
		});
	}
});

describe("legacy records: nothing writes a records event any more", () => {
	it("a session that checkpoints in a run, ends runs and is reopened appends none", async () => {
		const dir = dirOf();
		const t = await open(dir, [call("c1", 155_000), say(VALID_SUMMARY), say("done"), say("again")], "plain");
		await t.drive("continue");
		await t.drive("more");
		expect(t.events().some((e) => e.type === "summarized")).toBe(true);
		await t.agent.close();
		const again = await open(dir, [say("reopened")]);
		await again.drive("once more");
		expect(recordsEvents(again.events())).toEqual([]);
	});
});

describe("legacy records: a request is the kernel's projection of the log", () => {
	it("its requests equal the kernel's own projection, request for request", async () => {
		const t = await open(dirOf(), [say("ok"), say("ok again")], "plain");
		await t.drive("go on");
		await t.drive("and again");
		const last = t.requests.at(-1)!;
		const before = t.events().filter((e) => e.seq < (t.events().filter((x) => x.type === "user_input").at(-1)!.seq + 1));
		expect(last.messages).toEqual(projectMessages(before));
	});

	it("so are a legacy log's, and they equal the projection of the same log without its records events", async () => {
		const t = await open(dirOf(), [say("ok"), say("ok again")], "reprojected");
		await t.drive("go on");
		await t.drive("and again");
		const last = t.requests.at(-1)!;
		const before = t.events().filter((e) => e.seq < (t.events().filter((x) => x.type === "user_input").at(-1)!.seq + 1));
		expect(last.messages).toEqual(projectMessages(before));
		expect(last.messages).toEqual(projectMessages(before.filter((e) => e.type !== "context_records" && e.type !== "context_reprojected")));
	});
});

// Regression set asked for at the #568 review: the strip removes ONLY a stored record projection.
describe("legacy records: what a request still carries", () => {
	const BOOT = "Lease bootstrap: the work's starting state.";

	it("a person's own message that repeats a stored projection word for word is sent as they wrote it", async () => {
		const t = await open(dirOf(), [say("noted")], "records");
		await t.drive(LEGACY);
		const sent = t.requests[0]!.messages.filter((m) => m.role === "user" && m.content === LEGACY);
		expect(sent).toEqual([{ role: "user", content: LEGACY }]); // theirs, once, and not program-written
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
		const t = await open(dir, [say("hello")]);
		await t.drive("start the work");
		expect(t.requests[0]!.messages[0]).toEqual({ role: "user", content: BOOT, source: "system" });
		expect(carriesBlock(t.requests)).toBe(false);
		expect(t.requests[0]!.messages.filter((m) => m.role === "user" && m.source === "system")).toHaveLength(1); // the bootstrap alone
	});
});

describe("legacy records: the other paths into a request", () => {
	it("a manual compaction of a log holding a stored projection: the summary request carries no block", async () => {
		const t = await open(dirOf(), [say("a"), say("b"), say(VALID_SUMMARY)], "reprojected");
		await t.drive("one");
		await t.drive("two");
		await t.s.summarize({ keepRounds: 1 });
		expect(t.events().filter((e) => e.type === "summarized")).toHaveLength(2);
		expect(carriesBlock(t.requests)).toBe(false);
	});

	it("resume() of an interrupted run on a log holding a stored projection sends no block", async () => {
		const dir = dirOf();
		const store = new SessionStore(dir);
		await seed(store, "reprojected");
		const next = store.load("s").length;
		await store.append("s", "r2", { seq: next, type: "user_input", content: "keep going" } as Event); // the run died before any answer
		await store.closeAll();
		const t = await open(dir, [say("resumed")]);
		for await (const _ of t.s.resume()) void _;
		expect(t.requests.length).toBeGreaterThan(0);
		expect(carriesBlock(t.requests)).toBe(false);
	});
});

describe("legacy records: follow-up", () => {
	for (const shape of ["records", "reprojected"] as const) {
		it(`${shape}: a follow-up after a run on a legacy log carries no block and writes nothing`, async () => {
			const t = await open(dirOf(), [say("ok"), say("the next line")], shape);
			await t.drive("go on");
			const before = t.events().length;
			expect(await t.s.followUp({ ask: "What should the person ask next?" })).toBe("the next line");
			expect(t.requests).toHaveLength(2);
			expect(carriesBlock(t.requests)).toBe(false);
			expect(t.events()).toHaveLength(before);
		});
	}
});

describe("legacy records: effective history agrees with the projection", () => {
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

	it("parity holds on every log shape, and none renders a program-written message", async () => {
		const { parityMismatches } = await import("../src/effective-history.js");
		for (const events of logs) {
			expect(parityMismatches(events)).toEqual([]);
			expect(projectMessages(events).some((m) => m.role === "user" && m.source === "system")).toBe(false);
		}
	});

	it("the records events change nothing in the conversation", () => {
		const without = projectMessages(logs[0]!.filter((e) => e.type !== "context_records"));
		for (const events of logs) expect(projectMessages(events)).toEqual(without);
	});
});
