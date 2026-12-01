/**
 * ADR-0063 M3 — the record projection's bytes (spec rev 1): the active set,
 * exact-text duplicates folded, one `- {kind}: {text}` line per record in
 * batch order (no quotes, no priority: the offline round measured neither as
 * helping), the OLDEST dropped until the block fits the cap. The batch
 * writer stores them in `context_records.projection`; replay renders the
 * stored bytes, never a recomputation.
 */
import { describe, expect, it } from "vitest";
import { estimateTokens } from "../src/estimate-tokens.js";
import { PROJECTION_HEADER, projectionCap, recordsBatch, renderProjection, type SessionRecord } from "../src/session-records.js";

const rec = (id: string, kind: SessionRecord["kind"], text: string): SessionRecord => ({ id, kind, text, authority: "model", evidence: [{ owner: "session/s", seq: 1 }], freshness: "durable" });

describe("M3: renderProjection", () => {
	it("text lines in batch order, no quotes, duplicates folded", () => {
		const a = [rec("r1", "constraint", "No Redis."), rec("r2", "decision", "decided: SQLite"), rec("r3", "constraint", "no   redis.")];
		expect(renderProjection(a, 1000)).toBe(`${PROJECTION_HEADER}\n\n- constraint: No Redis.\n- decision: decided: SQLite`);
	});
	it("over the cap, the oldest are dropped first", () => {
		const a = Array.from({ length: 50 }, (_, i) => rec(`r${i}`, "constraint", `rule number ${i} ${"x".repeat(80)}`));
		const text = renderProjection(a, 300);
		expect(estimateTokens([{ role: "user", content: text }])).toBeLessThanOrEqual(300);
		expect(text.endsWith(`rule number 49 ${"x".repeat(80)}`)).toBe(true);
		expect(text.includes("rule number 0 ")).toBe(false);
		expect(text.startsWith(`${PROJECTION_HEADER}\n\n`)).toBe(true); // the header counts inside the cap
	});
	it("the block explains itself on the wire: adapters drop `source`, so the header says what it is and its priority", () => {
		// GPT review, 2026-12-01: source "system" is kiso-internal provenance; the provider sees a plain user message.
		expect(PROJECTION_HEADER).toBe(
			"Session records: program-derived context kept from earlier in this session, not a new request from the person.\n" +
				"Priority: the person's newest words > newer records > older records > the checkpoint summary > your own inference.",
		);
	});
	it("an empty active set renders the empty string (it supersedes an earlier block)", () => {
		expect(renderProjection([], 1000)).toBe("");
	});
	it("the cap is budget-sized: 1% of the window, between 600 and 3,000 tokens", () => {
		expect(projectionCap(200_000)).toBe(2000);
		expect(projectionCap(32_000)).toBe(600);
		expect(projectionCap(1_000_000)).toBe(3000);
	});
	it("the writer stores the projection when given one, and none when not", () => {
		expect(recordsBatch("s", -1, 5, 6, [], "- constraint: x")).toMatchObject({ projection: "- constraint: x" });
		expect("projection" in (recordsBatch("s", -1, 5, 6, []) ?? {})).toBe(false);
	});
});
