// Kiso Computer's rows that need Accessibility and Screen Recording (ADR-0071), for one sitting at the mini, the person at its screen
// and this run over ssh. `setup` (before the sitting) builds the copy the person grants and prints its cdhash for the run sheet; `run`
// goes through the sheet, saying "PERSON:" where the person acts and waiting until macOS shows it was done (Enter goes on where it
// cannot be read). It never asks macOS for a permission and never resets one: the last step prints the reset for the person's yes.
// The engine (E1 and E2): look, click, set, menu, type, press and scroll; a click at a point answers NOT_BUILT. KISO_DESKTOP_APP:
// the final build.
// Opens windows: the mini only.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { HELPER_ID } from "../helper.mjs";
import { helperOf, kiso as startKiso, launch, pidsOf, quit, repinned, sh, testApp, testBinaries } from "./computer-lib.mjs";
import { checker, proofCopy, sleep, waitUntil } from "./lib.mjs";

const PACKED = process.env.KISO_DESKTOP_APP;
if (PACKED === undefined) throw new Error("KISO_DESKTOP_APP: the final Kiso.app");
const lab = join(homedir(), "kiso-computer-sitting"); // kept between `setup` and `run`, removed at the end
const sitting = join(lab, "Kiso.app");
const apps = join(homedir(), "Applications"); // where System Settings' app picker finds the two test apps
const A = { id: "test.kiso-proof.a", app: join(apps, "Kiso Proof A.app") };
const B = { id: "test.kiso-proof.b", app: join(apps, "Kiso Proof B.app") };

if (process.argv[2] === "setup") {
	mkdirSync(lab, { recursive: true });
	repinned(proofCopy(PACKED), "sitting", () => undefined, sitting);
	testBinaries(lab);
	mkdirSync(apps, { recursive: true });
	testApp(lab, apps, "Kiso Proof A", A.id);
	testApp(lab, apps, "Kiso Proof B", B.id, {}, "testapp2");
	const cd = /CDHash=(\w+)/.exec(sh("codesign", ["-dv", "--verbose=4", helperOf(sitting)]).stderr)?.[1];
	console.log(`the sitting's Kiso Computer: ${helperOf(sitting)}\ncdhash ${cd} (write it on the sheet: the person grants this one)`);
	process.exit(0);
}
if (process.argv[2] !== "run") throw new Error("computer-mini.mjs setup | run");

const { check, verdict } = checker("computer-mini");
const ask = createInterface({ input: process.stdin, output: process.stdout });
const person = async (text, done) => {
	console.log(`\nPERSON: ${text}`);
	if (done === undefined) await ask.question("(Enter when done) ");
	else if (!(await waitUntil(done, 10 * 60_000, 1_000))) throw new Error(`not done in 10 minutes: ${text}`);
};
const helper = helperOf(sitting);

// telemetry, through the whole sitting
const seen = [];
let samples = 0, watching = true;
const watch = (async () => {
	while (watching) {
		const pids = pidsOf("Kiso Computer.app/Contents/");
		const s = pids.length === 0 ? "" : sh("lsof", ["-nP", "-i", "-a", "-p", pids.join(",")]).stdout.trim();
		samples += 1;
		if (s !== "") seen.push(s);
		await sleep(50);
	}
})();

const k = await startKiso(sitting, join(lab, "home"));
const connecting = performance.now();
check((await k.helper()) === "connected", "the sitting's Kiso connects to its Kiso Computer");
const connected = Math.round(performance.now() - connecting);
check(connected < 3_000, `connect, every pin checked, in ${connected} ms (under 3 s)`);
const perms = async () => { const s = await k.call({ call: "status" }); return { ax: s.accessibility === true, sr: s.screenRecording === true }; };

// 1. the two permissions, granted by the person; a look, a click and a set, judged by the test app's own window
await person(`System Settings > Privacy & Security: allow "Kiso Computer" for Accessibility and for Screen Recording (the one at ${helper}).`, async () => { const p = await perms(); return p.ax && p.sr; });
const aPid = await launch(A.app);
let r = await k.call({ call: "grant", bundle_id: A.id, level: "use", adhoc: true });
check(r.ok === true && r.level === "use", `test app A granted (${r.error ?? r.level})`);
let page = await k.call({ call: "open", bundle_id: A.id });
check(page.ok === true && typeof page.page === "number", `A's window opened as a page (${page.error ?? page.page})`);
let look = await k.call({ call: "look", page: page.page });
const row = (l, label) => (l.rows ?? []).find((x) => x.label === label);
check(look.ok === true && row(look, "Press") !== undefined && (look.images ?? []).length === 1, `a look: ${look.elements} controls, the Press button among them, and one picture (${look.error ?? look.picture?.why ?? "ok"})`);
check(row(look, "Password")?.value === "<hidden>" && row(look, "Password")?.password === true, "the password field is marked, its value hidden");
r = await k.call({ call: "click", page: page.page, snapshot: look.snapshot, target: row(look, "Press")?.element_index });
look = await k.call({ call: "look", page: page.page, picture: false });
check(r.ok === true && (look.rows ?? []).some((x) => x.value === "pressed 1" || x.label === "pressed 1"), `a click on Press lands, as the app's own label says (${r.route ?? r.error})`);
r = await k.call({ call: "set", page: page.page, snapshot: look.snapshot, target: row(look, "Name")?.element_index, value: "Ada \u57fa\u7840" });
look = await k.call({ call: "look", page: page.page, picture: false });
check(r.ok === true && row(look, "Name")?.value === "Ada \u57fa\u7840", `set writes Latin and Chinese into the name field (${r.route ?? r.error})`);
r = await k.call({ call: "set", page: page.page, snapshot: look.snapshot, target: row(look, "Password")?.element_index, value: "secret" });
check(r.error === "REFUSED" && r.why === "password_field", `set into the password field: refused (${r.why ?? r.error})`);
r = await k.call({ call: "click", page: page.page, snapshot: "s-old", target: 1 });
check(r.error === "STALE_SNAPSHOT", `an action on a snapshot that is not the latest: ${r.error}`);
// type: 250 characters in chunks, Chinese and an emoji among them, judged by the field's value
look = await k.call({ call: "look", page: page.page, picture: false });
const long = "Ada \u57fa\u7840 \u{1F468}\u200D\u{1F469} ".repeat(25).slice(0, 250);
r = await k.call({ call: "set", page: page.page, snapshot: look.snapshot, target: row(look, "Name")?.element_index, value: "" });
look = await k.call({ call: "look", page: page.page, picture: false });
r = await k.call({ call: "type", page: page.page, snapshot: look.snapshot, target: row(look, "Name")?.element_index, text: long });
look = await k.call({ call: "look", page: page.page, picture: false });
check(r.ok === true && r.undo_steps > 1 && row(look, "Name")?.value === long, `type: 250 characters in ${r.undo_steps} chunks, the field holds them all (${r.error ?? r.route})`);
// stop while a long type runs: what went in is said, and is what the field holds
r = await k.call({ call: "set", page: page.page, snapshot: look.snapshot, target: row(look, "Name")?.element_index, value: "" });
look = await k.call({ call: "look", page: page.page, picture: false });
const typing = k.call({ call: "type", page: page.page, snapshot: look.snapshot, target: row(look, "Name")?.element_index, text: "x".repeat(2000) });
await sleep(80);
const stopped = await k.call({ call: "stop" });
r = await typing;
look = await k.call({ call: "look", page: page.page, picture: false });
const held = (row(look, "Name")?.value ?? "").length;
check(r.error === "STOPPED" && r.confirmed < 2000 && held === r.confirmed, `stop during a type of 2,000: ${r.confirmed} went in, the field holds ${held} (${r.error}, ${stopped.cancelled} cancelled)`);
r = await k.call({ call: "type", page: page.page, snapshot: look.snapshot, target: row(look, "Password")?.element_index, text: "secret" });
check(r.error === "REFUSED" && r.why === "password_field", `type into the password field: refused (${r.why ?? r.error})`);
// keys and one hung app, with no per-app grant in use: keys in A still go. Test app B is stopped (SIGSTOP, our own pid), so it never
// answers; a key in A is tried every 0.5 s for 6 s, and B is named as unknown
{
	const hungPid = await launch(B.app);
	await sleep(1_000);
	process.kill(hungPid, "SIGSTOP");
	const tried = [];
	const hangStart = performance.now();
	try {
		while (performance.now() - hangStart < 6_000) {
			look = await k.call({ call: "look", page: page.page, picture: false });
			const p = await k.call({ call: "press", page: page.page, snapshot: look.snapshot, target: row(look, "Name")?.element_index, key: "right" });
			tried.push(`${p.ok === true ? "sent" : p.why ?? p.error}${(p.apps_unknown ?? []).length ? `(${p.apps_unknown.join(",")})` : ""}`);
			await sleep(500);
		}
	} finally { process.kill(hungPid, "SIGCONT"); }
	const resumed = performance.now();
	let back = -1;
	while (performance.now() - resumed < 5_000) {
		look = await k.call({ call: "look", page: page.page, picture: false });
		const p = await k.call({ call: "press", page: page.page, snapshot: look.snapshot, target: row(look, "Name")?.element_index, key: "right" });
		if (p.ok === true) { back = Math.round(performance.now() - resumed); break; }
		await sleep(100);
	}
	const sent = tried.filter((t) => t.startsWith("sent")).length;
	console.log(`MEASURE keys with one hung app: ${sent} of ${tried.length} presses over 6 s sent [${[...new Set(tried)].join("; ")}]; ${back} ms to the first after it resumed`);
	check(sent === tried.length && tried.every((t) => t.includes("Kiso Proof B")), `with one hung app, every key in A goes, and B is named as unknown (${[...new Set(tried)].join("; ")})`);
	check(back >= 0 && back < 2_000, `and after it resumes, keys go as before (${back} ms)`);
	quit(hungPid);
	await waitUntil(() => !pidsOf(`${B.app}/Contents/MacOS/t`).includes(hungPid), 5_000);
}
// press: focus proven first; then, with the password field focused, Secure Input refuses every key
r = await k.call({ call: "press", page: page.page, snapshot: look.snapshot, target: row(look, "Name")?.element_index, key: "tab" });
check(r.ok === true && r.focus === "proven", `press Tab in the name field: sent with focus proven (${r.error ?? r.why ?? r.route})`);
look = await k.call({ call: "look", page: page.page, picture: false });
r = await k.call({ call: "press", page: page.page, snapshot: look.snapshot, target: row(look, "Name")?.element_index, key: "tab" });
check(r.error === "REFUSED" && r.why === "secure_input", `with the password field focused, a key is refused for Secure Input (${r.why ?? r.error})`);
// a button in a sheet: what is its window, and does a click reach it?
look = await k.call({ call: "look", page: page.page, picture: false });
r = await k.call({ call: "click", page: page.page, snapshot: look.snapshot, target: row(look, "Sheet")?.element_index });
await sleep(500);
look = await k.call({ call: "look", page: page.page, picture: false });
const inSheet = row(look, "In sheet");
r = inSheet === undefined ? { error: "NOT_IN_OUTLINE" } : await k.call({ call: "click", page: page.page, snapshot: look.snapshot, target: inSheet.element_index });
look = await k.call({ call: "look", page: page.page, picture: false });
const sheetLanded = (look.rows ?? []).some((x) => x.value === "sheet pressed" || x.label === "sheet pressed");
check(sheetLanded || (r.error === "STALE_SNAPSHOT" && r.why === "window_changed"), `a button in a sheet: ${sheetLanded ? "its window is the page's, and the click lands" : `refused, never a click elsewhere (${r.error} ${r.why ?? ""})`}`);
console.log(`OBSERVED the sheet's button: in the outline ${inSheet !== undefined}, click ${r.ok === true ? "ok" : `${r.error} ${r.why ?? ""}`}`);
// a button that closes its own window: after the press its element is gone, so the answer is ok or uncertain, never a plain error
look = await k.call({ call: "look", page: page.page, picture: false });
r = await k.call({ call: "click", page: page.page, snapshot: look.snapshot, target: row(look, "Window")?.element_index });
await sleep(500);
const second = await k.call({ call: "open", bundle_id: A.id });
let look2 = await k.call({ call: "look", page: second.page, picture: false });
r = row(look2, "Close") === undefined ? { error: "NOT_IN_OUTLINE" } : await k.call({ call: "click", page: second.page, snapshot: look2.snapshot, target: row(look2, "Close").element_index });
check(r.ok === true || r.result === "uncertain", `a button that closes its own window: ok or uncertain (${r.ok === true ? "ok" : `${r.error} ${r.result ?? ""}`})`);
await k.call({ call: "close", page: second.page });
// a press that opens a modal alert: does AXPress return, and what is answered?
const pressed = performance.now();
r = await k.call({ call: "click", page: page.page, snapshot: look.snapshot, target: row(look, "Modal")?.element_index });
const took = Math.round(performance.now() - pressed);
check(r.ok === true || r.result === "uncertain", `a press that opens a modal alert answers ok or uncertain, never not_sent (${r.ok === true ? "ok" : r.result} in ${took} ms)`);
await sleep(3_500);
look = await k.call({ call: "look", page: page.page, picture: false });
check((look.rows ?? []).some((x) => x.value === "modal ended" || x.label === "modal ended"), "and the alert was shown: the app says it ended");

// Q1: the shell, which holds no permission, reads nothing of A while the helper holds both
writeFileSync(join(lab, "probe.swift"), `import AppKit\nlet pid = pid_t(CommandLine.arguments[1])!\nvar ok = 0\nfor _ in 0..<5 {\n  var w: CFTypeRef?\n  if AXUIElementCopyAttributeValue(AXUIElementCreateApplication(pid), kAXWindowsAttribute as CFString, &w) == .success, (w as? [AnyObject])?.isEmpty == false { ok += 1 }\n}\nlet list = (CGWindowListCopyWindowInfo([.optionAll], kCGNullWindowID) as? [[String: Any]]) ?? []\nlet titled = list.filter { ($0[kCGWindowOwnerPID as String] as? Int32) == pid && $0[kCGWindowName as String] != nil }.count\nprint("ax \\(ok)/5 titles \\(titled) capture \\(CGPreflightScreenCaptureAccess())")\n`);
execFileSync("xcrun", ["swiftc", "-O", "-target", "arm64-apple-macos15", "-o", join(lab, "probe"), join(lab, "probe.swift"), "-module-cache-path", join(lab, "mc")]);
r = sh(join(lab, "probe"), [String(aPid)]);
check(/^ax 0\/5 titles 0 capture false/.test(r.stdout), `from the shell: no Accessibility, no window titles, no capture (${r.stdout.trim()})`);

// no target, with both permissions
r = await k.call({ call: "type", page: page.page, snapshot: "s", text: "untargeted" });
check(r.error === "NO_TARGET", `type with no target: ${r.error}`);

// 2. Accessibility taken away during the run, with a page from before
await person('Switch Accessibility OFF for "Kiso Computer" now.', async () => !(await perms()).ax);
r = await k.call({ call: "click", page: page.page, snapshot: look.snapshot, target: row(look, "Press")?.element_index });
check(r.error === "PERMISSION_GONE" && r.permission === "accessibility", `a click with a target from before: ${r.error} ${r.permission ?? ""}`);
r = await k.call({ call: "look", page: page.page });
check(r.error === "PERMISSION_GONE", `and a look after it: ${r.error}`);

// 3. macOS's per-app grant: A chosen, B not
const bPid = await launch(B.app);
await person('Switch Accessibility ON again for "Kiso Computer", with "Choose Apps": "Kiso Proof A" on, "Kiso Proof B" off.', async () => (await k.call({ call: "recheck" })).ok === true);
const list = (await k.call({ call: "list" })).apps ?? [];
check(list.find((x) => x.bundle_id === A.id)?.macos === "yes" && list.find((x) => x.bundle_id === B.id)?.macos === "no", `the list says what macOS allows: A ${list.find((x) => x.bundle_id === A.id)?.macos}, B ${list.find((x) => x.bundle_id === B.id)?.macos}`);
r = await k.call({ call: "grant", bundle_id: B.id, level: "use", adhoc: true });
check(r.error === "NOT_ALLOWED_BY_MACOS", `B cannot be granted: ${r.error}`);
page = await k.call({ call: "open", bundle_id: A.id });
check(page.ok === true, `A can still be opened (${page.error ?? "ok"})`);
r = await k.call({ call: "press", page: page.page, snapshot: "s", target: 1, key: "return" });
check(r.why === "keys_under_per_app_grant", `a key is refused while macOS grants per app (${r.why ?? r.error})`);
// the rule for keys rests on this: an app left out of the grant answers no at once, even when it cannot answer at all. B alone is
// asked, by a grant, while stopped. If it is not refused by macOS at once, an unknown app may be one left out, and keys must go
// back to refusing unknown apps (ADR-0072)
process.kill(bPid, "SIGSTOP");
let leftOut, leftTook;
try {
	const asked = performance.now();
	leftOut = await k.call({ call: "grant", bundle_id: B.id, level: "use", adhoc: true });
	leftTook = Math.round(performance.now() - asked);
} finally { process.kill(bPid, "SIGCONT"); }
if (leftOut.ok === true) await k.call({ call: "revoke", bundle_id: B.id });
console.log(`MEASURE B, left out of the grant and stopped, asked alone: ${leftOut.error ?? "granted (unknown)"} in ${leftTook} ms`);
check(leftOut.error === "NOT_ALLOWED_BY_MACOS" && leftTook < 450, `B left out and stopped still answers no at once (${leftOut.error ?? "unknown"}, ${leftTook} ms); if not, keys go back to refusing unknown apps`);

// 4. sleep and wake: the pages from before are gone
await person('Put Accessibility back to all apps ("Choose Apps" off).', async () => ((await k.call({ call: "list" })).apps ?? []).find((x) => x.bundle_id === B.id)?.macos === "yes");
page = await k.call({ call: "open", bundle_id: A.id });
// the wake is noticed by the kernel's last wake time passing the moment the mini was put to sleep: no Enter to press
const wakeTime = () => Number(/sec = (\d+)/.exec(sh("sysctl", ["-n", "kern.waketime"]).stdout)?.[1] ?? 0);
const slept = Math.floor(Date.now() / 1000);
sh("pmset", ["sleepnow"]);
await sleep(10_000);
await person("The mini is asleep: wake it (press a key).", async () => wakeTime() > slept);
await sleep(2_000);
r = await k.call({ call: "look", page: page.page });
check(r.error === "NOT_ALLOWED", `after wake, the page from before sleep is gone (${r.error})`);
r = await k.call({ call: "open", bundle_id: A.id });
check(r.ok === true, "and a new page opens");

// 5. both off, and the clean-up
await person('Switch both permissions OFF for "Kiso Computer".', async () => { const p = await perms(); return !p.ax && !p.sr; });
await k.close();
await k.stop();
[aPid, bPid].forEach(quit);
watching = false;
await watch;
check(samples > 100 && seen.length === 0, `no process of Kiso Computer's had a network connection, in ${samples} samples`);
console.log(`\nWith the person's yes only, clear the rows:\n  tccutil reset Accessibility ${HELPER_ID}\n  tccutil reset ScreenCapture ${HELPER_ID}\nthen: rm -rf ${lab} "${A.app}" "${B.app}"`);
ask.close();
verdict();
