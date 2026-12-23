// The app's own gates. Size: src is 3,400 lines and a file 400 (2,000 until 2026-12-21, then 2,400, then 2,800; owner approval, relayed by the leader: the model's browser tool; 3,400 from 2026-12-23, owner approval, relayed by the leader: the model acts in its page and the person watches it live). Doors: src imports Electron, Node, its own files, the web app's host and
// the repository's own list of what a token looks like, nothing else; one file listens for a message from kiso's page (src/browser/bridge.ts), and the preload gives the page two things; nothing published to npm, and no CI job but the app's own, brings Electron in.
// Names, paths and dependencies are checked by the web app's gates, run here (package.json).
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const BUDGET = 3400;
const FILE_CAP = 400;
const OWN = ["@vincemakes/kiso-web/dist/main/env.js", "@vincemakes/kiso-secrets"];
const root = fileURLToPath(new URL("../../..", import.meta.url));
const tracked = (where, ...paths) => execFileSync("git", ["ls-files", "--", ...paths], { cwd: where, encoding: "utf8" }).split("\n").filter((f) => f !== "");
const problems = [];

let total = 0;
for (const file of tracked(".", "src")) {
	const text = readFileSync(file, "utf8");
	const lines = text.split("\n").length - 1;
	total += lines;
	if (lines > FILE_CAP) problems.push(`${file}: ${lines} lines, the cap is ${FILE_CAP}`);
	for (const [, spec] of text.matchAll(/(?:from|import|require|declare module)\s*\(?\s*"([^"]+)"/g)) if (spec !== "electron" && !OWN.includes(spec) && !/^(node:|\.\/)/.test(spec)) problems.push(`${file}: imports ${spec}`);
	if ((file !== "src/browser/bridge.ts" && /\bipcMain\b/.test(text)) || (file !== "src/preload.cts" && /\bipcRenderer\b/.test(text)) || (file !== "src/window.ts" && /\bpreload\s*:/.test(text))) problems.push(`${file}: only src/browser/bridge.ts hears the page, and only kiso's page has a preload`);
	// the page is given two things, where a file is and its page tab, and the electron names its preload may touch are these three
	if (file.endsWith(".cts") && (file !== "src/preload.cts" || text.split("exposeInMainWorld").length !== 3 || [...text.matchAll(/electron\.(\w+)/g)].some(([, name]) => !["contextBridge", "webUtils", "ipcRenderer"].includes(name)))) problems.push(`${file}: the page gets where a file is and its page tab, and nothing else`);
}
if (total === 0) problems.push("src: no tracked file was read");
if (total > BUDGET) problems.push(`src: ${total} lines, the budget is ${BUDGET}`);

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
console.log(`[desktop] OK: src ${total}/${BUDGET} lines; Electron only here`);
