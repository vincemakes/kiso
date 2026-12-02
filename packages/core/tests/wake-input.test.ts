/**
 * ADR-0064 A3a — a work's wake is the runtime's input: valid at write and read,
 * recognised by `isRuntimeInput`, and never the person's hook's. One predicate
 * decides every reader (the user hook, the run's starter, the wake budget).
 */
import { describe, expect, it } from "vitest";
import { createFauxProvider } from "@vincemakes/kiso-evals";
import type { Adapter } from "../src/protocol/adapter.js";
import { isKisoEvent, isRuntimeInput, type UserInputVia } from "../src/protocol/events.js";
import { EventLog, loop } from "../src/index.js";
import { ToolRegistry } from "../src/tools/registry.js";

const via: UserInputVia = { kind: "wake", wakeId: "w1", workId: "work-1", cause: "task-terminal" };
const input = { seq: 0, type: "user_input", content: "wake: task t1 ended", source: "system", via };

describe("the wake via", () => {
	it("is valid with three non-empty strings and survives a write and a read", () => {
		expect(isKisoEvent(input)).toBe(true);
		expect(isKisoEvent(JSON.parse(JSON.stringify(input)))).toBe(true);
	});

	it("is corruption with a missing, empty or non-string field", () => {
		for (const bad of [{ wakeId: "" }, { workId: "" }, { cause: "" }, { wakeId: undefined }, { cause: 7 }]) {
			expect(isKisoEvent({ ...input, via: { ...via, ...bad } }), JSON.stringify(bad)).toBe(false);
		}
	});

	it("is the runtime's input, never the person's", () => {
		expect(isRuntimeInput(input as never)).toBe(true);
		expect(isRuntimeInput({ via: { kind: "skill", name: "n", line: "l" } } as never)).toBe(false);
		expect(isRuntimeInput({} as never)).toBe(false);
	});
});

describe("a wake run's first input", () => {
	it("never passes onUserMessage; a person's input still does", async () => {
		const run = async (withVia: boolean) => {
			const log = new EventLog();
			log.append({ type: "user_input", content: "wake", source: withVia ? "system" : "user", ...(withVia ? { via } : {}) });
			let calls = 0;
			const faux = createFauxProvider([{ events: [{ type: "stop", reason: "end_turn" }] }] as never);
			const adapter = { stream: (o: never) => faux.stream(o) } as Adapter;
			for await (const _ of loop({ adapter, model: "faux", registry: new ToolRegistry(), log, hooks: { onUserMessage: async () => ((calls += 1), null) } })) void _;
			return calls;
		};
		expect(await run(true)).toBe(0);
		expect(await run(false)).toBe(1);
	});
});
