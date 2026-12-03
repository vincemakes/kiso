/**
 * Records integrity, the wiring (the projection stays ISOLATED: the #568 strip keeps every block away from the model
 * until RI-1 passes and the owner says go). Records ON:
 * - a new batch is committed under the current semantics version, with the V1 projection that includes it, so it is
 *   visible through a current-version projection before the next request (condition b);
 * - a log whose rendered projection is legacy gets ONE context_reprojected (migration) through the run's writer at a
 *   request head, before that request; never twice (the digest), and never over a newer version;
 * - a session holding a re-projection opens new runs normally, live and after a cold resume (openRunId);
 * - the extractor sees the stored, not-retired records (the runtime's derivation, not model-proposed retirements).
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createFauxProvider, type FauxScript } from "@vincemakes/kiso-evals";
import { projectMessages, renderedRecordsEvent, type Adapter, type AdapterEvent, type Event, type StreamOptions } from "@vincemakes/kiso-core";
import { createAgent, SessionStore } from "../src/index.js";
import { EXTRACTOR_SYSTEM } from "../src/records-extract.js";
import { SEMANTICS_VERSION } from "../src/records-integrity.js";

const VALID_SUMMARY = ["## Goal", "g", "## Constraints", "c", "## User requests", "u", "## Files and changes", "f", "## Errors and fixes", "none", "## Current work", "w", "## Next steps", "n"].join("\n");
const BAN = "Do not use Redis for the job queue; the deployment must stay a single process.";
const say = (text: string) => ({ events: [{ type: "text_delta" as const, text }, { type: "stop" as const, reason: "end_turn" as const }] });
const usage = (inputTokens: number) => ({ type: "usage" as const, inputTokens, outputTokens: 200, cacheRead: inputTokens - 100, cacheWrite: null, known: true });
const banRecord = (id: string, seq: number, supersedes: string[] = []) => ({ id, kind: "constraint", text: "Do not use Redis for the job queue.", authority: "user", quote: { owner: "session/s", seq, span: BAN }, evidence: [{ owner: "session/s", seq }], freshness: "durable", supersedes });

/** A legacy log: a stated ban, a checkpoint, and a batch from before the semantics version existed (no version, a stale block). */
async function seedLegacy(store: SessionStore, extra: Record<string, unknown>[] = []): Promise<void> {
	let seq = 0;
	const put = (e: Record<string, unknown>) => store.append("s", "r1", { seq: seq++, ...e } as Event);
	await put({ type: "user_input", content: BAN });
	await put({ type: "text_delta", text: "ok" });
	await put({ type: "stop", reason: "end_turn" });
	await put({ type: "terminal", outcome: { kind: "completed" } });
	await put({ type: "summarized", coversToSeq: 3, summary: VALID_SUMMARY });
	await put({ type: "context_records", batchKey: "s:-1:3:4", coversFromSeq: -1, coversToSeq: 3, records: [banRecord("r3n0", 0)], projection: "- constraint: a stale legacy block" });
	for (const e of extra) await put(e);
}

function harness(dir: string, main: FauxScript, answers: string[] = [], tiers = true) {
	const faux = createFauxProvider(main);
	const requests: StreamOptions[] = [];
	const extractions: StreamOptions[] = [];
	const adapter: Adapter = {
		stream(opts) {
			if (opts.systemPrompt !== EXTRACTOR_SYSTEM) return requests.push(opts), faux.stream(opts);
			extractions.push(opts);
			const a = answers.shift() ?? "[]";
			return { async *[Symbol.asyncIterator](): AsyncIterator<AdapterEvent> { yield { seq: 0, type: "text_delta", text: a }; yield { seq: 0, type: "stop", reason: "end_turn" }; } };
		},
	};
	const store = new SessionStore(dir);
	const agent = createAgent({ model: "faux", store, tools: [], adapter, systemPrompt: "test", contextPolicy: { ...(tiers ? { tiers: { windowTokens: 200_000 } } : {}), records: { enabled: true } } });
	return { requests, extractions, store, agent, events: () => store.load("s").map((x) => x.event) };
}
const drive = async (s: { run(i: string): AsyncIterable<unknown> }, input: string) => {
	for await (const _ of s.run(input)) void _;
	await new Promise((res) => setTimeout(res, 20));
};
const reprojections = (events: readonly Event[]) => events.filter((e) => e.type === "context_reprojected");
const carriesBlock = (reqs: readonly StreamOptions[]) => reqs.some((r) => r.messages.some((m) => m.role === "user" && m.source === "system" && typeof m.content === "string" && m.content.startsWith("Session records:")));

describe("wiring: a legacy log is re-projected once, at a request head, before that request", () => {
	it("one migration re-projection, committed before the first request, never a second; the model still sees no block", async () => {
		const dir = mkdtempSync(join(tmpdir(), "kiso-wire-"));
		const pre = new SessionStore(dir);
		await seedLegacy(pre);
		await pre.closeAll();
		const t = harness(dir, [say("a"), say("b")]);
		const s = await t.agent.session({ id: "s" });
		await drive(s, "first");
		const r = reprojections(t.events());
		expect(r).toHaveLength(1);
		expect(r[0]).toMatchObject({ semanticsVersion: SEMANTICS_VERSION, reason: "migration" });
		expect((r[0] as { projection: string }).projection).toContain("- constraint: Do not use Redis for the job queue.");
		expect((r[0] as { projection: string }).projection).not.toContain("stale legacy block");
		const firstRequestSeq = t.events().find((e) => e.type === "text_delta" && e.seq > 6)!.seq;
		expect(r[0]!.seq).toBeLessThan(firstRequestSeq); // committed at the request head, before the model answered
		expect(renderedRecordsEvent(t.events())).toBe(r[0]); // the kernel now selects it
		await drive(s, "second");
		expect(reprojections(t.events())).toHaveLength(1); // idempotent: the digest is unchanged
		expect(carriesBlock(t.requests)).toBe(false); // still isolated (#568)
	});

	it("a session holding a re-projection opens new runs normally, live and after a cold resume, with no second re-projection", async () => {
		const dir = mkdtempSync(join(tmpdir(), "kiso-wire-"));
		const pre = new SessionStore(dir);
		await seedLegacy(pre);
		await pre.closeAll();
		const t = harness(dir, [say("a"), say("b")]);
		const s = await t.agent.session({ id: "s" });
		await drive(s, "first");
		await drive(s, "second"); // a new run, not refused as an open one
		expect(t.events().filter((e) => e.type === "terminal")).toHaveLength(3);
		await t.agent.close();
		const again = harness(dir, [say("c")]);
		const s2 = await again.agent.session({ id: "s" });
		await drive(s2, "after a restart");
		expect(again.events().filter((e) => e.type === "terminal")).toHaveLength(4);
		expect(reprojections(again.events())).toHaveLength(1);
	});

	it("a newer-version projection is never overwritten", async () => {
		const dir = mkdtempSync(join(tmpdir(), "kiso-wire-"));
		const pre = new SessionStore(dir);
		await seedLegacy(pre, [{ type: "context_reprojected", semanticsVersion: SEMANTICS_VERSION + 1, projection: "", reason: "migration", stateDigest: "newer" }]);
		await pre.closeAll();
		const t = harness(dir, [say("a")]);
		const s = await t.agent.session({ id: "s" });
		await drive(s, "first");
		expect(reprojections(t.events())).toHaveLength(1); // only the newer one already there
	});
});

describe("wiring: the re-projection lands at the FIRST request head, independent of compaction", () => {
	for (const tiers of [true, false]) {
		it(`tiers ${tiers ? "on" : "off"}, no compaction in the run: committed before the first request, and that request (pre-strip) carries the v1 block, not the legacy one`, async () => {
			const dir = mkdtempSync(join(tmpdir(), "kiso-wire-"));
			const pre = new SessionStore(dir);
			await seedLegacy(pre);
			await pre.closeAll();
			const t = harness(dir, [say("a")], [], tiers);
			const s = await t.agent.session({ id: "s" });
			await drive(s, "first");
			const ev = t.events();
			expect(ev.filter((e) => e.type === "summarized")).toHaveLength(1); // only the seeded checkpoint: nothing compacted
			const r = reprojections(ev);
			expect(r).toHaveLength(1);
			const answer = ev.find((e) => e.type === "text_delta" && e.seq > r[0]!.seq)!;
			// what the kernel assembled for that first request: the log up to its head (the strip, #568, is bypassed here)
			const head = ev.filter((e) => e.seq < answer.seq);
			const block = projectMessages(head).flatMap((m) => (m.role === "user" && m.source === "system" ? [m.content] : []));
			expect(block).toHaveLength(1);
			expect(block[0]).toContain("- constraint: Do not use Redis for the job queue.");
			expect(block[0]).not.toContain("stale legacy block");
			expect(renderedRecordsEvent(head)).toBe(r[0]);
			expect(t.requests).toHaveLength(1);
			expect(carriesBlock(t.requests)).toBe(false); // and the model still received none
		});
	}
});

describe("wiring: a new batch is current at once (condition b)", () => {
	it("a batch commits under the current semantics version with the V1 projection that includes its fact; no re-projection follows", async () => {
		const dir = mkdtempSync(join(tmpdir(), "kiso-wire-"));
		const store = new SessionStore(dir);
		let seq = 0;
		await store.append("s", "r1", { seq: seq++, type: "user_input", content: BAN } as Event);
		await store.append("s", "r1", { seq: seq++, type: "text_delta", text: "ok" } as Event);
		await store.append("s", "r1", { seq: seq++, type: "stop", reason: "end_turn" } as Event);
		await store.append("s", "r1", { seq: seq++, type: "terminal", outcome: { kind: "completed" } } as Event);
		await store.closeAll();
		const answer = JSON.stringify([{ kind: "constraint", text: "Do not use Redis for the job queue.", authority: "user", quote: BAN, evidence: [0] }]);
		const t = harness(dir, [{ events: [usage(155_000), ...say(VALID_SUMMARY).events] }, say("a"), say("b"), say("c")], [answer]);
		const s = await t.agent.session({ id: "s" });
		await drive(s, "one");
		await drive(s, "two");
		await drive(s, "three");
		const batch = t.events().find((e): e is Event & { type: "context_records" } => e.type === "context_records" && e.records.length > 0);
		expect(batch).toMatchObject({ semanticsVersion: SEMANTICS_VERSION });
		expect(batch!.projection).toContain("- constraint: Do not use Redis for the job queue.");
		expect(reprojections(t.events())).toHaveLength(0);
		expect(carriesBlock(t.requests)).toBe(false);
	});
});

describe("wiring: a clear change in the raw tail moves the block before the next model request, with no compaction", () => {
	it("the first request after the person's change no longer claims the old value; the model still receives no block", async () => {
		const dir = mkdtempSync(join(tmpdir(), "kiso-wire-"));
		const pre = new SessionStore(dir);
		const old = "Use 9112 as the batch size for the indexer.";
		const now = "Use 5501 instead as the batch size for the indexer.";
		let seq = 0;
		const put = (e: Record<string, unknown>) => pre.append("s", "r1", { seq: seq++, ...e } as Event);
		await put({ type: "user_input", content: old });
		await put({ type: "text_delta", text: "ok" });
		await put({ type: "stop", reason: "end_turn" });
		await put({ type: "terminal", outcome: { kind: "completed" } });
		const record = { id: "r3n0", kind: "decision", text: old, authority: "user", quote: { owner: "session/s", seq: 0, span: old }, evidence: [{ owner: "session/s", seq: 0 }], freshness: "durable" };
		await put({ type: "context_records", batchKey: "s:-1:3:none", coversFromSeq: -1, coversToSeq: 3, records: [record], projection: `Session records: x\n\n- decision: ${old}`, semanticsVersion: SEMANTICS_VERSION });
		await pre.closeAll();
		const t = harness(dir, [say("a")], [], false);
		const s = await t.agent.session({ id: "s" });
		await drive(s, now);
		const ev = t.events();
		expect(ev.filter((e) => e.type === "summarized")).toHaveLength(0);
		const answer = ev.filter((e) => e.type === "text_delta").at(-1)!;
		const block = renderedRecordsEvent(ev.filter((e) => e.seq < answer.seq))!.projection!;
		expect(block).toContain(`- decision: ${now}`);
		expect(block).not.toContain("9112");
		expect(t.requests).toHaveLength(1);
		expect(carriesBlock(t.requests)).toBe(false);
	});
});

describe("wiring: the extractor sees what the runtime derived", () => {
	it("a record a model-proposed false link retired under the old reducer is still listed for the extractor", async () => {
		const dir = mkdtempSync(join(tmpdir(), "kiso-wire-"));
		const pre = new SessionStore(dir);
		const other = { id: "r9n0", kind: "constraint", text: "Do not use Kafka for the job queue.", authority: "user", quote: { owner: "session/s", seq: 7, span: "Do not use Kafka for the job queue; the deployment must stay a single process." }, evidence: [{ owner: "session/s", seq: 7 }], freshness: "durable", supersedes: ["r3n0"] };
		await seedLegacy(pre, [
			{ type: "user_input", content: "Do not use Kafka for the job queue; the deployment must stay a single process." },
			{ type: "text_delta", text: "ok" },
			{ type: "stop", reason: "end_turn" },
			{ type: "terminal", outcome: { kind: "completed" } },
			{ type: "context_records", batchKey: "s:3:9:none", coversFromSeq: 3, coversToSeq: 9, records: [other] },
		]);
		await pre.closeAll();
		const t = harness(dir, [say("a")], ["[]"]);
		const s = await t.agent.session({ id: "s" });
		await drive(s, "go on");
		await drive(s, "and more");
		const prompt = t.extractions.map((x) => JSON.stringify(x.messages)).join("\n");
		expect(t.extractions.length).toBeGreaterThan(0);
		expect(prompt).toContain("Do not use Redis for the job queue."); // the Kafka ban never retired it
	});
});
