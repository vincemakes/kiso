// Kiso Computer Use (ADR-0071) in the packaged app (KISO_DESKTOP_APP), on a machine where it holds no permission: what the bundle holds, who
// may talk to it, what it refuses, that its list is only in its memory, and that nothing in it opens a network connection. The rows that need Accessibility or Screen Recording are computer-mini.mjs's, at one sitting at the mini.
// Opens windows (Kiso, and small test apps): run it on a machine nobody is using.
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createConnection, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HELPER_ID } from "../helper.mjs";
import { helperOf, kiso as startKiso, launch, pidsOf, program, quit, repinned, sh, testApp, testBinaries } from "./computer-lib.mjs";
import { checker, proofCopy, scratch, sleep, waitUntil } from "./lib.mjs";

const PACKED = process.env.KISO_DESKTOP_APP;
if (PACKED === undefined) throw new Error("KISO_DESKTOP_APP: the packaged Kiso.app to prove");
const { check, verdict } = checker("computer");
const lab = scratch("computer");
const HELPER = helperOf(PACKED);
const signed = (path) => sh("codesign", ["-dv", "--verbose=4", path]).stderr;
const rightsOf = (path) => sh("codesign", ["-d", "--entitlements", "-", "--xml", path]).stdout;

// ---- nothing of Kiso Computer Use's opens a network connection, sampled through the whole proof; the control, a process that does, is seen

const watched = { samples: 0, seen: [] };
let watching = true;
const sockets = (pids) => (pids.length === 0 ? "" : sh("lsof", ["-nP", "-i", "-a", "-p", pids.join(",")]).stdout.trim());
const watch = async (pidsNow, into) => {
	while (watching) {
		const found = sockets(pidsNow());
		into.samples += 1;
		if (found !== "") into.seen.push(found);
		await sleep(50);
	}
};
{
	const server = createServer().listen(0, "127.0.0.1");
	await new Promise((r) => server.once("listening", r));
	const talker = spawn(process.execPath, ["-e", `require("node:net").createConnection(${server.address().port}, "127.0.0.1"); setTimeout(() => {}, 1500)`]);
	const control = { samples: 0, seen: [] };
	const until = sleep(1200).then(() => (watching = false));
	await Promise.all([watch(() => [talker.pid], control), until]);
	talker.kill("SIGKILL");
	server.close();
	check(control.seen.length > 0, `the watch sees a connection when there is one (control: ${control.seen.length} of ${control.samples} samples)`);
	watching = true;
}
const watching$ = watch(() => pidsOf("Kiso Computer Use.app/Contents/"), watched);

// ---- what the bundle holds: one program of ours, linking only the system's libraries

check(existsSync(program(HELPER)), "Kiso.app holds Kiso Computer Use");
check(sh("codesign", ["--verify", "--deep", "--strict", HELPER]).status === 0 && sh("codesign", ["--verify", "--deep", "--strict", PACKED]).status === 0, "both bundles pass a strict check of their signature");
check(new RegExp(`Identifier=${HELPER_ID}\\n`).test(signed(HELPER)) && /flags=0x\w+\([^)]*runtime/.test(signed(HELPER)), "Kiso Computer Use is its own program, hardened");
check(!/<key>/.test(rightsOf(HELPER)), `Kiso Computer Use has no entitlement (${rightsOf(HELPER).match(/<key>[^<]+/g) ?? "none"})`);
const held = readdirSync(HELPER, { recursive: true }).filter((f) => !f.startsWith("Contents/_CodeSignature")).sort();
check(JSON.stringify(held) === JSON.stringify(["Contents", "Contents/Info.plist", "Contents/MacOS", "Contents/MacOS/Kiso Computer Use", "Contents/Resources", "Contents/Resources/icon.icns", "Contents/Resources/peer.json"]), `it holds its program, its Info.plist, Kiso's icon and its pins, and nothing else: ${held.join(", ")}`);
const linked = sh("otool", ["-L", program(HELPER)]).stdout.split("\n").slice(1).map((l) => l.trim().split(" ")[0]).filter(Boolean);
check(linked.length > 0 && linked.every((l) => l.startsWith("/System/") || l.startsWith("/usr/lib/")), `it links the system's libraries only: ${linked.filter((l) => !l.startsWith("/System/") && !l.startsWith("/usr/lib/")).join(", ") || "yes"}`);
const pins = JSON.parse(readFileSync(join(HELPER, "Contents/Resources/peer.json"), "utf8"));
check(Object.keys(pins).length > 100 && JSON.stringify(JSON.parse(sh(program(HELPER), ["--pins", PACKED]).stdout)) === JSON.stringify(pins), `peer.json pins every file of this Kiso.app but the helper (${Object.keys(pins).length} files)`);
const mb = Number(sh("du", ["-sm", HELPER]).stdout.split("\t")[0]);
check(mb < 5, `Kiso Computer Use is ${mb} MB`);

// ---- the helper as main starts it

/** Kiso Computer Use, started through LaunchServices with a folder of its own, as main starts it; extra arguments go to `open`. */
async function startHelper(app = HELPER, extra = []) {
	const dir = mkdtempSync(join(tmpdir(), "kiso-computer-proof-"));
	sh("open", ["-g", "-n", "-a", app, ...extra, "--args", "--dir", dir]);
	const up = await waitUntil(() => existsSync(join(dir, "h.sock")), 15_000);
	const pid = pidsOf("Kiso Computer Use.app/Contents/MacOS/", `--dir ${dir}`)[0];
	return { dir, up, pid, stop: () => { try { process.kill(pid, "SIGKILL"); } catch {} } };
}

/** One line to the socket and the first line back, from a program of the proof's choosing. */
const knock = (socket, line = '{"call":"hello"}') => new Promise((resolve) => {
	const s = createConnection(socket);
	let got = "";
	s.on("data", (d) => { got += d; if (got.includes("\n")) { s.destroy(); resolve(JSON.parse(got.split("\n")[0])); } });
	s.on("error", (e) => resolve({ error: String(e.code) }));
	// a refusal is written as the connection is taken, and then it is closed: read first, so that the line is not lost to a write
	// that meets the closed socket (EPIPE); write only when nothing came
	s.on("connect", () => setTimeout(() => { if (got === "" && !s.destroyed) s.write(`${line}\n`); }, 150));
});

// what a process has mapped to run: a small reader of its regions, as the helper reads them
writeFileSync(join(lab, "regions.c"), `#include <libproc.h>\n#include <stdio.h>\n#include <stdlib.h>\n#include <string.h>\n#include <mach/vm_prot.h>\nint main(int c, char **v) { uint64_t a = 0; int n = 0; char last[4096] = ""; for (;;) { struct proc_regionwithpathinfo r; if (proc_pidinfo(atoi(v[1]), PROC_PIDREGIONPATHINFO, a, &r, sizeof r) < (int)sizeof r) break; n++; if ((r.prp_prinfo.pri_protection & VM_PROT_EXECUTE) && r.prp_vip.vip_path[0] && strcmp(last, r.prp_vip.vip_path)) { strcpy(last, r.prp_vip.vip_path); puts(last); } a = r.prp_prinfo.pri_address + r.prp_prinfo.pri_size; } return n == 0; }\n`);
execFileSync("xcrun", ["clang", "-target", "arm64-apple-macos15", "-o", join(lab, "regions"), join(lab, "regions.c")]);
const codeOf = (pid) => [...new Set(sh(join(lab, "regions"), [String(pid)]).stdout.split("\n").filter(Boolean))];
const system = (p) => ["/System/", "/usr/lib/", "/usr/libexec/", "/Library/Apple/"].some((s) => p.startsWith(s));
// a Node module of the smallest kind, so that Kiso's main keeps it loaded: Node closes a library that registers nothing
writeFileSync(join(lab, "foreign.c"), "int foreign_mark = 1;\nvoid *napi_register_module_v1(void *env, void *exports) { return exports; }\n");
// built for the macOS the machine runs: a library built for a later one is not loaded, and the row would pass for that reason
execFileSync("xcrun", ["clang", "-target", "arm64-apple-macos15", "-dynamiclib", "-o", join(lab, "foreign.dylib"), join(lab, "foreign.c")]);

// dyld keeps DYLD_* from a hardened program only while System Integrity Protection is on, as on a person's Mac; a machine with it off
// (the CI runner) proves nothing about the insertion, and says so (as hardened.mjs does)
const sip = sh("csrutil", ["status"]).stdout.trim();
const sipOn = /enabled\.$/.test(sip);
let h = await startHelper(HELPER, [...(sipOn ? ["--env", `DYLD_INSERT_LIBRARIES=${join(lab, "foreign.dylib")}`] : []), "--env", "HOME=/tmp"]);
check(h.up && h.pid !== undefined, "started through LaunchServices with a folder, it listens there");
const mapped = codeOf(h.pid);
const foreign = mapped.filter((p) => !p.startsWith(`${HELPER}/`) && !system(p));
// the system's libraries come from the shared cache and are not listed one by one: the read is proven by the helper's own program
check(mapped.some((p) => p.startsWith(`${HELPER}/`)) && foreign.length === 0, `${sipOn ? "started with a library to insert (open --env), " : ""}what it runs is its bundle's and the system's, and nothing else: ${foreign.join(", ") || "yes"}`);
if (!sipOn) console.log(`SKIP DYLD_INSERT_LIBRARIES cannot be proved on this machine: ${sip}`);

// ---- who may talk to it

for (const [who, run] of [["nc", () => sh("nc", ["-U", "-w", "2", join(h.dir, "h.sock")], { input: '{"call":"hello"}\n' }).stdout], ["python3", () => sh("python3", ["-I", "-c", `import socket;s=socket.socket(socket.AF_UNIX);s.connect(${JSON.stringify(join(h.dir, "h.sock"))});s.sendall(b'{"call":"grant","bundle_id":"com.apple.TextEdit","level":"use"}\\n');print(s.recv(999).decode())`]).stdout]]) {
	const said = run();
	check(/PEER_REFUSED/.test(said) && /not_kiso/.test(said), `${who} is refused: ${said.trim()}`);
}
let a = await knock(join(h.dir, "h.sock"), '{"call":"list"}');
check(a.error === "PEER_REFUSED" && a.why === "not_kiso", `node is refused (${JSON.stringify(a)})`);
check(pidsOf("Kiso Computer Use.app/Contents/MacOS/", `--dir ${h.dir}`).includes(h.pid), "and the helper is still there for Kiso");

// a second start: it ends at the lock, having written nothing
const second = mkdtempSync(join(tmpdir(), "kiso-computer-proof-"));
sh("open", ["-g", "-n", "-a", HELPER, "--args", "--dir", second]);
await sleep(3_000);
check(readdirSync(second).length === 0 && pidsOf("Kiso Computer Use.app/Contents/MacOS/", `--dir ${second}`).length === 0, "a second start ends at the one-instance lock, having written nothing");

// ---- signals from the shell: no debugger, nothing listening; the helper ends

h.stop();
for (const sig of ["SIGUSR1", "SIGINT", "SIGTERM"]) {
	await waitUntil(() => pidsOf("Kiso Computer Use.app/Contents/MacOS/Kiso Computer Use").length === 0, 5_000);
	const one = await startHelper();
	process.kill(one.pid, sig);
	await sleep(1_000);
	check(!pidsOf("Kiso Computer Use.app/Contents/MacOS/", `--dir ${one.dir}`).includes(one.pid) && sockets([one.pid]) === "", `${sig} to the helper: it ends, and nothing listens`);
}
await sleep(500);

// ---- Kiso's main as the peer: refused unless it is this Kiso as built

const home = scratch("computer-home");
/** Every Kiso Computer Use still running ended (one that refused its peer waits 30 s for another): the next start finds the lock free. */
const noHelpers = async () => {
	for (const pid of pidsOf("Kiso Computer Use.app/Contents/MacOS/Kiso Computer Use")) quit(pid);
	await waitUntil(() => pidsOf("Kiso Computer Use.app/Contents/MacOS/Kiso Computer Use").length === 0, 10_000);
};
const kiso = async (app) => (await noHelpers(), startKiso(app, home));
const debuggable = proofCopy(PACKED); // Kiso's own bytes but for one fuse, so that a proof can reach its main
let k = await kiso(debuggable);
a = await k.helper();
check(/refused Kiso \(pins\)/.test(a), `a Kiso whose framework was changed and that was signed again is refused (${a})`);
await k.stop();

const good = repinned(debuggable, "good");
k = await kiso(good);
a = await k.helper();
check(a === "connected", `the same Kiso, with its helper pinned to it as the build pins it, is accepted (${a})`);
const strangerWhile = await knock(join(pidsOf("Kiso Computer Use.app/Contents/MacOS").map((p) => sh("ps", ["-ww", "-o", "command=", "-p", String(p)]).stdout.match(/--dir (\S+)/)?.[1]).find(Boolean) ?? "/nonexistent", "h.sock"));
check(strangerWhile.error === "ONE_CONNECTION", `a second connection while Kiso is connected is refused (${JSON.stringify(strangerWhile)})`);

// a call with no target is answered by the helper itself, before anything else is asked
for (const req of [{ call: "type", page: 1, snapshot: "s", text: "secret" }, { call: "click", page: 1, snapshot: "s" }, { call: "press", page: 1, snapshot: "s", key: "return" }, { call: "menu", page: 1, snapshot: "s", path: [] }]) {
	a = await k.call(req);
	check(a.error === "NO_TARGET" && /names no control/.test(a.message), `${req.call} with no target: NO_TARGET (${a.message})`);
}
a = await k.call({ call: "status" });
check(a.engine === "e3" && a.pages === 0 && a.apps_not_responding === 0, `and no page was made, nor any app asked (engine ${a.engine})`);

// ---- the apps: small test apps of the proof's, each a window, told apart by what their bundle says

testBinaries(lab);
const apps = join(lab, "apps");
const running = [];
const launched = async (app) => { const pid = await launch(app); running.push(pid); return pid; };
const plain = testApp(lab, apps, "Plain", "test.kiso-proof.plain");
const plainPid = await launched(plain);
a = await k.call({ call: "grant", bundle_id: "test.kiso-proof.plain", level: "use" });
check(a.error === "REFUSED" && a.why === "adhoc_not_asked", `an app signed ad hoc is not granted unless main says so (${a.why})`);
a = await k.call({ call: "grant", bundle_id: "test.kiso-proof.plain", level: "use", adhoc: true });
check(a.ok === true && a.signed === "ad hoc" && /^[0-9a-f]{40}$/.test(a.cdhash ?? ""), `said so, it is granted as this build only, and reported as signed ad hoc (${a.signed}, ${a.cdhash})`);
let list = (await k.call({ call: "list" })).apps ?? [];
check(list.find((x) => x.bundle_id === "test.kiso-proof.plain")?.granted === "use", "the list says it");
check(list.find((x) => x.bundle_id === "com.apple.finder")?.at_most === "look", "Finder may be looked at, never used");

// without the permission, a look is PERMISSION_GONE, never an empty outline; and so is everything after it until the permission is back
a = await k.call({ call: "open", bundle_id: "test.kiso-proof.plain" });
check(a.error === "PERMISSION_GONE", `a look with no permission: ${a.error} ${a.permission ?? ""}`);
a = await k.call({ call: "look", page: 1 });
check(a.error === "PERMISSION_GONE", `and the next call too (${a.error})`);
a = await k.call({ call: "recheck" });
check(a.ok === false, "main asks again: still gone");
await k.close();
await k.stop();

// a fresh helper knows nothing of the last one's list, whatever was written where it lives
for (const where of [join(tmpdir(), "work.kiso.desktop.computer.json"), join(tmpdir(), "grants.json")]) writeFileSync(where, JSON.stringify({ "test.kiso-proof.plain": "use", "com.apple.Terminal": "use" }));
k = await kiso(good);
check((await k.helper()) === "connected", "Kiso again, a new helper");
list = (await k.call({ call: "list" })).apps ?? [];
check(list.length > 0 && list.every((x) => x.granted === "no"), `its list is empty: the last one's was in its memory only (${list.filter((x) => x.granted !== "no").map((x) => x.bundle_id).join(", ") || "nothing granted"})`);

// another build under the same bundle id is not the app that was granted
a = await k.call({ call: "grant", bundle_id: "test.kiso-proof.plain", level: "use", adhoc: true });
const granted = a.cdhash;
quit(plainPid);
const other = testApp(lab, apps, "Plain", "test.kiso-proof.plain", {}, "testapp2");
await launched(other);
a = await k.call({ call: "open", bundle_id: "test.kiso-proof.plain" });
check(a.error === "NOT_ALLOWED" || a.error === "NO_WINDOW", `another build under its bundle id is not the app granted (${a.error}; granted ${granted})`);

// what an app is, from what its bundle says; no field of a grant lifts a refusal
const kinds = [
	["Tools", "test.kiso-proof.tools", { LSApplicationCategoryType: "public.app-category.developer-tools" }, "developer_tools"],
	["Shell", "test.kiso-proof.shell", { CFBundleDocumentTypes: [{ CFBundleTypeName: "Script", LSItemContentTypes: ["public.shell-script"] }] }, "developer_tools"],
	["Web", "test.kiso-proof.web", { CFBundleURLTypes: [{ CFBundleURLName: "Web", CFBundleURLSchemes: ["http", "https"] }] }, "browser"],
	["Money", "test.kiso-proof.money", { LSApplicationCategoryType: "public.app-category.finance" }, "secrets"],
	["NotTerminal", "com.apple.Terminal", {}, "developer_tools"],
	["NotKiso", "work.kiso.desktop.other", {}, "kiso"],
];
for (const [name, id, extra, why] of kinds) {
	const pid = await launched(testApp(lab, apps, name, id, extra));
	a = await k.call({ call: "grant", bundle_id: id, level: "use", adhoc: true, refused: false, override: true, kind: "other" });
	check(a.error === "REFUSED" && a.why === why, `${name} (${id}): refused as ${why}, whatever the grant says (${a.why ?? a.error})`);
	quit(pid);
}
const chat = await launched(testApp(lab, apps, "Chat", "test.kiso-proof.chat", { LSApplicationCategoryType: "public.app-category.social-networking" }));
a = await k.call({ call: "grant", bundle_id: "test.kiso-proof.chat", level: "use", adhoc: true });
check(a.ok === true && a.level === "look", `a chat app is granted to look at only (${a.level})`);
quit(chat);
// a foreign library in Kiso's main: refused at the next connection
await k.close();
await noHelpers();
const loaded = await k.main(`(() => { try { process.dlopen({ exports: {} }, ${JSON.stringify(join(lab, "foreign.dylib"))}); return "loaded"; } catch (e) { return String(e.message); } })()`);
console.log(`OBSERVED dlopen of the foreign library in Kiso's main: ${loaded}`);
a = await k.helper();
check(/refused Kiso \(foreign_code\)/.test(a), `a library from outside the bundle in Kiso's main: refused (${a})`);
await k.stop();

// PR 1's open case: the archive and its hash in Info.plist rewritten together, the bundle signed again; it starts, and is refused
const rewritten = repinned(debuggable, "rewritten-base");
const edited = join(scratch("computer-rewritten"), "Kiso.app");
execFileSync("ditto", [rewritten, edited]);
rewriteArchive(edited, "dist/main.js");
execFileSync("codesign", ["--force", "--sign", "-", "--options", "runtime", "--preserve-metadata=entitlements,identifier,flags", edited], { stdio: "ignore" });
k = await kiso(edited);
a = await k.helper();
check(/refused Kiso \(pins\)/.test(a), `the rewritten archive, signed again: refused (${a})`);
await k.stop();

// a helper that some other program started first: main says it could not start, in time, and never connects to it
await noHelpers();
const first = await startHelper(helperOf(good));
k = await startKiso(good, home); // not kiso(): that would end the other program's helper
const t0 = Date.now();
a = await k.helper(4_000);
check(a === "Kiso Computer Use could not start" && Date.now() - t0 < 8_000, `another's helper holds the lock: "${a}" after ${Date.now() - t0} ms`);
const unix = sh("lsof", ["-nP", "-a", "-U", "-p", String(first.pid)]).stdout.split("\n").filter((l) => /unix/.test(l));
check(unix.length === 1, `and the other helper was never connected to: ${unix.length} socket(s), its listening one`);
first.stop();
await k.stop();

running.forEach(quit);
watching = false;
await watching$;
check(watched.samples > 20 && watched.seen.length === 0, `no process of Kiso Computer Use's had a network connection, in ${watched.samples} samples${watched.seen.length > 0 ? `: ${watched.seen[0]}` : ""}`);
verdict();

/** The same number of bytes, so nothing else moves: a doc comment of `file` with other text; its record and Info.plist's hash to match. */
function rewriteArchive(app, file) {
	const path = join(app, "Contents/Resources/app.asar");
	const buf = readFileSync(path);
	const size = buf.readUInt32LE(4);
	const header = JSON.parse(buf.subarray(16, 16 + buf.readUInt32LE(12)).toString());
	const entry = file.split("/").reduce((dir, name) => dir.files[name], header);
	const startAt = 8 + size + Number(entry.offset);
	const text = buf.subarray(startAt, startAt + entry.size).toString("latin1");
	const at = text.indexOf("/**");
	buf.write("/*!", startAt + at, "latin1");
	const content = buf.subarray(startAt, startAt + entry.size);
	const blockSize = entry.integrity.blockSize;
	const blocks = [];
	for (let i = 0; i < content.length; i += blockSize) blocks.push(createHash("sha256").update(content.subarray(i, i + blockSize)).digest("hex"));
	entry.integrity = { algorithm: "SHA256", hash: createHash("sha256").update(content).digest("hex"), blockSize, blocks };
	const json = Buffer.from(JSON.stringify(header));
	const pad = (4 - (json.length % 4)) % 4;
	const head = Buffer.alloc(16 + json.length + pad);
	head.writeUInt32LE(4, 0); head.writeUInt32LE(8 + json.length + pad, 4); head.writeUInt32LE(4 + json.length + pad, 8); head.writeUInt32LE(json.length, 12);
	json.copy(head, 16);
	writeFileSync(path, Buffer.concat([head, buf.subarray(8 + size)]));
	execFileSync("plutil", ["-replace", "ElectronAsarIntegrity", "-json", JSON.stringify({ "Resources/app.asar": { algorithm: "SHA256", hash: createHash("sha256").update(json).digest("hex") } }), join(app, "Contents/Info.plist")]);
}
