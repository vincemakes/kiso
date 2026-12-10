/**
 * Finding #49 — `kiso resume <id> "prompt"` takes its prompt from the
 * PARSED positionals, never from a raw argv index.
 *
 * The session id came from the positionals left after the flags were
 * stripped, but the prompt was read as `process.argv[4]`. Any flag before
 * the id shifted the raw index: `kiso --model ds --mode full-access resume
 * <id> "continue"` sent the word `--mode` to the model as the user's turn,
 * and `kiso --mode full-access resume <id> "continue"` sent `resume`.
 *
 * The observable is the durable `user_input` the resumed run writes (and,
 * on the `--model` leg, the request body that reaches a loopback endpoint),
 * so every position of every flag is checked by what the model was asked.
 */

import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { SessionStore } from "@vincemakes/kiso-runtime";
import { isolatedEnv, runCli } from "../../../tests/helpers/isolated-cli.mjs";
import { CLI } from "./helpers/pty.js";

/** Every user turn the session's durable log holds, in order. */
function userInputs(home: string, id: string): string[] {
	const store = new SessionStore(join(home, "sessions"));
	try {
		return store
			.load(id)
			.map((r) => r.event as { type: string; content?: unknown })
			.filter((e) => e.type === "user_input")
			.map((e) => String(e.content));
	} catch {
		return [];
	}
}

/** A working directory of its own, so nothing a faux turn does lands in the repository. */
const workDir = (): string => mkdtempSync(join(tmpdir(), "kiso-resume-argv-"));

describe("finding #49 — the resume prompt is the positional after the id", () => {
	const faux: readonly { readonly name: string; readonly args: (id: string) => string[] }[] = [
		{ name: "a valued flag before `resume`", args: (id) => ["--mode", "full-access", "resume", id, "continue"] },
		{ name: "two flags before `resume`", args: (id) => ["--dont-ask", "--mode", "full-access", "resume", id, "continue"] },
		{ name: "a valued flag between `resume` and the id", args: (id) => ["resume", "--mode", "full-access", id, "continue"] },
		{ name: "a valued flag after the prompt", args: (id) => ["resume", id, "continue", "--mode", "full-access"] },
	];
	for (const leg of faux) {
		it(`${leg.name}: the turn sent is "continue"`, () => {
			const { env, dirs } = isolatedEnv();
			const id = "argv49";
			const r = runCli(leg.args(id), env, { cwd: workDir() });
			expect(r.status, r.stderr).toBe(0);
			expect(userInputs(dirs.home, id)).toEqual(["continue"]);
		}, 60_000);
	}

	it("`--model ds --mode full-access resume <id> continue`: the request carries \"continue\", never a flag", async () => {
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
			const { env, dirs } = isolatedEnv({ ARGV49_KEY: "sk-fake" });
			writeFileSync(
				join(dirs.home, "config.json"),
				JSON.stringify({ models: { ds: { kind: "openai-compat", model: "deepseek-v4-flash", apiKeyEnv: "ARGV49_KEY", baseUrl: `http://127.0.0.1:${port}/v1` } } }),
			);
			const id = "argv49m";
			const child = spawn(process.execPath, [CLI, "--model", "ds", "--mode", "full-access", "resume", id, "continue"], { env, cwd: workDir(), stdio: ["pipe", "ignore", "ignore"] });
			child.stdin.end();
			const timer = setTimeout(() => child.kill("SIGKILL"), 30_000);
			await new Promise<void>((r) => child.on("exit", () => r()));
			clearTimeout(timer);
			await new Promise((r) => setTimeout(r, 250));
			expect(userInputs(dirs.home, id)).toEqual(["continue"]);
			expect(bodies.length).toBeGreaterThan(0);
			const users = (JSON.parse(bodies[0] ?? "{}") as { messages?: { role: string; content: unknown }[] }).messages?.filter((m) => m.role === "user") ?? [];
			const lastUser = JSON.stringify(users.at(-1)?.content);
			expect(lastUser).toContain("continue");
			expect(lastUser).not.toContain("--mode");
		} finally {
			server.closeAllConnections();
			await new Promise<void>((r) => server.close(() => r()));
		}
	}, 60_000);

	it("`kiso resume <id>` with no prompt sends nothing", () => {
		const { env, dirs } = isolatedEnv();
		const id = "argv49n";
		const r = runCli(["--mode", "full-access", "resume", id], env, { cwd: workDir() });
		expect(r.status, r.stderr).toBe(0);
		expect(userInputs(dirs.home, id)).toEqual([]);
	}, 60_000);

	it("piped bare `kiso resume` keeps its usage error and exit 2, flags or not", () => {
		for (const args of [["resume"], ["--mode", "full-access", "resume"]]) {
			const { env } = isolatedEnv();
			const r = runCli(args, env, { cwd: workDir() });
			expect(r.status).toBe(2);
			expect(r.stderr).toContain('usage: kiso resume <sessionId> ["prompt"]');
		}
	}, 60_000);
});
