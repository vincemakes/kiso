/**
 * #26 rev 1.5 (spec § 2.4a), the M2 records side: a cold resume in needs_relief re-asks compact("overflow").
 * The overflow point lands a settled batch together with its relief (#561), as separate appends:
 * stop(context_window) → context_records → summarized → retry. A crash after the batch but before the relief
 * leaves needs_relief, so the resumed run asks the point again; a crash after the relief leaves retry_pending.
 * Either way no batch may be written twice, and no two batches may cover the same range.
 */
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createFauxProvider, type FauxScript } from "@vincemakes/kiso-evals";
import { defineTool, type Adapter, type AdapterEvent, type Event, type StreamOptions } from "@vincemakes/kiso-core";
import { createAgent, SessionStore } from "../src/index.js";
import { EXTRACTOR_SYSTEM } from "../src/records-extract.js";

const VALID_SUMMARY = ["## Goal", "g", "## Constraints", "c", "## User requests", "u", "## Files and changes", "f", "## Errors and fixes", "none", "## Current work", "w", "## Next steps", "n"].join("\n");
const BIG = "line of source text\n".repeat(2_000);
const readFile = defineTool({ name: "read_file", description: "read", parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] }, execute: async () => ({ content: BIG, isError: false }) });
const say = (text: string) => ({ events: [{ type: "text_delta" as const, text }, { type: "stop" as const, reason: "end_turn" as const }] });
const refused = { events: [{ type: "text_delta" as const, text: "partial" }, { type: "stop" as const, reason: "context_window" as const }] };
const constraint = JSON.stringify([{ kind: "constraint", text: "no Redis for session state", authority: "user", quote: "Never use Redis for session state.", evidence: [0] }]);

async function seed(store: SessionStore): Promise<void> {
	let seq = 0;
	await store.append("s", "r1", { seq: seq++, type: "user_input", content: "Never use Redis for session state. Work through the repo." });
	for (let i = 0; i < 5; i++) {
		await store.append("s", "r1", { seq: seq++, type: "tool_call_end", callId: `s${i}`, name: "read_file", input: { path: `f${i}.ts` } });
		await store.append("s", "r1", { seq: seq++, type: "stop", reason: "tool_use" });
		await store.append("s", "r1", { seq: seq++, type: "tool_result", callId: `s${i}`, content: BIG, isError: false });
	}
	await store.append("s", "r1", { seq: seq++, type: "text_delta", text: "read them all" });
	await store.append("s", "r1", { seq: seq++, type: "stop", reason: "end_turn" });
	await store.append("s", "r1", { seq: seq++, type: "terminal", outcome: { kind: "completed" } });
}

/**
 * Main requests go to the faux script; extraction requests are answered in order, then "[]". With `holdUntilMain`,
 * the FIRST extraction answers only once that main request (1-based) is on the wire: the batch then settles after
 * that run's request-mode point (where it would otherwise land) and before the overflow point.
 */
function router(main: FauxScript, answers: string[], holdUntilMain?: number) {
	const faux = createFauxProvider(main);
	const requests: StreamOptions[] = [];
	let open!: () => void;
	const gate = holdUntilMain === undefined ? Promise.resolve() : new Promise<void>((res) => { open = res; });
	let held = holdUntilMain !== undefined;
	const adapter: Adapter = {
		stream(opts) {
			if (opts.systemPrompt !== EXTRACTOR_SYSTEM) {
				requests.push(opts);
				if (requests.length !== holdUntilMain) return faux.stream(opts);
				return { async *[Symbol.asyncIterator](): AsyncIterator<AdapterEvent> { open(); await new Promise((res) => setTimeout(res, 20)); yield* faux.stream(opts); } };
			}
			const a = answers.shift() ?? "[]";
			const wait = held ? gate : Promise.resolve();
			held = false;
			return { async *[Symbol.asyncIterator](): AsyncIterator<AdapterEvent> { await wait; yield { seq: 0, type: "text_delta", text: a }; yield { seq: 0, type: "stop", reason: "end_turn" }; } };
		},
	};
	return { adapter, requests };
}

const agentOf = (store: SessionStore, adapter: Adapter) =>
	createAgent({ model: "faux", store, tools: [readFile], adapter, systemPrompt: "you are a test agent", contextPolicy: { tiers: { windowTokens: 200_000 }, records: { enabled: true } } });
const eventsOf = (file: string): Event[] => readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => (JSON.parse(l) as { event: Event }).event);
const batches = (events: readonly Event[]) => events.filter((e): e is Event & { type: "context_records" } => e.type === "context_records");
const settle = () => new Promise((res) => setTimeout(res, 30));

/** The uncrashed history: run 1 settles a batch; run 2's request is refused (stop context_window) and the overflow point lands it with its relief. */
async function uncrashed(): Promise<{ dir: string; file: string; events: Event[] }> {
	const dir = mkdtempSync(join(tmpdir(), "kiso-26-records-"));
	const store = new SessionStore(dir);
	await seed(store);
	const r = router([say("ok"), refused, say(VALID_SUMMARY), say("recovered")], [constraint], 2);
	const s = await agentOf(store, r.adapter).session({ id: "s" });
	for await (const _ of s.run("continue")) void _;
	await settle();
	for await (const _ of s.run("more")) void _;
	await settle();
	await store.closeAll();
	const file = join(dir, "s.jsonl");
	return { dir, file, events: eventsOf(file) };
}

describe("#26 × M2b: a crash around the overflow point's batch never duplicates it", () => {
	it("the uncrashed path: stop(context_window) → context_records → summarized → the retry completes", async () => {
		const { events } = await uncrashed();
		const cw = events.findIndex((e) => e.type === "stop" && e.reason === "context_window");
		expect(cw).toBeGreaterThan(0);
		expect(events.slice(cw + 1, cw + 3).map((e) => e.type)).toEqual(["context_records", "summarized"]);
		expect(events.at(-1)).toMatchObject({ type: "terminal", outcome: { kind: "completed" } });
	});

	for (const at of ["context_records", "summarized"] as const) {
		it(`crash right after ${at}: the cold resume writes no batch twice and no overlapping range, and completes`, async () => {
			const { dir, file, events } = await uncrashed();
			const cw = events.findIndex((e) => e.type === "stop" && e.reason === "context_window");
			const cut = events.findIndex((e, i) => i > cw && e.type === at);
			const lines = readFileSync(file, "utf8").split("\n").filter(Boolean);
			writeFileSync(file, `${lines.slice(0, cut + 1).join("\n")}\n`);
			const before = batches(eventsOf(file));
			expect(before).toHaveLength(1);

			const store = new SessionStore(dir);
			// needs_relief (after the batch alone) asks the point again, so a summary is owed; retry_pending goes straight to the retry
			// two more runs after the resume: an extraction the resume started lands at a later request, so the check sees it
			const r = router([...(at === "context_records" ? [say(VALID_SUMMARY)] : []), say("recovered"), say("next"), say("last")], []);
			const s = await agentOf(store, r.adapter).session({ id: "s" });
			for await (const _ of s.resume()) void _;
			await settle();
			const resumedTerminal = s.log.all.at(-1);
			for (const input of ["next", "last"]) {
				for await (const _ of s.run(input)) void _;
				await settle();
			}
			await store.closeAll();
			const after = eventsOf(file);
			const b = batches(after);
			expect(new Set(b.map((x) => x.batchKey)).size, "a batchKey written twice").toBe(b.length);
			const sorted = [...b].sort((x, y) => x.coversFromSeq - y.coversFromSeq);
			for (let i = 1; i < sorted.length; i++) expect(sorted[i]!.coversFromSeq, "two batches cover the same range").toBeGreaterThanOrEqual(sorted[i - 1]!.coversToSeq);
			expect(b.filter((x) => x.records.length > 0), "the settled constraint lands exactly once").toHaveLength(1);
			expect(after.filter((e) => e.type === "summarized").length - events.slice(0, cut + 1).filter((e) => e.type === "summarized").length).toBe(at === "context_records" ? 1 : 0);
			expect(resumedTerminal).toMatchObject({ type: "terminal", outcome: { kind: "completed" } });
			expect(b.length, "the resume's own extraction landed later (the check is not vacuous)").toBeGreaterThan(before.length);
		});
	}
});
