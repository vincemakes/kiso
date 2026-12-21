/**
 * The held run (2026-12-20), on a real PTY: the model sends nothing twice,
 * the turn waits for the person in a panel with three choices, and
 *   - "retry" sends the request again, which the stub answers;
 *   - "switch model" stops the turn and opens the model menu.
 * Nothing about the hold is written to the log.
 * A request that is kept alive to the deadline (2026-12-21) opens the same
 * panel after ONE request, without the 5-minute choice.
 *
 * The stub runs OUT OF PROCESS (ptyRun is spawnSync): the first `SILENT`
 * requests get headers and then nothing (or, with STUB_BEAT, a keep-alive
 * comment every 100 ms); later ones get a short answer.
 */

import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { isolatedEnv } from "../../../tests/helpers/isolated-cli.mjs";
import { ptyRun } from "./helpers/pty.js";
import { VtScreen } from "./helpers/vt-screen.js";

const STUB = `
import { createServer } from "node:http";
import { writeFileSync } from "node:fs";
let hits = 0;
const silent = Number(process.env.STUB_SILENT);
const server = createServer((req, res) => {
  req.resume();
  req.on("end", () => {
    hits += 1;
    try { writeFileSync(process.env.STUB_HIT_FILE, String(hits)); } catch {}
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
    if (hits <= silent) { // headers, then nothing: the model never says a word
      if (process.env.STUB_BEAT) {
        const beat = setInterval(() => res.write(": keep-alive\\n\\n"), 100);
        res.on("close", () => clearInterval(beat));
      }
      return;
    }
    const chunk = (delta, finish) => 'data: ' + JSON.stringify({ id: "x", object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason: finish }] }) + '\\n\\n';
    res.write(chunk({ role: "assistant", content: "Harbors are calm." }, null));
    res.write(chunk({}, "stop"));
    res.end('data: [DONE]\\n\\n');
  });
});
server.listen(0, "127.0.0.1", () => writeFileSync(process.env.STUB_PORT_FILE, String(server.address().port)));
`;

let child: ChildProcess | null = null;
afterEach(() => {
	child?.kill("SIGKILL");
	child = null;
});

function startStub(silent: number, beat: boolean): { url: string; hits: () => number } {
	const dir = mkdtempSync(join(tmpdir(), "kiso-hold-stub-"));
	const portFile = join(dir, "port");
	const hitFile = join(dir, "hits");
	const script = join(dir, "stub.mjs");
	writeFileSync(script, STUB, "utf8");
	child = spawn("node", [script], { env: { ...process.env, STUB_PORT_FILE: portFile, STUB_HIT_FILE: hitFile, STUB_SILENT: String(silent), ...(beat ? { STUB_BEAT: "1" } : {}) }, stdio: "ignore" });
	const deadline = Date.now() + 10_000;
	while (!existsSync(portFile)) {
		if (Date.now() > deadline) throw new Error("the hold stub never reported its port");
		Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
	}
	const port = readFileSync(portFile, "utf8").trim();
	return { url: `http://127.0.0.1:${port}/v1`, hits: () => (existsSync(hitFile) ? Number(readFileSync(hitFile, "utf8")) : 0) };
}

const ROWS = 30;
const COLS = 110;
const screen = (raw: string): string => {
	const t = new VtScreen(ROWS, COLS);
	t.write(Buffer.from(raw, "utf8"));
	return t.visible().map((r) => r.replace(/\s+$/, "")).join("\n");
};

function world(silent: number, beat = false) {
	const stub = startStub(silent, beat);
	const { env, dirs } = isolatedEnv({ KISO_FIRST_EVENT_MS: "800", KISO_FIRST_OUTPUT_DEADLINE_MS: "2000", HOLD_KEY: "sk-hold" });
	writeFileSync(join(dirs.home, "config.json"), `${JSON.stringify({ models: { hold: { kind: "openai-compat", model: "hold-model", baseUrl: stub.url, apiKeyEnv: "HOLD_KEY" } }, model: "hold" })}\n`);
	const events = (id: string): string[] =>
		readFileSync(join(dirs.home, "sessions", `${id}.jsonl`), "utf8")
			.trim()
			.split("\n")
			.map((l) => (JSON.parse(l) as { event: { type: string } }).event.type);
	return { stub, env, dirs, events, workdir: mkdtempSync(join(tmpdir(), "kiso-hold-w-")) };
}

describe("the held run on a real PTY", () => {
	it("two silent attempts open the panel; retry sends it again and the answer lands; nothing logged for the hold", () => {
		const w = world(2);
		const raw = ptyRun(["--mode", "bypass", "hold-retry"], w.env as NodeJS.ProcessEnv, {
			cwd: w.workdir,
			feeds: [
				["/mode to switch", "Say something.\r"],
				["give it 5 minutes", "\r"], // the first row: retry
				["Harbors are calm.", "exit\r"],
			],
			timeout: 60,
			rows: ROWS,
			cols: COLS,
		});
		expect(raw).toContain("the model sent nothing for 1s, twice in a row");
		expect(raw).toContain("a new request · may cost again");
		expect(screen(raw)).toContain("Harbors are calm.");
		expect(w.stub.hits()).toBe(3);
		const types = w.events("hold-retry");
		expect(types.filter((t) => t === "model_output_abandoned"), "a silent attempt voids nothing").toHaveLength(0);
		expect(types.filter((t) => t === "user_input"), "nothing was added for the hold").toHaveLength(1);
		expect(types.at(-1)).toBe("terminal");
	}, 120_000);

	it("a request kept alive to the deadline is held after one attempt, with retry and switch model only", () => {
		const w = world(1, true);
		const raw = ptyRun(["--mode", "bypass", "hold-alive"], w.env as NodeJS.ProcessEnv, {
			cwd: w.workdir,
			feeds: [
				["/mode to switch", "Say something.\r"],
				["opens the model menu", "\r"], // the first row: retry
				["Harbors are calm.", "exit\r"],
			],
			timeout: 60,
			rows: ROWS,
			cols: COLS,
		});
		expect(raw).toContain("the request stayed active for 2s, but the model said nothing");
		expect(raw).toContain("a new request · may cost again");
		expect(raw).not.toContain("give it 5 minutes");
		expect(raw).not.toContain("the model sent nothing");
		expect(screen(raw)).toContain("Harbors are calm.");
		expect(w.stub.hits(), "never resent by itself").toBe(2);
		expect(w.events("hold-alive").filter((t) => t === "user_input")).toHaveLength(1);
	}, 120_000);

	it("switch model on that panel is its second row", () => {
		const w = world(5, true);
		const raw = ptyRun(["--mode", "bypass", "hold-alive-switch"], w.env as NodeJS.ProcessEnv, {
			cwd: w.workdir,
			feeds: [
				["/mode to switch", "Say something.\r"],
				["opens the model menu", "\x1b[B\r"],
				["or type provider/model", "\x1bexit\r"],
			],
			timeout: 60,
			rows: ROWS,
			cols: COLS,
		});
		expect(raw).toContain("or type provider/model");
		expect(w.stub.hits()).toBe(1);
	}, 120_000);

	it("switch model stops the turn and opens the model menu", () => {
		const w = world(5);
		const raw = ptyRun(["--mode", "bypass", "hold-switch"], w.env as NodeJS.ProcessEnv, {
			cwd: w.workdir,
			feeds: [
				["/mode to switch", "Say something.\r"],
				["give it 5 minutes", "\x1b[B\x1b[B\r"], // the third row: switch model
				// esc leaves the menu and the exit rides the same chunk (needles are not ordered: each fires on first sight)
				["or type provider/model", "\x1bexit\r"],
			],
			timeout: 60,
			rows: ROWS,
			cols: COLS,
		});
		expect(screen(raw)).toContain("stopped by you");
		expect(raw).toContain("or type provider/model"); // the model menu opened
		expect(w.stub.hits()).toBe(2);
		const terminal = readFileSync(join(w.dirs.home, "sessions", "hold-switch.jsonl"), "utf8")
			.trim()
			.split("\n")
			.map((l) => JSON.parse(l) as { event: { type: string; outcome?: { kind: string; by?: string } } })
			.find((e) => e.event.type === "terminal");
		expect(terminal?.event.outcome).toMatchObject({ kind: "aborted", by: "user" });
	}, 120_000);
});
