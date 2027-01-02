// The overlay Kiso Computer Use draws on a window it uses (Overlay.swift), with no grant: the helper's own sources, built with a probe that
// opens a test window of its own (a sheet of made-up figures) and holds it through the seam as Calls.swift does. The edge and the bar
// go just above that window, follow it moved and resized, stay under a window that covers it, sit over its bottom edge when the screen
// has no room below; they never become key and are left out of pictures; Take over refuses the next action at once and cancels what
// is in flight, Return control asks for a look first, Stop is told to main, a settled run takes the model's marks until the next look
// and leaves the person's bar, and a window that went takes its overlay along. Pictures,
// light and dark, are drawn from the probe's own windows in their order on screen, which needs no Screen Recording. macOS asking for
// a password: no process but macOS can make that window, so the list of windows the overlay reads has one added over the window.
// Opens windows: the Desktop job (in all.mjs) or the mini. KISO_OVERLAY_SHOTS, else KISO_DESKTOP_SHOTS: where the pictures go (else a temporary folder).
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { checker } from "./lib.mjs";

const { check, verdict } = checker("overlay");
const src = fileURLToPath(new URL("../../helper/src", import.meta.url));
const lab = mkdtempSync(join(tmpdir(), "kiso-overlay-"));
const kept = process.env.KISO_OVERLAY_SHOTS ?? process.env.KISO_DESKTOP_SHOTS, shots = kept ?? join(lab, "shots");
mkdirSync(shots, { recursive: true });
const PROBE = String.raw`import AppKit
setvbuf(stdout, nil, _IOLBF, 0)
let out = CommandLine.arguments.last!
var pushed: [String] = [], cancelled = 0
func expect(_ ok: Bool, _ what: String) { print((ok ? "ok " : "FAIL ") + what) }
Seam.push = { l in DispatchQueue.main.async { pushed.append("\(l["event"] ?? "")/\(l["press"] ?? "")") } }
Seam.cancel = { _ in DispatchQueue.main.async { cancelled += 1 } }
Overlay.install()

/// what an app's window shows: a sheet of made-up figures
final class Sheet: NSView {
	override var isFlipped: Bool { true }
	override func draw(_ r: NSRect) {
		let dark = effectiveAppearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
		(dark ? NSColor(white: 0.12, alpha: 1) : .white).setFill(); bounds.fill()
		let rows = [["", "Jan", "Feb", "Mar"], ["Rent", "1,200", "1,200", "1,200"], ["Food", "410", "385", "432"], ["Travel", "96", "140", "88"], ["Total", "1,706", "1,725", "1,720"]]
		let ink: [NSAttributedString.Key: Any] = [.font: NSFont.systemFont(ofSize: 13), .foregroundColor: dark ? NSColor(white: 0.9, alpha: 1) : NSColor(white: 0.13, alpha: 1)]
		for (i, row) in rows.enumerated() { for (j, c) in row.enumerated() {
			let cell = NSRect(x: 20 + CGFloat(j) * 120, y: 24 + CGFloat(i) * 30, width: 120, height: 30)
			(dark ? NSColor(white: 0.3, alpha: 1) : NSColor(white: 0.86, alpha: 1)).setStroke(); NSBezierPath(rect: cell).stroke()
			(c as NSString).draw(at: NSPoint(x: cell.minX + 10, y: cell.minY + 7), withAttributes: ink)
		} }
	}
}
func window(_ title: String, _ frame: NSRect) -> NSWindow {
	let w = NSWindow(contentRect: frame, styleMask: [.titled, .closable, .resizable], backing: .buffered, defer: false)
	w.title = title; w.contentView = Sheet(); w.isReleasedWhenClosed = false; w.orderFront(nil); return w
}
let screen = NSScreen.main!.visibleFrame
let app = window("Budget 2027", NSRect(x: screen.minX + 160, y: screen.minY + 260, width: 560, height: 260))
NSApp.setActivationPolicy(.regular)
func wait(_ s: Double) { RunLoop.main.run(until: Date().addingTimeInterval(s)) }
func mine() -> [(Int, NSWindow)] {
	let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]] ?? []
	return list.filter { $0[kCGWindowOwnerPID as String] as? pid_t == getpid() }.compactMap { i in
		let n = i[kCGWindowNumber as String] as! Int; return NSApp.windows.first { $0.windowNumber == n }.map { (n, $0) } }
}
func panels() -> [NSWindow] { NSApp.windows.filter { $0 is NSPanel && $0.isVisible } }
var edge: NSWindow? { panels().first { $0.ignoresMouseEvents } }
var bar: NSWindow? { panels().first { !$0.ignoresMouseEvents } }
/// the probe's windows as the screen stacks them, back to front, each drawn where it is
func shot(_ name: String) {
	let wins = mine().map { $0.1 }.reversed()
	let area = app.frame.insetBy(dx: -40, dy: -80), scale = NSScreen.main!.backingScaleFactor
	let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(area.width * scale), pixelsHigh: Int(area.height * scale), bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
	rep.size = area.size
	let ctx = NSGraphicsContext(bitmapImageRep: rep)!
	NSGraphicsContext.current = ctx
	(NSApp.effectiveAppearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua ? NSColor(white: 0.2, alpha: 1) : NSColor(white: 0.9, alpha: 1)).setFill(); NSRect(origin: .zero, size: area.size).fill()
	for w in wins {
		guard let v = w.contentView?.superview ?? w.contentView else { continue }
		let o = NSPoint(x: w.frame.minX - area.minX, y: w.frame.minY - area.minY)
		if w is NSPanel, let layer = w.contentView?.layer {
			ctx.cgContext.saveGState(); ctx.cgContext.translateBy(x: o.x, y: o.y); layer.render(in: ctx.cgContext); ctx.cgContext.restoreGState()
		} else if let r = v.bitmapImageRepForCachingDisplay(in: v.bounds) {
			v.cacheDisplay(in: v.bounds, to: r); r.draw(in: NSRect(origin: o, size: w.frame.size))
		}
	}
	NSGraphicsContext.current = nil
	try! rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: "\(out)/overlay-\(name).png"))
}
func both(_ name: String) {
	for (look, tag) in [(NSAppearance.Name.aqua, "light"), (.darkAqua, "dark")] { NSApp.appearance = NSAppearance(named: look); wait(0.4); shot("\(name)-\(tag)") }
}
func press(_ title: String) {
	guard let b = bar, let key = b.contentView?.subviews.first(where: { ($0.subviews.first as? NSTextField)?.stringValue == title }) else { return expect(false, "the bar has \(title)") }
	let at = key.convert(NSPoint(x: key.bounds.midX, y: key.bounds.midY), to: nil)
	for t in [NSEvent.EventType.leftMouseDown, .leftMouseUp] { b.sendEvent(NSEvent.mouseEvent(with: t, location: at, modifierFlags: [], timestamp: 0, windowNumber: b.windowNumber, context: nil, eventNumber: 0, clickCount: 1, pressure: 1)!) }
	wait(0.3)
}
func placed() -> Bool {
	guard let e = edge, let b = bar else { return false }
	let order = mine().map { $0.0 }, i = order.firstIndex(of: app.windowNumber) ?? -1
	return e.frame == app.frame.insetBy(dx: -10, dy: -10) && i >= 2 && order[i - 1] == e.windowNumber && order[i - 2] == b.windowNumber
}

wait(0.5)
Seam.held(1, getpid(), app.windowNumber, "w")
wait(0.6)
expect(panels().count == 2, "two panels: the edge and the bar")
expect(panels().allSatisfy { !$0.canBecomeKey && !$0.canBecomeMain && $0.sharingType == .none && $0.level == .normal }, "neither becomes key or main, both are left out of every picture, at the windows' own level (under macOS's password prompts)")
expect(edge?.ignoresMouseEvents == true && bar?.ignoresMouseEvents == false, "only the bar takes clicks")
expect(placed(), "the edge just above the window, the bar just above the edge")
expect((bar?.frame.maxY ?? 1e9) <= app.frame.minY, "the bar under the window")
Seam.acting(1, NSPoint(x: app.frame.minX + 200, y: NSScreen.screens[0].frame.maxY - app.frame.maxY + 120))
wait(0.6)
both("1-held")
app.setFrameOrigin(NSPoint(x: app.frame.minX + 180, y: app.frame.minY + 60)); wait(0.5)
expect(placed(), "moved: the edge and the bar follow it")
shot("2-moved-light")
app.setFrame(NSRect(x: app.frame.minX, y: app.frame.minY - 40, width: 440, height: 300), display: true); wait(0.5)
expect(placed(), "resized: they follow it")
shot("3-resized-light")
let cover = window("Notes", NSRect(x: app.frame.maxX - 160, y: app.frame.minY - 60, width: 260, height: 200)); cover.makeKeyAndOrderFront(nil); wait(0.5)
let order = mine().map { $0.0 }
expect((order.firstIndex(of: cover.windowNumber) ?? 99) < (order.firstIndex(of: bar?.windowNumber ?? -1) ?? -1), "a window over it covers the bar and the edge too")
both("4-covered")
let key = NSApp.keyWindow
press("Take over")
expect(Seam.blocked(1) == "TAKEN_OVER" && cancelled == 1, "Take over: the next action is refused, and what is in flight is cancelled")
expect(pushed.last == "bar/take", "and main is told")
expect(NSApp.keyWindow === key && !(bar?.isKeyWindow ?? true), "a press on the bar takes no key window and raises nothing")
both("5-taken")
press("Return control")
expect(Seam.blocked(1) == "LOOK_FIRST" && pushed.last == "bar/give", "Return control: the model must look first, and main is told")
Seam.looked(1) { false }
expect(Seam.blocked(1) == nil, "after a look it acts again")
press("Stop")
expect(pushed.last == "bar/stop", "Stop is told to main")
// across runs: the helper's stop when a run settles
Seam.droppedAll("w"); wait(0.4)
expect(panels().isEmpty && Seam.blocked(1) == "LOOK_FIRST", "a run settles: the model's page loses its marks, and nothing is done on it unseen")
Seam.looked(1) { false }; wait(0.4)
expect(panels().count == 2 && placed() && Seam.blocked(1) == nil, "the next turn's look: the marks are back before it acts")
press("Take over"); Seam.droppedAll("w"); wait(0.4)
let waiting = bar?.contentView?.subviews.compactMap { $0 as? NSTextField }.first { $0.stringValue == "Kiso is waiting" }
let keys = bar?.contentView?.subviews.filter { String(describing: type(of: $0)) == "Key" && !$0.isHidden }.count
expect(panels().count == 2 && Seam.blocked(1) == "TAKEN_OVER" && waiting?.isHidden == true && keys == 1, "the person's page keeps its bar and holder when the run settles, without \"Kiso is waiting\" and without Stop, which would stop nothing")
both("5b-taken-no-run")
press("Return control"); wait(0.3)
expect(panels().isEmpty && Seam.blocked(1) == "LOOK_FIRST", "Return control with no run going: no marks until the next look")
Seam.looked(1) { false }; wait(0.4)
cover.orderOut(nil); wait(0.4)
// macOS asking for a password over the window: only macOS can make that window, so the list the overlay reads has it added
let real = Overlay.onScreen
let prompt: [String: Any] = [kCGWindowOwnerName as String: "SecurityAgent", kCGWindowOwnerPID as String: Int32(1), kCGWindowBounds as String: CGRect(x: app.frame.midX - 130, y: NSScreen.screens[0].frame.maxY - app.frame.midY - 90, width: 260, height: 180).dictionaryRepresentation]
let realBundle = Overlay.bundleOf
Overlay.bundleOf = { $0 == 1 ? "com.apple.SecurityAgent" : realBundle($0) }
Overlay.onScreen = { [prompt] + real() }; wait(0.4)
expect(panels().isEmpty, "macOS asking for a password over the window: the edge and the bar stand aside")
Overlay.onScreen = real; Overlay.bundleOf = realBundle; wait(0.4)
expect(panels().count == 2 && placed(), "and come back when it has gone")
app.setFrame(NSRect(x: app.frame.minX, y: screen.minY + 8, width: 500, height: 240), display: true); wait(0.5)
expect(bar.map { $0.frame.minY == app.frame.minY + 10 && $0.frame.maxY <= app.frame.maxY } ?? false, "with no room below the window, the bar sits over its bottom edge")
both("6-bottom")
// after the run settled, as at the sitting (its quit row failed on f59b2310: no "gone", as an unmarked page was no longer watched)
Seam.droppedAll("w"); wait(0.3)
app.close(); wait(0.5)
expect(panels().isEmpty && pushed.last == "gone/", "the window went after the run settled: main is told")
exit(0)
`;

try {
	const sources = readdirSync(src).filter((f) => f.endsWith(".swift") && f !== "main.swift").map((f) => join(src, f));
	writeFileSync(join(lab, "main.swift"), PROBE);
	const bundle = join(lab, "Overlay Probe.app"), bin = join(bundle, "Contents/MacOS");
	mkdirSync(bin, { recursive: true });
	execFileSync("xcrun", ["swiftc", "-swift-version", "5", "-target", "arm64-apple-macos15", "-O", "-module-cache-path", join(lab, "mc"), ...sources, join(lab, "main.swift"), "-o", join(bin, "probe")], { stdio: ["ignore", "ignore", "inherit"] });
	writeFileSync(join(bundle, "Contents/Info.plist"), `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>test.kiso-proof.overlay</string><key>CFBundleExecutable</key><string>probe</string><key>CFBundlePackageType</key><string>APPL</string></dict></plist>`);
	execFileSync("codesign", ["--force", "--sign", "-", bundle], { stdio: "ignore" });
	const log = join(lab, "probe.log");
	// `open` starts it in the person's session, so its windows are drawn; -W waits for it to end
	spawnSync("open", ["-W", "-n", "-o", log, bundle, "--args", shots], { timeout: 120_000 });
	const said = readFileSync(log, "utf8");
	const lines = said.split("\n").filter((l) => /^(ok|FAIL) /.test(l));
	for (const l of lines) check(l.startsWith("ok "), l.replace(/^(ok|FAIL) /, ""));
	check(lines.length === 22, `every row ran (${lines.length} of 22)${lines.length === 22 ? "" : `\n${said}`}`);
	check(readdirSync(shots).filter((f) => f.startsWith("overlay-")).length === 12, `twelve pictures in ${shots}`);
} finally {
	if (kept === undefined) rmSync(lab, { recursive: true, force: true });
	else rmSync(join(lab, "mc"), { recursive: true, force: true });
}
verdict();
