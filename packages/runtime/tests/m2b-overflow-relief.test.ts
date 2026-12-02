/**
 * GPT's review of M2b (2026-12-02): on an overflow, core retries the request
 * when the compaction point returns ANY fact ("non-empty = relief"). A
 * settled record batch relieves nothing (M3's block even adds tokens), so it
 * must never be returned alone on an overflow: the point returns [] (core
 * ends on context_overflow), and the batch is held and lands later.
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createFauxProvider } from "@vincemakes/kiso-evals";
import type { Adapter, AdapterEvent, Event } from "@vincemakes/kiso-core";
import { createAgent, SessionStore } from "../src/index.js";
import { EXTRACTOR_SYSTEM } from "../src/records-extract.js";

const say = (text: string) => ({ events: [{ type: "text_delta" as const, text }, { type: "stop" as const, reason: "end_turn" as const }] });
const overflow = { events: [{ type: "fail" as const, code: "context_overflow", retryable: false, message: "prompt is too long" }] };

describe("M2b: an overflow is never 'relieved' by a record batch alone", () => {
	it("records on, no checkpoint possible: the overflow ends the run; the held batch lands at a later request", async () => {
		const dir = mkdtempSync(join(tmpdir(), "kiso-m2b-ovf-"));
		const faux = createFauxProvider([say("ok"), overflow, say("fine")]);
		const answer = JSON.stringify([{ kind: "constraint", text: "no Redis for sessions", authority: "user", quote: "Never use Redis for session state.", evidence: [0] }]);
		// The batch must settle AFTER run 2's request-mode compaction point (else it lands
		// there, legitimately) and BEFORE the overflow's point: the extraction answers only
		// once run 2's main request is on the wire.
		let open!: () => void;
		const gate = new Promise<void>((res) => { open = res; });
		let mainCalls = 0;
		const adapter: Adapter = {
			stream(opts) {
				if (opts.systemPrompt !== EXTRACTOR_SYSTEM) {
					mainCalls += 1;
					if (mainCalls < 2) return faux.stream(opts);
					return { async *[Symbol.asyncIterator](): AsyncIterator<AdapterEvent> { open(); await new Promise((res) => setTimeout(res, 20)); yield* faux.stream(opts); } };
				}
				return { async *[Symbol.asyncIterator](): AsyncIterator<AdapterEvent> { await gate; yield { seq: 0, type: "text_delta", text: answer }; yield { seq: 0, type: "stop", reason: "end_turn" }; } };
			},
		};
		const store = new SessionStore(dir);
		// records only (no tiers): the inner compaction can produce nothing, so a batch would be the only fact
		const agent = createAgent({ model: "faux", store, tools: [], adapter, maxRetries: 0, contextPolicy: { records: { enabled: true } } });
		const s = await agent.session({ id: "s" });
		const terminals: Event[] = [];
		const drive = async (input: string) => {
			for await (const ev of s.run(input)) if (ev.type === "terminal") terminals.push(ev);
			await new Promise((res) => setTimeout(res, 20)); // the run-end extraction settles
		};
		await drive("Never use Redis for session state.");
		await drive("go on");
		expect((terminals[1] as Event & { type: "terminal" }).outcome).toMatchObject({ kind: "error", error: { code: "context_overflow" } });
		expect(s.log.all.some((e) => e.type === "context_records")).toBe(false); // held, not spent on the overflow
		await drive("again");
		const landed = s.log.all.filter((e) => e.type === "context_records");
		expect(landed.length).toBeGreaterThanOrEqual(1); // it landed at a later request
		expect((landed[0] as Event & { type: "context_records" }).records.map((r) => (r as { text: string }).text)).toContain("no Redis for sessions");
	});
});
