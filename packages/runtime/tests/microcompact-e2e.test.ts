/**
 * A persisted `microcompacted` boundary is a durable fact: a session loaded
 * from a log that holds one projects the placeholders, and the recent window
 * is untouched. ADR-0055 Amendment 5 retired the standing prune that used to
 * write these boundaries outside the tiers; logs written by it (0.28.0 and
 * before, and SDK callers since) must read the same.
 */

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createFauxProvider, type FauxScript } from "@vincemakes/kiso-evals";
import { createAgent, SessionStore } from "../src/index.js";

const END: FauxScript = [{ events: [{ type: "stop", reason: "end_turn" }] }];

describe("a legacy log with a microcompacted boundary", () => {
	it("a session loaded from it projects the placeholders; no tiers are needed to read it", async () => {
		const dir = mkdtempSync(join(tmpdir(), "kiso-mc-legacy-"));
		const store = new SessionStore(dir);
		let seq = 0;
		await store.append("s", "r1", { seq: seq++, type: "user_input", content: "start" });
		const resultSeqs: number[] = [];
		for (let i = 0; i < 7; i++) {
			await store.append("s", "r1", { seq: seq++, type: "tool_call_end", callId: `r${i}`, name: "read_file", input: { path: `f${i}.ts` } });
			resultSeqs.push(seq);
			await store.append("s", "r1", { seq: seq++, type: "tool_result", callId: `r${i}`, content: "line\n".repeat(200), isError: false });
			await store.append("s", "r1", { seq: seq++, type: "user_input", content: `t${i}` });
		}
		// the boundary the standing prune wrote: every result up to and including the third; the last four stay
		await store.append("s", "r1", { seq: seq++, type: "microcompacted", beforeSeq: resultSeqs[2]! });
		await store.append("s", "r1", { seq: seq++, type: "stop", reason: "end_turn" });
		await store.append("s", "r1", { seq: seq++, type: "terminal", outcome: { kind: "completed" } });

		const agent = createAgent({ model: "faux", store, tools: [], adapter: createFauxProvider(END) });
		const reloaded = await agent.session({ id: "s" });
		const tools = reloaded.projected().filter((m) => m.role === "tool");
		expect(tools.find((m) => m.callId === "r0")?.content).toBe("[old tool output cleared: read_file f0.ts]");
		expect(tools.find((m) => m.callId === "r2")?.content).toBe("[old tool output cleared: read_file f2.ts]");
		expect(tools.find((m) => m.callId === "r3")?.content).toBe("line\n".repeat(200));
		expect(tools.find((m) => m.callId === "r6")?.content).toBe("line\n".repeat(200));
	});
});
