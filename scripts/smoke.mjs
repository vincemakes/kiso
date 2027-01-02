#!/usr/bin/env node
/**
 * Consumer smoke test — the publish pipeline's last gate (Area 7).
 *
 * FIVE ISOLATED tiers, each a clean temp project installing only the
 * closure it needs (never all fourteen preinstalled, which would mask
 * missing dependencies):
 *
 *   tier A  — runtime:  core + evals + runtime + tools-node
 *                       runs a durable session, an approval pause/resume,
 *                       and the README example verbatim
 *   tier A2 — nested:   the runtime closure under --install-strategy=nested
 *                       (pnpm-style, no npm flattening — missing intra-kiso
 *                       deps cannot hide behind a hoisted root)
 *   tier B  — providers: core + provider-anthropic + provider-openai
 *                       imports both adapter factories (SDKs resolve)
 *   tier C  — cli:       the CLI's full dependency closure
 *                       runs the installed `kiso` bin (sessions + a faux
 *                       chat turn)
 *   tier D  — nested CLI with REAL provider env: ALL THIRTEEN tarballs under
 *             --install-strategy=nested; the installed CLI starts with
 *             ANTHROPIC_API_KEY and with OPENAI_API_KEY (dummy values —
 *             construction and `kiso sessions` need no network), exercising
 *             the runtime's lazy provider import through the provider
 *             packages' OWN SDK ownership — no ERR_MODULE_NOT_FOUND either
 *             way. Never a faux adapter on this path.
 *
 * Tarball names come from `npm pack --json`, never hardcoded versions.
 */

import { execSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = new URL("..", import.meta.url).pathname;
const ALL = {
	"@vincemakes/kiso-core": true,
	"@vincemakes/kiso-secrets": true,
	"@vincemakes/kiso-evals": true,
	"@vincemakes/kiso-runtime": true,
	"@vincemakes/kiso-tools-node": true,
	"@vincemakes/kiso-provider-anthropic": true,
	"@vincemakes/kiso-provider-openai": true,
	"@vincemakes/kiso-provider-openai-responses": true,
	"@vincemakes/kiso-tui-cells": true,
	"@vincemakes/kiso-tui": true,
	// R-D 0.1.45 (decision point A): the four official extensions joined
	// the publish surface — the CLI pins them exactly (0.44.0: the task
	// extension is retired and no longer published or pinned).
	"@vincemakes/kiso-mcp-ext": true,
	"@vincemakes/kiso-skills-ext": true,
	"@vincemakes/kiso-subagent-ext": true,
	"@vincemakes/kiso-ask-ext": true,
	"@vincemakes/kiso-web-ext": true,
	"@vincemakes/kiso-code": true,
};

/** Pack a package and return the REAL tarball filename from npm's JSON. */
function pack(stage, name) {
	const out = execSync(`npm pack --json -w ${name} --pack-destination ${stage}`, { cwd: ROOT, encoding: "utf8" });
	const parsed = JSON.parse(out.slice(out.indexOf("[")));
	const file = parsed[0]?.filename;
	if (!file) throw new Error(`npm pack gave no filename for ${name}:\n${out}`);
	return join(stage, file);
}

function tempProject(label) {
	const proj = mkdtempSync(join(tmpdir(), `kiso-${label}-`));
	writeFileSync(join(proj, "package.json"), JSON.stringify({ name: `kiso-${label}`, private: true, type: "module" }, null, 2));
	console.log(`[smoke:${label}] clean project at ${proj}`);
	return proj;
}

/** Install the given packages (in dependency order) into a clean project. */
function installTier(label, names, proj) {
	const stage = mkdtempSync(join(tmpdir(), `kiso-pack-${label}-`));
	const tarballs = names.map((n) => pack(stage, n));
	for (const tarball of tarballs) {
		execSync(`npm install --no-audit --no-fund --no-package-lock "${tarball}"`, { cwd: proj, stdio: "inherit" });
	}
	rmSync(stage, { recursive: true, force: true });
	return tarballs.length;
}

// ── tier A: the runtime closure ────────────────────────────────────────
{
	const proj = tempProject("runtime");
	installTier("runtime", ["@vincemakes/kiso-core", "@vincemakes/kiso-secrets", "@vincemakes/kiso-evals", "@vincemakes/kiso-runtime", "@vincemakes/kiso-tools-node"], proj);
	writeFileSync(
		join(proj, "smoke.mjs"),
		`import { defineTool, ToolRegistry, EventLog, loop, mapApiError } from "@vincemakes/kiso-core";
import { createFauxProvider } from "@vincemakes/kiso-evals";
import { createAgent, messagesToEvents, SessionStore } from "@vincemakes/kiso-runtime";
import { readFileTool } from "@vincemakes/kiso-tools-node";

// 1. the raw loop (the migration from loop({ messages }): seed an EventLog, then loop)
const seedLog = new EventLog();
for (const ev of messagesToEvents([{ role: "user", content: "What is 2+3?" }])) seedLog.append(ev);
const registry = new ToolRegistry();
registry.register(defineTool({
  name: "add",
  description: "Add two numbers",
  parameters: { type: "object", properties: { a: { type: "number" }, b: { type: "number" } }, required: ["a", "b"] },
  execute: async ({ a, b }) => ({ content: String(a + b), isError: false }),
}));
const events = [];
for await (const ev of loop({
  adapter: createFauxProvider([
    { events: [{ type: "tool_call_end", callId: "c1", name: "add", input: { a: 2, b: 3 } }, { type: "stop", reason: "tool_use" }] },
    { events: [{ type: "stop", reason: "end_turn" }] },
  ]),
  model: "faux",
  registry,
  log: seedLog,
})) events.push(ev);
const terminal = events.filter((e) => e.type === "terminal").at(-1);
if (terminal?.outcome?.kind !== "completed") throw new Error("expected completed terminal, got " + JSON.stringify(terminal?.outcome));
if (!events.some((e) => e.type === "tool_result" && e.content === "5")) throw new Error("tool result missing");

// 2. the runtime: a durable session with an approval pause
const store = new SessionStore(new URL("./sessions/", import.meta.url).pathname);
const agent = createAgent({
  model: "faux",
  store,
  tools: [defineTool({ name: "add", description: "Add", parameters: { type: "object" }, execute: async ({ a, b }) => ({ content: String(a + b), isError: false }) }), readFileTool({ workspaceRoot: "." })],
  adapter: createFauxProvider([{ events: [{ type: "stop", reason: "end_turn" }] }]),
});
const session = await agent.session({ id: "smoke" });
for await (const ev of session.run("1+1?")) { /* drain */ }
const reloaded = await agent.session({ id: "smoke" });
if (!reloaded.projected().some((m) => m.role === "user")) throw new Error("session did not survive reload");

// 3. approval pause: defer -> paused -> approve -> same run resumes
const guarded = createAgent({
  model: "faux",
  store,
  tools: [defineTool({ name: "write_file", description: "Write", parameters: { type: "object" }, execute: async () => ({ content: "written", isError: false }) })],
  adapter: createFauxProvider([
    { events: [{ type: "tool_call_end", callId: "w1", name: "write_file", input: { path: "x" } }, { type: "stop", reason: "tool_use" }] },
    { events: [{ type: "stop", reason: "end_turn" }] },
  ]),
  permissionPolicy: { rules: [{ tool: "write_file", action: "defer" }] },
});
const gs = await guarded.session({ id: "guarded" });
let paused = false;
let executed = false;
for await (const ev of gs.run("write x")) {
  if (ev.type === "permission_requested") { paused = true; gs.approve(ev.decisionId, true); }
  if (ev.type === "tool_execution_succeeded") executed = true;
}
if (!paused || !executed) throw new Error("approval pause/resume broken");

if (mapApiError(429, "x").code !== "rate_limit") throw new Error("mapApiError broken");
console.log("tier A OK — runtime closure: loop + durable session + approval pause/resume");
`,
	);
	execSync("node smoke.mjs", { cwd: proj, stdio: "inherit" });

	// The README hero example, as a strict TypeScript consumer: install →
	// compile → run, the FULL external-consumer chain (S1, deliverable 5).
	execSync("npm install --no-audit --no-fund --no-package-lock typescript@^5.7.2 @types/node@^26.1.2", { cwd: proj, stdio: "inherit" });
	execSync(`cp ${JSON.stringify(join(ROOT, "examples", "hello-agent.ts"))} hello-agent.ts`, { cwd: proj });
	writeFileSync(
		join(proj, "tsconfig.json"),
		JSON.stringify(
			{ compilerOptions: { module: "NodeNext", moduleResolution: "NodeNext", strict: true, noEmit: false, outDir: "out", skipLibCheck: true, target: "ES2022", types: ["node"] }, include: ["hello-agent.ts"] },
			null,
			2,
		),
	);
	execSync("./node_modules/.bin/tsc -p tsconfig.json", { cwd: proj, stdio: "inherit" });
	const hello = execSync("node out/hello-agent.js", { cwd: proj, encoding: "utf8" });
	if (!hello.includes("completed")) throw new Error(`README hero example failed:\n${hello}`);
	console.log("[smoke:runtime] README hero compiled and ran in the clean project");
	writeFileSync(
		join(proj, "check-types.ts"),
		`import { createAgent, SessionStore } from "@vincemakes/kiso-runtime";
import { defineTool, loop, type Event } from "@vincemakes/kiso-core";
import { createFauxProvider, FIXTURES } from "@vincemakes/kiso-evals";
import { readFileTool, shellTool } from "@vincemakes/kiso-tools-node";
const agent = createAgent({ model: "m", tools: [readFileTool({ workspaceRoot: "." }), shellTool({ workspaceRoot: "." })], store: new SessionStore("./s"), adapter: createFauxProvider([]) });
const ev: Event | undefined = undefined;
void agent; void defineTool; void loop; void ev; void FIXTURES;
`,
	);
	writeFileSync(
		join(proj, "tsconfig.json"),
		JSON.stringify(
			{ compilerOptions: { module: "NodeNext", moduleResolution: "NodeNext", strict: true, noEmit: true, skipLibCheck: true, target: "ES2022", types: ["node"] }, include: ["check-types.ts"] },
			null,
			2,
		),
	);
	execSync("./node_modules/.bin/tsc -p tsconfig.json", { cwd: proj, stdio: "inherit" });
	console.log("[smoke:runtime] TS consumer compiled against installed .d.ts");
	rmSync(proj, { recursive: true, force: true });
}

// ── tier A2: NESTED install strategy (pnpm-style, no npm flattening) ──
// A nested node_modules layout must resolve the same way — missing
// intra-kiso deps cannot hide behind a flattened root (F group).
{
	const proj = tempProject("nested");
	const stage = mkdtempSync(join(tmpdir(), "kiso-pack-nested-"));
	const tarballs = ["@vincemakes/kiso-core", "@vincemakes/kiso-secrets", "@vincemakes/kiso-evals", "@vincemakes/kiso-runtime", "@vincemakes/kiso-tools-node", "@vincemakes/kiso-tui-cells", "@vincemakes/kiso-tui"].map((n) => pack(stage, n));
	for (const tarball of tarballs) {
		execSync(`npm install --install-strategy=nested --no-audit --no-fund --no-package-lock "${tarball}"`, {
			cwd: proj,
			stdio: "inherit",
		});
	}
	rmSync(stage, { recursive: true, force: true });
	writeFileSync(
		join(proj, "nested.mjs"),
		`import { createAgent, SessionStore } from "@vincemakes/kiso-runtime";
import { createFauxProvider } from "@vincemakes/kiso-evals";
const store = new SessionStore("./s");
const agent = createAgent({
  model: "faux",
  store,
  tools: [],
  adapter: createFauxProvider([{ events: [{ type: "stop", reason: "end_turn" }] }]),
});
const session = await agent.session({ id: "n" });
for await (const _ev of session.run("hi")) { /* drain */ }
if (!(await agent.session({ id: "n" })).projected().some((m) => m.role === "user")) throw new Error("nested install broken");
console.log("tier A2 OK — nested install resolves the runtime closure");
`,
	);
	execSync("node nested.mjs", { cwd: proj, stdio: "inherit" });
	rmSync(proj, { recursive: true, force: true });
}

// ── tier B: the provider closure ───────────────────────────────────────
{
	const proj = tempProject("providers");
	installTier("providers", ["@vincemakes/kiso-core", "@vincemakes/kiso-provider-anthropic", "@vincemakes/kiso-provider-openai", "@vincemakes/kiso-provider-openai-responses"], proj);
	writeFileSync(
		join(proj, "providers.mjs"),
		`import { createAnthropicAdapter } from "@vincemakes/kiso-provider-anthropic";
import { createOpenAICompatAdapter } from "@vincemakes/kiso-provider-openai";
import { createOpenAIResponsesProvider } from "@vincemakes/kiso-provider-openai-responses";
import { mapApiError } from "@vincemakes/kiso-core";
if (typeof createAnthropicAdapter !== "function" || typeof createOpenAICompatAdapter !== "function" || typeof createOpenAIResponsesProvider !== "function") throw new Error("adapter factories missing");
if (mapApiError(529, "x").code !== "overloaded") throw new Error("error mapping broken");
console.log("tier B OK — provider closure: the three factories import, error mapping works");
`,
	);
	execSync("node providers.mjs", { cwd: proj, stdio: "inherit" });
	rmSync(proj, { recursive: true, force: true });
}

// ── tier C: the CLI's full dependency closure ──────────────────────────
{
	const proj = tempProject("cli");
	installTier(
		"cli",
		[
			"@vincemakes/kiso-core", "@vincemakes/kiso-secrets", "@vincemakes/kiso-evals", "@vincemakes/kiso-runtime", "@vincemakes/kiso-tools-node",
			"@vincemakes/kiso-provider-anthropic", "@vincemakes/kiso-provider-openai", "@vincemakes/kiso-provider-openai-responses",
			// the tui closure must come from the PACKED tree too: kiso-code's
			// exact tui pin would otherwise resolve the PUBLISHED tui (stale
			// whenever the tree is ahead of the registry — the toolTarget
			// SyntaxError), and the tui's tui-cells pin isn't published yet,
			// so both tarballs land at the top level BEFORE kiso-code.
			"@vincemakes/kiso-tui-cells", "@vincemakes/kiso-tui",
			// R-D 0.1.45: the four official extensions likewise land from
			// the PACKED tree BEFORE kiso-code (decision point A's
			// extensions-before-cli dependency order) — the CLI's exact
			// pins would otherwise resolve unpublished registry names
			// (the fresh-install 404) or stale published ones. (0.44.0: the
			// retired task extension left the closure.)
			"@vincemakes/kiso-mcp-ext", "@vincemakes/kiso-skills-ext", "@vincemakes/kiso-subagent-ext",
			// KC3.5: the ask extension joins the packed closure — the cli
			// pins it exactly, so a fresh install must resolve it locally.
			"@vincemakes/kiso-ask-ext",
			// 2027-01-02: the cli pins the web search extension exactly too
			"@vincemakes/kiso-web-ext",
			"@vincemakes/kiso-code",
		],
		proj,
	);
	// The smoke program above created sessions in ITS project; here we create
	// one via the installed bin itself, then list it.
	execSync(`KISO_HOME=${proj} npx kiso sessions`, { cwd: proj, stdio: "inherit" });
	// A full faux chat turn through the installed CLI bin.
	const chat = execSync(`printf 'hello\\nexit\\n' | KISO_HOME=${proj} npx kiso chat cli-smoke`, { cwd: proj, encoding: "utf8" });
	if (!chat.includes("faux model")) throw new Error(`kiso chat did not run:\n${chat}`);
	// R-D 0.1.45: the built-in layer resolved from the PACKED ext tarballs
	// (the module-import registration — decision point A) — the banner
	// shows the three default built-ins with zero disk setup (E5: task is
	// opt-in, absent from the default composition).
	if (!chat.includes("[3 extensions: built-in: mcp, skills, subagent]")) throw new Error(`built-in layer missing from the packed cli:\n${chat}`);
	const sessions = execSync(`KISO_HOME=${proj} npx kiso sessions`, { cwd: proj, encoding: "utf8" });
	if (!sessions.includes("cli-smoke")) throw new Error(`kiso sessions did not list cli-smoke:\n${sessions}`);
	console.log("[smoke:cli] installed kiso bin runs chat + sessions on its closure");
	rmSync(proj, { recursive: true, force: true });
}

// ── tier D: NESTED install of ALL FOURTEEN tarballs, real provider env ──
// The runtime's provider path imports ONLY the provider packages, whose
// high-level factories own their SDKs as private dependencies — so under a
// nested node_modules layout the SDK resolves NEXT TO the provider, and the
// installed CLI constructs the real adapter with no ERR_MODULE_NOT_FOUND.
// Dummy keys: construction and `kiso sessions` never touch the network;
// a faux adapter is NOT allowed on this path (round 7).
{
	const proj = tempProject("nested-cli");
	const stage = mkdtempSync(join(tmpdir(), "kiso-pack-nested-cli-"));
	// REL-0340-F1's family: this was a SECOND hand-written copy of ALL, and
	// the line below announced "14 tarballs" while installing 15. The list
	// happened to be complete; the number in the prose had drifted, which is
	// how a reader (me) went hunting for a missing package that was there.
	// One source, and the count is derived from what was actually packed.
	const closure = Object.keys(ALL);
	const tarballs = closure.map((n) => pack(stage, n));
	for (const tarball of tarballs) {
		execSync(`npm install --install-strategy=nested --no-audit --no-fund --no-package-lock "${tarball}"`, {
			cwd: proj,
			stdio: "inherit",
		});
	}
	rmSync(stage, { recursive: true, force: true });

	// Anthropic env: provider construction + the sessions listing, through
	// the installed bin. An empty sessions dir is a valid listing.
	const anthropic = execSync(
		`ANTHROPIC_API_KEY=sk-test KISO_HOME=${proj}/home npx kiso sessions`,
		{ cwd: proj, encoding: "utf8" },
	);
	if (/ERR_MODULE_NOT_FOUND/.test(anthropic)) throw new Error(`nested anthropic CLI failed to resolve:\n${anthropic}`);

	// OpenAI-compat env: same path, same gate.
	const openai = execSync(
		`OPENAI_API_KEY=sk-test KISO_HOME=${proj}/home2 npx kiso sessions`,
		{ cwd: proj, encoding: "utf8" },
	);
	if (/ERR_MODULE_NOT_FOUND/.test(openai)) throw new Error(`nested openai CLI failed to resolve:\n${openai}`);

	console.log(`[smoke:nested-cli] all ${tarballs.length} tarballs nested; CLI constructs BOTH real providers (Anthropic + OpenAI) and lists sessions`);
	rmSync(proj, { recursive: true, force: true });
}

console.log("\n[smoke] PASS — 5 isolated consumer tiers (runtime, nested, providers, CLI, nested CLI with real providers) on packed artifacts");
