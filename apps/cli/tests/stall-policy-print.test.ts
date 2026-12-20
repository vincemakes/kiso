/**
 * Piece C — `kiso -p` against a model that never answers.
 *
 * A local OpenAI-compatible stub sends the response headers and then only
 * SSE keep-alive comments, forever: the connection is alive, the model is
 * silent. Unattended runs get three attempts (two resends); the keep-alives
 * never extend the wait; then the run ends with the no-response error, the
 * terminal output says why, and the exit code is 1. Retries left in the
 * kernel's budget are NOT spent: the stall budget decides.
 *
 * The stub runs OUT OF PROCESS (runCli is spawnSync).
 */

import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { isolatedEnv, runCli } from "../../../tests/helpers/isolated-cli.mjs";

const STUB = `
import { createServer } from "node:http";
import { writeFileSync } from "node:fs";
let hits = 0;
const server = createServer((req, res) => {
  req.resume();
  req.on("end", () => {
    hits += 1;
    try { writeFileSync(process.env.STUB_HIT_FILE, String(hits)); } catch {}
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
    // keep-alives only: proof the connection lives, never a model event
    const tick = setInterval(() => res.write(": keep-alive\\n\\n"), 150);
    res.on("close", () => clearInterval(tick));
  });
});
server.listen(0, "127.0.0.1", () => writeFileSync(process.env.STUB_PORT_FILE, String(server.address().port)));
`;

let child: ChildProcess | null = null;
afterEach(() => {
	child?.kill("SIGKILL");
	child = null;
});

function startSilent(): { url: string; hits: () => number } {
	const dir = mkdtempSync(join(tmpdir(), "kiso-silent-stub-"));
	const portFile = join(dir, "port");
	const hitFile = join(dir, "hits");
	const script = join(dir, "stub.mjs");
	writeFileSync(script, STUB, "utf8");
	child = spawn("node", [script], { env: { ...process.env, STUB_PORT_FILE: portFile, STUB_HIT_FILE: hitFile }, stdio: "ignore" });
	const deadline = Date.now() + 10_000;
	while (!existsSync(portFile)) {
		if (Date.now() > deadline) throw new Error("the silent stub never reported its port");
		Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
	}
	const port = readFileSync(portFile, "utf8").trim();
	return { url: `http://127.0.0.1:${port}/v1`, hits: () => (existsSync(hitFile) ? Number(readFileSync(hitFile, "utf8")) : 0) };
}

describe("piece C — kiso -p and a model that sends nothing", () => {
	it("three attempts, keep-alives do not extend the wait, the reason is printed, exit 1", () => {
		const stub = startSilent();
		const { env, dirs } = isolatedEnv({ KISO_MODE: "bypass", KISO_FIRST_EVENT_MS: "1000", SILENT_KEY: "sk-silent" });
		writeFileSync(join(dirs.home, "config.json"), `${JSON.stringify({ models: { silent: { kind: "openai-compat", model: "silent-model", baseUrl: stub.url, apiKeyEnv: "SILENT_KEY" } }, model: "silent" })}\n`);
		const started = Date.now();
		const r = runCli(["-p", "Say something.", "stall-print"], env as NodeJS.ProcessEnv, { timeout: 90_000 });
		const took = Date.now() - started;
		const out = `${r.stdout}\n${r.stderr}`;
		expect(r.status, out).toBe(1);
		expect(out, "the terminal output never said why").toContain("the model sent nothing for 1s, 3 times in a row");
		expect(stub.hits(), "unattended runs get exactly three attempts").toBe(3);
		// keep-alives every 150 ms did not hold the attempts open for the 90 s wall
		expect(took).toBeLessThan(60_000);
		const terminal = readFileSync(join(dirs.home, "sessions", "stall-print.jsonl"), "utf8")
			.trim()
			.split("\n")
			.map((l) => JSON.parse(l) as { event: { type: string; outcome?: { kind: string; error?: { code: string; retryable: boolean; message: string } } } })
			.find((e) => e.event.type === "terminal");
		expect(terminal?.event.outcome?.kind).toBe("error");
		expect(terminal?.event.outcome?.error).toMatchObject({ code: "timeout", retryable: false });
	}, 120_000);
});
