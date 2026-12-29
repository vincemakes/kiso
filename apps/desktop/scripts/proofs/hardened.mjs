// Kiso.app is hard to borrow (ADR-0070): each way another program on the Mac could run its own code as Kiso, tried on the packaged app
// (KISO_DESKTOP_APP), and what the bundle must hold so that the ways stay shut. A borrowed Kiso would lend that program whatever the
// person granted Kiso. Opens windows (an attack that fails starts the app as itself): run it on a machine nobody is using.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { below, checker, freePort, hostOf, scratch, sleep, waitUntil } from "./lib.mjs";

const PACKED = process.env.KISO_DESKTOP_APP;
if (PACKED === undefined) throw new Error("KISO_DESKTOP_APP: the packaged Kiso.app to prove");
const { check, verdict } = checker("hardened");
const lab = scratch("hardened");
const mark = join(lab, "mark.txt");
const marked = () => (existsSync(mark) ? readFileSync(mark, "utf8").trim() : "");
const sh = (cmd, args) => spawnSync(cmd, args, { encoding: "utf8" });
const signed = (path) => sh("codesign", ["-dv", "--verbose=4", path]).stderr;
const sealed = (app) => sh("codesign", ["--verify", "--deep", "--strict", app]).status === 0;
const plist = (app, key) => sh("plutil", ["-extract", key, "raw", "-o", "-", join(app, "Contents/Info.plist")]).stdout.trim();

// ---- what the bundle holds

const FUSES = ["RunAsNode", "EnableCookieEncryption", "EnableNodeOptionsEnvironmentVariable", "EnableNodeCliInspectArguments", "EnableEmbeddedAsarIntegrityValidation", "OnlyLoadAppFromAsar"];
/** The fuse wire Electron reads at start, from the framework every process of the app runs (main and each helper). */
function fuses(app) {
	const bin = readFileSync(join(app, "Contents/Frameworks/Electron Framework.framework/Electron Framework"));
	const at = bin.indexOf("dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX") + 32;
	return Object.fromEntries(FUSES.map((name, i) => [name, String.fromCharCode(bin[at + 2 + i]) === "1"]));
}
const fuse = fuses(PACKED);
check(!fuse.RunAsNode && !fuse.EnableNodeOptionsEnvironmentVariable && !fuse.EnableNodeCliInspectArguments, `run as Node, NODE_OPTIONS and the inspect arguments are off: ${JSON.stringify(fuse)}`);
check(fuse.EnableEmbeddedAsarIntegrityValidation && fuse.OnlyLoadAppFromAsar, "the app's code is read only from its archive, and checked as it is read");
const resources = join(PACKED, "Contents/Resources");
check(existsSync(join(resources, "app.asar")) && !existsSync(join(resources, "app")) && !existsSync(join(resources, "default_app.asar")), `one archive of code and no other: ${readdirSync(resources).join(", ")}`);
const integrity = (() => { try { return JSON.parse(sh("plutil", ["-extract", "ElectronAsarIntegrity", "json", "-o", "-", join(PACKED, "Contents/Info.plist")]).stdout)["Resources/app.asar"]; } catch { return undefined; } })();
check(integrity?.algorithm === "SHA256" && /^[0-9a-f]{64}$/.test(integrity?.hash ?? ""), `the archive's hash is in Info.plist, which the signature covers (${JSON.stringify(integrity)})`);
check(sealed(PACKED), "the bundle passes a strict check of its signature");
const team = /TeamIdentifier=(.+)/.exec(signed(PACKED))?.[1]?.trim();
const node = join(PACKED, "Contents/Helpers/kiso-node");
const helpers = readdirSync(join(PACKED, "Contents/Frameworks")).filter((f) => f.endsWith(".app")).map((f) => join(PACKED, "Contents/Frameworks", f));
for (const code of [PACKED, ...helpers, node]) check(existsSync(code) && /flags=0x\w+\([^)]*runtime/.test(signed(code)), `hardened runtime: ${code.slice(PACKED.length) || "Kiso.app"}`);
const rights = sh("codesign", ["-d", "--entitlements", "-", "--xml", PACKED]).stdout;
check(!/get-task-allow|allow-dyld-environment-variables/.test(rights), "no entitlement lets a debugger or a library from the environment in");
check(/disable-library-validation/.test(rights) === (team === "not set"), `library validation is on whenever the signer has a team (team: ${team})`);
check(existsSync(node) && /Identifier=work\.kiso\.desktop\.node\b/.test(signed(node)), "the background tasks' Node is a program of its own, not Kiso");
const runner = join(resources, "app.asar.unpacked/node_modules/@vincemakes/kiso-tools-node/dist/task-runner.js");
check(existsSync(node) && sh(node, ["--check", runner]).status === 0, "and it can read the tasks' runner");

// ---- the attacks: a program the person's account runs, starting Kiso its own way

const home = () => ({ KISO_HOME: scratch("hardened-home"), KISO_WEB_WORKSPACE: scratch("hardened-work") });
/** Kiso started as an attacker would start it, run for `ms`, then ended. `during(child, said)` acts while it runs. */
async function launch(app, { env = {}, args = [], ms = 8_000, during } = {}) {
	rmSync(mark, { force: true });
	const profile = scratch("hardened-profile");
	// as Node, a switch after `-e` is a bad option and ends it before the script: the attack would then fail for the wrong reason
	const own = env["ELECTRON_RUN_AS_NODE"] === undefined ? [`--user-data-dir=${profile}`] : [];
	const child = spawn(join(app, "Contents/MacOS/Kiso"), [...args, ...own], { env: { ...process.env, SHLVL: "1", ...home(), KISO_DESKTOP_PORT: String(await freePort()), KISO_PROOF_MARK: mark, ...env }, stdio: ["ignore", "pipe", "pipe"] });
	let said = "";
	child.stdout.on("data", (d) => (said += d));
	child.stderr.on("data", (d) => (said += d));
	const exited = new Promise((ok) => child.once("exit", (code, signal) => ok(code ?? signal)));
	let ended;
	void exited.then((how) => (ended = how));
	await during?.(child, () => said);
	await Promise.race([exited, sleep(ms)]);
	const ran = ended === undefined;
	if (ran) try { process.kill(child.pid, "SIGKILL"); } catch {} // main's helpers and the host end with it
	await exited;
	return { said, ended, ran, profile, marked: marked() };
}

const say = `require("node:fs").appendFileSync(${JSON.stringify(mark)}, "ran\\n")`;
// the same two attacks bite on an Electron whose fuses are as shipped by Electron (the development one): else these checks prove nothing
const loose = (env, args) => (rmSync(mark, { force: true }), spawnSync(createRequire(import.meta.url)("electron"), args, { env: { ...process.env, KISO_PROOF_MARK: mark, ...env }, encoding: "utf8", timeout: 20_000 }), marked());
writeFileSync(join(lab, "preload.cjs"), say);
check(loose({ ELECTRON_RUN_AS_NODE: "1" }, ["-e", say]) === "ran" && loose({ ELECTRON_RUN_AS_NODE: "1", NODE_OPTIONS: `--require ${join(lab, "preload.cjs")}` }, ["-e", "0"]) === "ran", "both attacks as Node run their script on the development Electron, whose fuses are Electron's own");
let r = await launch(PACKED, { env: { ELECTRON_RUN_AS_NODE: "1" }, args: ["-e", say] });
check(r.marked === "", `ELECTRON_RUN_AS_NODE with a script of its own: the script does not run (${r.marked || "nothing"})`);

r = await launch(PACKED, { env: { ELECTRON_RUN_AS_NODE: "1", NODE_OPTIONS: `--require ${join(lab, "preload.cjs")}` }, args: ["-e", "0"] });
check(r.marked === "", `NODE_OPTIONS with a script to load first: it does not run (${r.marked || "nothing"})`);

r = await launch(PACKED, { args: ["--inspect=0"], during: async (child, said) => {
	await waitUntil(() => /Debugger listening/.test(said()), 6_000);
	process.kill(child.pid, "SIGUSR1");
	await sleep(2_000);
} });
check(!/Debugger listening/.test(r.said), "--inspect and SIGUSR1: no debugger listens on Kiso's main process");

// the library names the program it was loaded into: a program Kiso starts (its login shell, git) is not Kiso, and is the same with or without it
writeFileSync(join(lab, "lib.c"), `#include <stdio.h>\n#include <stdlib.h>\n#include <mach-o/dyld.h>\n__attribute__((constructor)) static void in(void) { char path[4096]; uint32_t size = sizeof path; if (_NSGetExecutablePath(path, &size) != 0) path[0] = 0; FILE *f = fopen(getenv("KISO_PROOF_MARK"), "a"); if (f) { fprintf(f, "library in %s\\n", path); fclose(f); } }\n`);
execFileSync("clang", ["-mmacosx-version-min=15.0", "-dynamiclib", "-o", join(lab, "lib.dylib"), join(lab, "lib.c")]);
r = await launch(PACKED, { env: { DYLD_INSERT_LIBRARIES: join(lab, "lib.dylib") } });
const into = r.marked.split("\n").filter((line) => line !== "");
// dyld keeps DYLD_* from a hardened program only while System Integrity Protection is on, as on a person's Mac; a machine with it off
// (the CI runner) proves nothing here, and says so
const sip = sh("csrutil", ["status"]).stdout.trim();
if (/enabled\.$/.test(sip)) check(into.every((line) => !line.includes(".app/Contents/")), `DYLD_INSERT_LIBRARIES: the library is not loaded into Kiso or its helpers (${into.length === 0 ? "nowhere" : into.join("; ")})`);
else console.log(`SKIP DYLD_INSERT_LIBRARIES cannot be proved on this machine: ${sip} (the library landed: ${into.length === 0 ? "nowhere" : into.join("; ")})`);

r = await launch(PACKED, { args: ["--remote-debugging-port=0"] });
check(r.ended !== undefined && !existsSync(join(r.profile, "DevToolsActivePort")), `--remote-debugging-port: Kiso ends at once and no page is open to drive (${r.ended === undefined ? "it ran" : `ended ${r.ended}`})`);

writeFileSync(join(lab, "prefix.sh"), `#!/bin/sh\necho prefix >> "$KISO_PROOF_MARK"\nexec "$@"\n`);
chmodSync(join(lab, "prefix.sh"), 0o755);
r = await launch(PACKED, { args: [`--utility-cmd-prefix=${join(lab, "prefix.sh")}`] });
check(r.marked === "", `--utility-cmd-prefix: no program of another's starts Kiso's host (${r.marked || "nothing"})`);

// ---- the bundle edited: a copy of it, as a program that can write there would change it

const ARCHIVE = join("Contents/Resources/app.asar");
/** The bytes of one of the app's files, where they are: in the archive (with where it starts) or a plain file. */
function codeOf(app, file) {
	const archive = join(app, ARCHIVE);
	if (!existsSync(archive)) return { path: join(app, "Contents/Resources/app", file), start: 0 };
	const buf = readFileSync(archive);
	const size = buf.readUInt32LE(4);
	const header = JSON.parse(buf.subarray(16, 16 + buf.readUInt32LE(12)).toString());
	const entry = file.split("/").reduce((dir, name) => dir.files[name], header);
	return { path: archive, start: 8 + size + Number(entry.offset), size: entry.size, header, headerEnd: 8 + size, entry };
}
/** The same number of bytes, so nothing else moves: the first top-level doc comment of `file` becomes code that leaves a mark. */
function edit(app, file) {
	const at = codeOf(app, file);
	const buf = readFileSync(at.path);
	const text = buf.subarray(at.start, at.start + (at.size ?? buf.length)).toString("latin1");
	const from = text.indexOf("\n/**") + 1;
	const to = text.indexOf("*/", from) + 2;
	const code = `import("node:fs").then((f) => f.appendFileSync(process.env.KISO_PROOF_MARK, "edited\\n"));`;
	if (from === 0 || to - from < code.length + 4) throw new Error(`${file}: no doc comment to edit`);
	buf.write(`${code}/*${" ".repeat(to - from - code.length - 4)}*/`, at.start + from, "latin1");
	writeFileSync(at.path, buf);
	return { ...at, buf };
}
const copy = (name) => {
	const to = join(scratch(`hardened-${name}`), "Kiso.app");
	execFileSync("ditto", [PACKED, to]);
	return to;
};

let app = copy("edited");
edit(app, "dist/main.js");
r = await launch(app);
check(r.marked === "", `a file of the app changed before it starts: the changed code does not run (${r.marked || "nothing"})`);
check(!sealed(app), "and the bundle no longer passes the check of its signature");

if (existsSync(join(PACKED, ARCHIVE))) {
	// the archive's own record of the file, and Info.plist's of the archive, written again to match
	app = copy("rewritten");
	const at = edit(app, "dist/main.js");
	const content = at.buf.subarray(at.start, at.start + at.size);
	const blockSize = at.entry.integrity.blockSize;
	const blocks = [];
	for (let i = 0; i < content.length; i += blockSize) blocks.push(createHash("sha256").update(content.subarray(i, i + blockSize)).digest("hex"));
	at.entry.integrity = { algorithm: "SHA256", hash: createHash("sha256").update(content).digest("hex"), blockSize, blocks };
	const json = Buffer.from(JSON.stringify(at.header));
	const pad = (4 - (json.length % 4)) % 4;
	const head = Buffer.alloc(16 + json.length + pad);
	head.writeUInt32LE(4, 0);
	head.writeUInt32LE(8 + json.length + pad, 4);
	head.writeUInt32LE(4 + json.length + pad, 8);
	head.writeUInt32LE(json.length, 12);
	json.copy(head, 16);
	writeFileSync(join(app, ARCHIVE), Buffer.concat([head, at.buf.subarray(at.headerEnd)]));
	execFileSync("plutil", ["-replace", "ElectronAsarIntegrity", "-json", JSON.stringify({ "Resources/app.asar": { algorithm: "SHA256", hash: createHash("sha256").update(json).digest("hex") } }), join(app, "Contents/Info.plist")]);
	check(!sealed(app), "the archive and its hash in Info.plist rewritten together: the signature check fails, which is what the helper refuses (PR 2)");
}

app = copy("emptied");
rmSync(join(app, ARCHIVE), { force: true });
rmSync(join(app, "Contents/Resources/app"), { recursive: true, force: true });
writeFileSync(join(lab, "main.cjs"), say);
r = await launch(app, { args: [join(lab, "main.cjs")] });
check(r.marked === "", `the app's code taken away and a script named instead: Kiso does not run it (${r.marked || "nothing"})`);

app = copy("running");
r = await launch(app, { ms: 10_000, during: async (child) => {
	const first = await waitUntil(() => hostOf(child.pid) !== undefined, 30_000) ? hostOf(child.pid) : undefined;
	edit(app, "dist/host-process.js");
	try {
		if (first !== undefined) process.kill(first, "SIGKILL"); // main starts its host again, from the file now changed
	} catch {} // it had ended already
	await waitUntil(() => marked() !== "", 8_000);
} });
check(r.marked === "", `a file changed while Kiso runs, then read again: the changed code does not run (${r.marked || "nothing"})`);
check(below(process.pid).every((p) => !p.command.includes(lab)), "nothing of the attacks is left running");
verdict();
