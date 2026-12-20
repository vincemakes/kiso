// The in-app model setup, the host half (plan 2026-12-20): "Test and save", change key and remove, through the settings the page calls.
// Every file is under a temporary KISO_HOME; the test request goes to the faux adapter, scripted per case; no real provider is called.
import { mkdtempSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFauxProvider, type FauxScript } from "@vincemakes/kiso-evals";
import { probeProfile } from "@vincemakes/kiso-code/config";
import { Settings } from "../apps/web/src/main/settings.js";

const KEY = "sk-secret-candidate-9876";
const saved = process.env.KISO_HOME;
let home = "";
let settings: Settings;
let logged: string[] = [];

beforeEach(() => {
	home = realpathSync(mkdtempSync(join(tmpdir(), "kiso-web-models-")));
	process.env.KISO_HOME = home;
	settings = new Settings(home, null, "default");
	logged = [];
	for (const m of ["log", "info", "warn", "error", "debug"] as const) vi.spyOn(console, m).mockImplementation((...a: unknown[]) => void logged.push(a.map(String).join(" ")));
	const write = (chunk: unknown): boolean => (logged.push(String(chunk)), true);
	vi.spyOn(process.stdout, "write").mockImplementation(write as never);
	vi.spyOn(process.stderr, "write").mockImplementation(write as never);
});
afterEach(() => {
	vi.restoreAllMocks();
	if (saved === undefined) delete process.env.KISO_HOME;
	else process.env.KISO_HOME = saved;
	// the key typed in reaches no line the host printed
	expect(logged.join("\n")).not.toContain(KEY);
});

const answering = (events: FauxScript[number]["events"]) => {
	const calls: unknown[] = [];
	return { calls, probe: ((p, a) => (calls.push(a), probeProfile(p, a, { adapter: createFauxProvider([{ events }]), timeoutMs: 100 }))) as typeof probeProfile };
};
const OK = answering([{ type: "text_start" }, { type: "text_delta", text: "Hi" }, { type: "stop", reason: "max_tokens" }]);
const DEEPSEEK = { op: "add", name: "deepseek", kind: "openai-compat", baseUrl: "https://api.deepseek.com", model: "deepseek-chat" };
const config = (): unknown => JSON.parse(readFileSync(join(home, "config.json"), "utf8"));
const auth = (): { credentials: Record<string, { key: string; origin?: string }> } => JSON.parse(readFileSync(join(home, "auth.json"), "utf8"));

describe("Test and save", () => {
	it("a clean home: the key works, the profile and its key are saved, the app is ready, and no reply carries the key", async () => {
		expect(settings.snapshot().setup).toBe("noprofile");
		const reply = await settings.models({ ...DEEPSEEK, key: KEY }, OK.probe);
		expect(reply).toMatchObject({ saved: true, test: { outcome: "works", model: "deepseek-chat" } });
		expect(OK.calls).toEqual([{ type: "api-key", apiKey: KEY }]);
		expect(config()).toEqual({ models: { deepseek: { kind: "openai-compat", baseUrl: "https://api.deepseek.com", model: "deepseek-chat" } } });
		expect(auth().credentials["deepseek"]?.key).toBe(KEY);
		if (process.platform !== "win32") expect(statSync(join(home, "auth.json")).mode & 0o777).toBe(0o600);
		expect(reply.settings).toMatchObject({ setup: "ready", profile: "deepseek" });
		expect(JSON.stringify(reply)).not.toContain(KEY);
	});

	it.each([
		["a refused key", [{ type: "fail", code: "invalid_request", status: 401, retryable: false, message: `bad key ${KEY}` }], { outcome: "key-refused", status: 401 }],
		["no credit", [{ type: "fail", code: "unknown", status: 402, retryable: false, message: "Insufficient Balance" }], { outcome: "no-credit", status: 402 }],
		["an unknown model", [{ type: "fail", code: "unknown", status: 404, retryable: false, message: "model not found" }], { outcome: "model-not-found", status: 404 }],
		["no answer", [{ type: "delay", ms: 3_000 }, { type: "text_start" }], { outcome: "unreachable", reason: "timeout" }],
	] as const)("%s: nothing is saved, and the outcome says which", async (_, events, outcome) => {
		const reply = await settings.models({ ...DEEPSEEK, key: KEY }, answering(events as never).probe);
		expect(reply).toMatchObject({ saved: false, test: outcome });
		expect(() => config()).toThrow();
		expect(() => auth()).toThrow();
		expect(reply.settings.setup).toBe("noprofile");
		expect(JSON.stringify(reply)).not.toContain(KEY);
	});

	it("Save anyway: no request, the profile and key are saved", async () => {
		const none = answering([]);
		const reply = await settings.models({ ...DEEPSEEK, key: KEY, anyway: true }, none.probe);
		expect(none.calls).toEqual([]);
		expect(reply).toEqual(expect.objectContaining({ saved: true }));
		expect(reply.test).toBeUndefined();
		expect(auth().credentials["deepseek"]?.key).toBe(KEY);
	});

	it("an OpenAI-compatible endpoint: the key is stored under the profile's name, pinned to its origin, and keeps unrelated config", async () => {
		const hand = '{\n\t"theme": "dark",\n\t"someFutureKey": [1e3, { "b": 2, "a": 1 }]\n}\n';
		writeFileSync(join(home, "config.json"), hand);
		const reply = await settings.models({ op: "add", name: "my-gw", kind: "openai-compat", baseUrl: "http://127.0.0.1:8080/v1", model: "local-1", key: KEY }, OK.probe);
		expect(reply.saved).toBe(true);
		expect(auth().credentials["profile:my-gw"]).toMatchObject({ key: KEY, origin: "http://127.0.0.1:8080" });
		const text = readFileSync(join(home, "config.json"), "utf8");
		expect(text.startsWith('{\n\t"theme": "dark",\n\t"someFutureKey": [1e3, { "b": 2, "a": 1 }],\n\t"models": {')).toBe(true);
		expect(reply.settings.profiles.find((p) => p.name === "my-gw")).toMatchObject({ available: true });
	});

	it("an existing name is refused unless replaced; a bad request is refused in words", async () => {
		await settings.models({ ...DEEPSEEK, key: KEY }, OK.probe);
		await expect(settings.models({ ...DEEPSEEK, key: KEY }, OK.probe)).rejects.toMatchObject({ status: 409 });
		await expect(settings.models({ ...DEEPSEEK, name: "../etc" }, OK.probe)).rejects.toMatchObject({ status: 400 });
		await expect(settings.models({ ...DEEPSEEK, name: "x", baseUrl: "file:///etc" }, OK.probe)).rejects.toMatchObject({ status: 400 });
		await expect(settings.models({ ...DEEPSEEK, name: "x", key: "short" }, OK.probe)).rejects.toMatchObject({ status: 400 });
		const replaced = await settings.models({ ...DEEPSEEK, model: "deepseek-reasoner", replace: true }, OK.probe);
		expect(replaced.saved).toBe(true);
		expect(config()).toMatchObject({ models: { deepseek: { model: "deepseek-reasoner" } } });
	});
});

describe("change key and remove", () => {
	it("a new key is tested against the profile and saved only when it works", async () => {
		await settings.models({ ...DEEPSEEK, key: KEY }, OK.probe);
		const refused = await settings.models({ op: "key", name: "deepseek", key: "sk-other-key-0000" }, answering([{ type: "fail", code: "invalid_request", status: 401, retryable: false }]).probe);
		expect(refused).toMatchObject({ saved: false, test: { outcome: "key-refused" } });
		expect(auth().credentials["deepseek"]?.key).toBe(KEY);
		const changed = await settings.models({ op: "key", name: "deepseek", key: "sk-other-key-0000" }, OK.probe);
		expect(changed.saved).toBe(true);
		expect(auth().credentials["deepseek"]?.key).toBe("sk-other-key-0000");
		await expect(settings.models({ op: "key", name: "nobody", key: KEY }, OK.probe)).rejects.toMatchObject({ status: 404 });
	});

	it("removing a profile takes it and its own key out, and keeps the vendor's shared key", async () => {
		await settings.models({ ...DEEPSEEK, key: KEY }, OK.probe);
		await settings.models({ op: "add", name: "gw", kind: "openai-compat", baseUrl: "https://gw.example.test/v1", model: "m", key: KEY }, OK.probe);
		const reply = await settings.models({ op: "remove", name: "gw" });
		expect(reply.saved).toBe(true);
		expect(Object.keys(auth().credentials)).toEqual(["deepseek"]);
		expect(reply.settings.profiles.map((p) => p.name)).toEqual(["deepseek"]);
		await expect(settings.models({ op: "remove", name: "gw" })).rejects.toMatchObject({ status: 404 });
	});
});
