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
import { HELPER_ID } from "../helper.mjs";
import { helperOf, kiso as startKiso, launch, pidsOf, quit, repinned, sh, testApp, testBinaries } from "./computer-lib.mjs";
import { checker, proofCopy, sleep, waitUntil } from "./lib.mjs";

const PACKED = process.env.KISO_DESKTOP_APP;
if (PACKED === undefined) throw new Error("KISO_DESKTOP_APP: the final Kiso.app");
const lab = join(homedir(), "kiso-computer-sitting"); // kept between `setup` and `run`, removed at the end
const sitting = join(lab, "Kiso.app");
const apps = join(homedir(), "Applications"); // where System Settings' app picker finds the two test apps
const COPY = join(homedir(), "Library/Application Support/Kiso/Kiso Computer.app");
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
	console.log(`the sitting's Kiso Computer: ${helperOf(sitting)}, run from its copy at ${COPY}\ncdhash ${cd} (write it on the sheet: the person grants this one)`);
	process.exit(0);
}
if (process.argv[2] !== "run") throw new Error("computer-mini.mjs setup | run");

// The sitting never ends on a failed row and never leaves the person waiting on something it cannot read: every call answers (an
// error is an answer), each part runs on its own, a row that cannot be judged is "not run" in the verdict, and the app copies are
// stopped on any exit. KISO_SITTING_WAIT_MS shortens the wait for a person's step, to test this path with no grant.
const { check, verdict } = checker("computer-mini");
const notRun = [];
const skip = (label, why) => { console.log(`NOT RUN ${label}: ${why}`); notRun.push(label); };
const WAIT = Number(process.env.KISO_SITTING_WAIT_MS ?? 60 * 60_000);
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
	if (s.ok !== true) throw new Error(`Kiso Computer's status is unreadable (${s.error} ${s.why ?? ""})`);
	return { ax: s.accessibility === true, sr: s.screenRecording === true };
};
/** A step of the person's, seen done by what macOS or the helper shows; one line when it is seen, for the leader to pass on. */
const person = async (text, done) => {
	console.log(`\nPERSON: ${text}`);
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
		const pids = pidsOf("Kiso Computer.app/Contents/");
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
check(linked === "connected", `the sitting's Kiso connects to its Kiso Computer (${linked})`);
const connected = Math.round(performance.now() - connecting);
check(connected < 3_000, `connect, every pin checked, in ${connected} ms (under 3 s)`);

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

// 1. the two permissions, granted by the person; a look, a click and a set, judged by the test app's own window
await person(`System Settings > Privacy & Security: allow "Kiso Computer" for Accessibility and for Screen Recording (the one at ${helper}).`, async () => { const p = await perms(); return p.ax && p.sr; });
await part("look, click, set and type", async () => {
	aPid = await started(A.app);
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

// 2. Accessibility taken away during the run, with a page from before
await person('Accessibility: click the i button by "Kiso Computer", then "Remove access".', async () => !(await perms()).ax);
await part("Accessibility taken away", async () => {
	r = await call({ call: "click", page: page.page, snapshot: look.snapshot, target: row(look, "Press")?.element_index });
	check(r.error === "PERMISSION_GONE" && r.permission === "accessibility", `a click with a target from before: ${r.error} ${r.permission ?? ""}`);
	r = await call({ call: "look", page: page.page });
	check(r.error === "PERMISSION_GONE", `and a look after it: ${r.error}`);
});

// 3. macOS's per-app grant: A chosen, B not
bPid = await started(B.app);
await person('Accessibility: add "Kiso Computer" again with +, and with its i button allow only "Kiso Proof A" (not "Kiso Proof B"). If macOS then asks whether it may use Kiso Proof A, press Allow.', async () => (await call({ call: "recheck" })).ok === true && ((await call({ call: "list" })).apps ?? []).find((x) => x.bundle_id === A.id)?.macos === "yes");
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

// 4. sleep and wake: the pages from before are gone
await person('Accessibility: with the i button by "Kiso Computer", allow it all apps again.', async () => ((await call({ call: "list" })).apps ?? []).find((x) => x.bundle_id === B.id)?.macos === "yes");
await part("sleep and wake", async () => {
	// the mini is put to sleep only when the rows after it can mean something
	if (!(await perms()).ax) return skip("sleep and wake", "Kiso Computer has no Accessibility now, so the mini is not put to sleep for nothing");
	page = await openA();
	// the wake is noticed by the kernel's last wake time passing the moment the mini was put to sleep: no Enter to press
	const kernTime = (name) => Number(/sec = (\d+)/.exec(sh("sysctl", ["-n", name]).stdout)?.[1] ?? 0);
	const wakeTime = () => kernTime("kern.waketime");
	const slept = Math.floor(Date.now() / 1000);
	sh("pmset", ["sleepnow"]);
	await sleep(10_000);
	// something may hold the mini awake (an assertion against sleep): then nobody is told to wake it, and the row is not run
	if (kernTime("kern.sleeptime") < slept && wakeTime() < slept) return skip("sleep and wake", `the mini did not go to sleep (${sh("pmset", ["-g"]).stdout.split("\n").find((l) => / sleep /.test(l))?.trim() ?? "?"})`);
	// a dark wake comes first: the helper says it is awake only after the full one
	if (!(await person("The mini is asleep: wake it (press a key).", async () => wakeTime() > slept && (await call({ call: "status" })).asleep === false))) return skip("after wake", "the wake was not seen");
	await sleep(2_000);
	r = await call({ call: "look", page: page.page });
	check(r.error === "NOT_ALLOWED", `after wake, the page from before sleep is gone (${r.error})`);
	r = await openA();
	check(r.ok === true, "and a new page opens");
});

// 5. both off, and the clean-up
await person('Accessibility and Screen Recording: for "Kiso Computer", the i button, then "Remove access", on each.', async () => { const p = await perms(); return !p.ax && !p.sr; });
try { await k.close(); } catch {}
try { await k.stop(); } catch {}
stopAll();
watching = false;
await watch;
check(samples > 100 && seenNet.length === 0, `no process of Kiso Computer's had a network connection, in ${samples} samples`);
console.log(`\nFor the leader to ask the owner, at the end: clear the rows? (tccutil reset Accessibility ${HELPER_ID}; tccutil reset ScreenCapture ${HELPER_ID})\nthen: rm -rf ${lab} "${A.app}" "${B.app}" "${COPY}"`);
if (notRun.length > 0) console.log(`NOT RUN (${notRun.length}): ${notRun.join("; ")}`);
verdict();
if (notRun.length > 0) console.log(`RESULT computer-mini: ${notRun.length} not run`);
