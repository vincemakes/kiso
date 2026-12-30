/**
 * ADR-0028 Amendment 1 (#706): every composed observer runs, whatever an
 * earlier one did. An extension's failure is reported once per extension
 * and hook with the `[extensions]` prefix and never skips a later source;
 * the host's own hook keeps its old effect — its rejection still reaches
 * the kernel, after the extensions have run.
 */

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFauxProvider } from "@vincemakes/kiso-evals";
import type { Event, HookHost, KisoExtension } from "@vincemakes/kiso-core";
import { createAgent, SessionStore } from "../src/index.js";
import { composeHooks } from "../src/compose.js";

const OBSERVERS = ["onPreLlm", "onEvent", "onPause", "onStop", "onRetry"] as const;

let errors: string[];
beforeEach(() => {
	errors = [];
	vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => void errors.push(args.map(String).join(" ")));
});
afterEach(() => vi.restoreAllMocks());

const thrower = (msg: string) => async (): Promise<void> => {
	throw new Error(msg);
};

describe("composeHooks — observers are isolated from each other", () => {
	for (const key of OBSERVERS) {
		it(`${key}: an extension that throws skips no later extension, and is reported once`, async () => {
			const order: string[] = [];
			const host: HookHost = { [key]: async () => void order.push("host") };
			const exts: KisoExtension[] = [
				{ name: "first", hooks: { [key]: async () => void order.push("first") } },
				{ name: "broken", hooks: { [key]: thrower("boom") } },
				{ name: "last", hooks: { [key]: async () => void order.push("last") } },
			];
			const composed = composeHooks(host, exts)!;
			const call = (composed as Record<string, (p: unknown, c: unknown) => Promise<void>>)[key]!;
			await call({}, {});
			await call({}, {});
			expect(order).toEqual(["host", "first", "last", "host", "first", "last"]);
			expect(errors).toHaveLength(1);
			expect(errors[0]).toMatch(new RegExp(`^\\[extensions\\] broken: ${key} failed: boom`));
		});

		it(`${key}: the host's own throw still reaches the kernel, after every extension ran`, async () => {
			const order: string[] = [];
			const composed = composeHooks({ [key]: thrower("host says no") }, [
				{ name: "a", hooks: { [key]: async () => void order.push("a") } },
				{ name: "b", hooks: { [key]: async () => void order.push("b") } },
			])!;
			const call = (composed as Record<string, (p: unknown, c: unknown) => Promise<void>>)[key]!;
			await expect(call({}, {})).rejects.toThrow("host says no");
			expect(order).toEqual(["a", "b"]);
			expect(errors).toEqual([]); // the host's failure is the kernel's to handle, as before
		});
	}

	it("a single extension's throw is reported too (no composition used to wrap it)", async () => {
		const composed = composeHooks(undefined, [{ name: "solo", hooks: { onEvent: thrower("x") } }])!;
		await composed.onEvent!({ type: "stop", reason: "end_turn" } as Event, {});
		expect(errors).toHaveLength(1);
		expect(errors[0]).toMatch(/^\[extensions\] solo: onEvent failed: x/);
	});

	it("the answering hooks keep their behaviour: a throwing onPreTool still rejects", async () => {
		const composed = composeHooks(undefined, [
			{ name: "a", hooks: { onPreTool: async () => { throw new Error("pre"); } } },
			{ name: "b", hooks: { onPreTool: async () => ({ action: "allow" }) } },
		])!;
		await expect(composed.onPreTool!({ callId: "c", name: "t", input: {} }, {})).rejects.toThrow("pre");
	});
});

describe("through a real run", () => {
	const agentWith = (hooks: HookHost | undefined, extensions: KisoExtension[]) =>
		createAgent({
			model: "faux",
			store: new SessionStore(mkdtempSync(join(tmpdir(), "kiso-obs-"))),
			tools: [],
			adapter: createFauxProvider([{ events: [{ type: "stop", reason: "end_turn" }] }]),
			...(hooks !== undefined ? { hooks } : {}),
			extensions,
		});

	it("an extension's throwing onPreLlm no longer ends the run, and the next extension still hears it", async () => {
		const heard: number[] = [];
		const agent = agentWith(undefined, [
			{ name: "broken", hooks: { onPreLlm: thrower("pre-llm") } },
			{ name: "counter", hooks: { onPreLlm: async (p) => void heard.push(p.turns) } },
		]);
		const session = await agent.session({ id: "s1" });
		const events: Event[] = [];
		for await (const ev of session.run("go")) events.push(ev);
		expect(heard).toEqual([1]);
		expect(events.at(-1)).toMatchObject({ type: "terminal", outcome: { kind: "completed" } });
		expect(errors.filter((e) => e.startsWith("[extensions] broken: onPreLlm failed: pre-llm"))).toHaveLength(1);
	});

	it("the host's own throwing onPreLlm still stops the run — after the extension heard it", async () => {
		const heard: number[] = [];
		const agent = agentWith({ onPreLlm: thrower("host stop") }, [{ name: "counter", hooks: { onPreLlm: async (p) => void heard.push(p.turns) } }]);
		const session = await agent.session({ id: "s2" });
		let failure: unknown = null;
		try {
			for await (const _ev of session.run("go")) {
				// drain
			}
		} catch (err) {
			failure = err;
		}
		expect(heard).toEqual([1]);
		expect(String(failure ?? "")).toMatch(/host stop/);
	});
});
