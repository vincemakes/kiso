// Kiso Computer's pieces that can be checked without the app (ADR-0071): its source never calls the two functions that could make
// macOS prompt; asking whether macOS allows an app never waits on one that does not answer; an answer is written whole; grants belong
// to a conversation; main's client reads lines whole, fast, and with every character; it finds no helper in a Kiso without one; and
// the engine's workers, what decides that an element is still the one looked at, and what the model is shown of a password field.
// Nothing here asks macOS for a permission or opens a window: the helper's files are compiled with a test program of their own.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const helper = fileURLToPath(new URL("../../helper/src", import.meta.url));

test("Kiso Computer never calls what could ask macOS for a permission", () => {
	const files = readdirSync(helper).filter((f) => f.endsWith(".swift"));
	assert.ok(files.length >= 5);
	for (const f of files) {
		const source = readFileSync(join(helper, f), "utf8");
		assert.doesNotMatch(source, /AXIsProcessTrustedWithOptions|CGRequestScreenCaptureAccess|kAXTrustedCheckOptionPrompt/, f);
	}
});

test("main's client says Kiso Computer is missing from a Kiso without it, before starting anything", async () => {
	const { startHelper } = await import("../../dist/computer/helper.js");
	const kiso = mkdtempSync(join(tmpdir(), "kiso-fake-app-"));
	try {
		assert.deepEqual(await startHelper(kiso, 500), { failed: "Kiso Computer is not in this Kiso" });
	} finally {
		rmSync(kiso, { recursive: true, force: true });
	}
});

/** The helper's files but main.swift, compiled with `probe` as its main; what it prints, one row a line. */
function compiled(probe) {
	const dir = mkdtempSync(join(tmpdir(), "kiso-helper-probe-"));
	try {
		const sources = readdirSync(helper).filter((f) => f.endsWith(".swift") && f !== "main.swift").map((f) => join(helper, f));
		writeFileSync(join(dir, "main.swift"), probe);
		execFileSync("xcrun", ["swiftc", "-swift-version", "5", "-target", "arm64-apple-macos15", "-module-cache-path", join(dir, "mc"), ...sources, join(dir, "main.swift"), "-o", join(dir, "probe")], { stdio: ["ignore", "ignore", "pipe"] });
		const run = spawnSync(join(dir, "probe"), [], { encoding: "utf8", timeout: 60_000 });
		return { out: run.stdout ?? "", status: run.status };
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}
const expectations = `
import AppKit
import ApplicationServices
import Foundation
var failed = 0
func expect(_ ok: Bool, _ what: String) { print((ok ? "ok " : "FAIL ") + what); if !ok { failed += 1 } }
`;

test("asking whether macOS allows an app never waits on one that does not answer; an answer is written whole", () => {
	const { out, status } = compiled(`${expectations}
// an app whose Accessibility does not answer for 2 s
let slow = Allowed(probe: { pid in Thread.sleep(forTimeInterval: pid == 1 ? 2 : 0); return true })
var t = Date()
expect(slow.known(1) == nil && Date().timeIntervalSince(t) < 0.05, "what is known of an app not yet answered is unknown, at once")
t = Date()
expect(slow.now(1, within: 0.3) == nil && Date().timeIntervalSince(t) < 0.5, "asked afresh, an app that does not answer in time is unknown at the deadline")
t = Date()
expect(slow.now(2) == true && Date().timeIntervalSince(t) < 0.3, "another app is answered meanwhile")
// it answers 2 s after it was first asked: wait for that, up to 5 s, so that a slow machine does not decide the row
var answered: Bool? = nil
let until = Date().addingTimeInterval(5)
while answered == nil && Date() < until { Thread.sleep(forTimeInterval: 0.1); answered = slow.known(1) }
expect(answered == true, "once it answers, what it said is known")
slow.forget(1)
expect(slow.known(1) == nil, "an app that ended is forgotten")
expect(Allowed.meaning(.cannotComplete) == nil, "an app that cannot answer now is unknown, not refused by macOS")
expect(Allowed.meaning(.apiDisabled) == false && Allowed.meaning(.success) == true, "turned away is no; an answer is yes")

// a write that takes at most 1,000 bytes at a time, and is interrupted once
var got = Data(), calls = 0
let big = Data((0..<5_000_000).map { UInt8($0 % 251) })
let whole = Wire.all(big) { p, n in
	calls += 1
	if calls == 3 { errno = EINTR; return -1 }
	let k = min(n, 1000); got.append(p.assumingMemoryBound(to: UInt8.self), count: k); return k
}
expect(whole && got == big, "an answer of 5 MB is written whole, a little at a time, through an interruption")
expect(!Wire.all(Data([1, 2])) { _, _ in errno = EPIPE; return -1 }, "a peer that is gone ends the write")
exit(failed == 0 ? 0 : 1)
`);
	assert.doesNotMatch(out, /FAIL/, out);
	assert.equal(status, 0, out);
	assert.equal(out.trim().split("\n").length, 9, out);
});

test("a grant belongs to the conversation that made it", () => {
	const { out, status } = compiled(`${expectations}
// the first running app the helper may grant: no permission is needed to grant, and none is asked for
let candidate = NSWorkspace.shared.runningApplications.first { app in
	app.activationPolicy == .regular && app.bundleIdentifier != nil && Apps.ceiling(app, kiso: "/nonexistent").0 != nil
		&& (try? Apps.identity(pid: app.processIdentifier, bundleId: app.bundleIdentifier!).get()).map { !$0.adhoc } == true
}
guard let app = candidate, let b = app.bundleIdentifier else { print("ok no app to grant on this machine"); exit(0) }
let h = Helper(kiso: "/nonexistent", own: "/usr/bin/false", allowed: Allowed(probe: { _ in nil }))
func granted(_ c: String) -> String? { ((h.handle(["call": "list", "conversation": c])["apps"] as? [[String: Any]]) ?? []).first { $0["bundle_id"] as? String == b }?["granted"] as? String }
expect(h.handle(["call": "grant", "bundle_id": b, "level": "look"])["why"] as? String == "no_conversation", "a grant that names no conversation is refused")
expect(h.handle(["call": "list"])["error"] as? String == "BAD_REQUEST", "so is a list")
expect(h.handle(["call": "grant", "bundle_id": b, "level": "look", "conversation": "a"])["ok"] as? Bool == true, "conversation a grants \\(b)")
expect(granted("a") != "no" && granted("b") == "no", "the list of conversation b does not show a's grant")
expect(h.handle(["call": "open", "bundle_id": b, "conversation": "b"])["error"] as? String == "NOT_ALLOWED", "conversation b cannot open a page of a's app")
expect(h.handle(["call": "revoke", "bundle_id": b, "conversation": "b"])["ok"] as? Bool == true && granted("a") != "no", "a revoke in b leaves a's grant")
expect(h.handle(["call": "open", "bundle_id": b, "conversation": "a"])["error"] as? String == "PERMISSION_GONE", "conversation a gets past the grant to the permissions")
exit(failed == 0 ? 0 : 1)
`);
	assert.doesNotMatch(out, /FAIL/, out);
	assert.equal(status, 0, out);
	assert.ok(out.trim().split("\n").length === 7 || out.startsWith("ok no app"), out);
});

test("main's client reads a line split anywhere, Chinese included, and a 5 MB line in small pieces fast", async () => {
	const { connect, Lines } = await import("../../dist/computer/helper.js");
	const reply = Buffer.from(`${JSON.stringify({ ok: true, id: 1, text: "\u57fa\u7840 \u4e2d\u6587" })}\n`, "utf8");
	for (let at = 1; at < reply.length; at++) {
		const dir = mkdtempSync(join(tmpdir(), "kiso-lines-"));
		const path = join(dir, "h.sock");
		const server = createServer((s) => s.once("data", () => { s.write(reply.subarray(0, at)); setTimeout(() => s.write(reply.subarray(at)), 15); }));
		await new Promise((r) => server.listen(path, r));
		const link = await connect(path, dir);
		const answer = await link.call({ call: "hello" });
		link.close();
		await new Promise((r) => server.close(r));
		assert.equal(answer.text, "\u57fa\u7840 \u4e2d\u6587", `split at byte ${at}`);
	}
	const lines = new Lines();
	const piece = "x".repeat(1024);
	const started = performance.now();
	let got = [];
	for (let i = 0; i < 5 * 1024; i++) got = got.concat(lines.push(piece));
	got = got.concat(lines.push("\n"));
	const took = performance.now() - started;
	assert.equal(got.length, 1);
	assert.equal(got[0].length, 5 * 1024 * 1024);
	assert.ok(took < 500, `a 5 MB line in 1 KB pieces took ${Math.round(took)} ms`);
});

const engineProbe = `
import ApplicationServices
import Foundation
var failed = 0
func expect(_ ok: Bool, _ what: String) { print((ok ? "ok " : "FAIL ") + what); if !ok { failed += 1 } }

// a hung app: its call ends late, its next one answers at once, and another app's call goes on
let w = Workers(maxHung: 2)
var t = Date()
if case .late = w.run(1, within: 0.2, { Thread.sleep(forTimeInterval: 1.5); return 1 }) { expect(Date().timeIntervalSince(t) < 0.5, "a call past its deadline ends at the deadline") } else { expect(false, "a call past its deadline ends late") }
t = Date()
if case .hung = w.run(1, within: 1, { 2 }) { expect(Date().timeIntervalSince(t) < 0.05, "the hung app's next call answers at once") } else { expect(false, "the hung app's next call answers hung") }
t = Date()
if case .done(let v) = w.run(2, within: 1, { 3 }) { expect(v == 3 && Date().timeIntervalSince(t) < 0.1, "another app's call goes on") } else { expect(false, "another app's call goes on") }
_ = w.run(3, within: 0.1, { Thread.sleep(forTimeInterval: 1.5); return 4 })
if case .busy = w.run(4, within: 1, { 5 }) { expect(true, "past the most hung apps, a new app is refused") } else { expect(false, "past the most hung apps, a new app is refused") }
Thread.sleep(forTimeInterval: 1.6)
if case .done(let v) = w.run(1, within: 1, { 6 }) { expect(v == 6, "once its call returns, the app is answered again") } else { expect(false, "once its call returns, the app is answered again") }

// a sent action is marked before a late answer is read
let s = Sent()
expect(!s.yes, "nothing sent yet")
s.mark()
expect(s.yes, "sent")

// still the one looked at: role, name, value, enabled; a frame is not among them
let a = Fields(role: "AXButton", subrole: "", name: "Press", value: "", enabled: true)
expect(a == Fields(role: "AXButton", subrole: "", name: "Press", value: "", enabled: true), "the same fields are the same element")
expect(a != Fields(role: "AXButton", subrole: "", name: "Press", value: "", enabled: false), "disabled since: changed")
expect(a != Fields(role: "AXButton", subrole: "", name: "Pressed", value: "", enabled: true), "renamed since: changed")
expect(a != Fields(role: "AXCheckBox", subrole: "", name: "Press", value: "", enabled: true), "another role: changed")

// what the model is shown
expect(Fields(role: "AXTextField", subrole: "AXSecureTextField", name: "Password", value: "hunter2", enabled: true).shown == "<hidden>", "a password field's value is hidden")
expect(Fields(role: "AXTextField", subrole: "", name: "Code", value: "\u{2022}\u{2022}\u{2022}\u{2022}", enabled: true).shown == "<hidden>", "a run of mask characters is hidden")
expect(Fields(role: "AXTextField", subrole: "", name: "Name", value: "Ada", enabled: true).shown == "Ada", "a plain value is shown")
expect(Fields([kAXRoleAttribute: "AXTextField", kAXValueAttribute: NSNumber(value: 3), "AXPlaceholderValue": "Count"]).name == "Count" , "a field named by its placeholder")
exit(failed == 0 ? 0 : 1)
`;

test("the engine's workers, freshness and what the model is shown, compiled alone", () => {
	const dir = mkdtempSync(join(tmpdir(), "kiso-engine-"));
	try {
		const sources = readdirSync(helper).filter((f) => f.endsWith(".swift") && f !== "main.swift").map((f) => join(helper, f));
		writeFileSync(join(dir, "main.swift"), engineProbe);
		execFileSync("xcrun", ["swiftc", "-swift-version", "5", "-target", "arm64-apple-macos15", "-module-cache-path", join(dir, "mc"), ...sources, join(dir, "main.swift"), "-o", join(dir, "probe")], { stdio: ["ignore", "ignore", "pipe"] });
		const run = spawnSync(join(dir, "probe"), [], { encoding: "utf8", timeout: 30_000 });
		const out = run.stdout ?? "";
		assert.doesNotMatch(out, /FAIL/, out);
		assert.equal(run.status, 0, out);
		assert.equal(out.trim().split("\n").length, 15, out);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
