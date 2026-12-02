/**
 * The seed encoding left the kernel: `loop` takes an already-seeded log, so
 * `LoopConfig` has no `messages` field. A compile-time gate (the typecheck is
 * what fails if the field returns); the runtime assertion only keeps the file
 * a test. Migration: seed an `EventLog` with the runtime's `messagesToEvents`.
 */
import { expect, it } from "vitest";
import type { LoopConfig } from "../src/index.js";

it("LoopConfig has no `messages` field", () => {
	const absent: "messages" extends keyof LoopConfig ? never : true = true;
	expect(absent).toBe(true);
});
