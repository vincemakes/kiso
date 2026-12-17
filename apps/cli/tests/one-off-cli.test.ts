/**
 * Finding 64: a session whose first run was started without a person at a terminal (`kiso -p`, a piped line, a subagent child)
 * is saved, resumable by id, and not listed: not in the terminal's picker, and `kiso sessions` on a terminal says how many in
 * one line. Through the real CLI. A person's line in an interactive terminal lists it again; a pipe's listing keeps its bytes.
 */
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readOneOff, writeOneOff } from "@vincemakes/kiso-runtime/internal";
import { isolatedEnv, runCli } from "../../../tests/helpers/isolated-cli.mjs";
import { fauxScript, ptyRun, spares } from "./helpers/pty.js";

const answer = (text: string): string => fauxScript([{ events: [{ type: "text_delta", text }, { type: "stop", reason: "end_turn" }] }, ...spares(4)]);
const strip = (t: string): string => t.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").replace(/\x1b\][^\x07]*\x07/g, "").replace(/\r/g, "");

function world() {
	const { env, dirs } = isolatedEnv({ KISO_MODE: "bypass" });
	const sessions = join(dirs.home, "sessions");
	const run = (args: string[], input = "", extra: NodeJS.ProcessEnv = {}) => runCli(args, { ...env, KISO_FAUX_SCRIPT: answer("ok."), ...extra }, { input, timeout: 60_000 });
	return { env, dirs, sessions, run };
}

describe("one-off sessions, through the CLI", () => {
	it("kiso -p marks the session it makes; it can be resumed by id, and a resume through a pipe does not mark a listed one", () => {
		const w = world();
		expect(w.run(["-p", "hello", "oo-print"]).status).toBe(0);
		expect(readOneOff(w.sessions, "oo-print")).toBe(true);
		const again = w.run(["resume", "oo-print", "once more"]);
		expect(again.status, again.stderr).toBe(0);
		expect(readFileSync(join(w.sessions, "oo-print.jsonl"), "utf8").split("\n").filter(Boolean).length, "the resume ran").toBeGreaterThan(6);
		expect(readOneOff(w.sessions, "oo-print")).toBe(true);
		// a session a person made, run again through a pipe, stays listed
		writeOneOff(w.sessions, "oo-print", false);
		expect(w.run(["-p", "and again", "oo-print"]).status).toBe(0);
		expect(readOneOff(w.sessions, "oo-print")).toBe(false);
	}, 120_000);

	it("a piped line to `kiso <id>` marks it", () => {
		const w = world();
		const r = w.run(["oo-piped"], "say hello\nexit\n");
		expect(r.status, r.stderr).toBe(0);
		expect(readOneOff(w.sessions, "oo-piped")).toBe(true);
	}, 60_000);

	it("a subagent child marks its session", () => {
		const w = world();
		const work = mkdtempSync(join(tmpdir(), "kiso-oo-ws-"));
		writeFileSync(join(work, "task.txt"), "look\n");
		const r = w.run(["chat", "oo-child", "--task-file", join(work, "task.txt"), "--result-file", join(work, "result.md")], "", { KISO_SUBAGENT_DEPTH: "1" });
		expect(r.status, r.stderr).toBe(0);
		expect(readOneOff(w.sessions, "oo-child")).toBe(true);
	}, 60_000);

	it("a pipe's `kiso sessions` keeps its bytes, marked or not", () => {
		const w = world();
		expect(w.run(["-p", "hello", "oo-list"]).status).toBe(0);
		const marked = w.run(["sessions"]).stdout;
		writeOneOff(w.sessions, "oo-list", false);
		const plain = w.run(["sessions"]).stdout;
		expect(marked).toContain("oo-list");
		expect(marked).toBe(plain);
	}, 60_000);

	it("on a terminal `kiso sessions` and the picker leave them out and count them; a person's line lists the session again", () => {
		const w = world();
		expect(w.run(["-p", "the oo-a task", "oo-a"]).status).toBe(0);
		expect(w.run(["-p", "the oo-b task", "oo-b"]).status).toBe(0);
		writeOneOff(w.sessions, "oo-b", false); // listed, as one a person made
		const listing = strip(ptyRun(["sessions", "--all"], { ...w.env, KISO_FAUX_SCRIPT: answer("x") }, { feeds: [["not listed", ""]], timeout: 30 }));
		expect(listing).toContain("1 one-off session not listed");
		expect(listing).toContain("oo-b");
		expect(listing).not.toContain("oo-a ");
		const picker = strip(ptyRun(["--mode", "bypass", "resume"], { ...w.env, KISO_FAUX_SCRIPT: answer("x") }, { feeds: [["resume", "\x1b"]] }));
		expect(picker).toContain("the oo-b task");
		expect(picker).not.toContain("the oo-a task");
		// resume by id still works
		const direct = ptyRun(["--mode", "bypass", "oo-a"], { ...w.env, KISO_FAUX_SCRIPT: answer("back again.") }, { feeds: [["/mode to switch", "a person types a line\r"], ["took ", "exit\r"]] });
		expect(strip(direct)).toMatch(/oo-a · resumed/);
		expect(readOneOff(w.sessions, "oo-a"), "a person's line in an interactive terminal lists it").toBe(false);
	}, 180_000);
});
