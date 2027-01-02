// What the person sees while the model uses an app, main's and the helper's halves: the overlay's holder (Overlay.swift, compiled with a
// probe, so no window is made), the page's calls for it, the helper's unasked lines, and what main adds to the tool's event (hold.ts).
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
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
KeyTap.create = { nil }   // no check makes a live tap over the person's typing (ADR-0072)
Overlay.draws = false
// calls come on another thread, as the helper answers them; the main queue runs, so nothing waits forever
Thread.detachNewThread {
expect(Seam.overlay == nil, "until install, the overlay call is unknown")
Overlay.install()
let o = Overlay.shared
// a take over cancels what is in flight off the caller's thread, so each page's count is waited for up to 5 s, never read at a
// fixed moment: a late cancel of another page, from an earlier take, cannot make up one that is missing (main, 2027-01-02)
nonisolated(unsafe) var cancelled: [Int: Int] = [:]
let cancelLock = NSLock()
let countCancel: (Int) -> Void = { p in cancelLock.lock(); cancelled[p, default: 0] += 1; cancelLock.unlock() }
Seam.cancel = countCancel
func cancels(_ want: [Int: Int]) -> Bool {
	func now() -> [Int: Int] { cancelLock.lock(); defer { cancelLock.unlock() }; return want.mapValues { _ in 0 }.merging(cancelled.filter { want[$0.key] != nil }) { $1 } }
	let until = Date().addingTimeInterval(5)
	while now().contains(where: { $0.value < want[$0.key]! }) && Date() < until { Thread.sleep(forTimeInterval: 0.005) }
	return now() == want
}
func at(_ p: Int) -> String { "\(Seam.blocked(p) ?? "acts") \(o.marked(page: p) ? "marked" : "unmarked")" }
expect(at(1) == "NO_WINDOW unmarked", "a page the overlay does not mark is refused: no edge, no bar, no Take over")
// pid 1 has no app, so Show activates nothing on this machine
Seam.held(1, 1, 101, "w")
expect(at(1) == "acts marked", "turn 1 opens: marked, and it acts")
Seam.droppedAll("w")
expect(at(1) == "LOOK_FIRST unmarked", "the run settles: its marks go, and an action without a look is refused")
Seam.looked(1) { false }
expect(at(1) == "acts marked", "turn 2 looks: the marks are back before it acts")
o.set(1, .human)
expect(at(1) == "TAKEN_OVER marked" && cancels([1: 1]), "taken over: refused at once, and what is in flight cancelled")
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
expect(at(1) == "NO_WINDOW unmarked", "taken over, settled, the window closes: nothing left behind")
Seam.held(2, 1, 102, "w"); Seam.held(3, 1, 103, "x"); o.set(3, .human); Seam.droppedAll(nil)
expect(at(2) == "NO_WINDOW unmarked", "asleep or a permission gone: the model's pages go")
expect(at(3) == "TAKEN_OVER marked", "the person's stays, bar and all")
Seam.held(5, 1, 103, "x")
expect(at(5) == "TAKEN_OVER marked", "awake, the window opened again is still the person's")
o.set(5, .agent); Seam.looked(5) { false }
expect(at(3) == "NO_WINDOW unmarked" && at(5) == "acts marked", "Return control: the kept hold ends, and the new page acts")
Seam.held(7, 1, 107, "x"); o.set(7, .human); Seam.droppedAll(nil); Seam.revoked("x", [2])
expect(at(7) == "TAKEN_OVER marked", "a revoke of another app leaves it")
Seam.revoked("x", [1])
expect(at(7) == "NO_WINDOW unmarked", "a revoke of its app ends it")
Seam.held(4, 1, 104, "w")
expect(Seam.overlay?(["page": 4, "conversation": "x", "show": true])["error"] as? String == "NOT_ALLOWED" && Seam.overlay?(["page": 4, "conversation": "w", "show": true])["ok"] as? Bool == true, "Show: only the conversation that opened it")
expect(Seam.overlay?(["conversation": "w"])["error"] as? String == "BAD_REQUEST", "no page, no answer")
// a look that arrived before the run's stop and ends after it (5846a5e5 put the marks back up, with no run going); its gate is the
// helper's own, registered on arrival as an action's is
_ = cancels([7: 1])   // page 7's take counted before the helper below sets its own cancel, as a late one would be lost there
let h = Helper(kiso: "", own: "")
Seam.held(6, 1, 106, "w")
let early = h.arrive(["call": "look", "conversation": "w", "page": 6])
_ = h.arrive(["call": "stop", "conversation": "w"])
Seam.looked(6) { early?.isCancelled == true }
expect(early != nil && at(6) == "LOOK_FIRST unmarked", "a look in flight when the run stops leaves the marks down when it ends")
let late = h.arrive(["call": "look", "conversation": "w", "page": 6])
Seam.looked(6) { late?.isCancelled == true }
expect(at(6) == "acts marked", "a look that arrived after the stop puts them back")
// the guide's call: no conversation needed; no panel and no drag any more, nothing asked unless asked for, no picture asked
let g = h.handle(["call": "guide"])
expect(g["ok"] as? Bool == true && g["drag"] == nil && g["asked"] == nil && (g["picture"] is NSNull), "the guide's call answers with no conversation, asks nothing, takes no picture")
Seam.held(5, 1, nil, "w")
expect(at(5) == "NO_WINDOW unmarked", "a page with no window number gets no marks, so it is not acted on")
// the holder is the window's (the critique of 2026-12-30, M1): a new page of a window the person took is theirs; given back on any
// page, all are; the bar's press is each page's; one edge and one bar for the window, the lowest marked page's
var bar: [String] = []
Seam.push = { l in bar.append("\(l["page"] as? Int ?? -1) \(l["press"] as? String ?? "")") }
Seam.cancel = countCancel   // the helper made above set its own
Seam.held(10, 1, 110, "w"); o.set(10, .human); Seam.held(11, 1, 110, "x")
expect(at(11) == "TAKEN_OVER marked", "a new page of a window the person has taken is theirs, whatever conversation opened it")
Seam.held(12, 1, 120, "w")
expect(at(12) == "acts marked", "another window of the same app is not")
o.set(11, .human)
expect(cancels([10: 2, 11: 1]), "taken over: what is in flight on every page of the window is cancelled")
o.pressed(11, "give")
expect(at(10) == "LOOK_FIRST marked" && at(11) == "LOOK_FIRST marked" && at(12) == "acts marked", "given back on one page: every page of the window, each looked at first")
expect(bar.sorted() == ["10 give", "11 give"], "the press is told for each page of the window")
// the person's hold outlives the page (A, 2026-12-30): the model closes the page and opens it again, and it is still theirs, the bar
// up all the while; it ends with Return control, the window going, a revoke, or a sleep
Seam.held(20, 1, 200, "w"); o.set(20, .human); Seam.closed(20); Seam.held(21, 1, 200, "w")
expect(o.marked(page: 20) && at(21) == "TAKEN_OVER marked", "closed and opened again: still the person's, and the bar stays up")
Seam.droppedAll("w")
expect(o.marked(page: 20) && at(21) == "TAKEN_OVER marked", "a stop keeps the hold")
Seam.closed(21)
expect(o.marked(page: 20) && at(21) == "NO_WINDOW unmarked", "a page closed beside the kept hold goes; the hold stays")
o.pressed(20, "give")
Seam.held(22, 1, 200, "w")
expect(at(20) == "NO_WINDOW unmarked" && at(22) == "acts marked", "Return control on the kept bar ends the hold: the next page of the window is Kiso's")
Seam.held(23, 1, 201, "w"); o.set(23, .human); Seam.dropped(23); Seam.held(24, 1, 201, "w")
expect(at(24) == "acts marked", "a revoke takes the page and the hold with it")
// Return control on a page kept only for the hold is told with its conversation, so main hands the app back (critique 2, N1)
var named: [String] = []; let barPush = Seam.push
Seam.push = { l in named.append(l["conversation"] as? String ?? "?") }
Seam.held(25, 1, 205, "v"); o.set(25, .human); Seam.closed(25); o.pressed(25, "give")
Seam.held(26, 1, 206, "v"); o.set(26, .human); Seam.droppedAll(nil); o.pressed(26, "give")
Seam.push = barPush
expect(named == ["v", "v"], "Return control on a page kept for the hold, closed by the model or after a sleep, names its conversation")
// the person's hand (D, 2026-12-30): before every send of a write, and between the chunks of a long one, their input in the held
// window, the one in front, refuses it and makes the window theirs, bar and all; at work in another window or app, it goes
// what counts (the lead, 2026-12-30): a key, or a button pressed with the pointer inside the held window, newer than the app's coming
// to the front and than this page's last check (2 s for its first); movement, scrolling and modifiers alone never do
func took(front: pid_t? = 7, top: Int? = 41, fronted: Double? = 10, checked: Double? = nil, key: Double? = nil, click: Double? = nil, inside: Bool = true) -> Bool {
	Hand.took(front: front, top: top, pid: 7, windowId: 41, fronted: fronted, checked: checked, now: 13, key: key, click: click, inside: inside)
}
expect(!took(), "watching with the mouse moving, or holding a modifier: no key, no press, not taken")
expect(!took(fronted: 10.05, key: 10), "\u{2318}Tab to the app: the key came before it was in front, not taken")
expect(!took(fronted: 10.05, click: 10, inside: true), "the click that brought it to the front: not taken")
expect(took(click: 12.5, inside: true), "a click in the window, after it came to the front: taken")
expect(took(key: 12.5), "a key in it: taken")
expect(!took(top: 42, click: 12.5, inside: false) && !took(click: 12.5, inside: false), "a click in another window of the same app: not taken")
expect(!took(fronted: nil, key: 12.5), "when it came to the front is not known: not taken")
expect(took(fronted: 2, checked: 9, key: 10) && !took(fronted: 2, checked: 11, key: 10) && !took(fronted: 2, key: 10.5), "a slow typist: a key since the page's last check counts; one judged already does not; with no check, the last 2 s")
expect(!took(front: 8, key: 12.5) && !took(top: 42, key: 12.5), "another app in front, or another window of it: not taken")
// a press on the bar is no work in the window: giving back stamps the last check of every page of the window (the bar may lie in
// a window that fills the screen); an app in front since before the helper started came there at the helper's start
Seam.held(40, 1, 400, "w"); Seam.held(41, 1, 400, "w"); o.set(40, .human)
let given = ProcessInfo.processInfo.systemUptime; o.set(41, .agent)
expect((Hand.last(40) ?? 0) >= given && (Hand.last(41) ?? 0) >= given, "Return control stamps each page of the window: its own press takes nothing back")
expect(Hand.frontTime(99_999) != nil && Hand.frontTime(99_999)! <= ProcessInfo.processInfo.systemUptime, "an app in front before the helper started came there at the helper's start")
Hand.now = { _, _, w in w == 300 }
Seam.held(30, 1, 300, "w"); Seam.held(31, 1, 301, "w")
let mine = h.arrive(["call": "type", "page": 30, "conversation": "w"])!, theirs = h.arrive(["call": "set", "page": 31, "conversation": "w"])!
expect(!mine.claim() && at(30) == "TAKEN_OVER marked" && bar.contains("30 take"), "their input in the held window: the write is refused and the window is theirs, bar and all")
expect(theirs.claim() && at(31) == "acts marked", "at work in another window: the write goes")
Hand.now = { _, _, _ in false }
expect(Overlay.face([3: true, 2: false, 5: true]) == 3 && Overlay.face([2: false]) == nil, "one edge and one bar per window: the lowest page that is marked draws them")
expect(Overlay.plain("Mail\u{202E}\u{0007}\n" + String(repeating: "x", count: 60)).count == 40 && !Overlay.plain("a\u{202E}b").contains("\u{202E}"), "an app's name is plain and short")
let realBundle = Overlay.bundleOf
Overlay.bundleOf = { [7: "com.apple.SecurityAgent", 8: "com.apple.accessibility.universalAccessAuthWarn", 9: "com.apple.LocalAuthentication.UIAgent", 10: "com.apple.iWork.Numbers"][$0] ?? "" }
// a Chinese Mac names its processes in Chinese: only the bundle id counts, never the owner name
expect(Overlay.asks([kCGWindowOwnerPID as String: Int32(7), kCGWindowOwnerName as String: "\\u{5b89}\\u{5168}\\u{4ee3}\\u{7406}"]) && Overlay.asks([kCGWindowOwnerPID as String: Int32(8), kCGWindowOwnerName as String: "\\u{8f85}\\u{52a9}\\u{529f}\\u{80fd}\\u{6388}\\u{6743}"]) && Overlay.asks([kCGWindowOwnerPID as String: Int32(9), kCGWindowOwnerName as String: "coreautha"]), "macOS asking for a password or a permission is told apart by bundle id, in any language")
expect(!Overlay.asks([kCGWindowOwnerPID as String: Int32(10), kCGWindowOwnerName as String: "SecurityAgent"]) && !Overlay.asks([kCGWindowOwnerPID as String: Int32(11), kCGWindowOwnerName as String: "universalAccessAuthWarn"]), "an app that names itself SecurityAgent is not macOS asking")
Overlay.bundleOf = realBundle
// the strip in Kiso's window beside the app: its keys go the bar's own way (no second state), only for the conversation that holds
// the page; the bar stands aside only while that window is on screen here (not minimised, hidden or on another Space)
nonisolated(unsafe) var pushed: [String] = []
Seam.push = { l in pushed.append("\(l["event"] ?? "")/\(l["press"] ?? "")") }
Seam.held(7, 1, 107, "w"); Seam.cancel = countCancel
expect(Seam.overlay?(["page": 7, "conversation": "x", "press": "take"])["error"] as? String == "NOT_ALLOWED" && at(7) == "acts marked" && pushed.isEmpty, "the strip's keys: only the conversation that holds the page")
expect(Seam.overlay?(["page": 7, "conversation": "w", "press": "drop"])["error"] as? String == "BAD_REQUEST", "the strip has three keys and no other")
_ = Seam.overlay?(["page": 7, "conversation": "w", "press": "take"])
expect(at(7) == "TAKEN_OVER marked" && cancels([7: 2]) && pushed == ["bar/take"], "Take over in the strip: refused at once, in flight cancelled, told to main as the bar's")
_ = Seam.overlay?(["page": 7, "conversation": "w", "press": "give"]); _ = Seam.overlay?(["page": 7, "conversation": "w", "press": "stop"])
expect(at(7) == "LOOK_FIRST marked" && pushed == ["bar/take", "bar/give", "bar/stop"], "Return control and Stop in the strip: as the bar's")
let kiso: [[String: Any]] = [[kCGWindowNumber as String: 900]]
expect(o.barShown(page: 7, in: kiso) && o.barShown(page: 7, in: []), "no strip: the bar shows")
expect(Seam.overlay?(["page": 7, "conversation": "x", "strip": 900])["error"] as? String == "NOT_ALLOWED" && o.barShown(page: 7, in: kiso), "a strip only from the conversation that holds the page")
_ = Seam.overlay?(["page": 7, "conversation": "w", "strip": 900])
expect(!o.barShown(page: 7, in: kiso) && o.barShown(page: 7, in: []), "the strip on screen: no bar; Kiso's window minimised, hidden or on another Space: the bar")
// one bar for the window (the engine's, 2026-12-30): the strip of one of its pages stands for all of them; another window keeps its bar
Seam.held(8, 1, 107, "w"); Seam.held(9, 1, 108, "w")
expect(!o.barShown(page: 8, in: kiso) && o.barShown(page: 9, in: kiso), "the strip stands for every page of its window, and only of its window")
Seam.closed(8); Seam.closed(9)
_ = Seam.overlay?(["page": 7, "conversation": "w", "strip": NSNull()])
expect(o.barShown(page: 7, in: kiso), "the strip gone: the bar is back")
// Kiso's window beside, on top, over the held window: a point there is still the app's (events go to its process, not the screen)
let over: [[String: Any]] = [[kCGWindowOwnerPID as String: Int32(999), kCGWindowNumber as String: 900, kCGWindowOwnerName as String: "Kiso", kCGWindowBounds as String: ["X": 0.0, "Y": 0.0, "Width": 380.0, "Height": 800.0]], [kCGWindowOwnerPID as String: Int32(1), kCGWindowNumber as String: 107, kCGWindowOwnerName as String: "Numbers", kCGWindowBounds as String: ["X": 0.0, "Y": 0.0, "Width": 600.0, "Height": 500.0]]]
expect(Point.top(at: CGPoint(x: 50, y: 50), in: over, of: 1)?.id == 107, "Kiso's window over the held window does not cover it for an act")
exit(0)
}
RunLoop.main.run()
`);
		execFileSync("xcrun", ["swiftc", "-swift-version", "5", "-target", "arm64-apple-macos15", "-module-cache-path", join(dir, "mc"), ...sources, join(dir, "main.swift"), "-o", join(dir, "probe")], { stdio: ["ignore", "ignore", "pipe"] });
		const run = spawnSync(join(dir, "probe"), [], { encoding: "utf8", timeout: 60_000 });
		assert.doesNotMatch(run.stdout, /FAIL/, run.stdout);
		assert.equal(run.status, 0, run.stdout + run.stderr);
		assert.equal(run.stdout.trim().split("\n").length, 63, run.stdout);
		// one check for every write, in the gate every send claims; an AX write waits for no one working elsewhere
		assert.match(readFileSync(join(helper, "Workers.swift"), "utf8"), /func claim\(\) -> Bool \{[^\n]*Seam\.hand\(page\)/, "the gate asks the person's hand before each send");
		assert.doesNotMatch(readFileSync(join(helper, "Web.swift"), "utf8"), /Point\.pause\(\)/, "a web field's write waits for no one");
		// asleep on arrival, nothing was sent: not "uncertain" (critique 2, N7); an act in flight at the sleep keeps its own answer
		assert.match(readFileSync(join(helper, "Calls.swift"), "utf8"), /if sleeping && [^\n]*return err\("ASLEEP", \["result": "not_sent"\]\)/, "asleep on arrival: not sent");
		// the close's answer says whether the overlay kept the page for the person's hold, so main forgets it only when not (N2)
		assert.match(readFileSync(join(helper, "Calls.swift"), "utf8"), /return \["ok": true, "kept": Seam\.blocked\(req\["page"\] as\? Int \?\? -1\) == "TAKEN_OVER"\]/, "close answers kept");
		// a close is the model's, so it keeps the person's hold; it is taken away in its one place, on arrival; a revoke does not keep it
		assert.equal(readFileSync(join(helper, "Calls.swift"), "utf8").match(/Seam\.closed\(p\)/g)?.length, 1, "close's one place keeps the hold");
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
	assert.ok(parseCall({ op: "beside" }) && parseCall({ op: "computer-press", work: "f/s", page: "a3", press: "give" }) && parseCall({ op: "computer-strip", work: "f/s", page: "a3" }) && parseCall({ op: "computer-strip", work: "", page: "" }));
	for (const bad of [
		{ op: "computer-level", work: "f/s", call: "c1", level: "full" },
		{ op: "computer-level", work: "f/s", call: "c1" },
		{ op: "computer-show", work: "f/s", page: "7" },
		{ op: "computer-show", work: "f/s", page: "a1", show: true },
		{ op: "computer-switch", on: "yes" },
		{ op: "computer-setup", work: "f/s" },
		{ op: "beside", on: true },
		{ op: "computer-press", work: "f/s", page: "a3", press: "drop" },
		{ op: "computer-press", work: "f/s", page: "", press: "stop" },
		{ op: "computer-strip", work: "f/s", page: "3" },
		{ op: "computer-strip", work: "f/s" },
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
	const h = holds((e) => sent.push(e), (w) => stops.push(w), true, async (b) => (b === "com.apple.iWork.Numbers" ? "data:image/png;base64,AAAA" : undefined), () => true, () => 900);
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
	assert.deepEqual(w.sent[1], { type: "computer", work: "w", named: w.named, icons: { "com.apple.iWork.Numbers": "data:image/png;base64,AAAA" }, held: { a3: "agent" }, stops: 0, apps: { a3: "com.apple.iWork.Numbers" } });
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
	const w = wired({ open: (r) => ({ ok: true, page: r.bundle_id === "com.apple.iWork.Numbers" ? 3 : 4 }), close: () => ({ ok: true, kept: true }) });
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

test("a closed page is forgotten unless the helper says it kept it for the person's hold (critique 2, N2)", async () => {
	const kept = new Set([3]);
	const w = wired({ open: (r) => ({ ok: true, page: r.bundle_id === "com.apple.iWork.Numbers" ? 3 : 4 }), close: (r) => ({ ok: true, kept: kept.has(r.page) }) });
	const N = "com.apple.iWork.Numbers";
	await w.link.call({ call: "open", conversation: "w", bundle_id: N });
	await w.link.call({ call: "open", conversation: "w", bundle_id: "com.apple.TextEdit" });
	await w.link.call({ call: "close", conversation: "w", page: 4 });
	assert.equal(w.h.holding(), true, "the Numbers page is still open");
	w.link.heard({ event: "bar", page: 3, conversation: "w", press: "take" });
	await w.link.call({ call: "close", conversation: "w", page: 3 });
	assert.equal(w.h.taken(N), true, "kept by the helper: still the person's");
	kept.delete(3);
	await w.link.call({ call: "close", conversation: "w", page: 3 });
	assert.equal(w.h.taken(N), false, "not kept (another page of the window carries the hold): forgotten here");
	assert.equal(w.h.holding(), false, "both closed: nothing held, so no shortcut offered");
});

test("a page kept past the model's close leaves main once the person gives it back: the helper dropped it on the give (critique 3)", async () => {
	const N = "com.apple.iWork.Numbers";
	const w = wired({ open: () => ({ ok: true, page: 3 }), close: () => ({ ok: true, kept: true }) });
	await w.link.call({ call: "open", conversation: "w", bundle_id: N });
	w.link.heard({ event: "bar", page: 3, conversation: "w", press: "take" });
	await w.link.call({ call: "close", conversation: "w", page: 3 });
	assert.equal(w.h.taken(N), true, "kept: still the person's");
	w.link.heard({ event: "bar", page: 3, conversation: "w", press: "give" });
	assert.equal(w.h.taken(N), false, "given back: not the person's");
	assert.equal(w.h.holding(), false, "and gone from main, so no shortcut offered with nothing held");
	// a page the model has not closed stays the model's on a give, as before
	await w.link.call({ call: "open", conversation: "w", bundle_id: N });
	w.link.heard({ event: "bar", page: 3, conversation: "w", press: "take" });
	w.link.heard({ event: "bar", page: 3, conversation: "w", press: "give" });
	assert.equal(w.h.holding(), true, "an open page given back is the model's again");
});

test("after a sleep, a page the person held and then gives back leaves main too: the helper kept it as a closed one (critique 4)", async () => {
	const N = "com.apple.iWork.Numbers";
	for (const how of ["asleep", "forget"]) {
		const w = wired({ open: () => ({ ok: true, page: 3 }), look: () => ({ ok: false, error: "ASLEEP", result: "not_sent" }) });
		await w.link.call({ call: "open", conversation: "w", bundle_id: N });
		w.link.heard({ event: "bar", page: 3, conversation: "w", press: "take" });
		if (how === "asleep") await w.link.call({ call: "look", conversation: "w", page: 3 });
		else w.h.forget();
		assert.equal(w.h.taken(N), true, `${how}: the person's hold stays`);
		w.link.heard({ event: "bar", page: 3, conversation: "w", press: "give" });
		assert.equal(w.h.holding(), false, `${how}: given back, gone from main, so no shortcut offered with nothing held`);
	}
});

test("a hold the helper ends without a bar event ends here too: revoke, sleep, a permission gone, the helper's end", async () => {
	const N = "com.apple.iWork.Numbers";
	let end;
	const w = wired({ open: () => ({ ok: true, page: 3 }), look: () => ({ ok: false, error: "ASLEEP", result: "not_sent" }), click: () => ({ ok: false, error: "PERMISSION_GONE", permission: "accessibility" }) });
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
	// the person's hold outlives a sleep and a permission gone (the lead, 2026-12-31): the helper keeps it, so main does; the model's go
	await take();
	await w.link.call({ call: "open", conversation: "v", bundle_id: "com.apple.TextEdit" });
	await w.link.call({ call: "look", conversation: "w", page: 3 });
	assert.equal(w.h.taken(N), true, "the Mac slept: the person still holds it");
	await w.settle();
	assert.deepEqual(w.sent.at(-1)?.held, { a3: "human" }, "and the card still shows it");
	assert.equal(w.h.holding(), true);
	await w.link.call({ call: "open", conversation: "v", bundle_id: "com.apple.TextEdit" });
	await w.link.call({ call: "click", conversation: "w", page: 3 });
	assert.equal(w.h.taken(N), true, "a permission went: the person still holds it");
	w.h.tell({ type: "computer", work: "v", named: w.named });
	await w.settle();
	assert.deepEqual(w.sent.at(-1)?.held, {}, "the model's page went");
	w.h.forget();
	assert.equal(w.h.taken(N), true, "the Mac is going to sleep (main.ts hears it): the person's hold stays");
	await take();
	const link = { call: async () => ({ ok: true, page: 5 }), close: () => undefined, closed: new Promise((r) => (end = r)) };
	w.h.link(link);
	await link.call({ call: "open", conversation: "w", bundle_id: N });
	link.heard({ event: "bar", page: 5, conversation: "w", press: "take" });
	end();
	await w.settle();
	assert.equal(w.h.taken(N), false, "the helper ended: nothing it held is held");
});

// Kiso's window beside the app (src/beside.ts): its strip has the bar's keys, and the bar stands aside while the strip shows
test("the strip's keys go the bar's way, through the helper, and main keeps no holder of its own", async () => {
	const w = wired({ open: () => ({ ok: true, page: 3 }) });
	assert.ok(!w.h.holding());
	await w.link.call({ call: "open", conversation: "w", bundle_id: "com.apple.iWork.Numbers" });
	assert.ok(w.h.holding(), "Kiso holds an app: the key to go beside is offered");
	for (const press of ["take", "give", "stop"]) {
		await w.h.press("w", "a3", press);
		assert.deepEqual(w.calls.at(-1), { call: "overlay", conversation: "w", page: 3, press });
	}
	w.h.tell({ type: "computer", work: "w", named: w.named });
	await w.settle();
	assert.deepEqual([w.sent.at(-1).held, w.stops], [{ a3: "agent" }, []], "nothing changes in main until the helper tells it, as for the bar");
	w.link.heard({ event: "bar", page: 3, conversation: "w", press: "take" });
	await w.settle();
	assert.deepEqual(w.sent.at(-1).held, { a3: "human" });
});

test("the bar stands aside for the one page the strip shows: another conversation's app keeps its bar", async () => {
	const pages = { "com.apple.iWork.Numbers": 3, "com.apple.mail": 4 };
	const w = wired({ open: (r) => ({ ok: true, page: pages[r.bundle_id] }) });
	await w.link.call({ call: "open", conversation: "w", bundle_id: "com.apple.iWork.Numbers" });
	await w.link.call({ call: "open", conversation: "v", bundle_id: "com.apple.mail" });
	const strips = () => w.calls.filter((c) => "strip" in c).map((c) => `${c.conversation}/${c.page} ${c.strip}`);
	await w.h.strip("w", "a3");
	assert.deepEqual(strips(), ["w/3 900"], "only Numbers' bar stands aside: Mail, the other conversation's, keeps its own");
	await w.h.strip("w", "a3");
	assert.deepEqual(strips(), ["w/3 900"], "said once");
	await w.h.strip("v", "a4");
	assert.deepEqual(strips(), ["w/3 900", "w/3 null", "v/4 900"], "the person goes to the other conversation: the strip follows, and Numbers has its bar again");
	await w.h.strip("x", "a9");
	assert.deepEqual(strips(), ["w/3 900", "w/3 null", "v/4 900", "v/4 null"], "a page no conversation holds has no strip");
	await w.h.strip("v", "a4");
	await w.h.strip("", "");
	assert.equal(strips().at(-1), "v/4 null", "back to the full window: every bar is back");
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
