/**
 * ADR-0067 through the real TUI: the auto title's write can be refused (the session's name file is locked by another process for
 * longer than the 3 s wait). It used to throw inside the title's promise with no handler, an unhandled rejection that ends the
 * terminal. Now it is tried once more a few seconds later, and the terminal and the next turn carry on.
 *
 * A loopback openai-compat stub in its own process (the pty driver blocks this one). When the title request comes in, the stub
 * takes the session's name-file lock as the runtime does (a directory naming a live pid: its own) once the run's first request has
 * come (so the run's own early writes are done), answers the title, and lets the lock go 6 s later: after the terminal's first write
 * gave up (3 s and a little), before its retry (5 s after that). The run's replies are held so that the title's write is the only one
 * that meets the lock and `/name` comes after the retry.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { TITLE_PROMPT } from "@vincemakes/kiso-runtime/internal";
import { isolatedEnv } from "../../../tests/helpers/isolated-cli.mjs";
import { ptyRun } from "./helpers/pty.js";

const strip = (t: string): string => t.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");

const STUB = `
import { existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createServer } from "node:http";
const [portFile, home, id, marker, logFile] = process.argv.slice(2);
const find = (dir) => {
	for (const e of readdirSync(dir)) {
		const p = join(dir, e);
		if (e === id + ".jsonl") return dir;
		if (statSync(p).isDirectory()) { const f = find(p); if (f !== null) return f; }
	}
	return null;
};
const log = (line) => writeFileSync(logFile, line + "\\n", { flag: "a" });
let runs = 0;
let title = null; // the title's reply, held until the run's first request: the run's own early writes must not meet the lock
const lockAndTitle = () => {
	const dir = find(home);
	const lock = join(dir, id + ".meta.json.lock");
	mkdirSync(lock);
	writeFileSync(join(lock, "owner"), String(process.pid));
	log("locked");
	setTimeout(() => { rmSync(lock, { recursive: true, force: true }); log("unlocked"); }, 6000);
	title("Coastal Trip");
};
const server = createServer((req, res) => {
	let body = "";
	req.on("data", (c) => (body += c));
	req.on("end", () => {
		const parsed = JSON.parse(body);
		const reply = (text) => {
			res.writeHead(200, { "content-type": "text/event-stream" });
			const chunk = (delta, finish) => res.write("data: " + JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 0, model: parsed.model, choices: [{ index: 0, delta, finish_reason: finish }], ...(finish !== null ? { usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } } : {}) }) + "\\n\\n");
			chunk({ role: "assistant", content: text }, null);
			chunk({}, "stop");
			res.write("data: [DONE]\\n\\n");
			res.end();
		};
		if (body.includes(marker)) {
			title = reply;
			if (runs > 0) lockAndTitle();
			return;
		}
		runs += 1;
		if (runs === 1) {
			if (title !== null) lockAndTitle();
			// the run ends after the lock is gone, so the title's write is the only one that meets it
			setTimeout(() => reply("REPLY-ONE"), 7000);
		} else setTimeout(() => reply("REPLY-TWO"), 3000);
	});
});
server.listen(0, "127.0.0.1", () => writeFileSync(portFile, String(server.address().port)));
`;

describe("ADR-0067 — an auto title whose write is refused never ends the terminal", () => {
	it("the write is refused, the terminal and the next turn carry on, and the title lands on the retry", async () => {
		const dir = mkdtempSync(join(tmpdir(), "kiso-title-busy-"));
		writeFileSync(join(dir, "stub.mjs"), STUB, "utf8");
		const portFile = join(dir, "port");
		const logFile = join(dir, "stub.log");
		const { env, dirs } = isolatedEnv({ TB_KEY: "k-test" });
		delete env.KISO_AUTO_TITLE;
		const stub = spawn(process.execPath, [join(dir, "stub.mjs"), portFile, dirs.home, "tb-session", JSON.stringify(TITLE_PROMPT).slice(1, 41), logFile], { stdio: "ignore" });
		try {
			for (let i = 0; i < 100 && !existsSync(portFile); i++) await new Promise((r) => setTimeout(r, 50));
			const base = `http://127.0.0.1:${readFileSync(portFile, "utf8")}/v1`;
			writeFileSync(join(dirs.home, "config.json"), `${JSON.stringify({ model: "gw", models: { gw: { kind: "openai-compat", model: "m", apiKeyEnv: "TB_KEY", baseUrl: base } } })}\n`, "utf8");
			const out = strip(
				ptyRun(["--mode", "bypass", "tb-session"], env as NodeJS.ProcessEnv, {
					feeds: [
						["/mode to switch", "plan a trip to the coast\r"],
						["REPLY-ONE", "and pack for rain\r"],
						["REPLY-TWO", "/name\r"],
						["clears it", "exit\r"],
					],
					timeout: 60,
				}),
			);
			const stubLog = existsSync(logFile) ? readFileSync(logFile, "utf8") : "";
			expect(stubLog, "the stub held the name file's lock while the title was written").toContain("locked");
			expect(out, "the terminal lived on and ran the next turn").toContain("REPLY-TWO");
			expect(out, "the title was written on the retry").toMatch(/Coastal Trip[^\n]{0,40}\/name - clears it/);
		} finally {
			stub.kill();
		}
	}, 120_000);
});
