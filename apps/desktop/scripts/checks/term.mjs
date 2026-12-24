// The terminal's pure parts (ADR-0068): its environment (3.6), what a paste writes (3.2), and the calls kiso's page may make of one.
import assert from "node:assert/strict";
import { test } from "node:test";
import { admit } from "../../dist/browser/calls.js";
import { termEnv } from "../../dist/terminal/env.js";
import { pasted, question } from "../../dist/terminal/paste.js";

test("the environment: none of Kiso's, Electron's, npm's or launchd's names, and the terminal's own", () => {
	const decoy = "npm_secret_token_0123456789";
	const base = { PATH: "/usr/bin", HOME: "/work/p", SHELL: "/bin/zsh", __CF_USER_TEXT_ENCODING: "0x1F5:0:0", KISO_HOME: "/k", KISO_WEB_TOKEN: decoy, KISO_DESKTOP_PORT: "1", ELECTRON_RUN_AS_NODE: "1", ELECTRON_NO_ATTACH_CONSOLE: "1", "npm_config_//registry.npmjs.org/:_authToken": decoy, npm_lifecycle_event: "start", __CFBundleIdentifier: "work.kiso.desktop", XPC_SERVICE_NAME: "x", XPC_FLAGS: "0", TMUX: "t", TMUX_PANE: "%1", STY: "s", WINDOW: "0", WINDOWID: "1", TERMCAP: "c", COLUMNS: "80", LINES: "24", _: "/x", PWD: "/old", OLDPWD: "/o", SHLVL: "3", TERM: "dumb" };
	const env = termEnv(base, "/work/p/work", "0.1.0");
	assert.deepEqual(Object.keys(env).filter((k) => /^(KISO_|ELECTRON_|npm_|XPC_|__CFBundle|TMUX|STY$|WINDOW|TERMCAP|COLUMNS|LINES|_$|OLDPWD|SHLVL)/i.test(k)), []);
	assert.ok(!JSON.stringify(env).includes(decoy));
	assert.equal(env.__CF_USER_TEXT_ENCODING, "0x1F5:0:0");
	assert.deepEqual([env.TERM, env.COLORTERM, env.TERM_PROGRAM, env.TERM_PROGRAM_VERSION, env.PWD, env.LANG, env.PATH], ["xterm-256color", "truecolor", "Kiso", "0.1.0", "/work/p/work", "en_US.UTF-8", "/usr/bin"]);
	assert.equal(termEnv({ LANG: "zh_CN.UTF-8" }, "/", "0").LANG, "zh_CN.UTF-8");
});

test("a paste: the bracket's markers never; without the bracket, no control character but tab and line breaks, and asked", () => {
	const raw = "echo a\x1b[201~\x1b[31m\x03\techo b\nls\r\n";
	const open = pasted(raw, false);
	assert.equal(open.text, "echo a[31m\techo b\nls\r\n");
	assert.deepEqual([open.removed, open.lines, open.runs, open.ask], [2, 2, true, true]);
	assert.equal(question(open), "Paste 2 lines? Each runs as a command. 2 control characters were taken out.");
	const bracketed = pasted(raw, true);
	assert.equal(bracketed.text, "echo a\x1b[31m\x03\techo b\nls\r\n");
	assert.equal(bracketed.ask, false);
	assert.deepEqual(pasted("git status", false), { text: "git status", lines: 1, removed: 0, runs: false, ask: false });
	assert.equal(question(pasted("ls\n", false)), "Paste this line? It runs as a command.");
	assert.equal(question(pasted("a\x1bb", false)), "Paste this text? 1 control character was taken out.");
	assert.equal(pasted("\x1b[200~", false).text, "");
	// Chinese text and emoji are not control characters
	assert.equal(pasted("\u4e2d\u6587 \u2713", false).ask, false);
});

test("kiso's page may place a terminal and close it, and nothing else of it", () => {
	const page = {};
	const frame = {};
	const HOST = "http://127.0.0.1:4377";
	const from = { sender: page, mainUi: page, frame, mainFrame: frame, frameOrigin: HOST, hostOrigin: HOST };
	const TERM = "t00112233aabbccdd";
	const owners = (id) => (id === TERM ? "terminal" : undefined);
	for (const op of ["front", "back", "close"]) assert.equal(admit(from, { op, tab: TERM }, owners).ok, true);
	assert.equal(admit(from, { op: "bounds", tab: TERM, rect: { x: 0, y: 0, width: 10, height: 10 } }, owners).ok, true);
	for (const op of ["navigate", "go", "outside", "take", "give", "picture", "point"]) assert.equal(admit(from, { op, tab: TERM, ...(op === "navigate" ? { url: "https://a.b/" } : op === "go" ? { to: "back" } : op === "point" ? { x: 1, y: 1, keep: false } : {}) }, owners).ok, false, op);
	assert.equal(admit(from, { op: "term", cwd: "/work/p/w", work: "k/s" }, owners).ok, true);
	assert.equal(admit(from, { op: "term", cwd: "relative", work: "k/s" }, owners).ok, false);
	assert.equal(admit(from, { op: "term", cwd: "/x", work: "k", extra: 1 }, owners).ok, false);
	assert.equal(admit(from, { op: "terms" }, owners).ok, true);
	assert.equal(admit({ ...from, sender: {} }, { op: "terms" }, owners).ok, false);
	assert.equal(admit(from, { op: "close", tab: "t0000000000000000" }, owners).ok, false);
});

test("the end signals only what was listed while the shell lived, and is still the same process", async () => {
	const { procs, survivors } = await import("../../dist/terminal/ends.js");
	const before = procs("  101   101 Thu Dec 24 18:00:01 2026\n  102   102 Thu Dec 24 18:00:05 2026\n  103   102 Thu Dec 24 18:00:05 2026\n");
	assert.deepEqual(before.map((p) => [p.pid, p.pgid]), [[101, 101], [102, 102], [103, 102]]);
	// 101 is gone, 102 is the same, 103's pid now names a process another terminal started later, and 104 was never listed
	const now = procs("  102   102 Thu Dec 24 18:00:05 2026\n  103   900 Thu Dec 24 18:00:09 2026\n  104   900 Thu Dec 24 18:00:09 2026\n");
	assert.deepEqual(survivors(before, now), [102]);
	assert.deepEqual(survivors([], now), []);
	assert.deepEqual(procs("garbage\n\n"), []);
});
