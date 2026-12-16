/**
 * The update line, ON SCREEN.
 *
 * Everything else about this feature is gated by what it must NOT do —
 * not delay the first frame, not ask twice, not speak where it is
 * unwanted. Nothing asserted the one thing it is FOR: that the line
 * appears, dim, where a reader will see it.
 *
 * That gap is how the first version shipped through `body.notice`,
 * which renders via `ErrorLine` → `escapeTerminal` and strips every SGR
 * it is given. The line was there and it was full-strength prose; no
 * test could tell, because no test looked at the screen.
 *
 * So this looks at the screen, twice: once with the composer idle, and
 * once with a turn already running when the answer arrives. Idle, the
 * stub answers immediately — the timing cases are the first-frame gate's
 * job, next door. Busy, its answer is gated on the turn itself: a command
 * of the turn opens the gate, and ends only once the answer has gone out.
 *
 * The stub runs OUT OF PROCESS. `ptyRun` is `spawnSync`, so a server in
 * this process could not accept a connection while the CLI was up — see
 * helpers/registry-stub.ts, which is where that cost a green gate.
 */

import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { isolatedEnv, runCli } from "../../../tests/helpers/isolated-cli.mjs";
import { fauxScript, ptyRun, spares } from "./helpers/pty.js";
import { startRegistryStub, type RegistryStub } from "./helpers/registry-stub.js";
import { VtScreen } from "./helpers/vt-screen.js";

let stub: RegistryStub | null = null;
afterEach(() => {
	stub?.stop();
	stub = null;
});

const ROWS = 24;
const COLS = 90;

/** The busy turn's command: it opens the stub's gate, waits for the answer to have gone out, then keeps the turn running a
 *  second more, so the CLI has the answer while the turn is still under way. Bounded: a stub that never answers ends it too. */
const HOLD = "touch turn-running; for i in $(seq 200); do [ -f answered ] && break; sleep 0.05; done; [ -f answered ] && sleep 1 && touch answered-mid-turn";

function run(opts: { busy: boolean }): { raw: string; ws: string } {
	const ws = mkdtempSync(join(tmpdir(), "kiso-uline-"));
	writeFileSync(join(ws, "note.txt"), "x\n", "utf8");
	stub = startRegistryStub("ok", "99.0.0", opts.busy ? { after: join(ws, "turn-running"), answered: join(ws, "answered") } : undefined);
	const { env } = isolatedEnv({
		KISO_FAUX_SCRIPT: fauxScript([
			...(opts.busy ? [{ events: [{ type: "tool_call_end", callId: "hold", name: "shell", input: { command: HOLD } }, { type: "stop", reason: "tool_use" }] }] : []),
			{ events: [{ type: "text_delta", text: "looked." }, { type: "stop", reason: "end_turn" }] },
			...spares(4),
		]),
		KISO_MODE: "bypass",
		KISO_NO_UPDATE_CHECK: "0",
		KISO_UPDATE_ENDPOINT: stub.url,
	});
	// The exit rides the CLOCK, not a needle. The check is fired and
	// forgotten by design, so a session told to leave the moment the
	// composer appears is gone before any answer can arrive — which is
	// the feature working, and would have made this gate unable to see
	// the thing it exists for.
	const raw = ptyRun(["--mode", "bypass", "update-line"], env as NodeJS.ProcessEnv, {
		// busy: a turn is sent at once, and the session is left once the card is out
		...(opts.busy ? { feeds: [["▌ ", "go\r"], [TITLE, "exit\r"]] as [string, string][] } : { delays: [[5, "exit\r"]] as [number, string][] }),
		timeout: 40,
		rows: ROWS,
		cols: COLS,
		cwd: ws,
	});
	return { raw, ws };
}

const screen = (raw: string): string[] => {
	const t = new VtScreen(ROWS, COLS);
	t.write(Buffer.from(raw, "utf8"));
	return t.visible();
};
// OR-9 (owner, 2026-09-09): the update is a CARD under the banner — a rule,
// a bold title, the version with the command that installs it, the
// changelog, a rule — shown at every start while a newer version is known.
const LINE = "New version 99.0.0 is available. Run kiso update";
const TITLE = "Update available";

describe("the update card reaches the screen", () => {
	it("idle: the card sits under the opening's facts and above the composer", async () => {
		const { raw } = run({ busy: false });
		const rows = screen(raw).map((r) => r.replace(/\s+$/, ""));
		const at = rows.findIndex((r) => r.includes(LINE));
		expect(at, "the card never reached the screen").toBeGreaterThanOrEqual(0);

		// it follows the opening rather than displacing it
		// Graphite §7.10: the opening ends in what loaded (the R2 keys row
		// retired to the input's key ladder); the extensions fact is its last
		const keys = rows.findIndex((r) => /^ {2}EXTENSIONS {2}/.test(r));
		expect(keys, "no opening on screen").toBeGreaterThanOrEqual(0);
		expect(at, "the line landed above the opening's last fact").toBeGreaterThan(keys);

		// …and the CARD is the last thing the opening says: the title and the
		// opening rule stand over the version line, the changelog and the
		// closing rule under it, and nothing of kiso's own prose follows —
		// which is what "a card, appended" means.
		expect(rows[at - 1], "the title does not stand over the version line").toContain(TITLE);
		expect(rows[at - 2]?.trim(), "no rule opens the card").toMatch(/^\u2500+$/);
		expect(rows[at + 1], "the changelog does not follow the version line").toContain("Changelog: https://github.com/vincemakes/kiso/releases");
		expect(rows[at + 2]?.trim(), "no rule closes the card").toMatch(/^\u2500+$/);
		const lastText = rows.map((r) => r.trim()).reduce((acc, r, i) => (r === "" ? acc : i), -1);
		expect(lastText, "something followed the card").toBe(at + 2);

		// exactly one card in this process — the boot's cache paint and the
		// async check's answer never both land for the same version
		expect(rows.filter((r) => r.includes(LINE))).toHaveLength(1);
		expect(rows.filter((r) => r.includes(TITLE))).toHaveLength(1);

		// the title is BOLD, styled at composition on the raw channel —
		// `body.notice` renders through escapeTerminal and would strip it.
		const i = raw.lastIndexOf(TITLE);
		expect(raw.slice(Math.max(0, i - 12), i), "the title is not bold").toContain("\x1b[1m");
	}, 120_000);

	it("busy: an answer arriving mid-turn lands at the transcript's end, not inside the turn", async () => {
		const { raw, ws } = run({ busy: true });
		expect(existsSync(join(ws, "answered-mid-turn")), "the registry did not answer while the turn was running").toBe(true);
		const rows = screen(raw).map((r) => r.replace(/\s+$/, ""));
		const at = rows.findIndex((r) => r.includes(LINE));
		expect(at, "the line never reached the screen").toBeGreaterThanOrEqual(0);
		// the turn's own answer is above it: the line never splits a turn
		const answer = rows.findIndex((r) => r.includes("looked."));
		expect(answer, "no turn on screen").toBeGreaterThanOrEqual(0);
		expect(at, "the line was spliced into the turn").toBeGreaterThan(answer);
	}, 120_000);
});

/**
 * Both legs here SPAWN A REAL CLI, so they declare the same generous bound
 * the PTY leg above declares. They had none and inherited vitest's 5s
 * default, which is a budget a process-spawning test cannot rely on: one of
 * them timed out inside the serial pty pool while passing in 2.4s on its
 * own. Not load — the pool measured 1330.0s, 1331.6s and 1331.8s across
 * three consecutive runs, red and green alike. Real-process tests measure
 * correctness, never speed; the helper's own comment says so.
 */
describe("kiso update — the command the card names", () => {
	function fakeNpm(exit: number): { bin: string; record: string } {
		const bin = mkdtempSync(join(tmpdir(), "kiso-fake-npm-"));
		const record = join(bin, "argv.txt");
		writeFileSync(join(bin, "npm"), `#!/bin/sh\nprintf '%s\\n' "$@" > "${record}"\nexit ${exit}\n`, { mode: 0o755 });
		return { bin, record };
	}

	it("runs npm i -g @vincemakes/kiso-code@latest from PATH, inherits its stdio, and reports the install", () => {
		const { bin, record } = fakeNpm(0);
		const { env } = isolatedEnv({ PATH: `${bin}:${process.env.PATH ?? ""}` });
		const r = runCli(["update"], env);
		expect(r.status).toBe(0);
		expect(readFileSync(record, "utf8").trim().split("\n")).toEqual(["i", "-g", "@vincemakes/kiso-code@latest"]);
		expect(r.stdout).toContain("kiso updated");
	}, 120_000);

	it("npm's failure is npm's exit code, and the message names the manual command", () => {
		const { bin } = fakeNpm(3);
		const { env } = isolatedEnv({ PATH: `${bin}:${process.env.PATH ?? ""}` });
		const r = runCli(["update"], env);
		expect(r.status).toBe(3);
		expect(r.stderr).toContain("npm i -g @vincemakes/kiso-code@latest");
	}, 120_000);
});
