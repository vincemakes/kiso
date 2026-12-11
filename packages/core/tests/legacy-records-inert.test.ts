/**
 * ADR-0063 Amendment 6 — session records are retired. A log written while
 * the feature existed can hold `context_records` and `context_reprojected`
 * events; they stay valid, and the projection ignores them.
 *
 * The property: for every legal committed log, the projected messages equal
 * those of the same log without its records events. The logs below put a
 * records event at every position a writer could have left one: covered by a
 * checkpoint, right after it, alone after it, inside the raw tail, at the very
 * end, with no checkpoint at all, and several of both kinds together.
 */
import { describe, expect, it } from "vitest";
import { projectMessages, resolveHistory, SUMMARY_FRAMING, type Event } from "../src/index.js";

type Draft = Record<string, unknown> | "records" | "reprojected" | "bare-batch" | { readonly summarize: number };

/** Number the drafts in order; a `summarize` covers up to the n-th event before it; a records batch covers the event before it. */
function build(drafts: readonly Draft[]): Event[] {
	return drafts.map((d, seq) => {
		if (d === "records") return { seq, type: "context_records", batchKey: `s:-1:${seq - 1}:${seq}`, coversFromSeq: -1, coversToSeq: seq - 1, records: [{ kind: "constraint", text: "no Redis" }], projection: `- constraint: no Redis (${seq})`, semanticsVersion: 1 };
		if (d === "bare-batch") return { seq, type: "context_records", batchKey: `s:-1:${seq - 1}:${seq}`, coversFromSeq: -1, coversToSeq: seq - 1, records: [] };
		if (d === "reprojected") return { seq, type: "context_reprojected", semanticsVersion: 7, projection: `- constraint: no Memcached (${seq})`, reason: "migration", stateDigest: "d" };
		if ("summarize" in d) return { seq, type: "summarized", coversToSeq: seq - (d.summarize as number), summary: "the checkpoint" };
		return { seq, ...d };
	}) as unknown as Event[];
}
const isRecords = (e: Event) => e.type === "context_records" || e.type === "context_reprojected";

const turn = (n: number): Draft[] => [{ type: "user_input", content: `ask ${n}` }, { type: "text_delta", text: `answer ${n}` }, { type: "stop", reason: "end_turn" }];
const toolTurn: Draft[] = [
	{ type: "user_input", content: "read it" },
	{ type: "tool_call_end", callId: "c1", name: "read_file", input: { path: "a.ts" } },
	{ type: "stop", reason: "tool_use" },
	{ type: "tool_result", callId: "c1", content: "source", isError: false },
	{ type: "text_delta", text: "read" },
	{ type: "stop", reason: "end_turn" },
];
const done: Draft = { type: "terminal", outcome: { kind: "completed" } };

const logs: Record<string, Draft[]> = {
	"no checkpoint, a batch at the end": [...turn(1), "records"],
	"no checkpoint, both kinds mid-log": [...turn(1), "records", "reprojected", ...turn(2)],
	"right after the checkpoint, then the tail": [...turn(1), ...turn(2), { summarize: 4 }, "records", ...turn(3)],
	"alone after the checkpoint": [...turn(1), ...turn(2), { summarize: 1 }, "records"],
	"both kinds alone after the checkpoint": [...turn(1), ...turn(2), { summarize: 1 }, "records", "reprojected"],
	"a batch before its checkpoint (the writer's order)": [...turn(1), ...turn(2), "records", { summarize: 5 }, ...turn(3)],
	"covered by a later checkpoint": [...turn(1), "records", ...turn(2), { summarize: 1 }, ...turn(3)],
	"inside the raw tail, between a call and its result": [...turn(1), { summarize: 1 }, ...toolTurn.slice(0, 3), "reprojected", ...toolTurn.slice(3), "records"],
	"two checkpoints, records after each": [...turn(1), ...turn(2), { summarize: 4 }, "records", ...turn(3), { summarize: 2 }, "reprojected", "records", ...turn(4)],
	"a batch without a projection": [...turn(1), ...turn(2), { summarize: 4 }, "bare-batch", ...turn(3)],
	"a lower version after a higher one": [...turn(1), ...turn(2), { summarize: 4 }, "reprojected", "records", ...turn(3)],
	"after a terminal": [...toolTurn, done, { summarize: 1 }, "records", "reprojected"],
};

describe("legacy records events are inert for the projection", () => {
	for (const [name, drafts] of Object.entries(logs)) {
		it(`${name}: the messages equal those of the log without them`, () => {
			const events = build(drafts);
			expect(events.some(isRecords)).toBe(true);
			const without = events.filter((e) => !isRecords(e));
			expect(JSON.stringify(projectMessages(events))).toBe(JSON.stringify(projectMessages(without)));
			// and no stored projection survives as text anywhere in the result
			expect(JSON.stringify(projectMessages(events))).not.toMatch(/no Redis|no Memcached/);
		});
	}

	it("the checkpoint still renders when a records event is the only thing after it", () => {
		const m = projectMessages(build(logs["alone after the checkpoint"]!));
		expect(m.some((x) => x.role === "user" && typeof x.content === "string" && x.content.startsWith(SUMMARY_FRAMING))).toBe(true);
	});

	it("history resolution does not depend on them either: every other event keeps its status", () => {
		for (const drafts of Object.values(logs)) {
			const events = build(drafts);
			const without = events.filter((e) => !isRecords(e));
			const a = resolveHistory(events);
			const b = resolveHistory(without);
			expect(without.map((e) => a.status(e))).toEqual(without.map((e) => b.status(e)));
		}
	});

	it("only a context_bootstrap is program-written context now", () => {
		const events = [{ seq: 0, type: "context_bootstrap", meta: {}, projection: "the work's starting state" }, ...build(logs["right after the checkpoint, then the tail"]!).map((e) => ({ ...e, seq: e.seq + 1, ...("coversToSeq" in e ? { coversToSeq: (e.coversToSeq as number) + 1 } : {}) }))] as unknown as Event[];
		const system = projectMessages(events).filter((m) => m.role === "user" && m.source === "system");
		expect(system).toEqual([{ role: "user", content: "the work's starting state", source: "system" }]);
	});
});
