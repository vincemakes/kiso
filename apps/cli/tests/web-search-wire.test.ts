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
 * change is one more tool. No network: 127.0.0.1 only.
 */
const CLI = join(fileURLToPath(new URL("../..", import.meta.url)), "cli", "dist", "index.js");
const FIXTURE = fileURLToPath(new URL("./fixtures/first-request.openai-compat.json", import.meta.url));
const MEMORY = /Notes are in [^"\\]*?\. Read one with read_file/;

async function firstRequest(webSearch: unknown, extra: Record<string, string>): Promise<{ body: string; stderr: string }> {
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

describe("web search on the wire", () => {
	it("off, and named with its variable unset: the first request is the fixture, byte for byte", async () => {
		const fixture = readFileSync(FIXTURE, "utf8");
		const none = await firstRequest(undefined, {});
		const unset = await firstRequest(ON, {});
		expect(asFixture(none.body)).toBe(fixture);
		expect(unset.body, "the raw bodies differ").toBe(none.body);
		expect(none.stderr).not.toMatch(/web search/);
		expect(unset.stderr).toContain("web search: WEB_DECOY_SEARCH_KEY is not set — not loaded\n");
	}, 60_000);

	it("on: the same request with one more tool, web_search, and the opening says so", async () => {
		const raw = (await firstRequest(undefined, {})).body;
		const off = JSON.parse(raw) as Record<string, unknown>;
		const on = await firstRequest(ON, { WEB_DECOY_SEARCH_KEY: "decoy-not-a-key" });
		const body = JSON.parse(on.body) as Record<string, unknown>;
		const tools = body.tools as { function: { name: string } }[];
		expect(tools.at(-1)!.function.name).toBe("web_search");
		expect({ ...body, tools: tools.slice(0, -1) }).toEqual(off);
		expect(on.body).not.toContain("decoy-not-a-key");
		// the rent when on, every request: the tool's entry and its comma
		expect(Buffer.byteLength(on.body) - Buffer.byteLength(raw)).toBe(622);
		expect(on.stderr).toContain("web search: DeepSeek\n");
	}, 60_000);
});

// the web host's built factory, the one its server opens Works with (the page and the desktop app); no declarations ship
const { createWebAgent } = (await import("../../web/dist/main/agent.js" as string)) as { createWebAgent: (options: Record<string, unknown>) => Agent };

/** The first request the web host hands its adapter, serialized, and the host's secret names, under a home whose config is `webSearch` (or none). */
async function webRequest(webSearch: unknown, home: string, workspace: string, key?: string): Promise<[string, readonly string[]]> {
	writeFileSync(join(home, "config.json"), JSON.stringify(webSearch === undefined ? {} : { webSearch }));
	const saved = { home: process.env.KISO_HOME, key: process.env.WEB_DECOY_SEARCH_KEY };
	process.env.KISO_HOME = home;
	if (key === undefined) delete process.env.WEB_DECOY_SEARCH_KEY;
	else process.env.WEB_DECOY_SEARCH_KEY = key;
	const seen: string[] = [];
	let secrets: readonly string[] = [];
	const faux = createFauxProvider([{ events: [{ type: "stop", reason: "end_turn" }] }]);
	const adapter: Adapter = { stream: (o: StreamOptions) => (seen.push(JSON.stringify({ ...o, signal: undefined })), faux.stream(o)) };
	try {
		const agent = createWebAgent({ store: new SessionStore(mkdtempSync(join(home, "sessions-"))), workspace, model: { kind: "adapter", adapter, model: "m", route: "faux" }, tier: () => "default", sessionId: "w", tasks: { shellTasks: () => undefined } });
		const session = await agent.session({ id: "w" });
		for await (const ev of session.run("hello")) void ev;
		await agent.close();
		secrets = new Settings(home, null, "default").secretEnvNames();
	} finally {
		for (const [name, value] of [["KISO_HOME", saved.home], ["WEB_DECOY_SEARCH_KEY", saved.key]] as const) {
			if (value === undefined) delete process.env[name];
			else process.env[name] = value;
		}
	}
	expect(seen.length, "the web host sent no request").toBeGreaterThan(0);
	return [seen[0]!, secrets];
}

describe("web search in the web host (the page and the desktop app)", () => {
	it("off, and named with its variable unset: the same first request, byte for byte; on: one more tool", async () => {
		// one home and one workspace for the three: the prompt names both
		const [home, workspace] = [mkdtempSync(join(tmpdir(), "kiso-web-search-home-")), mkdtempSync(join(tmpdir(), "kiso-web-search-ws-"))];
		const [none] = await webRequest(undefined, home, workspace);
		expect((await webRequest(ON, home, workspace))[0]).toBe(none);
		const [text, secrets] = await webRequest(ON, home, workspace, "decoy-not-a-key");
		const on = JSON.parse(text) as StreamOptions;
		const off = JSON.parse(none) as StreamOptions;
		expect(on.tools!.map((t) => t.name)).toEqual([...off.tools!.map((t) => t.name), "web_search"]);
		expect({ ...on, tools: on.tools!.slice(0, -1) }).toEqual(off);
		expect(secrets, "the variable is kept from that host's shell children too").toEqual(["WEB_DECOY_SEARCH_KEY"]);
	}, 60_000);
});

describe("the webSearch config entry", () => {
	it("is read from the user config alone, and its variable is a secret name", () => {
		const user = parseConfig(JSON.stringify({ webSearch: ON }), "/home/config.json");
		expect(user.webSearch).toEqual(ON);
		expect(() => parseConfig(JSON.stringify({ webSearch: ON }), "<cwd>/.kiso/config.json")).toThrow(/belongs in the USER config/);
		expect(() => parseConfig(JSON.stringify({ webSearch: { provider: "other", apiKeyEnv: "K" } }), "/c.json")).toThrow(ConfigError);
		expect(() => parseConfig(JSON.stringify({ webSearch: { provider: "deepseek" } }), "/c.json")).toThrow(/apiKeyEnv/);
		expect(mergeConfigs(user, {}).webSearch).toEqual(ON);
		expect(secretEnvNamesOf({ a: { apiKeyEnv: "A_KEY" } }, ON)).toEqual(["A_KEY", "WEB_DECOY_SEARCH_KEY"]);
	});
});
