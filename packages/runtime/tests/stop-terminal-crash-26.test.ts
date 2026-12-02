/**
 * #26 — the stop→terminal crash window, through the real recovery path. A turn's text and its durable stop are in the log
 * and the process dies before the run's terminal is appended (the two are separate appends). On resume, recovery must not
 * ask the model again, and the terminal it writes must be the one the uncrashed run wrote. The core parity file
 * (packages/core/tests/stop-terminal-resume-26.test.ts) covers the loop's dispositions; this one covers the session path.
 */
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createFauxProvider } from "@vincemakes/kiso-evals";
import type { Adapter, Event, StopReason } from "@vincemakes/kiso-core";
import { createAgent, SessionStore } from "../src/index.js";

const REASONS: readonly StopReason[] = ["end_turn", "stop_sequence", "max_tokens", "refusal", "pause_turn", "content_filter", "context_window", "error", "abort", "tool_use"];

const eventsOf = (file: string): Event[] => readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => (JSON.parse(l) as { event: Event }).event);

function counting(reason: StopReason, text: string): { adapter: Adapter; requests: () => number } {
	const inner = createFauxProvider([{ events: [{ type: "text_delta", text }, { type: "stop", reason }] }]);
	let n = 0;
	return { adapter: { ...inner, stream: (o) => ((n += 1), inner.stream(o)) }, requests: () => n };
}

/** A real run to its terminal, then the log cut right after its last stop: the process died between the two appends. */
async function crashedAfterStop(reason: StopReason): Promise<{ dir: string; uncrashed: unknown }> {
	const dir = mkdtempSync(join(tmpdir(), "kiso-26-"));
	const store = new SessionStore(dir);
	const { adapter } = counting(reason, "the answer");
	const session = await createAgent({ model: "faux", store, tools: [], adapter }).session({ id: "s" });
	for await (const _ of session.run("go")) void _;
	await store.closeAll();
	const file = join(dir, "s.jsonl");
	const lines = readFileSync(file, "utf8").split("\n").filter(Boolean);
	const events = eventsOf(file);
	const lastStop = events.map((e) => e.type).lastIndexOf("stop");
	expect(events.slice(lastStop + 1).map((e) => e.type), "the stop and the terminal are separate appends").toEqual(["terminal"]);
	const uncrashed = (events[lastStop + 1] as { outcome: unknown }).outcome;
	writeFileSync(file, `${lines.slice(0, lastStop + 1).join("\n")}\n`);
	return { dir, uncrashed };
}

describe("#26: a crash between a durable stop and the run's terminal", () => {
	for (const reason of REASONS) {
		it(`stop(${reason}): resume asks the model nothing and writes the terminal the uncrashed run wrote`, async () => {
			const { dir, uncrashed } = await crashedAfterStop(reason);
			const store = new SessionStore(dir);
			const { adapter, requests } = counting("end_turn", "ASKED AGAIN");
			const session = await createAgent({ model: "faux", store, tools: [], adapter }).session({ id: "s" });
			for await (const _ of session.resume()) void _;
			await store.closeAll();
			const after = eventsOf(join(dir, "s.jsonl"));
			const terminals = after.filter((e) => e.type === "terminal") as { outcome: unknown }[];
			expect(requests(), "an extra model request on resume").toBe(0);
			expect(terminals).toHaveLength(1);
			expect(terminals[0]!.outcome).toEqual(uncrashed);
			expect(after.filter((e) => e.type === "text_delta").map((e) => (e as { text: string }).text).join("")).toBe("the answer");
		});
	}
});
