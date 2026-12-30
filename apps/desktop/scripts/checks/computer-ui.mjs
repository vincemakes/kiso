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
import { holds } from "../../dist/computer/hold.js";

const helper = fileURLToPath(new URL("../../helper/src", import.meta.url));

// Each row in both directions; on 40884626 the helper forgot a page when its run settled (no marks on the next turn's actions, and
// a page the person took over lost its holder and its bar) and main kept a holder of its own that then refused every action.
test("who holds a page is the helper's alone, across runs: marks back at the next look; the person's page keeps its bar; nothing done unseen (a probe that makes no panel)", () => {
	const dir = mkdtempSync(join(tmpdir(), "kiso-overlay-probe-"));
	try {
		const sources = readdirSync(helper).filter((f) => f.endsWith(".swift") && f !== "main.swift").map((f) => join(helper, f));
		writeFileSync(join(dir, "main.swift"), String.raw`import AppKit
func expect(_ ok: Bool, _ what: String) { print((ok ? "ok " : "FAIL ") + what) }
Overlay.draws = false
// calls come on another thread, as the helper answers them; the main queue runs, so nothing waits forever
Thread.detachNewThread {
expect(Seam.overlay == nil, "until install, the overlay call is unknown")
Overlay.install()
let o = Overlay.shared
nonisolated(unsafe) var cancelled = 0
Seam.cancel = { _ in cancelled += 1 }
func at(_ p: Int) -> String { "\(Seam.blocked(p) ?? "acts") \(o.marked(page: p) ? "marked" : "unmarked")" }
expect(at(1) == "acts unmarked", "a page never held is not the overlay's")
// pid 1 has no app, so Show activates nothing on this machine
Seam.held(1, 1, 101, "w")
expect(at(1) == "acts marked", "turn 1 opens: marked, and it acts")
Seam.droppedAll("w")
expect(at(1) == "LOOK_FIRST unmarked", "the run settles: its marks go, and an action without a look is refused")
Seam.looked(1) { false }
expect(at(1) == "acts marked", "turn 2 looks: the marks are back before it acts")
o.set(1, .human); Thread.sleep(forTimeInterval: 0.2)
expect(at(1) == "TAKEN_OVER marked" && cancelled == 1, "taken over: refused at once, and what is in flight cancelled")
Seam.droppedAll("w")
expect(at(1) == "TAKEN_OVER marked", "the run settles: the person's page keeps its holder and its bar")
Seam.looked(1) { false }
expect(at(1) == "TAKEN_OVER marked", "a new turn's look: still the person's")
o.set(1, .agent)
expect(at(1) == "LOOK_FIRST marked", "Return control during a run: looked at first")
Seam.looked(1) { false }
expect(at(1) == "acts marked", "then it acts")
o.set(1, .human); Seam.droppedAll("w"); o.set(1, .agent)
expect(at(1) == "LOOK_FIRST unmarked", "Return control with no run going: no marks until the next look")
Seam.looked(1) { false }
expect(at(1) == "acts marked", "and back at it")
o.set(1, .human); Seam.droppedAll("w"); Seam.dropped(1)
expect(at(1) == "acts unmarked", "taken over, settled, the window closes: nothing left behind")
Seam.held(2, 1, 102, "w"); Seam.held(3, 1, 103, "x"); Seam.droppedAll(nil)
expect(at(2) == "acts unmarked" && at(3) == "acts unmarked", "asleep or a permission gone: every page goes")
Seam.held(4, 1, 104, "w")
expect(Seam.overlay?(["page": 4, "conversation": "x", "show": true])["error"] as? String == "NOT_ALLOWED" && Seam.overlay?(["page": 4, "conversation": "w", "show": true])["ok"] as? Bool == true, "Show: only the conversation that opened it")
expect(Seam.overlay?(["conversation": "w"])["error"] as? String == "BAD_REQUEST", "no page, no answer")
// a look that arrived before the run's stop and ends after it (5846a5e5 put the marks back up, with no run going); its gate is the
// helper's own, registered on arrival as an action's is
let h = Helper(kiso: "", own: "")
Seam.held(6, 1, 106, "w")
let early = h.arrive(["call": "look", "conversation": "w", "page": 6])
_ = h.arrive(["call": "stop", "conversation": "w"])
Seam.looked(6) { early?.isCancelled == true }
expect(early != nil && at(6) == "LOOK_FIRST unmarked", "a look in flight when the run stops leaves the marks down when it ends")
let late = h.arrive(["call": "look", "conversation": "w", "page": 6])
Seam.looked(6) { late?.isCancelled == true }
expect(at(6) == "acts marked", "a look that arrived after the stop puts them back")
// the guide's call: no conversation needed, no panel when hidden; its drag offers Finder's every operation and says how it ended
let g = h.handle(["call": "guide", "icon": NSNull()])
expect(g["ok"] as? Bool == true && g["drag"] as? String == "idle" && g["ended"] == nil && (g["picture"] is NSNull), "the guide's call answers with no conversation, nothing dragged, no picture asked")
expect(Drag.ops(Drag.mask) == "copy|link" && Drag.ops([]) == "none", "the drag offers copy and link alone, never a move or a delete of the bundle, and a refused drop reads none")
Seam.held(5, 1, nil, "w")
expect(at(5) == "acts unmarked", "a page with no window to mark is not the overlay's")
expect(Overlay.plain("Mail\u{202E}\u{0007}\n" + String(repeating: "x", count: 60)).count == 40 && !Overlay.plain("a\u{202E}b").contains("\u{202E}"), "an app's name is plain and short")
expect(Overlay.asks([kCGWindowOwnerPID as String: getpid(), kCGWindowOwnerName as String: "SecurityAgent"]) && !Overlay.asks([kCGWindowOwnerPID as String: getpid(), kCGWindowOwnerName as String: "Numbers"]), "macOS asking for a password is told apart")
exit(0)
}
RunLoop.main.run()
`);
		execFileSync("xcrun", ["swiftc", "-swift-version", "5", "-target", "arm64-apple-macos15", "-module-cache-path", join(dir, "mc"), ...sources, join(dir, "main.swift"), "-o", join(dir, "probe")], { stdio: ["ignore", "ignore", "pipe"] });
		const run = spawnSync(join(dir, "probe"), [], { encoding: "utf8", timeout: 60_000 });
		assert.doesNotMatch(run.stdout, /FAIL/, run.stdout);
		assert.equal(run.status, 0, run.stdout + run.stderr);
		assert.equal(run.stdout.trim().split("\n").length, 23, run.stdout);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("main refuses nothing itself: an action on a page the person holds goes to the helper, which answers it", async () => {
	const w = wired({ open: () => ({ ok: true, page: 3 }), click: () => ({ ok: false, error: "TAKEN_OVER" }) });
	await w.link.call({ call: "open", conversation: "w", bundle_id: "com.apple.iWork.Numbers" });
	w.link.heard({ event: "bar", page: 3, conversation: "w", press: "take" });
	assert.equal((await w.link.call({ call: "click", conversation: "w", page: 3 })).error, "TAKEN_OVER");
	assert.equal(w.calls.filter((c) => c.call === "click").length, 1, "the click was the helper's to refuse");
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
	await w.settle();
	assert.deepEqual(w.sent.at(-1).held, {}, "a window that went is held no more");
	await w.h.show("w", "a3");
	assert.deepEqual(w.calls.at(-1), { call: "overlay", conversation: "w", page: 3, show: true }, "Show asks the helper, which checks the page is the conversation's");
});

test("an app the person took a window of is theirs until they give it back or the window goes, whatever the model closes", async () => {
	const w = wired({ open: (r) => ({ ok: true, page: r.bundle_id === "com.apple.iWork.Numbers" ? 3 : 4 }) });
	const N = "com.apple.iWork.Numbers";
	await w.link.call({ call: "open", conversation: "w", bundle_id: N });
	await w.link.call({ call: "open", conversation: "w", bundle_id: "com.apple.TextEdit" });
	assert.equal(w.h.taken(N), false);
	// the helper tells each page of the window; typing or clicking in it while Kiso writes is told as the same press
	w.link.heard({ event: "bar", page: 3, conversation: "w", press: "take" });
	await w.settle();
	assert.equal(w.h.taken(N), true, "use.ts refuses a fresh open of it");
	assert.equal(w.h.taken("com.apple.TextEdit"), false, "another app is not");
	await w.link.call({ call: "open", conversation: "x", bundle_id: "com.apple.TextEdit" });
	assert.equal(w.h.taken(N), true, "for every conversation: the helper's holder is the window's");
	await w.link.call({ call: "close", conversation: "w", page: 3 });
	assert.equal(w.h.taken(N), true, "the model's close does not hand it back");
	w.link.heard({ event: "bar", page: 3, conversation: "w", press: "give" });
	assert.equal(w.h.taken(N), false, "Return control does");
	w.link.heard({ event: "bar", page: 3, conversation: "w", press: "take" });
	w.link.heard({ event: "gone", page: 3, conversation: "w" });
	assert.equal(w.h.taken(N), false, "and so does the window going");
});

test("a hold the helper ends without a bar event ends here too: revoke, sleep, a permission gone, the helper's end", async () => {
	const N = "com.apple.iWork.Numbers";
	let end;
	const w = wired({ open: () => ({ ok: true, page: 3 }), look: () => ({ ok: false, error: "ASLEEP", result: "uncertain" }), click: () => ({ ok: false, error: "PERMISSION_GONE", permission: "accessibility" }) });
	const take = async () => (await w.link.call({ call: "open", conversation: "w", bundle_id: N }), w.link.heard({ event: "bar", page: 3, conversation: "w", press: "take" }), assert.equal(w.h.taken(N), true));
	await take();
	w.h.tell({ type: "computer", work: "w", named: w.named });
	await w.settle();
	assert.deepEqual(w.sent.at(-1).held, { a3: "human" });
	await w.link.call({ call: "revoke", conversation: "w", bundle_id: "com.apple.TextEdit" });
	assert.equal(w.h.taken(N), true, "another app's revoke leaves it");
	await w.link.call({ call: "revoke", conversation: "w", bundle_id: N });
	assert.equal(w.h.taken(N), false, "revoke (Stop using, the conversation's end) drops the helper's pages and their holder");
	await w.settle();
	assert.deepEqual(w.sent.at(-1)?.held, {}, "and the card no longer shows the person holding it");
	await take();
	await w.link.call({ call: "look", conversation: "w", page: 3 });
	assert.equal(w.h.taken(N), false, "the Mac slept: the helper dropped every page");
	await take();
	await w.link.call({ call: "click", conversation: "w", page: 3 });
	assert.equal(w.h.taken(N), false, "a permission went: the helper dropped every page");
	await take();
	w.h.forget();
	assert.equal(w.h.taken(N), false, "the Mac is going to sleep (main.ts hears it)");
	await take();
	const link = { call: async () => ({ ok: true, page: 5 }), close: () => undefined, closed: new Promise((r) => (end = r)) };
	w.h.link(link);
	await link.call({ call: "open", conversation: "w", bundle_id: N });
	link.heard({ event: "bar", page: 5, conversation: "w", press: "take" });
	end();
	await w.settle();
	assert.equal(w.h.taken(N), false, "the helper ended: nothing it held is held");
});

test("Settings lists the tool's own grants, with the icons main has; it never starts the helper", async () => {
	const w = wired({ status: () => ({ ok: true, accessibility: true, screenRecording: false }) });
	w.h.tell({ type: "computer", work: "w", named: w.named });
	await w.settle();
	const grants = [{ work: "w", app: "Numbers", bundle: "com.apple.iWork.Numbers", level: "use" }, { work: "w", app: "Mail", bundle: "com.apple.mail", level: "look" }];
	const s = await w.h.settings(() => grants);
	assert.deepEqual(s, { on: true, next: true, permitted: false, allowed: [{ ...grants[0], icon: "data:image/png;base64,AAAA" }, grants[1]] }, JSON.stringify(s));
	const off = holds(() => undefined, () => undefined, false, async () => undefined, () => false);
	assert.deepEqual(await off.settings(() => undefined), { on: false, next: false }, "off: nothing is asked of anything");
});
