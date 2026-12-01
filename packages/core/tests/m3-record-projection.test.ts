/**
 * ADR-0063 M3 — the stable record projection (spec rev 1). The latest
 * committed `context_records.projection` renders as ONE user message right
 * after the checkpoint message, before the raw tail. It stays active until a
 * later projection supersedes it (a batch without one keeps it). With no
 * checkpoint it renders nothing. A log with no projection projects exactly as
 * before (records off: every existing session).
 */
import { describe, expect, it } from "vitest";
import { projectMessages, SUMMARY_FRAMING, type Event } from "../src/index.js";

const log = (events: unknown[]) => events as Event[];
const base = [
	{ seq: 0, type: "user_input", content: "first" },
	{ seq: 1, type: "text_delta", text: "a" },
	{ seq: 2, type: "stop", reason: "end_turn" },
	{ seq: 3, type: "user_input", content: "second" },
	{ seq: 4, type: "text_delta", text: "b" },
	{ seq: 5, type: "stop", reason: "end_turn" },
];
const summarized = { seq: 6, type: "summarized", coversToSeq: 2, summary: "the checkpoint" };
const batch = (seq: number, projection?: string) => ({ seq, type: "context_records", batchKey: `s:-1:2:${seq}`, coversFromSeq: -1, coversToSeq: 2, records: [], ...(projection !== undefined ? { projection } : {}) });

describe("M3: the record projection renders after the checkpoint", () => {
	it("one user message right after the checkpoint, before the raw tail", () => {
		const m = projectMessages(log([...base, summarized, batch(7, "- constraint: no Redis")]));
		const i = m.findIndex((x) => x.role === "user" && typeof x.content === "string" && x.content.startsWith(SUMMARY_FRAMING));
		expect(i).toBeGreaterThanOrEqual(0);
		expect(m[i + 1]).toEqual({ role: "user", content: "- constraint: no Redis", source: "system" }); // program-written context, never the person's
		expect(m[i + 2]).toEqual({ role: "user", content: "second" });
	});
	it("the latest committed projection wins; a later batch without one keeps it active", () => {
		const m = projectMessages(log([...base, summarized, batch(7, "- old"), batch(8, "- new"), batch(9)]));
		const texts = m.map((x) => ("content" in x ? x.content : null));
		expect(texts.filter((c) => c === "- new")).toHaveLength(1);
		expect(texts.includes("- old")).toBe(false);
	});
	it("no checkpoint: the projection renders nothing", () => {
		expect(projectMessages(log([...base, batch(6, "- constraint: no Redis")]))).toEqual(projectMessages(log(base)));
	});
	it("records off (no projection field anywhere): byte-identical to the log without batches", () => {
		const off = log([...base, summarized, batch(7), batch(8)]);
		expect(JSON.stringify(projectMessages(off))).toBe(JSON.stringify(projectMessages(log([...base, summarized]))));
	});
});
