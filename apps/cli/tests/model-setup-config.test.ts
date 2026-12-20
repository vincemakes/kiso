/**
 * The in-app model setup (plan 2026-12-20), the terminal-side half: the one
 * write path into config.json (addProfile / removeProfile), the profile-named
 * key and its place in the resolution order, and the test request's outcomes.
 *
 * SAFETY: every file lives under this test's own temporary KISO_HOME; no real
 * provider is called (the probe is handed the faux adapter).
 */

import { existsSync, mkdtempSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createFauxProvider } from "@vincemakes/kiso-evals";
import { ConfigError, addProfile, authForProfile, outcomeOf, probeProfile, profileAvailable, profileCredentialId, removeProfile, setCredential, type ModelProfile } from "../src/config-door.js";

const saved = { home: process.env.KISO_HOME, gw: process.env.GW_KEY };
let home = "";
const cfg = (): string => join(home, "config.json");

beforeEach(() => {
	home = realpathSync(mkdtempSync(join(tmpdir(), "kiso-model-setup-")));
	process.env.KISO_HOME = home;
	delete process.env.GW_KEY;
});
afterEach(() => {
	for (const [name, value] of [["KISO_HOME", saved.home], ["GW_KEY", saved.gw]] as const) {
		if (value === undefined) delete process.env[name];
		else process.env[name] = value;
	}
});

const DS: ModelProfile = { kind: "openai-compat", baseUrl: "https://api.deepseek.com", model: "deepseek-chat" };
const GW: ModelProfile = { kind: "openai-compat", baseUrl: "https://gw.example.test/v1", model: "m1" };

// a hand-written file: tabs, a blank line, a number spelled 1e3, an unknown key, key order the person chose
const HAND = `{
\t"theme": "dark",

\t"someFutureKey": { "z": 1, "a": [1e3, true, null, "x\\"y"] },
\t"models": {
\t\t"old": { "kind": "anthropic", "model": "claude-x" }
\t},
\t"projectTrust": "ask"
}
`;

describe("addProfile and removeProfile: config.json edited, never rewritten", () => {
	it("adds one profile and keeps every other byte of a hand-written file", () => {
		writeFileSync(cfg(), HAND);
		addProfile("ds", DS);
		const after = readFileSync(cfg(), "utf8");
		const cut = after.indexOf('\t\t"old"');
		// everything before the new member is the old text, byte for byte, and so is everything after it
		const insertedAt = HAND.indexOf("}\n\t},") + 1;
		expect(after.slice(0, insertedAt)).toBe(HAND.slice(0, insertedAt));
		expect(after.endsWith(HAND.slice(insertedAt))).toBe(true);
		expect(cut).toBeGreaterThan(0);
		expect(JSON.parse(after)).toEqual({ ...JSON.parse(HAND), models: { old: { kind: "anthropic", model: "claude-x" }, ds: DS } });
		// written in the file's own step (tabs)
		expect(after).toContain('\t\t"ds": {\n\t\t\t"kind": "openai-compat"');
	});

	it("removing the profile again gives back the exact file", () => {
		writeFileSync(cfg(), HAND);
		addProfile("ds", DS);
		expect(removeProfile("ds")).toBe(true);
		expect(readFileSync(cfg(), "utf8")).toBe(HAND);
		expect(removeProfile("ds")).toBe(false);
	});

	it("refuses an existing name unless asked to replace, and replaces in place", () => {
		writeFileSync(cfg(), HAND);
		expect(() => addProfile("old", DS)).toThrow(ConfigError);
		expect(readFileSync(cfg(), "utf8")).toBe(HAND);
		addProfile("old", DS, { replace: true });
		const after = readFileSync(cfg(), "utf8");
		expect(JSON.parse(after).models).toEqual({ old: DS });
		expect(after.startsWith(HAND.slice(0, HAND.indexOf('"old"')))).toBe(true);
		expect(after.endsWith('\t},\n\t"projectTrust": "ask"\n}\n')).toBe(true);
	});

	it("creates the file when there is none, and a models object when the file has none", () => {
		addProfile("ds", DS);
		expect(JSON.parse(readFileSync(cfg(), "utf8"))).toEqual({ models: { ds: DS } });
		writeFileSync(cfg(), '{\n  "theme": "light"\n}\n');
		addProfile("gw", GW);
		const after = readFileSync(cfg(), "utf8");
		expect(after.startsWith('{\n  "theme": "light",\n  "models": {\n    "gw": {')).toBe(true);
		expect(JSON.parse(after)).toEqual({ theme: "light", models: { gw: GW } });
	});

	it("fills an empty models object and empties it again", () => {
		writeFileSync(cfg(), '{\n  "models": {}\n}\n');
		addProfile("ds", DS);
		expect(JSON.parse(readFileSync(cfg(), "utf8"))).toEqual({ models: { ds: DS } });
		removeProfile("ds");
		expect(readFileSync(cfg(), "utf8")).toBe('{\n  "models": {}\n}\n');
	});

	it("never writes over a broken file, a bad name, or a profile the terminal would refuse", () => {
		writeFileSync(cfg(), "{ broken");
		expect(() => addProfile("ds", DS)).toThrow(/broken JSON/);
		expect(readFileSync(cfg(), "utf8")).toBe("{ broken");
		writeFileSync(cfg(), HAND);
		expect(() => addProfile("../x", DS)).toThrow(ConfigError);
		expect(() => addProfile("bad", { kind: "nope", model: "m" } as unknown as ModelProfile)).toThrow(ConfigError);
		expect(readFileSync(cfg(), "utf8")).toBe(HAND);
		expect(existsSync(`${cfg()}.lock`)).toBe(false);
	});

	it("refuses to remove the terminal's default model", () => {
		writeFileSync(cfg(), JSON.stringify({ model: "ds", models: { ds: DS } }));
		expect(() => removeProfile("ds")).toThrow(/default model/);
	});

	it("keeps the file's own mode", () => {
		writeFileSync(cfg(), HAND, { mode: 0o640 });
		addProfile("ds", DS);
		if (process.platform !== "win32") expect(statSync(cfg()).mode & 0o777).toBe(0o640);
	});
});

describe("a custom profile's own key (profile:<name>)", () => {
	const store = (origin: string): void => setCredential(profileCredentialId("gw"), { type: "api-key", key: "sk-profile-1111", savedAt: 1, origin });

	it("signs the profile in, and auth.json stays 0600", () => {
		store("https://gw.example.test");
		expect(authForProfile("gw", GW)).toEqual({ type: "api-key", apiKey: "sk-profile-1111", source: "store" });
		expect(profileAvailable(GW, "gw")).toBe(true);
		if (process.platform !== "win32") expect(statSync(join(home, "auth.json")).mode & 0o777).toBe(0o600);
	});

	it("is used only at the origin it was saved for, and only by its own name", () => {
		store("https://other.example.test");
		expect(profileAvailable({ ...GW, apiKeyEnv: "GW_KEY" }, "gw")).toBe(false);
		store("https://gw.example.test");
		expect(profileAvailable({ ...GW, apiKeyEnv: "GW_KEY" }, "another")).toBe(false);
	});

	it("never serves a vendor's profile", () => {
		setCredential(profileCredentialId("ds"), { type: "api-key", key: "sk-profile-2222", savedAt: 1, origin: "https://api.deepseek.com" });
		expect(profileAvailable({ ...DS, apiKeyEnv: "GW_KEY" }, "ds")).toBe(false);
	});

	it("the order: a set env var wins over the profile key, which wins over the gateway key", () => {
		store("https://gw.example.test");
		const withEnv = { ...GW, apiKeyEnv: "GW_KEY" };
		expect(authForProfile("gw", withEnv)).toMatchObject({ apiKey: "sk-profile-1111", source: "store" });
		// a set env var wins over the profile's own key
		process.env.GW_KEY = "sk-env-3333";
		expect(authForProfile("gw", withEnv)).toMatchObject({ apiKey: "sk-env-3333", source: "env" });
		delete process.env.GW_KEY;
		// the profile's own key wins over the gateway's origin key (the more specific one)
		setCredential("endpoint:https://gw.example.test", { type: "api-key", key: "sk-endpoint-4444", savedAt: 1 });
		expect(authForProfile("gw", withEnv)).toMatchObject({ apiKey: "sk-profile-1111" });
	});

	it("goes with its profile", () => {
		addProfile("gw", GW);
		store("https://gw.example.test");
		removeProfile("gw");
		expect(JSON.parse(readFileSync(join(home, "auth.json"), "utf8")).credentials).toEqual({});
	});
});

describe("probeProfile: one tiny request, one outcome", () => {
	const KEY = "sk-candidate-5555";
	const faux = (events: Parameters<typeof createFauxProvider>[0][number]["events"]) => createFauxProvider([{ events }]);
	const probe = (events: Parameters<typeof faux>[0], timeoutMs?: number) => probeProfile(DS, { type: "api-key", apiKey: KEY }, { adapter: faux(events), ...(timeoutMs !== undefined ? { timeoutMs } : {}) });

	it("maps 200, 401, 402, 404, a network failure and a hang", async () => {
		const works = await probe([{ type: "text_start" }, { type: "text_delta", text: "Hi" }, { type: "stop", reason: "max_tokens" }]);
		expect(works).toMatchObject({ outcome: "works", model: "deepseek-chat" });
		expect(await probe([{ type: "fail", code: "invalid_request", status: 401, retryable: false, message: `Incorrect API key provided: ${KEY}` }])).toEqual({ outcome: "key-refused", status: 401 });
		expect(await probe([{ type: "fail", code: "unknown", status: 402, retryable: false, message: "Insufficient Balance" }])).toEqual({ outcome: "no-credit", status: 402 });
		expect(await probe([{ type: "fail", code: "unknown", status: 404, retryable: false, message: "The model `x` does not exist" }])).toEqual({ outcome: "model-not-found", status: 404 });
		expect(await probe([{ type: "fail", code: "network", retryable: true, message: "connect ECONNREFUSED" }])).toEqual({ outcome: "unreachable", reason: "network" });
		const started = Date.now();
		expect(await probe([{ type: "delay", ms: 5_000 }, { type: "text_start" }], 50)).toEqual({ outcome: "unreachable", reason: "timeout" });
		expect(Date.now() - started).toBeLessThan(2_000);
	});

	it("recognizes the providers' credit and model refusals that come with other statuses", () => {
		expect(outcomeOf({ code: "invalid_request", status: 400, message: "Your credit balance is too low to access the Anthropic API" })).toEqual({ outcome: "no-credit", status: 400 });
		expect(outcomeOf({ code: "rate_limit", status: 429, message: "You exceeded your current quota (insufficient_quota)" })).toEqual({ outcome: "no-credit", status: 429 });
		expect(outcomeOf({ code: "rate_limit", status: 429, message: '{"code":"1113","message":"Insufficient balance or no resource package"}' })).toEqual({ outcome: "no-credit", status: 429 });
		expect(outcomeOf({ code: "invalid_request", status: 400, message: "Model Not Exist" })).toEqual({ outcome: "model-not-found", status: 400 });
		expect(outcomeOf({ code: "rate_limit", status: 429, message: "slow down" })).toEqual({ outcome: "failed", status: 429 });
		expect(outcomeOf(new TypeError("boom"))).toEqual({ outcome: "failed" });
		// an error frame inside a 200 stream: no status, mapped to network, but its words still say why
		expect(outcomeOf({ code: "network", retryable: true, message: "[deepseek] request failed: Insufficient Balance" })).toEqual({ outcome: "no-credit" });
	});

	it("sends one word with the smallest output cap and no key text in what it answers", async () => {
		const seen: { maxTokens: number | undefined; content: unknown }[] = [];
		const adapter = { stream: (o: { maxTokens?: number; messages: readonly { content: unknown }[] }) => (seen.push({ maxTokens: o.maxTokens, content: o.messages[0]!.content }), faux([{ type: "fail", code: "invalid_request", status: 401, retryable: false, message: KEY }]).stream(o as never)) };
		const out = await probeProfile(DS, { type: "api-key", apiKey: KEY }, { adapter: adapter as never });
		await probeProfile({ ...DS, kind: "openai-responses" }, { type: "api-key", apiKey: KEY }, { adapter: adapter as never });
		expect(seen).toEqual([{ maxTokens: 1, content: "Hi" }, { maxTokens: 16, content: "Hi" }]);
		expect(JSON.stringify(out)).not.toContain(KEY);
	});
});
