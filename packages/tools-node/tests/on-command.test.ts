import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { shellTool } from "../src/index.js";

/** `onCommand`: a host learns which processes are a session's commands, as each starts. */
const ctx = { sessionId: "s1", signal: new AbortController().signal, revision: 0, runId: "r1", callId: "c1", executionId: "e1" } as never;

describe("shellTool onCommand", () => {
	it("names the session and the command's own process, which then exits", async () => {
		const seen: { session: string | undefined; pid: number | undefined; exited: boolean }[] = [];
		const tool = shellTool({
			workspaceRoot: mkdtempSync(join(tmpdir(), "kiso-on-command-")),
			onCommand: (session, child) => {
				const row = { session, pid: child.pid, exited: false };
				seen.push(row);
				child.once("exit", () => (row.exited = true));
			},
		});
		const result = await tool.execute({ command: "echo $PPID $$" }, ctx);
		expect(result.isError).toBe(false);
		expect(seen).toHaveLength(1);
		expect(seen[0]).toMatchObject({ session: "s1", exited: true });
		// the pid is the command's or the shell's above it, and never this process
		expect(result.content.match(/\d+/g)?.map(Number)).toContain(seen[0]!.pid);
		expect(seen[0]!.pid).not.toBe(process.pid);
	});

	it("without it the tool is the same to a model", () => {
		const workspaceRoot = tmpdir();
		const spec = (t: ReturnType<typeof shellTool>) => JSON.stringify([t.name, t.description, t.parameters]);
		expect(spec(shellTool({ workspaceRoot, onCommand: () => undefined }))).toBe(spec(shellTool({ workspaceRoot })));
	});
});
