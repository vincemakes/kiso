import { describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { TaskManager } from "@vincemakes/kiso-runtime/internal";
import { processTaskBackend } from "../src/process-backend.js";
import { shellTool } from "../src/index.js";

/**
 * The host's bearer token (KISO_WEB_TOKEN) is the host's, not the model's: no command the model runs sees it, in the foreground, in
 * the background, or with `shellEnv: "inherit"`. (The MCP child is pinned in extensions/mcp/tests/mcp.test.ts.)
 */
const RUNNER = fileURLToPath(new URL("../dist/task-runner.js", import.meta.url));
const CTX = { signal: { aborted: false, addEventListener: () => {}, removeEventListener: () => {} }, sessionId: "s1", executionId: "ex-1" } as never;
const TOKEN = "host-token-not-for-commands";
const text = (r: { content: unknown }): string => (typeof r.content === "string" ? r.content : JSON.stringify(r.content));

async function withToken<T>(body: () => Promise<T>): Promise<T> {
	process.env.KISO_WEB_TOKEN = TOKEN;
	try {
		return await body();
	} finally {
		delete process.env.KISO_WEB_TOKEN;
	}
}

describe("the host's token never reaches a command", () => {
	const ws = realpathSync(mkdtempSync(join(tmpdir(), "kiso-hosttoken-")));

	it("a foreground command does not see it", () =>
		withToken(async () => {
			const r = await shellTool({ workspaceRoot: ws } as never).execute({ command: 'echo "[${KISO_WEB_TOKEN-unset}]"' } as never, CTX);
			expect(text(r)).not.toContain(TOKEN);
			expect(text(r)).toContain("[unset]");
		}));

	it("nor with shellEnv: \"inherit\", which keeps every other name", () =>
		withToken(async () => {
			process.env.KISO_HOSTTOKEN_PLAIN = "plain-kept";
			try {
				const r = await shellTool({ workspaceRoot: ws, shellEnv: "inherit" } as never).execute({ command: 'echo "[${KISO_WEB_TOKEN-unset}] $KISO_HOSTTOKEN_PLAIN"' } as never, CTX);
				expect(text(r)).not.toContain(TOKEN);
				expect(text(r)).toContain("[unset] plain-kept");
			} finally {
				delete process.env.KISO_HOSTTOKEN_PLAIN;
			}
		}));

	it("a background task does not see it", () =>
		withToken(async () => {
			const cwd = join(ws, "bg");
			mkdirSync(cwd);
			const manager = new TaskManager({ root: join(ws, "s1.tasks"), backend: processTaskBackend({ runnerPath: RUNNER }), pollMs: 50 });
			const shell = shellTool({ workspaceRoot: cwd, tasks: (sid: string | undefined) => (sid === "s1" ? manager : undefined), limits: { minForegroundMs: 0 } } as never);
			const r = await shell.execute({ command: 'echo "[${KISO_WEB_TOKEN-unset}]" > seen.txt', background: true } as never, CTX);
			expect(text(r)).toMatch(/background task/);
			const file = join(cwd, "seen.txt");
			const deadline = Date.now() + 8_000;
			let seen = "";
			while (Date.now() < deadline) {
				try {
					seen = readFileSync(file, "utf8");
					if (seen.includes("]")) break;
				} catch {
					// not written yet
				}
				await new Promise((ok) => setTimeout(ok, 25));
			}
			expect(seen).not.toContain(TOKEN);
			expect(seen.trim()).toBe("[unset]");
		}));
});
