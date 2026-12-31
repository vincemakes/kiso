// Run proofs as their own processes; the exit code is the verdict. Output goes to the terminal and to a log file:
// KISO_WEB_PROOF_LOG, else kiso-web-proofs.log in the temporary directory (not written if it cannot be).
//   node scripts/proofs/all.mjs fast | full | name ...
import { execFileSync, spawn } from "node:child_process";
import { appendFileSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { startChrome } from "./lib.mjs";

// fast: no browser, no kill -9 (a few seconds to a minute); full: everything (headless Chrome), for the end of a milestone, before a push, before a release
const FAST = ["guard", "usage-once", "logs-read", "steer-waits", "sides", "signin", "devices", "phones", "memory", "remote", "history", "history-listeners", "desk", "files", "panels", "git-diff", "settings", "stream", "stream default", "model", "usage", "policy", "control", "tasks", "shell-artifacts", "env-log", "sessions", "one-off", "follow-host", "messages", "ask-replaced", "update-notice", "update-focus", "version", "wake", "start", "rows-ui", "steer-ui", "send-now", "verdicts", "ask-ui", "rewind-ui", "start-refused", "approvals-ui", "rewind-title", "effort-prefs", "compact-at", "uncertain-live", "notify-deleted", "deleted-work", "elsewhere", "sidebar-title", "host-token"];
const FULL = [...FAST, "crash", "browser", "stream-ui", "composer-ui", "composer-foot", "attach-ui", "theme-ui", "menus-ui", "changes-git", "changes-panel", "changes-tree", "kiso-page", "hand-over", "sign-in-wait", "header-ui", "fork-ui", "tool-names", "delete-tree", "delete-gap", "rename-ui", "tip-ui", "busy-ui", "sidebar-menu", "work-pr", "pr-card", "pr-rows", "rail-lists", "tasks-ui", "tasks-fold", "followup", "session-title", "groups", "chips", "pictures", "page-card", "app-cards", "preview-pages", "preview-isolation", "viewer", "pdf-frame", "thumbs", "switch-reconnect", "sidebar-ui", "phone-ui", "phone-list", "phone-rest", "phone-folder", "compact-ui", "cold-clear", "rail-ui", "panels-ui", "files-tab", "hover-ui", "layout-ui", "edges-ui", "composer-row", "home-ui", "first-send", "model-setup", "start-ui", "ime-ui", "unadmitted", "interrupt", "reconnect", "link-ui", "env-ui", "memory-ui", "version-ui", "sides-ui", "switch-state", "rate-live", "title-durable", "title-busy", "handoff", "handoff-terminal", "handoff-notices", "task-notice", "open-state", "work-cache", "long-work", "unreadable-ui", "tasks-ui", "two-tabs", "wait-ui", "wait-active", "stall-ui", "walk-fixes", "quiet-ui", "stream-files"];
// a proof in no list would never run in CI; the three that are not proofs: this file, lib, and what delete-tree loads into its host
const unlisted = readdirSync(new URL(".", import.meta.url)).filter((f) => f.endsWith(".mjs") && !["all.mjs", "lib.mjs", "stall-delete.mjs", ...FULL.map((e) => `${e.split(" ")[0]}.mjs`)].includes(f));
if (unlisted.length > 0) (console.log(`FAIL  in no list of all.mjs: ${unlisted.join(", ")}`), process.exit(1));
const log = process.env.KISO_WEB_PROOF_LOG ?? join(tmpdir(), "kiso-web-proofs.log");
/** Append to the log (or start it); false when it cannot be written: no log is better than no proofs. */
const save = (text, fresh = false) => { try { mkdirSync(dirname(log), { recursive: true }); (fresh ? writeFileSync : appendFileSync)(log, text); return true; } catch { return false; } };
// a proof that does not end fails by name and the rest still run; the slowest takes under a minute
const LIMIT_MS = 120_000;
/** Every process under `pid`, itself first (a host, a Chrome of the proof's own, what they started). */
const tree = (pid) => {
	const rows = execFileSync("ps", ["-A", "-o", "pid=,ppid="], { encoding: "utf8" }).trim().split("\n").map((l) => l.trim().split(/\s+/).map(Number));
	const under = [pid];
	for (const p of under) under.push(...rows.filter(([, parent]) => parent === p).map(([child]) => child));
	return under;
};
const end = (pid, signal) => { try { process.kill(pid, signal); } catch { /* already gone */ } };
/** One proof, to its end or to the limit: asked to stop (so it ends its hosts), then what is left of it is killed, by pid. */
const run = (file, args, env) => new Promise((resolve) => {
	const child = spawn(process.execPath, [file, ...args], { env, stdio: ["ignore", "pipe", "pipe"] });
	let [stdout, stderr, stuck] = ["", "", ""];
	child.stdout.setEncoding("utf8").on("data", (d) => (stdout += d));
	child.stderr.setEncoding("utf8").on("data", (d) => (stderr += d));
	let [under, killer] = [[], undefined];
	const killAll = () => under.forEach((pid) => end(pid, "SIGKILL"));
	const limit = setTimeout(() => {
		stuck = `no end within ${LIMIT_MS / 1000} s, stopped`;
		under = tree(child.pid);
		end(child.pid, "SIGTERM");
		killer = setTimeout(killAll, 5_000);
	}, LIMIT_MS);
	child.once("exit", (status) => {
		clearTimeout(limit);
		// a process that outlived the proof may hold its pipes: they are not waited for longer than a second
		const cut = setTimeout(() => (child.stdout.destroy(), child.stderr.destroy()), 1_000);
		child.once("close", () => {
			clearTimeout(cut);
			const done = () => resolve({ status, stdout, stderr, stuck });
			if (stuck === "") return done();
			// what a stopped proof started may not have heard the request: a second to end, then killed
			clearTimeout(killer);
			setTimeout(() => (killAll(), done()), 1_000);
		});
	});
});
const arg = process.argv[2] ?? "fast";
const PROOFS = arg === "fast" ? FAST : arg === "full" ? FULL : FULL.filter((e) => process.argv.slice(2).includes(e.split(" ")[0]));
// one Chrome for the run (each proof in a browser context of its own): a launch per proof left a 2 GB code-sign clone each on macOS
const chrome = PROOFS.some((e) => !FAST.includes(e)) ? await startChrome() : undefined;
const env = chrome ? { ...process.env, KISO_WEB_CHROME_PORT: String(chrome.port) } : process.env;
let failed = 0;
const logging = save("", true);
for (const entry of PROOFS) {
	const [name, ...args] = entry.split(" ");
	const t0 = Date.now();
	const r = await run(fileURLToPath(new URL(`./${name}.mjs`, import.meta.url)), args, env);
	if (logging) save(`## ${entry}\n${r.stdout}${r.stderr}\n`);
	// a failure is told where it is read (a CI log has no access to the log file): its FAIL lines, or everything when nothing was logged
	if (r.status !== 0 || r.stuck !== "") (failed += 1, console.log(logging ? `${r.stdout}${r.stderr}`.split("\n").filter((l) => /^FAIL|Error/.test(l)).join("\n") : `${r.stdout}${r.stderr}`));
	console.log(`${r.status === 0 && r.stuck === "" ? "PASS" : "FAIL"}  ${entry.padEnd(16)} ${((Date.now() - t0) / 1000).toFixed(1)} s${r.stuck === "" ? "" : ` (${r.stuck})`}`);
}
await chrome?.close();
console.log(failed === 0 ? "all proofs pass" : `${failed} proof(s) failed (see ${logging ? log : "the output above"})`);
process.exit(failed === 0 ? 0 : 1);
