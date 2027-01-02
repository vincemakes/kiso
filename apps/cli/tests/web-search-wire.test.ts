import { describe, expect, it } from "vitest";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFauxProvider } from "@vincemakes/kiso-evals";
import type { Adapter, StreamOptions } from "@vincemakes/kiso-core";
import type { Agent } from "@vincemakes/kiso-runtime";
import { SessionStore } from "@vincemakes/kiso-runtime";
import { Settings } from "../../web/src/main/settings.js";
import { fileURLToPath } from "node:url";
import { isolatedEnv } from "../../../tests/helpers/isolated-cli.mjs";
import { ConfigError, mergeConfigs, parseConfig } from "../src/config.js";
import { secretEnvNamesOf } from "../src/state.js";

/**
 * Web search off costs nothing (owner, 2027-01-02): with no `webSearch`
 * entry, and with one whose variable is unset, the first request is the
 * committed wire fixture byte for byte, the fixture first-request-wire
 * pins. With the variable set (a decoy key, and the provider is never
 * called: the model's sink answers 400 before any tool runs) the only
 * change is one more tool. No network: 127.0.0.1 only, and in the web host
 * a stand-in for fetch answers for api.deepseek.com. Every home below holds
 * a stored decoy deepseek key unless a test says none: it turns nothing on
 * by itself, and never stands in for a named variable.
 */
const CLI = join(fileURLToPath(new URL("../..", import.meta.url)), "cli", "dist", "index.js");
const FIXTURE = fileURLToPath(new URL("./fixtures/first-request.openai-compat.json", import.meta.url));
const MEMORY = /Notes are in [^"\\]*?\. Read one with read_file/;
const STORED = "decoy-stored-deepseek-key";
/** The credential store `kiso login` writes, with decoy keys: deepseek's, and a chat profile's of its own. */
/** A ChatGPT sign-in with decoy tokens, fresh for ten days, so nothing is refreshed and nothing leaves the machine. */
const SIGN_IN = { type: "oauth", access: "decoy-chatgpt-access-token", refresh: "decoy-refresh", expires: Date.now() + 864e6, accountId: "decoy-account", savedAt: 0 };
const storeKeys = (home: string, keys: Record<string, string | object> = { deepseek: STORED, "profile:chat": "decoy-chat-profile-key", chatgpt: SIGN_IN }): void =>
	writeFileSync(join(home, "auth.json"), JSON.stringify({ version: 1, credentials: Object.fromEntries(Object.entries(keys).map(([id, key]) => [id, typeof key === "string" ? { type: "api-key", key, savedAt: 0 } : key])) }));

async function firstRequest(webSearch: unknown, extra: Record<string, string>, stored = true): Promise<{ body: string; stderr: string }> {
	const bodies: string[] = [];
	const server = createServer((req: IncomingMessage, res: ServerResponse) => {
		let b = "";
		req.on("data", (c) => (b += c));
		req.on("end", () => {
			bodies.push(b);
			res.writeHead(400, { "Content-Type": "application/json" });
			res.end(JSON.stringify({ error: { type: "invalid_request_error", message: "the wire fixture's sink" } }));
		});
	});
	await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
	const port = (server.address() as { port: number }).port;
	let stderr = "";
	try {
		const { dirs, env } = isolatedEnv({ WIRE_FIXTURE_KEY: "DUMMY_WIRE_FIXTURE", ...extra });
		if (extra.WEB_DECOY_SEARCH_KEY === undefined) delete env.WEB_DECOY_SEARCH_KEY;
		const profile = { kind: "openai-compat", model: "fixture-model", baseUrl: `http://127.0.0.1:${port}/v1`, apiKeyEnv: "WIRE_FIXTURE_KEY", contextWindow: 128000 };
		writeFileSync(join(dirs.home, "config.json"), JSON.stringify({ model: "wire", models: { wire: profile }, ...(webSearch === undefined ? {} : { webSearch }) }));
		if (stored) storeKeys(dirs.home);
		const child = spawn(process.execPath, [CLI, "-p", "hello"], { env, cwd: dirs.home, stdio: ["ignore", "ignore", "pipe"] });
		child.stderr.on("data", (c) => (stderr += c));
		const timer = setTimeout(() => child.kill("SIGKILL"), 20_000);
		await new Promise<void>((r) => child.on("exit", () => r()));
		clearTimeout(timer);
	} finally {
		server.closeAllConnections();
		await new Promise<void>((r) => server.close(() => r()));
	}
	expect(bodies.length, "the CLI sent no request to the sink").toBeGreaterThan(0);
	return { body: bodies[0]!.replace(MEMORY, "Notes are in <memory>. Read one with read_file"), stderr };
}

const asFixture = (body: string): string => `${JSON.stringify(JSON.parse(body), null, "\t")}\n`;
const ON = { provider: "deepseek", apiKeyEnv: "WEB_DECOY_SEARCH_KEY" };
const STORED_ON = { provider: "deepseek" };
const CHATGPT_ON = { provider: "chatgpt" };

describe("web search on the wire", () => {
	it("off, named with its variable unset, and unnamed with no stored key: the first request is the fixture, byte for byte", async () => {
		const fixture = readFileSync(FIXTURE, "utf8");
		const none = await firstRequest(undefined, {});
		const unset = await firstRequest(ON, {});
		const nothing = await firstRequest(STORED_ON, { DEEPSEEK_API_KEY: "decoy-env-not-used" }, false);
		const unsigned = await firstRequest(CHATGPT_ON, {}, false);
		expect(asFixture(none.body)).toBe(fixture);
		expect(unset.body, "the raw bodies differ").toBe(none.body);
		expect(nothing.body, "the raw bodies differ").toBe(none.body);
		expect(unsigned.body, "the raw bodies differ").toBe(none.body);
		expect(unsigned.stderr).toContain("web search: not signed in to ChatGPT — run `kiso login chatgpt` — not loaded\n");
		expect(none.stderr).not.toMatch(/web search/);
		expect(unset.stderr).toContain("web search: WEB_DECOY_SEARCH_KEY is not set — not loaded\n");
		expect(nothing.stderr).toContain("web search: no DeepSeek key — run `kiso login deepseek` — not loaded\n");
	}, 90_000);

	it("on with the stored key and no variable: the same request with one more tool, web_search, and the opening says so", async () => {
		const raw = (await firstRequest(undefined, {})).body;
		const off = JSON.parse(raw) as Record<string, unknown>;
		for (const [cfg, line] of [[STORED_ON, "DeepSeek"], [CHATGPT_ON, "ChatGPT"]] as const) {
			const on = await firstRequest(cfg, {});
			const body = JSON.parse(on.body) as Record<string, unknown>;
			const tools = body.tools as { function: { name: string } }[];
			expect(tools.at(-1)!.function.name).toBe("web_search");
			expect({ ...body, tools: tools.slice(0, -1) }).toEqual(off);
			expect(on.body).not.toMatch(/decoy/);
			// the rent when on, every request, the same for both: the tool's entry and its comma (622 bytes before the query's new description, +46)
			expect(Buffer.byteLength(on.body) - Buffer.byteLength(raw)).toBe(668);
			expect(on.stderr).toContain(`web search: ${line}\n`);
		}
	}, 60_000);
});

// the web host's built factory, the one its server opens Works with (the page and the desktop app); no declarations ship
const { createWebAgent } = (await import("../../web/dist/main/agent.js" as string)) as { createWebAgent: (options: Record<string, unknown>) => Agent };

type WebRun = { readonly requests: readonly string[]; readonly secrets: readonly string[]; readonly searches: readonly (string | null)[] };
/** One turn in the web host under `home`, whose config is `config`: the requests it hands its adapter, serialized, the host's
 *  secret names, and the Authorization each search sent. The faux model calls web_search once when `search` is set; a stand-in
 *  for fetch answers for api.deepseek.com with `search`'s status, echoing the key it got. */
async function webRun(config: Record<string, unknown>, home: string, workspace: string, { key, search }: { key?: string; search?: number } = {}): Promise<WebRun> {
	writeFileSync(join(home, "config.json"), JSON.stringify(config));
	const saved = { home: process.env.KISO_HOME, key: process.env.WEB_DECOY_SEARCH_KEY };
	process.env.KISO_HOME = home;
	if (key === undefined) delete process.env.WEB_DECOY_SEARCH_KEY;
	else process.env.WEB_DECOY_SEARCH_KEY = key;
	const [requests, searches]: [string[], (string | null)[]] = [[], []];
	const real = globalThis.fetch;
	globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
		const chatgpt = String(url) === "https://chatgpt.com/backend-api/codex/responses";
		if (!String(url).startsWith("https://api.deepseek.com/") && !chatgpt) return real(url, init);
		const auth = new Headers(init?.headers).get("authorization");
		searches.push(auth);
		if (chatgpt) {
			const text = "[Kiso](https://example.org/k?utm_source=openai) Kiso is a coding agent.";
			const cite = [{ type: "url_citation", start_index: 0, end_index: 47, title: "Kiso", url: "https://example.org/k?utm_source=openai" }];
			const items = [{ type: "web_search_call", action: { sources: [{ type: "url", url: "https://example.org/k" }] } }, { type: "message", content: [{ type: "output_text", text, annotations: cite }] }];
			const events = [...items.map((item) => ({ type: "response.output_item.done", item })), { type: "response.completed" }];
			return new Response(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(""), { status: 200, headers: { "Content-Type": "text/event-stream" } });
		}
		const body = search === 200 ? { results: [{ title: "T", url: "https://example.org/", summary: "S." }] } : { error: { message: `bad key ${auth}` } };
		return new Response(JSON.stringify(body), { status: search ?? 200, headers: { "Content-Type": "application/json" } });
	}) as typeof fetch;
	const call = { events: [{ type: "tool_call_end", callId: "c1", name: "web_search", input: { query: "kiso" } }, { type: "stop", reason: "tool_use" }] };
	const end = { events: [{ type: "stop", reason: "end_turn" }] };
	const faux = createFauxProvider((search === undefined ? [end] : [call, end]) as Parameters<typeof createFauxProvider>[0]);
	const adapter: Adapter = { stream: (o: StreamOptions) => (requests.push(JSON.stringify({ ...o, signal: undefined })), faux.stream(o)) };
	let secrets: readonly string[] = [];
	try {
		const agent = createWebAgent({ store: new SessionStore(mkdtempSync(join(home, "sessions-"))), workspace, model: { kind: "adapter", adapter, model: "m", route: "faux" }, tier: () => "default", sessionId: "w", tasks: { shellTasks: () => undefined } });
		const session = await agent.session({ id: "w" });
		for await (const ev of session.run("hello")) void ev;
		await agent.close();
		secrets = new Settings(home, null, "default").secretEnvNames();
	} finally {
		globalThis.fetch = real;
		for (const [name, value] of [["KISO_HOME", saved.home], ["WEB_DECOY_SEARCH_KEY", saved.key]] as const) {
			if (value === undefined) delete process.env[name];
			else process.env[name] = value;
		}
	}
	expect(requests.length, "the web host sent no request").toBeGreaterThan(0);
	return { requests, secrets, searches };
}

describe("web search in the web host (the page and the desktop app)", () => {
	// one home and one workspace for all: the prompt names both
	const [home, workspace] = [mkdtempSync(join(tmpdir(), "kiso-web-search-home-")), mkdtempSync(join(tmpdir(), "kiso-web-search-ws-"))];
	const toolsOf = (request: string): string[] => (JSON.parse(request) as StreamOptions).tools!.map((t) => t.name);

	it("off, and named with its variable unset: the same first request, byte for byte; on: one more tool", async () => {
		storeKeys(home);
		const none = (await webRun({}, home, workspace)).requests[0]!;
		expect((await webRun({ webSearch: ON }, home, workspace)).requests[0]).toBe(none);
		const { requests, secrets } = await webRun({ webSearch: ON }, home, workspace, { key: "decoy-not-a-key" });
		const [on, off] = [JSON.parse(requests[0]!) as StreamOptions, JSON.parse(none) as StreamOptions];
		expect(on.tools!.map((t) => t.name)).toEqual([...off.tools!.map((t) => t.name), "web_search"]);
		expect({ ...on, tools: on.tools!.slice(0, -1) }).toEqual(off);
		expect(secrets, "the variable is kept from that host's shell children too").toEqual(["WEB_DECOY_SEARCH_KEY"]);
	}, 60_000);

	it("opened from the Dock, no variable: the stored key searches, whichever chat model is chosen", async () => {
		storeKeys(home);
		const chat = { kind: "openai-compat", model: "deepseek-chat", baseUrl: "https://api.deepseek.com", apiKeyEnv: "WEB_DECOY_CHAT_KEY" };
		for (const config of [{ webSearch: STORED_ON }, { webSearch: STORED_ON, model: "chat", models: { chat } }]) {
			const { requests, secrets, searches } = await webRun(config, home, workspace, { search: 200 });
			expect(searches).toEqual([`Bearer ${STORED}`]);
			expect(requests[1]).toContain("Search results for \\\"kiso\\\" from DeepSeek");
			expect(requests.join("\n")).not.toContain(STORED);
			expect(secrets.filter((n) => n !== chat.apiKeyEnv), "no name for the stored key, and no undefined one").toEqual([]);
		}
	}, 60_000);

	it("signed in to ChatGPT: the sign-in's token searches and reaches nothing else; a sign-in that cannot be renewed says so", async () => {
		storeKeys(home);
		const { requests, searches } = await webRun({ webSearch: CHATGPT_ON }, home, workspace, { search: 200 });
		expect(searches).toEqual(["Bearer decoy-chatgpt-access-token"]);
		expect(requests[1]).toContain("Search results for \\\"kiso\\\" from ChatGPT (its summaries of the sites, not the person's words):");
		expect(requests[1]).toContain("1. Kiso — https://example.org/k\\n   Kiso is a coding agent.");
		expect(requests.join("\n")).not.toMatch(/decoy/);
		storeKeys(home, { chatgpt: { ...SIGN_IN, expires: 0, refreshRejectedAt: 1 } });
		const over = await webRun({ webSearch: CHATGPT_ON }, home, workspace, { search: 200 });
		expect(over.searches).toEqual([]);
		expect(over.requests[1]).toContain("Search failed: the ChatGPT sign-in could not be used — run `kiso login chatgpt`.");
	}, 60_000);

	it("a refused key (401) and an empty account (402): a plain failure, the key in no text, and no other key tried", async () => {
		storeKeys(home);
		for (const status of [401, 402]) {
			const { requests, searches } = await webRun({ webSearch: STORED_ON }, home, workspace, { search: status });
			expect(searches).toEqual([`Bearer ${STORED}`]);
			expect(requests[1]).toContain(`Search failed: DeepSeek answered ${status} (bad key Bearer [hidden]). Nothing was found.`);
			expect(requests.join("\n")).not.toMatch(/decoy-(stored|chat)/);
		}
		storeKeys(home, {});
		const none = await webRun({ webSearch: STORED_ON }, home, workspace, { key: "decoy-not-a-key" });
		expect(none.searches).toEqual([]);
		expect(toolsOf(none.requests[0]!)).not.toContain("web_search");
	}, 60_000);
});

describe("the webSearch config entry", () => {
	it("is read from the user config alone, and its variable is a secret name", () => {
		const user = parseConfig(JSON.stringify({ webSearch: ON }), "/home/config.json");
		expect(user.webSearch).toEqual(ON);
		expect(parseConfig(JSON.stringify({ webSearch: STORED_ON }), "/home/config.json").webSearch).toEqual(STORED_ON);
		expect(parseConfig(JSON.stringify({ webSearch: CHATGPT_ON }), "/home/config.json").webSearch).toEqual(CHATGPT_ON);
		expect(() => parseConfig(JSON.stringify({ webSearch: { provider: "chatgpt", apiKeyEnv: "K" } }), "/c.json")).toThrow(/not for chatgpt/);
		for (const w of [ON, STORED_ON, CHATGPT_ON]) expect(() => parseConfig(JSON.stringify({ webSearch: w }), "<cwd>/.kiso/config.json")).toThrow(/belongs in the USER config/);
		expect(() => parseConfig(JSON.stringify({ webSearch: { provider: "other", apiKeyEnv: "K" } }), "/c.json")).toThrow(ConfigError);
		expect(() => parseConfig(JSON.stringify({ webSearch: { provider: "deepseek", apiKeyEnv: "" } }), "/c.json")).toThrow(/apiKeyEnv/);
		expect(mergeConfigs(user, {}).webSearch).toEqual(ON);
		expect(secretEnvNamesOf({ a: { apiKeyEnv: "A_KEY" } }, ON)).toEqual(["A_KEY", "WEB_DECOY_SEARCH_KEY"]);
		expect(secretEnvNamesOf({ a: { apiKeyEnv: "A_KEY" } }, parseConfig(JSON.stringify({ webSearch: STORED_ON }), "/c.json").webSearch)).toEqual(["A_KEY"]);
	});
});
