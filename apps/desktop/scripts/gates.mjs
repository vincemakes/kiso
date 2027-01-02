// The app's own gates. Size: src is 3,650 lines and packages/browser/src 3,500, each file 400 (from 2027-01-02, owner-approved 2027-01-02, relayed by the leader: the model's browser moved into its own package, ADR-0075, 7,150 together; before that src alone was 7,000 and a file 400 (2,000 until 2026-12-21, then 2,400, then 2,800; owner approval, relayed by the leader: the model's browser tool; 3,400 from 2026-12-23, owner approval, relayed by the leader: the model acts in its page and the person watches it live; 4,100 from 2026-12-24, owner-approved 2026-12-24, relayed by the leader: the real terminal, ADR-0068; 4,700 from 2026-12-25, owner-approved 2026-12-25, relayed by the leader: the model's browser on outside sites, ADR-0069, over its PRs; 5,200 from 2026-12-28, owner-approved 2026-12-28, relayed by the leader: Kiso Computer Use, ADR-0071; 6,000 from 2026-12-29, owner-approved 2026-12-29, relayed by the leader: the model's computer tool, ADR-0073, its overlay, ADR-0072, and what its UI needs; 6,500 from 2026-12-30, owner-approved 2026-12-30, relayed by the leader: the computer tool's guide and cards over main; 7,000 from 2026-12-31, owner-approved 2026-12-31, relayed by the leader: the computer tool, the browser round's two PRs and pairing a phone, shared)). helper/ (Kiso Computer Use's Swift) is 3,500 lines and a file 400 (2,000 until the engine; 3,500 from 2026-12-28, owner-approved 2026-12-28, relayed by the leader: the engine, ADR-0072, over its PRs; no generated code). Doors: src imports Electron, Node, its own files, the web app's host, the browser package's two entries and
// the repository's own list of what a token looks like, nothing else; the browser package imports Electron, Node, its own files and that list, and its ./host reaches no Electron; node-pty only in src/terminal/pty.ts and xterm only in src/terminal/page.ts. One file listens for a message from kiso's page (src/browser/bridge.ts) and one for a terminal's page (src/terminal/view.ts); the preload gives kiso's page two things and the terminal's preload gives its page one; the host's process never reaches a terminal; nothing published to npm, and no CI job but the app's own, brings Electron in.
// Names, paths and dependencies are checked by the web app's gates, run here (package.json).
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const BUDGET = 3650;
const BROWSER_BUDGET = 3500; // packages/browser/src, the owner, 2027-01-02 (ADR-0075)
const HELPER_BUDGET = 3800; // the owner, 2027-01-01 (was 3,600): the key tap during an opening, and the sixth reading's fixes
const FILE_CAP = 400;
const OWN = ["@vincemakes/kiso-web/dist/main/env.js", "@vincemakes/kiso-secrets", "@vincemakes/kiso-browser/host", "@vincemakes/kiso-browser/main"];
const root = fileURLToPath(new URL("../../..", import.meta.url));
const tracked = (where, ...paths) => execFileSync("git", ["ls-files", "--", ...paths], { cwd: where, encoding: "utf8" }).split("\n").filter((f) => f !== "");
const problems = [];

// the browser package: Electron, Node, its own files and the list of what a token looks like; and the same doors as src below (no file of
// it hears a page, and no page it makes has a preload)
const browser = join(root, "packages/browser");
let browserTotal = 0;
for (const file of tracked(browser, "src")) {
	const text = readFileSync(join(browser, file), "utf8");
	const lines = text.split("\n").length - 1;
	browserTotal += lines;
	if (lines > FILE_CAP) problems.push(`packages/browser/${file}: ${lines} lines, the cap is ${FILE_CAP}`);
	for (const [, spec] of text.matchAll(/(?:from|import|require|declare module)\s*\(?\s*"([^"]+)"/g)) if (!(spec === "electron" || spec === "@vincemakes/kiso-secrets" || /^(node:|\.\/)/.test(spec))) problems.push(`packages/browser/${file}: imports ${spec}`);
	if (/\b(ipcMain|ipcRenderer)\b|\bpreload\s*:/.test(text)) problems.push(`packages/browser/${file}: the package hears no page and gives none a preload`);
}
if (browserTotal === 0) problems.push("packages/browser/src: no tracked file was read");
if (browserTotal > BROWSER_BUDGET) problems.push(`packages/browser/src: ${browserTotal} lines, the budget is ${BROWSER_BUDGET}`);
// its ./host is the agent host's half, which runs where there is no Electron: nothing it imports reaches it
const hostHalf = new Set(["src/host.ts"]);
for (const file of hostHalf) for (const [, spec] of readFileSync(join(browser, file), "utf8").matchAll(/(?:from|import)\s*\(?\s*"([^"]+)"/g)) if (spec === "electron") problems.push(`packages/browser/src/host.ts reaches Electron, in ${file}`); else if (spec.startsWith("./")) hostHalf.add(join(dirname(file), spec).replace(/\.js$/, ".ts"));

let total = 0;
for (const file of tracked(".", "src")) {
	const text = readFileSync(file, "utf8");
	const lines = text.split("\n").length - 1;
	total += lines;
	if (lines > FILE_CAP) problems.push(`${file}: ${lines} lines, the cap is ${FILE_CAP}`);
	const mayImport = (spec) => spec === "electron" || OWN.includes(spec) || /^(node:|\.\.?\/)/.test(spec) || (file === "src/terminal/pty.ts" && spec === "node-pty") || (file === "src/terminal/page.ts" && /^@xterm\/(xterm|addon-fit|addon-web-links)$/.test(spec));
	for (const [, spec] of text.matchAll(/(?:from|import|require|declare module)\s*\(?\s*"([^"]+)"/g)) if (!mayImport(spec)) problems.push(`${file}: imports ${spec}`);
	if ((!["src/browser/bridge.ts", "src/terminal/view.ts"].includes(file) && /\bipcMain\b/.test(text)) || (!["src/preload.cts", "src/terminal/preload.cts"].includes(file) && /\bipcRenderer\b/.test(text)) || (!["src/window.ts", "src/terminal/view.ts"].includes(file) && /\bpreload\s*:/.test(text))) problems.push(`${file}: only src/browser/bridge.ts hears kiso's page and src/terminal/view.ts a terminal's, and only those pages have a preload`);
	// kiso's page is given two things, where a file is and its page tab, and the electron names its preload may touch are these three; a terminal's page one thing
	const preload = file === "src/terminal/preload.cts" ? [2, ["contextBridge", "ipcRenderer"]] : [3, ["contextBridge", "webUtils", "ipcRenderer"]];
	if (file.endsWith(".cts") && ((file !== "src/preload.cts" && file !== "src/terminal/preload.cts") || text.split("exposeInMainWorld").length !== preload[0] || [...text.matchAll(/electron\.(\w+)/g)].some(([, name]) => !preload[1].includes(name)))) problems.push(`${file}: a page gets what its preload names, and nothing else`);
}
if (total === 0) problems.push("src: no tracked file was read");
// the host's process (and what it imports) has no way to a terminal: a remote client of the host sees none
const reach = new Set(["src/host-process.ts"]);
for (const file of reach) for (const [, spec] of readFileSync(file, "utf8").matchAll(/from\s+"(\.\.?\/[^"]+)"/g)) reach.add(join(dirname(file), spec).replace(/\.js$/, ".ts"));
for (const file of reach) if (file.startsWith("src/terminal/") || file.startsWith("src/computer/")) problems.push(`src/host-process.ts reaches ${file}`);
if (total > BUDGET) problems.push(`src: ${total} lines, the budget is ${BUDGET}`);

// Kiso Computer Use: its own Swift, every tracked file counted, each under the file cap
let helperTotal = 0;
for (const file of tracked(".", "helper").filter((f) => /\.swift$/.test(f))) {
	const lines = readFileSync(file, "utf8").split("\n").length - 1;
	helperTotal += lines;
	if (lines > FILE_CAP) problems.push(`${file}: ${lines} lines, the cap is ${FILE_CAP}`);
}
if (helperTotal === 0) problems.push("helper: no tracked file was read");
if (helperTotal > HELPER_BUDGET) problems.push(`helper: ${helperTotal} lines, the budget is ${HELPER_BUDGET}`);

const lock = JSON.parse(readFileSync(`${root}/package-lock.json`, "utf8"));
if (Object.keys(lock.packages).length < 100) problems.push("the root lockfile was not read");
for (const path of Object.keys(lock.packages)) if (/(^|\/)electron(-builder)?$/.test(path)) problems.push(`the root lockfile installs ${path}`);
for (const file of tracked(root, "*package.json")) {
	const pkg = JSON.parse(readFileSync(`${root}/${file}`, "utf8"));
	if (pkg.name !== "@vincemakes/kiso-desktop" && Object.keys({ ...pkg.dependencies, ...pkg.devDependencies, ...pkg.optionalDependencies }).some((d) => /^(electron|@vincemakes\/kiso-desktop)/.test(d))) problems.push(`${file}: depends on the app or on Electron`);
}

if (problems.length > 0) {
	console.error(`[desktop] ${problems.length} problem(s):\n${problems.join("\n")}`);
	process.exit(1);
}
console.log(`[desktop] OK: src ${total}/${BUDGET} lines, packages/browser/src ${browserTotal}/${BROWSER_BUDGET}, helper ${helperTotal}/${HELPER_BUDGET}; Electron only here`);
