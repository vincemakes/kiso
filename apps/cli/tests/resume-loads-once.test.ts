/**
 * Finding #58 — `kiso resume <id>` reads the session's log ONCE.
 *
 * The scripted demo model continues at the position the log records, and
 * finding that position loads the whole log in a store of its own. Every
 * resume paid for it, a real model's included, where the result is unused.
 *
 * The count is BYTES read from the log, whichever call reads them, over the
 * log's size: a whole-file read and a read in pieces count the same.
 */

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { isolatedEnv, runCli } from "../../../tests/helpers/isolated-cli.mjs";
import { CLI } from "./helpers/pty.js";

const ID = "once58";
const workDir = (): string => mkdtempSync(join(tmpdir(), "kiso-resume-once-"));

/** A finished conversation of some 300 KB, so the few small reads an append makes are far below one load. */
function seed(home: string): string {
	mkdirSync(join(home, "sessions"), { recursive: true });
	const path = join(home, "sessions", `${ID}.jsonl`);
	let seq = 0;
	const lines: string[] = [];
	for (let run = 1; run <= 30; run++) {
		const put = (event: Record<string, unknown>): void => void lines.push(JSON.stringify({ runId: `r${run}`, ts: 1_700_000_000_000 + seq, event: { ...event, seq: seq++ } }));
		put({ type: "user_input", content: `request ${run}` });
		put({ type: "text_start" });
		put({ type: "text_delta", text: `answer ${run} ${"word ".repeat(2000)}` });
		put({ type: "text_end" });
		put({ type: "stop", reason: "end_turn" });
		put({ type: "terminal", outcome: { kind: "completed" } });
	}
	writeFileSync(path, `${lines.join("\n")}\n`);
	return path;
}

/** Preloaded into the CLI: adds up the bytes its process reads from the file named in LOADS_OF, and writes the sum on exit. */
const COUNTER = `
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
const of = process.env.LOADS_OF, out = process.env.LOADS_OUT;
let bytes = 0;
const fds = new Set();
const { openSync, closeSync, readSync, readFileSync } = fs;
fs.openSync = (path, ...rest) => { const fd = openSync(path, ...rest); if (String(path) === of) fds.add(fd); return fd; };
fs.closeSync = (fd) => { fds.delete(fd); return closeSync(fd); };
fs.readSync = (fd, ...rest) => { const n = readSync(fd, ...rest); if (fds.has(fd)) bytes += n; return n; };
// readFileSync may read through the readSync above: never both
fs.readFileSync = (path, ...rest) => { const before = bytes; const r = readFileSync(path, ...rest); if (String(path) === of || fds.has(path)) bytes = before + Buffer.byteLength(r); return r; };
syncBuiltinESMExports();
process.on("exit", () => fs.writeFileSync(out, String(bytes)));
`;

describe("finding #58 — a resume reads the log once", () => {
	it("with a real model: one load, and the model is asked", async () => {
		const bodies: string[] = [];
		const server = createServer((req: IncomingMessage, res: ServerResponse) => {
			let body = "";
			req.on("data", (c: Buffer) => (body += c.toString("utf8")));
			req.on("end", () => {
				bodies.push(body);
				res.writeHead(401, { "Content-Type": "application/json" });
				res.end(JSON.stringify({ error: { type: "authentication_error", message: "synthetic test error" } }));
			});
		});
		await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
		const port = (server.address() as { port: number }).port;
		try {
			const tools = workDir();
			const counter = join(tools, "count.mjs");
			const out = join(tools, "bytes");
			writeFileSync(counter, COUNTER);
			const { env, dirs } = isolatedEnv({ ONCE58_KEY: "sk-fake" });
			const log = seed(dirs.home);
			const size = statSync(log).size;
			writeFileSync(
				join(dirs.home, "config.json"),
				JSON.stringify({ models: { ds: { kind: "openai-compat", model: "deepseek-v4-flash", apiKeyEnv: "ONCE58_KEY", baseUrl: `http://127.0.0.1:${port}/v1` } } }),
			);
			const child = spawn(process.execPath, ["--import", pathToFileURL(counter).href, CLI, "--model", "ds", "--mode", "full-access", "resume", ID, "continue"], {
				env: { ...env, LOADS_OF: log, LOADS_OUT: out },
				cwd: workDir(),
				stdio: ["pipe", "ignore", "ignore"],
			});
			child.stdin.end();
			const timer = setTimeout(() => child.kill("SIGKILL"), 30_000);
			await new Promise<void>((r) => child.on("exit", () => r()));
			clearTimeout(timer);
			expect(bodies[0]).toContain("answer 30"); // the resumed conversation reached the model
			const loads = Number(readFileSync(out, "utf8")) / size;
			expect(loads).toBeGreaterThan(0.99);
			expect(loads).toBeLessThan(1.5);
		} finally {
			server.closeAllConnections();
			await new Promise<void>((r) => server.close(() => r()));
		}
	}, 60_000);

	it("a damaged log is refused before any MCP server starts, with the store's words alone", () => {
		const { env, dirs } = isolatedEnv({ ONCE58_KEY: "sk-fake" });
		const log = seed(dirs.home);
		const lines = readFileSync(log, "utf8").split("\n");
		lines[2] = "garbage";
		writeFileSync(log, lines.join("\n"));
		writeFileSync(join(dirs.home, "config.json"), JSON.stringify({ models: { ds: { kind: "openai-compat", model: "deepseek-v4-flash", apiKeyEnv: "ONCE58_KEY", baseUrl: "http://127.0.0.1:9/v1" } } }));
		const started = join(workDir(), "started");
		writeFileSync(dirs.mcpConfig, JSON.stringify({ mcpServers: { x: { command: process.execPath, args: ["-e", `require("fs").writeFileSync(${JSON.stringify(started)}, "")`] } } }));
		const r = runCli(["--model", "ds", "--mode", "full-access", "resume", ID, "continue"], env, { cwd: workDir() });
		expect(r.status).toBe(1);
		expect(r.stderr.trim()).toBe("session store corruption: line 3 is not JSON");
		expect(existsSync(started)).toBe(false);
	}, 60_000);

	it("with the scripted demo model: the script goes on where the log says", () => {
		const say = (text: string): unknown => ({ events: [{ type: "text_delta", text }, { type: "stop", reason: "end_turn" }] });
		const script = join(workDir(), "script.json");
		writeFileSync(script, JSON.stringify([say("FIRST"), say("SECOND"), say("THIRD")]));
		const { env } = isolatedEnv({ KISO_FAUX_SCRIPT: script });
		const turn = (): string => {
			const r = runCli(["--mode", "full-access", "resume", ID, "go on"], env, { cwd: workDir() });
			expect(r.status, r.stderr).toBe(0);
			return r.stdout;
		};
		expect(turn()).toContain("FIRST");
		expect(turn()).toContain("SECOND");
		expect(turn()).toContain("THIRD");
	}, 90_000);
});
