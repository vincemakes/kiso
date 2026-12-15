/**
 * Finding #59: the input is shared by every `chat()` of a process, and each entry (a start, /clear, /resume, /reload) added its key
 * handlers without ever taking them away. The handlers of a session already left sent what they heard to the queue for the NEXT
 * session: a Ctrl+Enter line ran where it was typed and once more in the session opened after that, and a key's action was repeated
 * there.
 */
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { isolatedEnv, runCli, stripANSI } from "../../../tests/helpers/isolated-cli.mjs";
import { fauxScript, ptyRun } from "./helpers/pty.js";

const say = (text: string): unknown => ({ events: [{ type: "text_delta", text }, { type: "stop", reason: "end_turn" }] });

/** alpha, with one turn in it */
function withAlpha(env: NodeJS.ProcessEnv): void {
	expect(runCli(["-p", "first question", "alpha"], { ...env, KISO_FAUX_SCRIPT: fauxScript([say("SEEDED")]) }, { timeout: 60_000 }).status).toBe(0);
}

/** What was said in a session, from its log. */
function said(home: string, id: string): string[] {
	const log = join(home, "sessions", `${id}.jsonl`);
	if (!existsSync(log)) return [];
	return readFileSync(log, "utf8")
		.split("\n")
		.filter((l) => l !== "")
		.map((l) => (JSON.parse(l) as { event: { type: string; content?: unknown } }).event)
		.filter((e) => e.type === "user_input")
		.map((e) => String(e.content));
}

describe("finding #59: only the session on screen hears a key", () => {
	it("a Ctrl+Enter line runs once, where it was typed", () => {
		const { env, dirs } = isolatedEnv({ KISO_FAUX_SCRIPT: fauxScript(["one", "two", "three", "four", "five"].map((n) => say(`REPLY-${n}`))) });
		withAlpha(env as NodeJS.ProcessEnv);
		const raw = ptyRun(["chat", "alpha"], env as NodeJS.ProcessEnv, {
			feeds: [
				["/mode to switch", "/clear\r"],
				["alpha returns", "by ctrl-enter\x1b[13;5u"],
				["REPLY-one", "/resume alpha\rexit\r"],
			],
			timeout: 40,
		});
		expect(stripANSI(raw)).toContain("REPLY-one");
		expect(said(dirs.home, "alpha"), "the session it was not typed in").toEqual(["first question"]);
	}, 120_000);

	it("a key's action is not repeated in the next session (ctrl+t)", () => {
		const { env, dirs } = isolatedEnv({ KISO_FAUX_SCRIPT: fauxScript(["one", "two", "three"].map((n) => say(`REPLY-${n}`))) });
		withAlpha(env as NodeJS.ProcessEnv);
		ptyRun(["chat", "alpha"], env as NodeJS.ProcessEnv, {
			feeds: [
				["/mode to switch", "/clear\r"],
				["alpha returns", "\x14second question\r"],
				["REPLY-one", "/resume alpha\rexit\r"],
			],
			timeout: 40,
		});
		expect(JSON.parse(readFileSync(join(dirs.home, "preferences.json"), "utf8"))).toMatchObject({ thinking: "hidden" });
	}, 120_000);

	it("a line entered while /reload rebuilds is kept for the session that comes back", () => {
		const { env, dirs } = isolatedEnv({ KISO_FAUX_SCRIPT: fauxScript(["one", "two", "three"].map((n) => say(`REPLY-${n}`))) });
		// an extension that takes a while to load from its second time on, and says when it starts
		const loaded = join(mkdtempSync(join(tmpdir(), "kiso-slow-ext-")), "loaded");
		writeFileSync(
			join(dirs.extensions, "slow.mjs"),
			`import { existsSync, writeFileSync } from "node:fs";
if (existsSync(${JSON.stringify(loaded)})) { process.stdout.write("SLOW-LOADING"); await new Promise((r) => setTimeout(r, 1500)); }
writeFileSync(${JSON.stringify(loaded)}, "");
export default { name: "slow", approvals: [] };
`,
		);
		ptyRun(["chat", "alpha"], env as NodeJS.ProcessEnv, {
			feeds: [
				["/mode to switch", "/reload\r"],
				["SLOW-LOADING", "typed meanwhile\r"],
				["REPLY-one", "exit\r"],
			],
			timeout: 20,
		});
		expect(said(dirs.home, "alpha").filter((l) => l === "typed meanwhile")).toHaveLength(1);
	}, 120_000);
});
