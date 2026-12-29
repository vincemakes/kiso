/**
 * #706 part 2 — every writer that may be the FIRST to create the kiso home
 * makes it 0700, and the file it writes 0600, whatever the umask. Each case
 * runs in a child process under umask 000 (the most permissive), with a
 * KISO_HOME that does not exist yet. POSIX only: Windows has no mode bits.
 *
 * An existing home keeps the mode its owner gave it; an existing
 * trust.jsonl that is wider than 0600 is tightened when the next verdict
 * is recorded.
 */
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

const repo = process.cwd();
const dist = (p: string): string => JSON.stringify(pathToFileURL(join(repo, p)).href);
const modeOf = (p: string): string => (statSync(p).mode & 0o777).toString(8);

/** Run `script` (an ES module body) under umask 000 with KISO_HOME=home. */
function underUmask000(home: string, script: string, env: Record<string, string> = {}): void {
	const clean: Record<string, string> = {};
	for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith("KISO_") && !k.startsWith("GIT_")) clean[k] = v;
	execFileSync("/bin/sh", ["-c", 'umask 000; exec node --input-type=module -e "$KISO_TEST_SCRIPT"'], {
		env: { ...clean, KISO_HOME: home, KISO_TEST_SCRIPT: script, ...env },
		stdio: ["ignore", "ignore", "pipe"],
		timeout: 30_000,
	});
}

const fresh = (): string => join(mkdtempSync(join(tmpdir(), "kiso-modes-")), "home");

const CASES: ReadonlyArray<{ readonly name: string; readonly file: string; readonly script: string; readonly env?: Record<string, string> }> = [
	{
		name: "the runtime's recordTrust (the trust gate can run before first-run)",
		file: "trust.jsonl",
		script: `const { recordTrust } = await import(${dist("packages/runtime/dist/trust.js")}); recordTrust({ root: "/p/.kiso", digest: "d", decision: "granted" });`,
	},
	{
		name: "the CLI's preferences",
		file: "preferences.json",
		script: `const p = await import(${dist("apps/cli/dist/preferences.js")}); p.usePreferences(p.preferencesPath(process.env.KISO_HOME)); if (!p.setPreference("thinking", "hidden")) throw new Error("not written");`,
	},
	{
		name: "the CLI's learned context windows",
		file: "learned-windows.json",
		script: `const l = await import(${dist("apps/cli/dist/learned-windows.js")}); l.useLearnedWindows(l.learnedWindowsPath(process.env.KISO_HOME)); l.recordLearnedWindow("m", undefined, 1000);`,
	},
	{
		name: "the CLI's update check cache",
		file: "update-check.json",
		// a closed port: the ask fails at once, and the cache is written anyway
		script: `const u = await import(${dist("apps/cli/dist/update-check.js")}); await u.checkForUpdate({ kisoHome: process.env.KISO_HOME, version: "0.0.1", isTTY: true, faux: false });`,
		env: { KISO_UPDATE_ENDPOINT: "http://127.0.0.1:9/latest" },
	},
	{
		name: "the CLI's don't-ask-again rule file",
		file: "extensions/dont-ask-again.mjs",
		script: `const t = await import(${dist("apps/cli/dist/trust-ui.js")}); await t.addDontAskAgainRule("read_file");`,
	},
	{
		name: "the runtime's task manager (a task root under a store that is not there yet)",
		file: "sessions/s.tasks",
		script: `const { TaskManager } = await import(${dist("packages/runtime/dist/tasks/manager.js")}); const m = new TaskManager({ root: process.env.KISO_HOME + "/sessions/s.tasks", backend: { async spawn() {}, identify: () => "gone", signalStop() {} } }); await m.start({ command: "true", cwd: "/" });`,
	},
	{
		name: "the web host's update check cache",
		file: "update-check-web.json",
		script: `const { UpdateWatch } = await import(${dist("apps/web/dist/main/update-check.js")}); const w = new UpdateWatch({ home: process.env.KISO_HOME, version: "0.0.1", installed: () => null, build: () => ({}), choices: { enabled: () => true, hidden: () => null }, faux: false }); await w.check(true);`,
		env: { KISO_UPDATE_ENDPOINT: "http://127.0.0.1:9/latest" },
	},
	{
		name: "the web host's sign-in file",
		file: "web.json",
		script: `const a = await import(${dist("apps/web/dist/main/auth.js")}); await a.updateSessions(a.webFile(process.env.KISO_HOME), () => []);`,
	},
];

describe.skipIf(process.platform === "win32")("#706 — the first creator of the kiso home makes it private", () => {
	for (const c of CASES) {
		it(`${c.name}: the home 0700, what it wrote 0600 (or 0700 for a folder), under umask 000`, () => {
			const home = fresh();
			underUmask000(home, c.script, c.env);
			expect(modeOf(home), "the home").toBe("700");
			const written = join(home, c.file);
			const isDir = statSync(written).isDirectory();
			expect(modeOf(written), c.file).toBe(isDir ? "700" : "600");
		});
	}

	it("a task's own folder and journal stay private too", () => {
		const home = fresh();
		underUmask000(home, CASES.find((c) => c.file === "sessions/s.tasks")!.script);
		const task = join(home, "sessions", "s.tasks", "t1");
		expect(modeOf(join(home, "sessions")), "the store folder it had to make").toBe("700");
		expect(modeOf(task)).toBe("700");
		expect(modeOf(join(task, "journal.jsonl"))).toBe("600");
	});

	it("an existing wide trust.jsonl is tightened when the next verdict is written; an existing home keeps its mode", () => {
		const home = fresh();
		mkdirSync(home);
		chmodSync(home, 0o755);
		writeFileSync(join(home, "trust.jsonl"), "");
		chmodSync(join(home, "trust.jsonl"), 0o666);
		underUmask000(home, CASES[0]!.script);
		expect(modeOf(join(home, "trust.jsonl"))).toBe("600");
		expect(modeOf(home), "the owner's choice for an existing home is not changed").toBe("755");
	});
});
