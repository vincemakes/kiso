/**
 * ADR-0055 Amendment 4 — `/autocompact`: what a person can type, the words
 * every surface uses for it, and the command in the built CLI.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { isolatedEnv, runCli } from "../../../tests/helpers/isolated-cli.mjs";
import { compactionFor } from "@vincemakes/kiso-runtime/internal";
import { compactionChoices, compactionWords, parseCompactAt } from "../src/autocompact.js";

const inForce = (window: number, reserve: number, at: "auto" | "max" | number) => ({ ...compactionFor(window, reserve, at), at, window });

describe("the number a person types", () => {
	it.each([
		["auto", "auto"],
		["MAX", "max"],
		["300k", 300_000],
		["0.3m", 300_000],
		["300,000", 300_000],
		["1.2M", 1_200_000],
	] as const)("%s", (typed, want) => expect(parseCompactAt(typed)).toBe(want));
	it.each(["", "later", "0", "-5k", "50%", "300kb"])("%j is not a choice", (typed) => expect(parseCompactAt(typed)).toBeNull());
});

describe("the words", () => {
	it("say the number in force, and why it differs from the one asked for", () => {
		expect(compactionWords(inForce(1_000_000, 128_000, "auto"), false)).toBe("compacts at 400k \u00b7 auto");
		expect(compactionWords(inForce(1_000_000, 128_000, 300_000), false)).toBe("compacts at 300k \u00b7 your number");
		expect(compactionWords(inForce(200_000, 64_000, 300_000), false)).toBe("compacts at 126k \u00b7 your 300k is past this model's max");
		expect(compactionWords(inForce(200_000, 131_072, "auto"), true)).toBe("compacts at 100k \u00b7 auto \u00b7 assuming a 200k window");
	});
	it.each([
		["a Max between two thousands", inForce(1_000_000, 131_072, "max"), "auto (400k), max (836k), or a number from 100k to 836k", "compacts at 836k \u00b7 max"],
		["a least between two thousands", inForce(131_072, 16_000, "auto"), "auto (66k), max (108k), or a number from 66k to 108k", "compacts at 66k \u00b7 auto"],
	] as const)("whole thousands, each taken when typed back: %s", (_name, c, choices, words) => {
		expect(compactionChoices(c)).toBe(choices);
		expect(compactionWords(c, false)).toBe(words);
		for (const shown of choices.match(/\d+k/g)!) {
			const at = parseCompactAt(shown) as number;
			expect(at).toBeGreaterThanOrEqual(c.min);
			expect(at).toBeLessThanOrEqual(c.max);
		}
	});
	it("the choices name the model's own numbers", () => {
		expect(compactionChoices(inForce(1_000_000, 128_000, "auto"))).toBe("auto (400k), max (840k), or a number from 100k to 840k");
	});
});

describe("/autocompact in the built CLI (a pipe)", () => {
	it("DeepSeek's own endpoint: Max is 836k in /autocompact and /context (nothing is sent)", () => {
		const { env, dirs } = isolatedEnv({ DS_TEST_KEY: "not-a-key" });
		writeFileSync(join(dirs.home, "config.json"), JSON.stringify({ model: "ds", models: { ds: { kind: "openai-compat", model: "deepseek-flash", baseUrl: "https://api.deepseek.com", apiKeyEnv: "DS_TEST_KEY" } } }));
		const out = runCli(["chat", "ds"], env, { input: "/autocompact\n/autocompact max\n/context\nexit\n" }).stdout;
		expect(out).toContain("auto (400k), max (836k), or a number from 100k to 836k");
		expect(out.match(/compacts at 836k \u00b7 max/g)?.length).toBe(2);
	});
	it("shows the number, sets it for all sessions, refuses one that is too low, and the other views say the same", () => {
		const { env, dirs } = isolatedEnv();
		const prefs = join(dirs.home, "preferences.json");
		const out = runCli(["chat", "ac"], env, { input: "/autocompact\n/autocompact 300k\n/autocompact 5k\n/autocompact soon\n/settings\nexit\n" }).stdout;
		expect(out).toContain("compacts at 100k \u00b7 auto"); // the faux model: 200k, no stated output
		expect(out).toContain("[/autocompact] compacts at 100k \u00b7 your 300k is past this model's max \u00b7 all conversations");
		expect(out).toContain("[/autocompact] 5k is too low");
		expect(out).toContain("[/autocompact] not a choice: soon");
		expect(out).toMatch(/compaction\s+compacts at 100k .*\n\s+from \/autocompact or kiso web \(remembered\)/);
		expect(JSON.parse(readFileSync(prefs, "utf8"))).toEqual({ compactAt: 300_000 }); // as typed
		// another session, after the web app changed it
		writeFileSync(prefs, JSON.stringify({ compactAt: "max" }));
		expect(runCli(["chat", "ac2"], env, { input: "/autocompact\nexit\n" }).stdout).toContain("compacts at 100k \u00b7 max");
	});
});
