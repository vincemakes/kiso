/**
 * Core-only test helper: a log whose starting history is user inputs. The
 * kernel takes an already-seeded log; the encoder for richer history is the
 * runtime's `messagesToEvents` (its round-trip tests live in the runtime).
 * Core tests that need assistant or tool history write explicit events —
 * "given these events, the kernel does X".
 */
import { EventLog, type UserMessage } from "../../src/index.js";

export function seeded(messages: readonly UserMessage[], log: EventLog = new EventLog()): EventLog {
	for (const m of messages) log.append({ type: "user_input", content: m.content, ...(m.source !== undefined ? { source: m.source } : {}) });
	return log;
}

/** Seed an existing (empty) log in place — for tests that keep a handle on it. */
export function seedInto(log: EventLog, messages: readonly UserMessage[]): void {
	seeded(messages, log);
}
