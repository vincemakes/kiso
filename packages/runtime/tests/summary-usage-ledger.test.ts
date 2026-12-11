/**
 * The honest accounting of a summary call: its usage rides the trace
 * ledger as a `kind: "summary"` line, so the cost of a `/compact` is
 * visible to whoever reads the ledger.
 */

import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Adapter, AdapterEvent, StreamOptions } from "@vincemakes/kiso-core";
import { createAgent, SessionStore } from "../src/index.js";

const VALID_SUMMARY = ["## Goal", "wire the flags", "## Constraints", "the fallback must not be used", "## User requests", "turn 1: make the report work", "## Files and changes", "src/cli.js: wired --count", "## Errors and fixes", "none", "## Current work", "flags wired", "## Next steps", "wire --sum"].join("\n");

class SummaryAdapter implements Adapter {
	async *stream(_opts: StreamOptions): AsyncIterable<AdapterEvent> {
		yield { type: "text_delta", text: VALID_SUMMARY, seq: 0 };
		yield { type: "usage", inputTokens: 1200, outputTokens: 250, cacheRead: 300, cacheWrite: null, known: true, seq: 1 };
		yield { type: "stop", reason: "end_turn", seq: 2 };
	}
}

describe("the summary call's usage rides the ledger", () => {
	it("a manual compact records one kind:summary line", async () => {
		const dir = mkdtempSync(join(tmpdir(), "kiso-summary-ledger-"));
		const store = new SessionStore(dir);
		let seq = 0;
		for (let i = 0; i < 7; i++) {
			await store.append("s", "r1", { seq: seq++, type: "user_input", content: `turn ${i}` });
			await store.append("s", "r1", { seq: seq++, type: "tool_call_end", callId: `r${i}`, name: "read_file", input: { path: `f${i}.ts` } });
			await store.append("s", "r1", { seq: seq++, type: "tool_result", callId: `r${i}`, content: "line\n".repeat(200), isError: false });
		}
		await store.append("s", "r1", { seq: seq++, type: "user_input", content: "final" });
		await store.append("s", "r1", { seq: seq++, type: "terminal", outcome: { kind: "completed" } });
		const agent = createAgent({ model: "faux", store, tools: [], adapter: new SummaryAdapter() });
		const session = await agent.session({ id: "s" });

		await session.summarize();

		const lines = readFileSync(join(dir, "traces", "s.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>).filter((l) => l.kind === "summary");
		expect(lines).toHaveLength(1);
		const c = lines[0]!.canonical as { input: number; cacheRead: number; output: number };
		// The "adapter" route rides the total convention: input = fresh = raw − cacheRead.
		expect(c.input).toBe(900);
		expect(c.cacheRead).toBe(300);
		expect(c.output).toBe(250);
	});
});
