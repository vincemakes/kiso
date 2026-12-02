/**
 * ADR-0063 M3 — the projected records message is program-written context
 * (`source: "system"`), never human input, for every reader that inspects
 * projected messages: the M0 parity gate does not count it as a user
 * message, and a projection seeded back into events (messagesToEvents) yields
 * an input with no human-authored surface.
 */
import { describe, expect, it } from "vitest";
import { projectMessages, resolveHistory, type Event } from "@vincemakes/kiso-core";
import { messagesToEvents } from "../src/index.js";
import { humanAuthoredSurface, parityMismatches } from "../src/effective-history.js";
import { log } from "./fixtures/history-logs.js";

const BLOCK = "- constraint: Never use Redis for session state.";
const events = log([
	{ seq: 0, type: "user_input", content: "Never use Redis for session state." },
	{ seq: 1, type: "text_delta", text: "ok" },
	{ seq: 2, type: "stop", reason: "end_turn" },
	{ seq: 3, type: "user_input", content: "next" },
	{ seq: 4, type: "text_delta", text: "b" },
	{ seq: 5, type: "stop", reason: "end_turn" },
	{ seq: 6, type: "summarized", coversToSeq: 2, summary: "the checkpoint" },
	{ seq: 7, type: "context_records", batchKey: "s:-1:2:6", coversFromSeq: -1, coversToSeq: 2, records: [], projection: BLOCK },
]);

describe("M3: the records message is never the person's", () => {
	it("it carries source system", () => {
		expect(projectMessages(events).find((m) => m.role === "user" && m.content === BLOCK)).toMatchObject({ source: "system" });
	});
	it("the M0 parity gate does not count it as a user message", () => {
		expect(parityMismatches(events)).toEqual([]);
	});
	it("seeded back into events, it has no human-authored surface", () => {
		const seeded = messagesToEvents(projectMessages(events)).map((e, seq) => ({ ...e, seq })) as Event[];
		const r = resolveHistory(seeded);
		const back = seeded.find((e) => e.type === "user_input" && e.content === BLOCK)!;
		expect(humanAuthoredSurface(back, r)).toBeNull();
	});
});
