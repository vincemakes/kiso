// What the person sees while the model uses an app, main's and the helper's halves: the overlay's holder (Overlay.swift, compiled with a
// probe, so no window is made), the page's calls for it, the helper's unasked lines, and what main adds to the tool's event (hold.ts).
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { parseCall } from "../../dist/browser/calls.js";
import { connect } from "../../dist/computer/helper.js";
import { heardLately, holds } from "../../dist/computer/hold.js";

const helper = fileURLToPath(new URL("../../helper/src", import.meta.url));

test("Take over refuses the page's next action in the helper and cancels what is in flight; given back, it must be looked at; the overlay's words are plain (a probe that makes no window)", () => {
	const dir = mkdtempSync(join(tmpdir(), "kiso-overlay-probe-"));
	try {
		const sources = readdirSync(helper).filter((f) => f.endsWith(".swift") && f !== "main.swift").map((f) => join(helper, f));
				writeFileSync(join(dir, "main.swift"), `import AppKit
var failed = 0
func expect(_ ok: Bool, _ what: String) { print((ok ? "ok " : "FAIL ") + what); if !ok { failed += 1 } }
// calls come on another thread, as the helper answers them; the main queue runs, so no panel is made but nothing waits forever
Thread.detachNewThread {
expect(Seam.overlay == nil, "until install, the overlay call is unknown")
Overlay.install()
expect(Seam.overlay?(["page": 1, "conversation": "w", "show": true])["error"] as? String == "NOT_ALLOWED", "a page it does not hold is not its to show")
expect(Seam.overlay?(["conversation": "w"])["error"] as? String == "BAD_REQUEST", "no page, no answer")
let o = Overlay.shared
nonisolated(unsafe) var cancelled = 0
Seam.cancel = { _ in cancelled += 1 }
expect(Seam.blocked(1) == nil, "a page never held is not refused here")
o.track(page: 1)
expect(Seam.blocked(1) == nil, "held by the model, it acts")
o.set(1, .human)
expect(Seam.blocked(1) == "TAKEN_OVER", "taken: its next action is refused at once")
Thread.sleep(forTimeInterval: 0.2)
expect(cancelled == 1, "and what is in flight is cancelled")
o.set(1, .agent)
expect(Seam.blocked(1) == "LOOK_FIRST", "given back: refused until it looks")
Seam.looked(1)
expect(Seam.blocked(1) == nil, "after a look it acts again")
Seam.dropped(1); o.track(page: 2); Thread.sleep(forTimeInterval: 0.2)
expect(Seam.blocked(1) == nil && Seam.blocked(2) == nil, "a page dropped is forgotten")
expect(Overlay.plain("Mail\\u{202E}\\u{0007}\\n" + String(repeating: "x", count: 60)).count == 40 && !Overlay.plain("a\\u{202E}b").contains("\\u{202E}"), "an app's name is plain and short")
expect(Overlay.asks([kCGWindowOwnerPID as String: getpid(), kCGWindowOwnerName as String: "SecurityAgent"]) && !Overlay.asks([kCGWindowOwnerPID as String: getpid(), kCGWindowOwnerName as String: "Numbers"]), "macOS asking for a password is told apart")
exit(failed == 0 ? 0 : 1)
}
RunLoop.main.run()
`);
		execFileSync("xcrun", ["swiftc", "-swift-version", "5", "-target", "arm64-apple-macos15", "-module-cache-path", join(dir, "mc"), ...sources, join(dir, "main.swift"), "-o", join(dir, "probe")], { stdio: ["ignore", "ignore", "pipe"] });
		const run = spawnSync(join(dir, "probe"), [], { encoding: "utf8", timeout: 60_000 });
		assert.doesNotMatch(run.stdout, /FAIL/, run.stdout);
		assert.equal(run.status, 0, run.stdout + run.stderr);
		assert.equal(run.stdout.trim().split("\n").length, 12, run.stdout);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("Take over: an action on that page never reaches the helper; given back, it is refused until the page is looked at", async () => {
	const sent = [];
	const w = wired({ open: () => ({ ok: true, page: 3 }), click: (r) => (sent.push(r), { ok: true }), look: () => ({ ok: true }) });
	w.h.tell({ type: "computer", work: "w", named: w.named });
	await w.link.call({ call: "open", conversation: "w", bundle_id: "com.apple.iWork.Numbers" });
	assert.equal((await w.link.call({ call: "click", conversation: "w", page: 3 })).ok, true, "held by the model, it acts");
	w.link.heard({ event: "bar", page: 3, conversation: "w", press: "take" });
	const taken = await w.link.call({ call: "click", conversation: "w", page: 3 });
	assert.equal(taken.error, "TAKEN_OVER");
	assert.match(String(taken.message), /taken this window over/);
	assert.equal((await w.link.call({ call: "click", conversation: "x", page: 3 })).ok, true, "only that conversation's page");
	w.link.heard({ event: "bar", page: 3, conversation: "w", press: "give" });
	assert.equal((await w.link.call({ call: "type", conversation: "w", page: 3 })).error, "LOOK_FIRST");
	assert.equal((await w.link.call({ call: "look", conversation: "w", page: 3 })).ok, true, "a look is never refused");
	assert.equal((await w.link.call({ call: "click", conversation: "w", page: 3 })).ok, true, "after a look it acts again");
	assert.equal(sent.length, 3, "the refused ones were never sent");
});

test("the page's calls for an app: exactly their keys, a page as `a<n>`, a level of two", () => {
	assert.deepEqual(parseCall({ op: "computer-level", work: "f/s", call: "c1", level: "use" }), { op: "computer-level", work: "f/s", call: "c1", level: "use" });
	assert.ok(parseCall({ op: "computer-show", work: "f/s", page: "a12" }));
	assert.ok(parseCall({ op: "computer-setup" }) && parseCall({ op: "computer-settings" }) && parseCall({ op: "computer-switch", on: false }));
	for (const bad of [
		{ op: "computer-level", work: "f/s", call: "c1", level: "full" },
		{ op: "computer-level", work: "f/s", call: "c1" },
		{ op: "computer-show", work: "f/s", page: "7" },
		{ op: "computer-show", work: "f/s", page: "a1", show: true },
		{ op: "computer-switch", on: "yes" },
		{ op: "computer-setup", work: "f/s" },
	])
		assert.equal(parseCall(bad), null, JSON.stringify(bad));
});

test("what the helper says unasked is heard as such, and never taken for the answer to a waiting call", async () => {
	const dir = mkdtempSync(join(tmpdir(), "kiso-heard-"));
	const path = join(dir, "h.sock");
	const server = createServer((s) => s.once("data", (d) => {
		const { id } = JSON.parse(String(d));
		s.write(`${JSON.stringify({ event: "bar", page: 3, conversation: "w", press: "take" })}\n`);
		setTimeout(() => s.write(`${JSON.stringify({ ok: true, id, said: "mine" })}\n`), 20);
	}));
	await new Promise((r) => server.listen(path, r));
	const link = await connect(path, dir);
	const heard = [];
	link.heard = (e) => heard.push(e);
	const answer = await link.call({ call: "hello" });
	link.close();
	await new Promise((r) => server.close(r));
	assert.equal(answer.said, "mine");
	assert.deepEqual(heard, [{ event: "bar", page: 3, conversation: "w", press: "take" }]);
});

/** A helper link that answers by call, and the events main sent the page. */
function wired(answers = {}) {
	const calls = [], sent = [], stops = [];
	const link = { call: async (r) => (calls.push(r), answers[r.call]?.(r) ?? { ok: true }), close: () => undefined, closed: new Promise(() => undefined) };
	const h = holds((e) => sent.push(e), (w) => stops.push(w), true, async (b) => (b === "com.apple.iWork.Numbers" ? "data:image/png;base64,AAAA" : undefined), () => true);
	h.link(link);
	const named = [{ call: "c1", app: "Numbers", bundle: "com.apple.iWork.Numbers", act: "open" }];
	return { h, link, calls, sent, stops, named, settle: () => new Promise((r) => setTimeout(r, 10)) };
}

test("main adds each app's icon and who holds each page; the bar's Stop stops the conversation; a page that went is no longer held", async () => {
	const w = wired({ open: () => ({ ok: true, page: 3 }) });
	const other = { type: "closed", tab: "t1" };
	w.h.tell(other);
	await w.link.call({ call: "open", conversation: "w", bundle_id: "com.apple.iWork.Numbers" });
	w.h.tell({ type: "computer", work: "w", named: w.named });
	await w.settle();
	assert.equal(w.sent[0], other, "any other event is passed on as it is");
	assert.deepEqual(w.sent[1], { type: "computer", work: "w", named: w.named, icons: { "com.apple.iWork.Numbers": "data:image/png;base64,AAAA" }, held: { a3: "agent" }, stops: 0 });
	w.link.heard({ event: "bar", page: 3, conversation: "w", press: "take" });
	await w.settle();
	assert.deepEqual(w.sent.at(-1).held, { a3: "human" }, "Take over on the bar is told to the page");
	w.link.heard({ event: "bar", page: 3, conversation: "w", press: "stop" });
	await w.settle();
	assert.deepEqual(w.stops, ["w"]);
	assert.equal(w.sent.at(-1).stops, 1, "and the page stops the run");
	w.link.heard({ event: "gone", page: 3, conversation: "w" });
	assert.deepEqual(heardLately.at(-1), { event: "gone", page: 3, conversation: "w" }, "what was heard is kept, the last 32, for the sitting's rows");
	await w.settle();
	assert.deepEqual(w.sent.at(-1).held, {}, "a window that went is held no more");
	await w.h.show("w", "a3");
	assert.deepEqual(w.calls.at(-1), { call: "overlay", conversation: "w", page: 3, show: true }, "Show asks the helper, which checks the page is the conversation's");
});

test("Settings lists what the helper granted, by conversation, and takes a revoke at once; it never starts the helper", async () => {
	const w = wired({ grant: (r) => ({ ok: true, level: r.bundle_id === "com.apple.mail" ? "look" : r.level }), status: () => ({ ok: true, accessibility: true, screenRecording: false }) });
	w.h.tell({ type: "computer", work: "w", named: w.named });
	await w.link.call({ call: "grant", conversation: "w", bundle_id: "com.apple.iWork.Numbers", level: "use" });
	await w.link.call({ call: "grant", conversation: "w", bundle_id: "com.apple.mail", level: "use" });
	await w.settle();
	const s = await w.h.settings();
	assert.deepEqual(s, { on: true, next: true, permitted: false, allowed: [{ work: "w", app: "Numbers", bundle: "com.apple.iWork.Numbers", level: "use", icon: "data:image/png;base64,AAAA" }, { work: "w", app: "com.apple.mail", bundle: "com.apple.mail", level: "look" }] }, JSON.stringify(s));
	await w.link.call({ call: "revoke", conversation: "w", bundle_id: "com.apple.mail" });
	assert.deepEqual((await w.h.settings()).allowed.map((a) => a.bundle), ["com.apple.iWork.Numbers"]);
	const off = holds(() => undefined, () => undefined, false, async () => undefined, () => false);
	assert.deepEqual(await off.settings(), { on: false, next: false }, "off: nothing is asked of anything");
});
