/**
 * ADR-0064 A3a — the runtime's readers treat a wake input as the runtime's:
 * a run it starts is neither the person's nor a peer's (so `start_session`
 * keeps only `proposed`), its authority is `runtime`, and no quote can come
 * from it.
 */
import { describe, expect, it } from "vitest";
import type { Event } from "@vincemakes/kiso-core";
import { currentChain, runStarter, startInitiation } from "../src/chains.js";
import { effectiveHistory, humanAuthority } from "../src/effective-history.js";
import { locateQuote } from "../src/provenance.js";

const wake = { seq: 2, type: "user_input", content: "Wake: the task t1 ended. Work state at revision 5.", source: "system", via: { kind: "wake", wakeId: "w1", workId: "work-1", cause: "task-terminal" } } as unknown as Event;
const person = { seq: 0, type: "user_input", content: "go" } as unknown as Event;
const ended = { seq: 1, type: "terminal", outcome: { kind: "completed" } } as unknown as Event;

describe("a wake input in the runtime's readers", () => {
	it("a run it starts is `other`: asked and named become proposed", () => {
		expect(runStarter([person, ended, wake])).toBe("other");
		expect(startInitiation([person, ended, wake], "asked")).toBe("proposed");
		expect(startInitiation([person, ended, wake], "named")).toBe("proposed");
	});

	it("never opens a chain: the session's chain stays the person's", () => {
		expect(currentChain([person, ended, wake], "k/s")).toBe("k/s#0");
	});

	it("authority is runtime, and no quote can come from it", () => {
		expect(humanAuthority(wake)).toBe("runtime");
		const events = [person, ended, wake];
		expect(effectiveHistory(events).find((e) => e.seq === 2)).toMatchObject({ authority: "runtime" });
		expect(locateQuote(events, { owner: "session/s", seq: 2, span: "the task t1 ended" })).toBeNull();
	});
});
