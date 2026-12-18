// ADR-0025 Amendment 2 of the runtime: read_file in a delegated child stores the picture beside the child's own log.
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { isolatedEnv, runCli } from "../../../tests/helpers/isolated-cli.mjs";

describe("read_file on a picture in a delegated child", () => {
	it("returns the picture and keeps it in the child's session folder", () => {
		const work = mkdtempSync(join(tmpdir(), "kiso-child-"));
		writeFileSync(join(work, "shot.png"), Buffer.from("89504e470d0a1a0a00", "hex"));
		const script = join(work, "script.json");
		writeFileSync(script, JSON.stringify([{ events: [{ type: "tool_call_end", callId: "c1", name: "read_file", input: { path: "shot.png" } }, { type: "stop", reason: "tool_use" }] }, { events: [{ type: "text_delta", text: "Seen." }, { type: "stop", reason: "end_turn" }] }]));
		const { env, dirs } = isolatedEnv({ KISO_FAUX_SCRIPT: script, KISO_SUBAGENT_DEPTH: "1" });
		const run = runCli(["chat", "kid"], env, { cwd: work, input: "look\n" });
		expect(run.status, run.stderr).toBe(0);
		const sessions = join(dirs.home, "sessions");
		expect(readFileSync(join(sessions, "kid.jsonl"), "utf8")).toContain("attached to this result");
		expect(readdirSync(join(sessions, "kid.files"))).toEqual([expect.stringMatching(/\.png$/)]);
	}, 60_000);
});
