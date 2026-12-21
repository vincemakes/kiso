/**
 * The held run (option d, 2026-12-20), through a real session and the real
 * kernel: the model sends nothing twice, the run waits for the person, and
 * the answer goes out as the kernel's own retry. Nothing is logged for the
 * hold and nothing enters the context; a stop while held ends the run as the
 * person's stop; unattended runs never wait.
 */

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Adapter, AdapterEvent, StreamOptions } from "@vincemakes/kiso-core";
import { createAgent, SessionStore, type RequestWait } from "../src/index.js";

const answer: AdapterEvent[] = [
	{ seq: 0, type: "text_delta", text: "here" } as AdapterEvent,
	{ seq: 0, type: "stop", reason: "end_turn" } as AdapterEvent,
];

/** The first `silent` calls hang without a byte; the next answers. */
function silentThenAnswer(silent: number): { adapter: Adapter; requests: StreamOptions[] } {
	const requests: StreamOptions[] = [];
	const adapter: Adapter = {
		async *stream(o: StreamOptions): AsyncIterable<AdapterEvent> {
			requests.push(o);
			if (requests.length <= silent) {
				await new Promise<void>((_, reject) => o.signal?.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })), { once: true }));
				return;
			}
			yield* answer;
		},
	};
	return { adapter, requests };
}

function world(silent: number, extra: { attended?: boolean } = {}) {
	const dir = mkdtempSync(join(tmpdir(), "kiso-stall-hold-"));
	const store = new SessionStore(dir);
	const waits: RequestWait[] = [];
	const { adapter, requests } = silentThenAnswer(silent);
	const agent = createAgent({ model: "m", store, tools: [], adapter, systemPrompt: "s", firstEventIdleMs: 150, holdOnStall: true, onWait: (w) => waits.push(w), ...extra });
	return { store, waits, requests, agent };
}

const until = async (cond: () => boolean, ms = 10_000): Promise<void> => {
	const end = Date.now() + ms;
	while (!cond()) {
		if (Date.now() > end) throw new Error("timed out waiting");
		await new Promise((r) => setTimeout(r, 10));
	}
};

describe("a held run", () => {
	it("waits for the person after two silent attempts; the answer is the kernel's own retry; nothing logged for the hold", async () => {
		const w = world(2);
		const session = await w.agent.session({ id: "s" });
		const run = session.run("hello");
		const done = (async () => {
			for await (const _ of run) {
				// drain
			}
		})();
		await until(() => w.waits.some((x) => x.phase === "held"));
		const held = w.waits.find((x) => x.phase === "held")!;
		expect(held.hold).toEqual({ end: "silence", stalls: 2, boundMs: 150 });
		expect(held.reason).toBe("no response");
		// held for a while: the kernel's backoff has run and its retry waits at the door
		await new Promise((r) => setTimeout(r, 1500));
		expect(w.requests).toHaveLength(2);
		expect(session.answerStall("retry")).toBe(true);
		await done;
		expect(w.requests).toHaveLength(3);
		// the third request is the first one again: nothing entered the context
		expect(JSON.stringify(w.requests[2]!.messages)).toBe(JSON.stringify(w.requests[0]!.messages));
		const phases = w.waits.map((x) => x.phase);
		expect(phases.slice(phases.indexOf("held"))).toEqual(expect.arrayContaining(["held", "waiting", "streaming", "idle"]));
		expect(w.waits.at(-1)!.phase).toBe("idle");
		const events = w.store.load("s").map((r) => r.event.type);
		expect(events).toEqual(["user_input", "text_delta", "stop", "terminal"]);
		expect(session.answerStall("retry"), "no run is held any more").toBe(false);
	}, 20_000);

	it("a stop while held ends the run as the person's stop", async () => {
		const w = world(5);
		const session = await w.agent.session({ id: "s" });
		const run = session.run("hello");
		const done = (async () => {
			for await (const _ of run) {
				// drain
			}
		})();
		await until(() => w.waits.some((x) => x.phase === "held"));
		run.abort();
		await done;
		const terminal = w.store.load("s").map((r) => r.event).find((e) => e.type === "terminal") as { outcome: { kind: string; by?: string } };
		expect(terminal.outcome).toMatchObject({ kind: "aborted", by: "user" });
		expect(w.requests).toHaveLength(2);
		expect(w.waits.at(-1)!.phase).toBe("idle");
	}, 20_000);

	it("unattended runs never wait: three attempts, then the non-retryable no-response error", async () => {
		const w = world(5, { attended: false });
		const session = await w.agent.session({ id: "s" });
		for await (const _ of session.run("hello")) {
			// drain
		}
		expect(w.waits.some((x) => x.phase === "held")).toBe(false);
		expect(w.requests).toHaveLength(3);
		const terminal = w.store.load("s").map((r) => r.event).find((e) => e.type === "terminal") as { outcome: { kind: string; error?: { code: string; retryable: boolean; message: string } } };
		expect(terminal.outcome.error).toMatchObject({ code: "timeout", retryable: false });
		expect(terminal.outcome.error!.message).toMatch(/^the model sent nothing for 0s, 3 times in a row/);
	}, 20_000);
});
