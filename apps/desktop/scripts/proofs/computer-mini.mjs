// Kiso Computer Use's rows that need Accessibility and Screen Recording (ADR-0071), for one sitting at the mini, the person at its screen
// and this run over ssh. `setup` (before the sitting) builds the copy the person grants and prints its cdhash for the run sheet; `run`
// goes through three steps, each shown as one sentence on the mini's screen (and "PERSON:" here), and waits, with no time limit, until
// it sees the step done. The grants are made with the permission guide itself, so its card's steps are tried by the very clicks the
// person makes anyway. `run 2` or `run 3` resumes at that step. Only the guide asks macOS (its one ask of each permission, ADR-0071
// §3a); this run never asks for a permission, never grants one and never resets one: the end prints the reset
// for the person's yes. KISO_SITTING_WAIT_MS limits each wait and KISO_SITTING_REHEARSE=1 presses the guide's Continue, to rehearse
// with no grant.
// The engine (E1 to E3): look, click (right, double, at a point), set, menu, type, press, scroll and drag. KISO_DESKTOP_APP:
// the final build.
// Opens windows: the mini only.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { HELPER_ID } from "../helper.mjs";
import { helperOf, kiso as startKiso, launch, pidsOf, quit, repinned, sh, testApp, testBinaries } from "./computer-lib.mjs";
import { checker, proofCopy, sleep, waitUntil } from "./lib.mjs";

const PACKED = process.env.KISO_DESKTOP_APP;
if (PACKED === undefined) throw new Error("KISO_DESKTOP_APP: the final Kiso.app");
const lab = join(homedir(), "kiso-computer-sitting"); // kept between `setup` and `run`, removed at the end
const sitting = join(lab, "Kiso.app");
// where System Settings' app picker finds the test apps; built once by `pads` (2026-12-29) and frozen: a new build is a new cdhash,
// and the person's per-app grants name the cdhash
const apps = "/Applications";
const COPY = join(homedir(), "Library/Application Support/Kiso/Kiso Computer Use.app");
const A = { id: "test.kiso-proof.a", app: join(apps, "Kiso Proof A.app") };
const B = { id: "test.kiso-proof.b", app: join(apps, "Kiso Proof B.app") };
// E3's front-app rows, one app of each kind: SwiftUI and Electron test apps (A is the AppKit one), Numbers, Preview with a picture
const S = { id: "test.kiso-proof.s", app: join(apps, "Kiso Proof S.app") };
const C = { id: "test.kiso-proof.c", app: join(apps, "Kiso Proof C.app") };
const CELLS = join(lab, "cells.csv");
const E = { id: "test.kiso-proof.e", app: join(apps, "Kiso Proof E.app") };
const PICTURE = join(lab, "picture.png");

if (process.argv[2] === "setup" || process.argv[2] === "pads") {
	mkdirSync(lab, { recursive: true });
	if (process.argv[2] === "setup") repinned(proofCopy(PACKED), "sitting", () => undefined, sitting);
	// `pads` builds every test app afresh, once; `setup` keeps the ones there, since the person's grants name them
	const fresh = process.argv[2] === "pads";
	if (fresh) for (const old of [join(lab, "testswiftui"), join(lab, "testpads"), join(lab, "testapp"), join(lab, "testapp2"), A.app, B.app, S.app, C.app, E.app]) rmSync(old, { recursive: true, force: true });
	testBinaries(lab);
	if (!existsSync(A.app)) testApp(lab, apps, "Kiso Proof A", A.id);
	if (!existsSync(B.app)) testApp(lab, apps, "Kiso Proof B", B.id, {}, "testapp2");
	if (!existsSync(S.app)) testApp(lab, apps, "Kiso Proof S", S.id, {}, "testswiftui");
	if (!existsSync(C.app)) testApp(lab, apps, "Kiso Proof C", C.id, {}, "testpads");
	// a sheet for Numbers whose cells say where they are: r1c1 to r12c6
	if (!existsSync(CELLS)) writeFileSync(CELLS, `${Array.from({ length: 12 }, (_, r) => Array.from({ length: 6 }, (_, c) => `r${r + 1}c${c + 1}`).join(",")).join("\n")}\n`);
	// E's page changed (2027-01-01: a <select> and a page menu button): E alone is built again, so the others and their grants stand.
	// Its ad hoc cdhash changes with it; the rows grant E themselves (adhoc, no cdhash), so the person does nothing for it
	if (existsSync(E.app) && !readFileSync(join(E.app, "Contents/Resources/app/index.html"), "utf8").includes('<select id="s">')) rmSync(E.app, { recursive: true, force: true });
	if (!existsSync(E.app)) {
		// Electron as it ships, with a page of its own: a window with a button and a counter. It comes to the front when it starts,
		// even with open -g (the mini, 2026-12-29): the rows put another app in front first
		sh("cp", ["-R", join(import.meta.dirname, "../../node_modules/electron/dist/Electron.app"), E.app]);
		mkdirSync(join(E.app, "Contents/Resources/app"), { recursive: true });
		writeFileSync(join(E.app, "Contents/Resources/app/package.json"), `{"name":"kiso-proof-e","main":"main.js"}\n`);
		writeFileSync(join(E.app, "Contents/Resources/app/main.js"), `const { app, BrowserWindow } = require("electron");\napp.whenReady().then(() => new BrowserWindow({ width: 360, height: 260, title: "Kiso Proof E" }).loadFile(require("path").join(__dirname, "index.html")));\n`);
		// a plain block, no role, that says its mouse downs, its last click count and where it was dragged
		writeFileSync(join(E.app, "Contents/Resources/app/index.html"), `<!doctype html><title>Kiso Proof E</title><body style="margin:0"><p id="n" style="margin:4px;height:22px">pad downs 0 clicks 0 dragged none</p><p style="margin:4px;height:24px"><select id="s"><option>Alpha</option><option>Beta</option></select> <button id="more" aria-haspopup="menu" aria-expanded="false">More</button> <span id="pm" hidden>page menu open</span></p><div id="pad" style="background:#ddd;height:170px"></div><script>
more.addEventListener("click", () => { pm.hidden = !pm.hidden; more.setAttribute("aria-expanded", String(!pm.hidden)); });
let downs = 0, clicks = 0, from = null, dragged = "none";
const show = () => { n.textContent = \`pad downs \${downs} clicks \${clicks} dragged \${dragged}\`; };
pad.addEventListener("mousedown", (e) => { downs++; clicks = e.detail; from = [e.offsetX, e.offsetY]; show(); });
addEventListener("mouseup", (e) => { const r = pad.getBoundingClientRect(), to = [Math.round(e.clientX - r.left), Math.round(e.clientY - r.top)]; if (from && Math.hypot(to[0] - from[0], to[1] - from[1]) > 4) dragged = \`\${from[0]},\${from[1]} to \${to[0]},\${to[1]}\`; from = null; show(); });
</script>\n`);
		sh("plutil", ["-replace", "CFBundleIdentifier", "-string", E.id, join(E.app, "Contents/Info.plist")]);
		sh("plutil", ["-replace", "CFBundleName", "-string", "Kiso Proof E", join(E.app, "Contents/Info.plist")]);
		sh("plutil", ["-replace", "CFBundleDisplayName", "-string", "Kiso Proof E", join(E.app, "Contents/Info.plist")]);
		// Electron's own Info.plist names it a developer tool, which the grant rightly refuses; an Electron app names its own category
		sh("plutil", ["-replace", "LSApplicationCategoryType", "-string", "public.app-category.productivity", join(E.app, "Contents/Info.plist")]);
		sh("codesign", ["--force", "--deep", "--sign", "-", E.app]);
	}
	if (!existsSync(PICTURE)) sh("cp", [join(import.meta.dirname, "../../../web/resources/icon.png"), PICTURE]);
	for (const x of [A, B, C, S, E]) console.log(`${x.app}: cdhash ${/CDHash=(\w+)/.exec(sh("codesign", ["-dv", "--verbose=4", x.app]).stderr)?.[1]}`);
	if (fresh) process.exit(0);
	const cd = /CDHash=(\w+)/.exec(sh("codesign", ["-dv", "--verbose=4", helperOf(sitting)]).stderr)?.[1];
	console.log(`the sitting's Kiso Computer Use: ${helperOf(sitting)}, run from its copy at ${COPY}\ncdhash ${cd} (write it on the sheet: the person grants this one)`);
	process.exit(0);
}
if (process.argv[2] !== "run") throw new Error("computer-mini.mjs pads | setup | run");

// The sitting never ends on a failed row and never leaves the person waiting on something it cannot read: every call answers (an
// error is an answer), each part runs on its own, a row that cannot be judged is "not run" in the verdict, and the app copies are
// stopped on any exit. KISO_SITTING_WAIT_MS shortens the wait for a person's step, to test this path with no grant.
const { check, verdict } = checker("computer-mini");
const notRun = [];
const skip = (label, why) => { console.log(`NOT RUN ${label}: ${why}`); notRun.push(label); };
const WAIT = Number(process.env.KISO_SITTING_WAIT_MS ?? Infinity);
const REHEARSE = process.env.KISO_SITTING_REHEARSE === "1";
const from = Number(process.argv[3] ?? 1);
if (![1, 2, 3].includes(from)) throw new Error("computer-mini.mjs run [1|2|3]");
// what each step saw, kept so that a resumed run reports the whole sitting
const STATE = join(lab, "sitting.json");
const records = existsSync(STATE) && from > 1 ? JSON.parse(readFileSync(STATE, "utf8")) : {};
const keep = () => writeFileSync(STATE, `${JSON.stringify(records, null, "\t")}\n`);
const stamp = () => new Date().toTimeString().slice(0, 8);
// Kiso runs its helper from a copy outside Kiso.app (ADR-0071), made at the first start, before the person's first step
const helper = COPY;
const copies = new Set();
let k;
const stopAll = () => {
	for (const pid of copies) { try { process.kill(pid, "SIGCONT"); } catch {} quit(pid); }
	copies.clear();
	if (k?.pid !== undefined) { try { process.kill(k.pid, "SIGKILL"); } catch {} }
};
process.on("exit", stopAll);
for (const s of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(s, () => { stopAll(); process.exit(130); });
const started = async (app) => { const pid = await launch(app); if (pid !== undefined) copies.add(pid); return pid; };
const call = async (req) => { try { return (await k.call(req)) ?? { ok: false, error: "NO_ANSWER" }; } catch (e) { return { ok: false, error: "CALL_FAILED", why: String(e?.message ?? e).split("\n")[0].slice(0, 160) }; } };
const perms = async () => {
	const s = await call({ call: "status" });
	if (s.ok !== true) throw new Error(`Kiso Computer Use's status is unreadable (${s.error} ${s.why ?? ""})`);
	return { ax: s.accessibility === true, sr: s.screenRecording === true };
};
/** One sentence on the mini's screen, top left, over everything, taking no clicks. */
const SAY = `(globalThis.say = async (t) => {
	let w = globalThis.sayWin;
	if (w === undefined || w.isDestroyed()) {
		w = globalThis.sayWin = new electron.BrowserWindow({ width: 900, height: 64, frame: false, transparent: true, resizable: false, focusable: false, show: false, skipTaskbar: true, hasShadow: false, webPreferences: { sandbox: true, partition: "kiso-sitting" } });
		w.setIgnoreMouseEvents(true);
		w.setAlwaysOnTop(true, "floating");
		w.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
	}
	const a = electron.screen.getPrimaryDisplay().workArea;
	w.setBounds({ x: a.x + 24, y: a.y + 16, width: 900, height: 64 });
	const html = '<body style="margin:0;font:600 17px -apple-system,system-ui;color:#fff"><div style="display:inline-block;background:rgba(20,22,28,.9);border-radius:14px;padding:19px 22px">' + t.replace(/[<&]/g, (c) => (c === "<" ? "&lt;" : "&amp;")) + "</div></body>";
	await w.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(html));
	w.showInactive();
	return 0;
}, 0)`;
let said = 0;
const say = async (n, text) => {
	try {
		await k.main(`globalThis.say(${JSON.stringify(n === 0 ? text : `Step ${n} of 3 \u00b7 ${text}`)})`);
		// a rehearsal keeps a picture of each sentence
		if (REHEARSE) await k.main(`(async () => { await new Promise((r) => setTimeout(r, 300)); process.getBuiltinModule("node:fs").writeFileSync(${JSON.stringify(join(lab, `said-run${from}-${++said}.png`))}, (await globalThis.sayWin.webContents.capturePage()).toPNG()); return 0; })()`);
	} catch {}
};
/** A step of the person's, shown on the mini's screen and seen done by what macOS or the helper shows; one line when it is seen. */
const person = async (n, text, done) => {
	console.log(`\nPERSON (step ${n} of 3): ${text}`);
	await say(n, text);
	let unread = 0, why = "";
	const seen = await waitUntil(async () => {
		try { const d = await done(); unread = 0; return d; } catch (e) { unread += 1; why = String(e?.message ?? e); return unread >= 5; }
	}, WAIT, 1_000);
	if (seen && unread < 5) console.log(`SEEN ${stamp()}: done. ${text}`);
	else console.log(`NOT SEEN ${stamp()}: ${unread >= 5 ? `cannot read it (${why})` : `not seen in ${Math.round(WAIT / 1000)} s`}; going on. ${text}`);
	return seen && unread < 5;
};
const part = async (name, fn) => { try { await fn(); } catch (e) { skip(`${name}, the rest of it`, String(e?.message ?? e).split("\n")[0]); } };
const row = (l, label) => (l?.rows ?? []).find((x) => x.label === label);
const has = (l, text) => (l?.rows ?? []).some((x) => x.value === text || x.label === text);

// telemetry, through the whole sitting
const seenNet = [];
let samples = 0, watching = true;
const watch = (async () => {
	while (watching) {
		const pids = pidsOf("Kiso Computer Use.app/Contents/");
		const s = pids.length === 0 ? "" : sh("lsof", ["-nP", "-i", "-a", "-p", pids.join(",")]).stdout.trim();
		samples += 1;
		if (s !== "") seenNet.push(s);
		await sleep(50);
	}
})();

// the shell's probe, built first: it lists a process's windows (ids and sizes, no titles) and, for Q1, what the shell can read
writeFileSync(join(lab, "probe.swift"), `import AppKit\nlet pid = pid_t(CommandLine.arguments[1])!\nlet list = (CGWindowListCopyWindowInfo([.optionAll], kCGNullWindowID) as? [[String: Any]]) ?? []\nlet own = list.filter { ($0[kCGWindowOwnerPID as String] as? Int32) == pid && ($0[kCGWindowLayer as String] as? Int) == 0 }\nif CommandLine.arguments.count > 2 { print(own.map { w -> String in let b = w[kCGWindowBounds as String] as? [String: Double] ?? [:]; return "\\(w[kCGWindowNumber as String] ?? 0) \\(Int(b["Width"] ?? 0))x\\(Int(b["Height"] ?? 0))" }.joined(separator: ", ")); exit(0) }\nvar ok = 0\nfor _ in 0..<5 {\n  var w: CFTypeRef?\n  if AXUIElementCopyAttributeValue(AXUIElementCreateApplication(pid), kAXWindowsAttribute as CFString, &w) == .success, (w as? [AnyObject])?.isEmpty == false { ok += 1 }\n}\nlet titled = list.filter { ($0[kCGWindowOwnerPID as String] as? Int32) == pid && $0[kCGWindowName as String] != nil }.count\nprint("ax \\(ok)/5 titles \\(titled) capture \\(CGPreflightScreenCaptureAccess())")\n`);
execFileSync("xcrun", ["swiftc", "-O", "-target", "arm64-apple-macos15", "-o", join(lab, "probe"), join(lab, "probe.swift"), "-module-cache-path", join(lab, "mc")]);
const windowsOf = (pid) => (pid === undefined ? "no process" : sh(join(lab, "probe"), [String(pid), "windows"]).stdout.trim() || "none");

mkdirSync(join(lab, "home"), { recursive: true });
const connecting = performance.now();
let linked;
try { k = await startKiso(sitting, join(lab, "home")); linked = await k.helper(); } catch (e) { linked = `Kiso did not start: ${String(e?.message ?? e).split("\n")[0]}`; }
check(linked === "connected", `the sitting's Kiso connects to its Kiso Computer Use (${linked})`);
const connected = Math.round(performance.now() - connecting);
check(connected < 3_000, `connect, every pin checked, in ${connected} ms (under 3 s)`);
await k.main(SAY);

let aPid, bPid, page = { ok: false }, look = { ok: false }, r;
/** A's page, opened again when it fails: said, and tried up to three times. */
const openA = async () => {
	for (let i = 0; i < 3; i++) {
		const p = await call({ call: "open", bundle_id: A.id });
		if (p.ok === true) return p;
		console.log(`SAID: opening A failed (${p.error} ${p.why ?? ""}); opening it again`);
		if (p.error === "NOT_RUNNING") aPid = await started(A.app);
		await sleep(1_000);
	}
	return { ok: false, error: "OPEN_FAILED" };
};
/** A look at A's page; when it fails, said, and the page opened again once. */
const lookA = async (picture = false) => {
	let l = await call({ call: "look", page: page.page, picture });
	if (l.ok !== true) {
		console.log(`SAID: a look failed (${l.error} ${l.why ?? ""}); opening A again`);
		page = await openA();
		l = await call({ call: "look", page: page.page, picture });
	}
	return l;
};

const LIST = { accessibility: "Accessibility", screenRecording: "Screen Recording" };
const AT = (f) => `process.getBuiltinModule("module").createRequire("/")(process.resourcesPath + "/app.asar/dist/computer/${f}")`;
// the guide as Kiso shows it, told to tell what it shows (its card, macOS's question, another page, its end) to the sitting. Only one
// Kiso Computer Use runs for a user (it holds a lock), so the guide speaks through the sitting's own link, started again only when it is
// gone; the guide's close is its own
const GUIDE = `(globalThis.gl = [], globalThis.go = undefined, (async () => {
	const m = ${AT("helper.js")};
	const shared = { call: (r) => globalThis.kc.call(r), close() {}, get closed() { return globalThis.kc.closed; } };
	const connect = async () => {
		const alive = "failed" in globalThis.kc ? undefined : await globalThis.kc.call({ call: "status" }).catch(() => undefined);
		if (alive?.ok !== true) globalThis.kc = await m.startHelper(m.kisoApp(process.execPath));
		return "failed" in globalThis.kc ? globalThis.kc : shared;
	};
	globalThis.go = await ${AT("guide.js")}.guide({ connect, app: m.helperHome(), icon: process.resourcesPath + "/icon.icns", shown: async (state) => void globalThis.gl.push([Date.now(), state]) });
})().catch((e) => { globalThis.go = "threw: " + e.message; }), 0)`;
const settingsWindow = async () => (await call({ call: "settings" })).window ?? undefined;
// the step card: Kiso's one visible window 380 points wide; what it says, read from its page
const CARD = `electron.BrowserWindow.getAllWindows().find((w) => w.isVisible() && w.getBounds().width === 380)`;
const cardSays = () => k.main(`(async () => { const w = ${CARD}; return w ? { bounds: w.getBounds(), page: await w.webContents.executeJavaScript('document.getElementById("page").textContent'), steps: await w.webContents.executeJavaScript('[...document.querySelectorAll("#list li .w")].map((l) => l.textContent)'), tall: await w.webContents.executeJavaScript('document.querySelector("#steps .in").getBoundingClientRect().height') } : null; })()`).catch(() => null);
/** The guide, through to its ticks: Continue pressed, the window moved once (move), and each permission's page and steps as the card
 *  shows them on this system, against place.ts; macOS's question recorded when it came, another page when the card said so. */
const guided = async (n, move) => {
	const seen = [];
	const pull = async () => { const got = (await k.main("globalThis.gl.splice(0)").catch(() => [])) ?? []; seen.push(...got); return got; };
	const outcome = async () => (await k.main("globalThis.go ?? null").catch(() => null)) ?? null;
	const era = await k.main(`${AT("place.js")}.eraOf(process.getSystemVersion())`);
	for (;;) {
		await k.main(GUIDE);
		const shownCard = await person(n, "Press Continue on Kiso's card.", async () => {
			if (REHEARSE) await k.main(`(electron.BrowserWindow.getAllWindows().find((w) => w.isVisible() && w.getBounds().width === 460)?.webContents.executeJavaScript('document.getElementById("go").click()'), 0)`);
			await pull();
			return seen.some(([, x]) => x.startsWith("steps-") || x.startsWith("question-")) || (await outcome()) !== null;
		});
		const out = await outcome();
		if (out === "not_now") { console.log(`SEEN ${stamp()}: Not now was pressed; the card again`); continue; }
		if (out !== null || !shownCard) { console.log(`SEEN ${stamp()}: the guide ended before its step card (${out ?? "no card seen"})`); break; }
		for (const step of ["accessibility", "screenRecording"]) {
			const on = async () => (await perms())[step === "accessibility" ? "ax" : "sr"];
			if (await on()) continue;
			const want = await k.main(`${AT("place.js")}.stepsFor(${JSON.stringify(step)}, ${JSON.stringify(era)})`);
			const page = { question: false, away: false, card: null };
			const allowed = await person(n, `Follow the steps on Kiso's card for ${LIST[step]}.`, async () => {
				for (const [, x] of await pull()) { if (x === `question-${step}`) page.question = true; if (x === `away-${step}`) page.away = true; }
				page.card ??= await cardSays();
				return on();
			});
			records[`step ${n}, ${LIST[step]}`] = page;
			keep();
			console.log(`MEASURE ${LIST[step]}: ${allowed ? "allowed" : "not allowed"} by the card's steps${page.question ? ", after macOS's question" : ""}${page.away ? "; the card said another page was open" : ""}`);
			check(page.card !== null && page.card.page === want.page && JSON.stringify(page.card.steps) === JSON.stringify(want.steps), `${LIST[step]}: the card names the page and the steps of this system (${era}): ${JSON.stringify(page.card)}`);
			check(allowed, `${LIST[step]} allowed by following the card`);
			if (move && step === "accessibility") {
				const first = await settingsWindow();
				const moved = first !== undefined && (await person(n, "Move the System Settings window a little.", async () => { const w = await settingsWindow(); return w !== undefined && Math.hypot(w.x - first.x, w.y - first.y) > 20; }));
				if (moved) {
					await sleep(1_000);
					const w = await settingsWindow(), c = await cardSays();
					const r = c && (await k.main(`(() => { const w = ${JSON.stringify(w)}; return ${AT("place.js")}.cardPlace(w, electron.screen.getDisplayMatching(w).workArea, ${JSON.stringify({ width: 380, height: 0 })}); })()`));
					check(c !== null && r !== null && Math.abs(c.bounds.x - r.x) <= 1, `the card followed the moved window to its place (${JSON.stringify({ card: c?.bounds, want: r })})`);
					records.moved = { card: c?.bounds, want: r };
				} else skip("the card follows a moved window", "no move seen");
			}
		}
		const ended = await waitUntil(async () => (await outcome()) !== null, 10_000);
		check(ended && (await outcome()) === "done", `the guide ends with both ticks (${await outcome()})`);
		return;
	}
};

// 1. the two permissions, with the guide; then a look, a click and a set, judged by the test app's own window
if (from === 1) {
	const firstPid = pidsOf(`${COPY}/Contents/MacOS/Kiso Computer Use`)[0];
	await guided(1, true);
	const p = await perms().catch(() => ({ ax: false, sr: false }));
	const kisoScreen = await k.main(`electron.systemPreferences.getMediaAccessStatus("screen")`).catch(() => "unread");
	check(p.sr && kisoScreen !== "granted", `Screen Recording is Kiso Computer Use's, not Kiso's (Kiso Computer Use ${p.sr}, Kiso ${kisoScreen})`);
	records.charged = { kisoComputer: p.sr, kiso: kisoScreen };
	// the helper started before the grants: does it see windows, or does it need starting again?
	if (!p.ax || !p.sr) skip("Screen Recording with no restart", "not both allowed");
	else if (!pidsOf(`${COPY}/Contents/MacOS/Kiso Computer Use`).includes(firstPid)) {
		console.log("MEASURE Screen Recording: macOS ended the helper started before the grant (Quit & Reopen); started again");
		records.restart = "macOS ended it";
		try { await k.close(); } catch {}
		await k.helper();
	} else {
		aPid = await started(A.app);
		await call({ call: "grant", bundle_id: A.id, level: "use", adhoc: true });
		page = await openA();
		const l = await call({ call: "look", page: page.page, picture: true });
		const pictured = (l.images ?? []).length === 1;
		console.log(`MEASURE Screen Recording: the helper started before the grant ${pictured ? "sees windows, with no restart" : `does not see them (${l.picture?.why ?? l.error}); started again`}`);
		records.restart = pictured ? "not needed" : "needed";
		if (!pictured) {
			try { await k.close(); } catch {}
			quit(firstPid, "SIGTERM");
			await k.helper();
		}
	}
	keep();
	if (!p.ax || !p.sr) skip("the rows that need both permissions", "Kiso Computer Use does not hold both");
	else {
		await part("look, click, set and type", async () => {
			aPid ??= await started(A.app);
			r = await call({ call: "grant", bundle_id: A.id, level: "use", adhoc: true });
			check(r.ok === true && r.level === "use", `test app A granted (${r.error ?? r.level})`);
			page = await openA();
			check(page.ok === true && typeof page.page === "number", `A's window opened as a page (${page.error ?? page.page})`);
			look = await lookA(true);
			check(look.ok === true && row(look, "Press") !== undefined && (look.images ?? []).length === 1, `a look: ${look.elements} controls, the Press button among them, and one picture (${look.error ?? look.picture?.why ?? "ok"})`);
			check(row(look, "Password")?.value === "<hidden>" && row(look, "Password")?.password === true, "the password field is marked, its value hidden");
			r = await call({ call: "click", page: page.page, snapshot: look.snapshot, target: row(look, "Press")?.element_index });
			look = await lookA();
			check(r.ok === true && has(look, "pressed 1"), `a click on Press lands, as the app's own label says (${r.route ?? r.error})`);
			r = await call({ call: "set", page: page.page, snapshot: look.snapshot, target: row(look, "Name")?.element_index, value: "Ada \u57fa\u7840" });
			look = await lookA();
			check(r.ok === true && row(look, "Name")?.value === "Ada \u57fa\u7840", `set writes Latin and Chinese into the name field (${r.route ?? r.error})`);
			r = await call({ call: "set", page: page.page, snapshot: look.snapshot, target: row(look, "Password")?.element_index, value: "secret" });
			check(r.error === "REFUSED" && r.why === "password_field", `set into the password field: refused (${r.why ?? r.error})`);
			r = await call({ call: "click", page: page.page, snapshot: "s-old", target: 1 });
			check(r.error === "STALE_SNAPSHOT", `an action on a snapshot that is not the latest: ${r.error}`);
			// type: 250 characters (graphemes, as the engine counts) in chunks, Chinese and an emoji among them, judged by the field's value
			look = await lookA();
			const long = [...new Intl.Segmenter().segment("Ada \u57fa\u7840 \u{1F468}\u200D\u{1F469} ".repeat(40))].slice(0, 250).map((g) => g.segment).join("");
			r = await call({ call: "set", page: page.page, snapshot: look.snapshot, target: row(look, "Name")?.element_index, value: "" });
			look = await lookA();
			r = await call({ call: "type", page: page.page, snapshot: look.snapshot, target: row(look, "Name")?.element_index, text: long });
			look = await lookA();
			check(r.ok === true && r.undo_steps > 1 && row(look, "Name")?.value === long, `type: 250 characters in ${r.undo_steps} chunks, the field holds them all (${r.error ?? r.route})`);
			// stop while a long type runs: what went in is said, and is what the field holds
			r = await call({ call: "set", page: page.page, snapshot: look.snapshot, target: row(look, "Name")?.element_index, value: "" });
			look = await lookA();
			const typing = call({ call: "type", page: page.page, snapshot: look.snapshot, target: row(look, "Name")?.element_index, text: "x".repeat(10_000) });
			await sleep(20);
			const stopped = await call({ call: "stop" });
			r = await typing;
			look = await lookA();
			// a look shows at most 500 characters of a value, and says how long it is
			const name = row(look, "Name"), held = name?.value_cut === true ? name.value_length : (name?.value ?? "").length;
			if (r.ok === true) skip("stop during a type", `the type of 10,000 ended before the stop came (${held} in the field)`);
			else check(r.error === "STOPPED" && r.confirmed < 10_000 && held === r.confirmed, `stop during a type of 10,000: ${r.confirmed} went in, the field holds ${held} (${r.error}, ${stopped.cancelled} cancelled)`);
			r = await call({ call: "type", page: page.page, snapshot: look.snapshot, target: row(look, "Password")?.element_index, text: "secret" });
			check(r.error === "REFUSED" && r.why === "password_field", `type into the password field: refused (${r.why ?? r.error})`);
		});
		// keys and one hung app: test app B is stopped (SIGSTOP, our own pid), so it never answers. An app that does not answer may be one
		// macOS left out of a per-app grant, so every key in A is refused and B named; once B answers again, keys go as before
		await part("keys with one hung app", async () => {
			const hungPid = await started(B.app);
			if (hungPid === undefined) return skip("keys with one hung app", "test app B did not start");
			await sleep(1_000);
			process.kill(hungPid, "SIGSTOP");
			const tried = [];
			const hangStart = performance.now();
			try {
				while (performance.now() - hangStart < 6_000) {
					look = await lookA();
					const p = await call({ call: "press", page: page.page, snapshot: look.snapshot, target: row(look, "Name")?.element_index, key: "right" });
					tried.push(`${p.ok === true ? "sent" : p.why ?? p.error}${(p.apps_unknown ?? []).length ? `(${p.apps_unknown.join(",")})` : ""}`);
					await sleep(500);
				}
			} finally { process.kill(hungPid, "SIGCONT"); }
			const resumed = performance.now();
			let back = -1;
			while (performance.now() - resumed < 5_000) {
				look = await lookA();
				const p = await call({ call: "press", page: page.page, snapshot: look.snapshot, target: row(look, "Name")?.element_index, key: "right" });
				if (p.ok === true) { back = Math.round(performance.now() - resumed); break; }
				await sleep(100);
			}
			const sent = tried.filter((t) => t.startsWith("sent")).length;
			console.log(`MEASURE keys with one hung app: ${sent} of ${tried.length} presses over 6 s sent [${[...new Set(tried)].join("; ")}]; ${back} ms to the first after it resumed`);
			check(sent === 0 && tried.every((t) => t.startsWith("keys_unprovable") && t.includes("Kiso Proof B")), `with one hung app, no key goes, and B is named as unknown (${[...new Set(tried)].join("; ")})`);
			check(back >= 0 && back < 2_000, `and after it resumes, keys go as before (${back} ms)`);
			quit(hungPid);
			copies.delete(hungPid);
			await waitUntil(() => !pidsOf(`${B.app}/Contents/MacOS/t`).includes(hungPid), 5_000);
		});
		await part("press, a sheet, a window, a modal alert", async () => {
			// press: focus proven first. Then the password field is focused: Secure Input is on only for the active app's, and A runs in the
			// background, so a key aimed at the name field is either refused for Secure Input or sent after focus is moved back and proven
			look = await lookA();
			r = await call({ call: "press", page: page.page, snapshot: look.snapshot, target: row(look, "Name")?.element_index, key: "tab" });
			check(r.ok === true && r.focus === "proven", `press Tab in the name field: sent with focus proven (${r.error ?? r.why ?? r.route})`);
			look = await lookA();
			r = await call({ call: "press", page: page.page, snapshot: look.snapshot, target: row(look, "Name")?.element_index, key: "tab" });
			check((r.error === "REFUSED" && r.why === "secure_input") || (r.ok === true && r.focus === "proven"), `with the password field focused, a key for the name field: refused for Secure Input, or sent with focus moved back and proven (${r.why ?? r.error ?? r.focus})`);
			look = await lookA();
			r = await call({ call: "press", page: page.page, snapshot: look.snapshot, target: row(look, "Password")?.element_index, key: "tab" });
			check(r.error === "REFUSED" && r.why === "password_field", `a key aimed at the password field: refused (${r.why ?? r.error})`);
			// a button in a sheet: what is its window, and does a click reach it?
			look = await lookA();
			r = await call({ call: "click", page: page.page, snapshot: look.snapshot, target: row(look, "Sheet")?.element_index });
			await sleep(500);
			look = await lookA();
			const inSheet = row(look, "In sheet");
			r = inSheet === undefined ? { error: "NOT_IN_OUTLINE" } : await call({ call: "click", page: page.page, snapshot: look.snapshot, target: inSheet.element_index });
			look = await lookA();
			const sheetLanded = has(look, "sheet pressed");
			check(sheetLanded || (r.error === "STALE_SNAPSHOT" && r.why === "window_changed"), `a button in a sheet: ${sheetLanded ? "its window is the page's, and the click lands" : `refused, never a click elsewhere (${r.error} ${r.why ?? ""})`}`);
			console.log(`OBSERVED the sheet's button: in the outline ${inSheet !== undefined}, click ${r.ok === true ? "ok" : `${r.error} ${r.why ?? ""}`}`);
			// a button that closes its own window: after the press its element is gone, so the answer is ok or uncertain, never a plain
			// error. A runs in the background, so the page opened may be its first window: then the row is not run, not failed
			look = await lookA();
			r = await call({ call: "click", page: page.page, snapshot: look.snapshot, target: row(look, "Window")?.element_index });
			await sleep(500);
			const second = await call({ call: "open", bundle_id: A.id });
			const look2 = second.ok === true ? await call({ call: "look", page: second.page, picture: false }) : second;
			if (row(look2, "Close") === undefined) {
				skip("a button that closes its own window", `Close is not in the page opened (window ${second.window_id ?? second.error}, the first page's ${page.window_id ?? "?"}; A's windows: ${windowsOf(aPid)})`);
			} else {
				r = await call({ call: "click", page: second.page, snapshot: look2.snapshot, target: row(look2, "Close").element_index });
				check(r.ok === true || r.result === "uncertain", `a button that closes its own window: ok or uncertain (${r.ok === true ? "ok" : `${r.error} ${r.result ?? ""}`})`);
			}
			if (second.ok === true) await call({ call: "close", page: second.page });
			// a press that opens a modal alert: does AXPress return, and what is answered?
			look = await lookA();
			const pressed = performance.now();
			r = await call({ call: "click", page: page.page, snapshot: look.snapshot, target: row(look, "Modal")?.element_index });
			const took = Math.round(performance.now() - pressed);
			check(r.ok === true || r.result === "uncertain", `a press that opens a modal alert answers ok or uncertain, never not_sent (${r.ok === true ? "ok" : r.result ?? r.error} in ${took} ms)`);
			await sleep(3_500);
			look = await lookA();
			check(has(look, "modal ended"), "and the alert was shown: the app says it ended");
		});
		await part("the shell, and no target", async () => {
			// Q1: the shell, which holds no permission, reads nothing of A while the helper holds both
			r = sh(join(lab, "probe"), [String(aPid ?? 0)]);
			check(/^ax 0\/5 titles 0 capture false/.test(r.stdout), `from the shell: no Accessibility, no window titles, no capture (${r.stdout.trim()})`);
			r = await call({ call: "type", page: page.page, snapshot: "s", text: "untargeted" });
			check(r.error === "NO_TARGET", `type with no target: ${r.error}`);
		});
		// E3: right and double click, a point, a drag. Points and right clicks go only with a proof's flags (they answer NOT_BUILT to
		// the model's tool until this sitting has shown them); a point is in the picture's own pixels. The front app as macOS's own
		// lsappinfo says it (no permission), before and after
		// by bundle id, not name: names are localized (the mini's Preview is not called Preview)
		const front = () => /bundleID="([^"]*)"/.exec(sh("lsappinfo", ["info", sh("lsappinfo", ["front"]).stdout.trim()]).stdout)?.[1] ?? "unread";
		// a macOS message in front (UserNotificationCenter) covers the test windows, so every point would be refused as covered and
		// prove nothing: no point row starts until the person has closed it, and the screen says so
		const clear = async () => {
			if (front() !== "com.apple.UserNotificationCenter") return;
			await person(1, "A macOS message is in front of the test windows: read it to us, then close it.", async () => front() !== "com.apple.UserNotificationCenter");
			await say(1, "Hands off the mouse and keyboard again, please.");
			await sleep(1_000);
		};
		await clear();
		await part("right and double click, a point, a drag", async () => {
			const pressed = (l) => Number(/pressed (\d+)/.exec((l?.rows ?? []).map((x) => `${x.label} ${x.value}`).join(" "))?.[1] ?? -1);
			const was = front();
			look = await lookA(true);
			const px = (l) => (l.images?.[0]?.width ?? 0) / Math.max(1, l.window_size?.[0] ?? 1);
			r = await call({ call: "click", page: page.page, snapshot: look.snapshot, target: row(look, "Name")?.element_index, button: "right" });
			check(r.error === "NOT_BUILT" && r.why === "menus_not_proven", `a right click from the model's tool: not yet (${r.error} ${r.why})`);
			const first = await call({ call: "click", page: page.page, snapshot: look.snapshot, target: row(look, "Name")?.element_index, button: "right", proof: ["menu"] });
			r = await call({ call: "click", page: page.page, snapshot: look.snapshot, target: row(look, "Name")?.element_index, button: "right", proof: ["menu"] });
			// a closed menu's element answers its role for seconds: the second right click is not refused for a menu that stands
			check(first.why !== "menu_open" && r.why !== "menu_open", `a right click just after one: not refused as a menu standing (${first.why ?? first.effect}, ${r.why ?? r.effect})`);
			records["right click, A's name field"] = { route: r.route, effect: r.effect ?? r.error, menu_open_ms: r.menu_open_ms, menu_closed: r.menu_closed, items: (r.menu_items ?? []).length };
			console.log(`MEASURE the right click by events (${r.route}): the menu was open ${r.menu_open_ms} ms`);
			check(r.ok === true && (r.menu_items ?? []).length > 0 && r.menu_closed === true && front() === was, `a right click on the name field reads its menu and closes it again, read back closed (${r.route} ${r.error ?? r.effect}, ${(r.menu_items ?? []).length} items)`);
			const sub = (r.menu_items ?? []).find((x) => x.refused === "has_submenu");
			if (sub) {
				r = await call({ call: "click", page: page.page, snapshot: look.snapshot, target: row(look, "Name")?.element_index, button: "right", item: sub.name, proof: ["menu"] });
				check(r.why === "has_submenu" && r.menu_closed === true, `an item with a menu of its own (${sub.name}) is refused by place, and the menu closed (${r.why ?? r.error})`);
			} else skip("an item with a menu of its own", "the field's menu has none");
			look = await lookA(true);
			const before = pressed(look);
			r = await call({ call: "click", page: page.page, snapshot: look.snapshot, target: row(look, "Press")?.element_index, count: 2, proof: ["events"] });
			await sleep(500);
			look = await lookA(true);
			console.log(`MEASURE a double click on Press, as events to A in the background: ${r.route} ${r.error ?? r.effect} ${r.why ?? ""}; A says pressed ${before} then ${pressed(look)}`);
			check(r.error !== "FRONT_APP_CHANGED" && front() === was, `and the front app stays ${was} (now ${front()})`);
			const press = row(look, "Press"), k2 = px(look);
			r = await call({ call: "click", page: page.page, snapshot: look.snapshot, x: (press.frame[0] + press.frame[2] / 2) * k2, y: (press.frame[1] + press.frame[3] / 2) * k2, proof: ["events"] });
			check(r.why === "use_element" && r.element_index === press.element_index, `a point on the Press button, in the picture's pixels: use it by its index (${r.why ?? r.error} ${r.element_index})`);
			const [w, h] = look.window_size ?? [0, 0];
			r = await call({ call: "click", page: page.page, snapshot: look.snapshot, x: (w - 6) * k2, y: (h - 6) * k2 });
			check(r.error === "NOT_BUILT" && r.why === "events_not_proven", `a point from the model's tool: not yet (${r.error} ${r.why})`);
			r = await call({ call: "click", page: page.page, snapshot: look.snapshot, x: (w - 6) * k2, y: (h - 6) * k2, proof: ["events"] });
			check(r.ok === true && r.route === "event_to_pid" && front() === was, `a point on the window's bare corner goes as events, the front app unmoved (${r.error ?? r.result} ${r.why ?? ""})`);
			r = await call({ call: "drag", page: page.page, snapshot: look.snapshot, from: { x: (w - 30) * k2, y: (h - 6) * k2 }, to: { x: (w - 6) * k2, y: (h - 6) * k2 }, proof: ["events"] });
			check(r.ok === true && r.effect === "dragged" && front() === was, `a drag along the bare edge goes as events (${r.error ?? r.effect} ${r.why ?? ""})`);
			r = await call({ call: "click", page: page.page, snapshot: look.snapshot, x: (press.frame[0] + 2) * k2, y: (press.frame[1] - 8) * k2, proof: ["events"] });
			console.log(`MEASURE a point just above Press, after the clicks changed its counter nearby: ${r.error ?? r.result} ${r.why ?? ""} ${r.changed ?? ""}`);
			look = await lookA(false);
			r = await call({ call: "click", page: page.page, snapshot: look.snapshot, x: (w - 6) * k2, y: (h - 6) * k2, proof: ["events"] });
			check(r.why === "no_picture", `a point against a look with no picture: refused (${r.why ?? r.error})`);
		});
		await say(1, "Hands off the mouse and keyboard for about three minutes.");
		// Whether a point LANDS in an app in the background: the pads say in their own labels what reached them (a click, a double
		// click, a drag), read by a look. If points do not land, they stay off, and this says why
		// an app these rows started is stopped again by its pid at the end; one that was running already is left as it was
		const BINS = [`${C.app}/Contents/MacOS/t`, `${S.app}/Contents/MacOS/t`, `${E.app}/Contents/MacOS/Electron`, "/Applications/Numbers.app/Contents/MacOS/Numbers", "/System/Applications/Preview.app/Contents/MacOS/Preview"];
		const had = BINS.flatMap((b) => pidsOf(b));
		const text = (l) => (l?.rows ?? []).map((x) => `${x.label ?? ""} ${x.value ?? ""}`);
		const bring = async (id, start) => {
			start();
			await sleep(4_000);
			if (front() === id) { sh("open", ["-a", "Finder"]); await sleep(1_000); }
			await call({ call: "grant", bundle_id: id, level: "use", adhoc: true });
			for (let i = 0; i < 5; i++) { const p = await call({ call: "open", bundle_id: id }); if (p.ok === true) return p; await sleep(1_000); }
			return { ok: false };
		};
		const pads = [
			["AppKit", C, [["left", 90, 155], ["right", 270, 155]]],
			["SwiftUI", S, [["pad", 180, 145]]],
			["Electron", E, [["pad", 180, 130]]],
		];
		for (const [kind, app, spots] of pads) {
			await part(`points land, ${kind}`, async () => {
				await clear();
				const p = await bring(app.id, () => sh("open", ["-g", app.app]));
				if (p.ok !== true) return skip(`points land, ${kind}`, "the page did not open");
				const was = front();
				for (const [side, x, y0] of spots) {
					const said = (l) => text(l).find((t) => t.includes(`${side} downs`)) ?? "unread";
					const downs = (l) => Number(/downs (\d+)/.exec(said(l))?.[1] ?? -1);
					let l = await call({ call: "look", page: p.page, picture: true });
					const [, h] = l.window_size ?? [0, 0];
					const k3 = (l.images?.[0]?.width ?? 0) / Math.max(1, l.window_size?.[0] ?? 1), y = h - 260 + y0;   // under the title bar
					const at = (dx = 0) => ({ x: (x + dx) * k3, y: y * k3 });
					const seen = { before: said(l) };
					const before = downs(l);
					seen.click = (await call({ call: "click", page: p.page, snapshot: l.snapshot, ...at(), proof: ["events"] })).error ?? "sent";
					await sleep(400);
					l = await call({ call: "look", page: p.page, picture: true });
					seen.after_click = said(l);
					seen.double = (await call({ call: "click", page: p.page, snapshot: l.snapshot, ...at(), count: 2, proof: ["events"] })).error ?? "sent";
					await sleep(400);
					l = await call({ call: "look", page: p.page, picture: true });
					seen.after_double = said(l);
					seen.drag = (await call({ call: "drag", page: p.page, snapshot: l.snapshot, from: at(-40), to: at(40), proof: ["events"] })).error ?? "sent";
					await sleep(400);
					l = await call({ call: "look", page: p.page, picture: true });
					seen.after_drag = said(l);
					records[`points land, ${kind} ${side}`] = seen;
					console.log(`MEASURE ${kind} ${side}, in the background: ${JSON.stringify(seen)}`);
					check(downs({ rows: [{ label: seen.after_click }] }) === before + 1, `${kind} ${side}: a click at a point lands in the background (${seen.before} → ${seen.after_click})`);
					if (kind !== "SwiftUI") check(/clicks 2/.test(seen.after_double), `${kind} ${side}: a double click lands, counted as two (${seen.after_double})`);
					check(!/dragged none/.test(seen.after_drag), `${kind} ${side}: a drag lands, from where to where (${seen.after_drag})`);
				}
				check(front() === was, `${kind}: the front app stayed ${was} throughout (${front()})`);
				await call({ call: "close", page: p.page });
			});
			await call({ call: "revoke", bundle_id: app.id });
		}
		// Numbers: a cell clicked by a point, and whether its selection moved, read from the look before and after
		await part("points land, Numbers", async () => {
			const p = await bring("com.apple.iWork.Numbers", () => sh("open", ["-g", "-a", "Numbers", CELLS]));
			if (p.ok !== true) return skip("points land, Numbers", "the page did not open");
			let l = await call({ call: "look", page: p.page, picture: true });
			const k4 = (l.images?.[0]?.width ?? 0) / Math.max(1, l.window_size?.[0] ?? 1);
			const cell = (l.rows ?? []).find((x) => `${x.label ?? ""} ${x.value ?? ""}`.includes("r5c3"));
			if (!cell) return skip("points land, Numbers", `no cell r5c3 in the look (${(l.rows ?? []).length} rows)`);
			const before = text(l);
			const c = await call({ call: "click", page: p.page, snapshot: l.snapshot, x: (cell.frame[0] + cell.frame[2] / 2) * k4, y: (cell.frame[1] + cell.frame[3] / 2) * k4, proof: ["events"] });
			await sleep(600);
			l = await call({ call: "look", page: p.page, picture: true });
			const moved = text(l).filter((t, i) => t !== before[i]).slice(0, 6);
			records["points land, Numbers"] = { click: c.error ?? c.result, why: c.why, changed: moved };
			console.log(`MEASURE Numbers, a point on cell r5c3: ${c.error ?? c.result} ${c.why ?? ""}; rows that changed: ${JSON.stringify(moved)}`);
			check(c.why === "use_element" || moved.length > 0, `Numbers: a point on a cell moves the selection, or names the cell to use (${c.why ?? c.error ?? "sent"}, ${moved.length} rows changed)`);
			await call({ call: "close", page: p.page });
		});
		await call({ call: "revoke", bundle_id: "com.apple.iWork.Numbers" });
		// E3's front-app rows: at least 20 posted events into each kind of app, with another app in front. 0 changes in all of them
		// turns points on (with detect-and-undo as the net); one or more turns them on only for the apps that had none. Putting the
		// person's app back is itself an activation: how long theirs was away is recorded
		const kinds = [
			["AppKit", C.id, "Kiso Proof C", () => sh("open", ["-g", C.app])],
			["SwiftUI", S.id, "Kiso Proof S", () => sh("open", ["-g", S.app])],
			["Electron", E.id, "Kiso Proof E", () => sh("open", ["-g", E.app])],
			["Numbers", "com.apple.iWork.Numbers", "Numbers", () => sh("open", ["-g", "-a", "Numbers", CELLS])],
			["Preview", "com.apple.Preview", "Preview", () => sh("open", ["-g", "-a", "Preview", PICTURE])],
		];
		for (const [kind, id, name, start] of kinds) {
			await part(`the front app, ${kind}`, async () => {
				await clear();
				start();
				await sleep(4_000);
				if (front() === id) { sh("open", ["-a", "Finder"]); await sleep(1_000); }
				const was = front();
				await call({ call: "grant", bundle_id: id, level: "use", adhoc: true });
				let p = { ok: false };
				for (let i = 0; i < 5 && p.ok !== true; i++) { p = await call({ call: "open", bundle_id: id }); if (p.ok !== true) await sleep(1_000); }
				if (p.ok !== true) return skip(`the front app, ${kind}`, `open: ${p.error} ${p.why ?? ""}`);
				const seen = { kind, before: was, sent: 0, changes: 0, away_ms: [], refused: {}, other: [] };
				let l = await call({ call: "look", page: p.page, picture: true }), at = 0;
				const [w, h] = l.window_size ?? [0, 0];
				const spots = [[w - 6, h - 6], [w / 2, h - 6], [6, h - 6], [w - 6, h / 2], [w / 2, h / 2]];
				for (let i = 0; i < 40 && seen.sent < 20 && at < spots.length; i++) {
					const s2 = (l.images?.[0]?.width ?? 0) / Math.max(1, l.window_size?.[0] ?? 1);
					const c = await call({ call: "click", page: p.page, snapshot: l.snapshot, x: spots[at][0] * s2, y: spots[at][1] * s2, proof: ["events"] });
					if (c.ok === true) seen.sent += 2;
					else if (c.error === "FRONT_APP_CHANGED") { seen.changes++; seen.away_ms.push(c.away_ms); break; }
					else {
						seen.refused[c.why ?? c.error] = (seen.refused[c.why ?? c.error] ?? 0) + 1;
						if (c.error === "STALE_SNAPSHOT") l = await call({ call: "look", page: p.page, picture: true });
						else at++;
					}
					if (front() !== was) { seen.changes++; seen.other.push(front()); break; }
				}
				seen.after = front();
				records[`front app, ${kind}`] = seen;
				console.log(`MEASURE ${kind}: ${seen.sent} events sent, ${seen.changes} front-app changes, away ${seen.away_ms.join(", ") || "-"} ms, refused ${JSON.stringify(seen.refused)}`);
				check(seen.sent >= 20 && seen.changes === 0, `${kind}: ${seen.sent} posted events with ${was} in front, and it stayed in front (${seen.after})`);
				await call({ call: "close", page: p.page });
			});
			await call({ call: "revoke", bundle_id: id });
		}
		// pop-ups in a web page read alike (computer-compare, 2027-01-01): the window tells a <select> from the page's own menu
		await part("pop-ups in a web page, Electron", async () => {
			await clear();
			sh("open", ["-g", E.app]);
			await sleep(4_000);
			if (front() === E.id) { sh("open", ["-a", "Finder"]); await sleep(1_000); }
			await call({ call: "grant", bundle_id: E.id, level: "use", adhoc: true });
			let p = { ok: false };
			for (let i = 0; i < 5 && p.ok !== true; i++) { p = await call({ call: "open", bundle_id: E.id }); if (p.ok !== true) await sleep(1_000); }
			if (p.ok !== true) return skip("pop-ups in a web page", `open: ${p.error} ${p.why ?? ""}`);
			let l = await call({ call: "look", page: p.page });
			const pops = (l.rows ?? []).filter((x) => x.role === "AXPopUpButton"), sel = pops.find((x) => x.value === "Alpha"), more = pops.find((x) => x.label === "More");
			if (!sel || !more) return skip("pop-ups in a web page", `the look has no <select> or More (${JSON.stringify(pops.map((x) => [x.label, x.value]))})`);
			r = await call({ call: "click", page: p.page, snapshot: l.snapshot, target: sel.element_index });
			await sleep(500);
			const left = windowsOf(pidsOf(`${E.app}/Contents/MacOS/Electron`)[0]);
			records["web <select>, a click"] = { error: r.error, why: r.why, menu_closed: r.menu_closed, windows_after: left };
			check(r.error === "NO_ROUTE" && r.why === "events_not_proven" && r.menu_closed === true && r.result === undefined, `a <select>: refused once its window showed, closed again by a second press (${r.error ?? r.effect} ${r.why ?? ""}, closed ${r.menu_closed}; windows after: ${left})`);
			l = await call({ call: "look", page: p.page });
			check(has(l, "Alpha") && !has(l, "Beta"), "and nothing was chosen: it still says Alpha");
			const again = await call({ call: "click", page: p.page, snapshot: l.snapshot, target: (l.rows ?? []).find((x) => x.role === "AXPopUpButton" && x.value === "Alpha")?.element_index });
			check(again.error === "NO_ROUTE" && again.result === "not_sent", `the next step on it: refused without opening (${again.error ?? again.effect} ${again.result ?? ""})`);
			r = await call({ call: "click", page: p.page, snapshot: l.snapshot, target: (l.rows ?? []).find((x) => x.role === "AXPopUpButton" && x.label === "More")?.element_index });
			await sleep(500);
			l = await call({ call: "look", page: p.page });
			records["web menu button, a click"] = { ok: r.ok, effect: r.effect ?? r.error, why: r.why, page_menu: has(l, "page menu open") };
			check(r.ok === true && has(l, "page menu open"), `a page's own menu button (aria-haspopup): the click's own answer, its menu open in the page (${r.error ?? r.effect} ${r.why ?? ""})`);
			await call({ call: "close", page: p.page });
			await call({ call: "revoke", bundle_id: E.id });
		});
		for (const pid of BINS.flatMap((b) => pidsOf(b))) if (!had.includes(pid)) quit(pid);
		// The overlay over a held page, drawn by the real Kiso Computer Use, hands-off (the lead's ruling, 2026-12-29): the window list
		// (read with no permission) shows its panels; the look's picture is saved for review; Show brings the held app forward and
		// never Kiso Computer Use; the held app quit takes the overlay away and main hears "gone". Kiso Computer Use is never the front app.
		// Take over and a real password prompt are not here: the overlay's own proof and checks hold them, and a real prompt is
		// recorded only if macOS asks by itself
		await part("the overlay over a held page", async () => {
			// the sitting's link is its own (startHelper), not main's through hold.ts, and the helper tells only its one client: listen on it
			await k.main("(globalThis.kcHeard = [], globalThis.kc.heard = (e) => globalThis.kcHeard.push(e), 0)");
			const ours = () => JSON.parse(sh("osascript", ["-l", "JavaScript", "-e", `ObjC.import("CoreGraphics"); JSON.stringify(ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo($.kCGWindowListOptionOnScreenOnly, $.kCGNullWindowID))).filter((w) => w.kCGWindowOwnerName === "Kiso Computer Use" || w.kCGWindowOwnerName === "SecurityAgent").map((w) => [w.kCGWindowOwnerName, w.kCGWindowBounds]))`]).stdout || "[]");
			let frontSeen = new Set(), polling = true;
			const poll = (async () => { while (polling) { frontSeen.add(front()); await sleep(100); } })();
			page = await openA();
			look = await lookA(true);
			await sleep(500);
			const panels = ours();
			records["overlay, windows while held"] = panels;
			check(panels.some(([o]) => o === "Kiso Computer Use"), `while A is held, Kiso Computer Use's panels are on screen (${JSON.stringify(panels)})`);
			if (look.images?.[0]?.data) {
				writeFileSync(join(lab, "overlay-held-look.png"), Buffer.from(look.images[0].data, "base64"));
				console.log(`MEASURE the look's picture of A while held, for review of edge and bar: ${join(lab, "overlay-held-look.png")}`);
			}
			if (panels.some(([o]) => o === "SecurityAgent")) console.log("MEASURE macOS asks for a password by itself now: see whether the overlay stood aside above");
			r = await call({ call: "overlay", page: page.page, show: true });
			await sleep(1_000);
			check(r.ok === true && front() === A.id, `Show brings the held app forward (${r.error ?? "ok"}, front ${front()})`);
			check((await call({ call: "overlay", conversation: "another", page: page.page, show: true })).error === "NOT_ALLOWED", "and only for the conversation that opened the page");
			// the end of a run is a stop: a page the model held loses its marks (nobody works there); an act before a look is refused
			// LOOK_FIRST, and the look puts the marks back before anything is done
			look = await lookA(false);
			const held = ours().some(([o]) => o === "Kiso Computer Use");
			await call({ call: "stop" });
			await sleep(800);
			const ended = ours().some(([o]) => o === "Kiso Computer Use");
			r = await call({ call: "click", page: page.page, snapshot: look.snapshot, target: row(look, "Press")?.element_index });
			check(held && !ended && r.error === "LOOK_FIRST", `after a run's stop the marks are gone, and an act before a look is refused (${held} then ${ended}, ${r.error ?? r.effect})`);
			look = await lookA(false);
			await sleep(300);
			const back = ours().some(([o]) => o === "Kiso Computer Use");
			r = await call({ call: "click", page: page.page, snapshot: look.snapshot, target: row(look, "Press")?.element_index });
			check(back && r.ok === true, `a look puts the marks back, then the act goes (${back}, ${r.error ?? r.effect})`);
			quit(aPid);
			aPid = undefined;
			await sleep(1_500);
			const gone = await k.main(`globalThis.kcHeard.filter((e) => e.event === "gone")`);
			const after = ours();
			check(gone.some((e) => e.page === page.page) && !after.some(([o]) => o === "Kiso Computer Use"), `A quit while held: the overlay goes and the helper tells its client "gone" (${JSON.stringify(gone)}, ${after.length} panels left)`);
			polling = false;
			await poll;
			sh("open", ["-a", "Finder"]);
			check(!frontSeen.has(HELPER_ID), `Kiso Computer Use was never the front app (${[...frontSeen].join(", ")})`);
		});
		await say(1, "Thank you: the next step comes in a moment.");
	}
	records.step = 2;
	keep();
}

// 2. Accessibility taken away during the run, with a page from before; then given back, with the guide, for test app A only
if (from <= 2) {
	if ((await perms()).ax) {
		aPid ??= await started(A.app);
		await call({ call: "grant", bundle_id: A.id, level: "use", adhoc: true });
		page = await openA();
		look = await lookA();
		await person(2, "In Accessibility, click the i by Kiso Computer Use, then Remove access.", async () => !(await perms()).ax);
		await part("Accessibility taken away", async () => {
			r = await call({ call: "click", page: page.page, snapshot: look.snapshot, target: row(look, "Press")?.element_index });
			check(r.error === "PERMISSION_GONE" && r.permission === "accessibility", `a click with a target from before: ${r.error} ${r.permission ?? ""}`);
			r = await call({ call: "look", page: page.page });
			check(r.error === "PERMISSION_GONE", `and a look after it: ${r.error}`);
		});
	}
	bPid = await started(B.app);
	await guided(2, false);
	await person(2, "With the i by Kiso Computer Use, allow only Kiso Proof A; press Allow if asked.", async () => (await call({ call: "recheck" })).ok === true && ((await call({ call: "list" })).apps ?? []).find((x) => x.bundle_id === A.id)?.macos === "yes");
	await part("the per-app grant", async () => {
		// the list answers what is known, asked again in the background: asked until B says no, up to 5 s (B was only just launched)
		let list = [];
		const said = await waitUntil(async () => {
			list = (await call({ call: "list" })).apps ?? [];
			return list.find((x) => x.bundle_id === B.id)?.macos === "no" && list.find((x) => x.bundle_id === A.id)?.macos === "yes";
		}, 5_000, 250);
		check(said, `the list says what macOS allows: A ${list.find((x) => x.bundle_id === A.id)?.macos}, B ${list.find((x) => x.bundle_id === B.id)?.macos}`);
		r = await call({ call: "grant", bundle_id: B.id, level: "use", adhoc: true });
		check(r.error === "NOT_ALLOWED_BY_MACOS", `B cannot be granted: ${r.error}`);
		page = await openA();
		check(page.ok === true, `A can still be opened (${page.error ?? "ok"})`);
		r = await call({ call: "press", page: page.page, snapshot: "s", target: 1, key: "return" });
		check(r.why === "keys_under_per_app_grant", `a key is refused while macOS grants per app (${r.why ?? r.error})`);
		// measured, no longer a row: an app left out of the grant and stopped answered unknown, not no (2026-12-29), so keys refuse
		// unknown apps (ADR-0072). Asked again here, for the record
		if (bPid === undefined) return;
		process.kill(bPid, "SIGSTOP");
		let leftOut, leftTook;
		try {
			const asked = performance.now();
			leftOut = await call({ call: "grant", bundle_id: B.id, level: "use", adhoc: true });
			leftTook = Math.round(performance.now() - asked);
		} finally { process.kill(bPid, "SIGCONT"); }
		if (leftOut.ok === true) await call({ call: "revoke", bundle_id: B.id });
		console.log(`MEASURE B, left out of the grant and stopped, asked alone: ${leftOut.error ?? "granted (unknown)"} in ${leftTook} ms`);
	});
	records.step = 3;
	keep();
}

// 3. both off, and the clean-up
await person(3, "Remove Kiso Computer Use from both lists: the i, then Remove access.", async () => { const p = await perms(); return !p.ax && !p.sr; });
await say(0, "Done. Thank you.");
records.step = "done";
keep();
console.log(`RECORD ${JSON.stringify(records)}`);
try { await k.close(); } catch {}
try { await k.stop(); } catch {}
stopAll();
await waitUntil(() => samples > 100, 30_000);
watching = false;
await watch;
check(samples > 100 && seenNet.length === 0, `no process of Kiso Computer Use's had a network connection, in ${samples} samples`);
console.log(`\nFor the leader to ask the owner, at the end: clear the rows? (tccutil reset Accessibility ${HELPER_ID}; tccutil reset ScreenCapture ${HELPER_ID})\nthen: rm -rf ${lab} "${COPY}" (the test apps are kept)`);
if (notRun.length > 0) console.log(`NOT RUN (${notRun.length}): ${notRun.join("; ")}`);
verdict();
if (notRun.length > 0) console.log(`RESULT computer-mini: ${notRun.length} not run`);
