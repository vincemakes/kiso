// What the two proofs of Kiso Computer Use share (ADR-0071): its paths, Kiso's main asked to start it, a copy of Kiso whose helper is pinned
// to it, and small test apps told apart by their Info.plist.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HELPER_ID } from "../helper.mjs";
import { scratch, start, waitUntil } from "./lib.mjs";

export const sh = (cmd, args, opts = {}) => spawnSync(cmd, args, { encoding: "utf8", ...opts });
/** The processes whose own executable (ps comm) holds `exe`, and whose arguments hold `arg` when given: never a match on a command line
 * alone, which also finds any shell that merely names the path (pgrep -f ended an ssh shell, the lead, 2026-12-31). Each is kept with
 * its start time, so that `quit` never signals another process given the same PID later. */
const found = new Map();
const startOf = (pid) => sh("ps", ["-o", "lstart=", "-p", String(pid)]).stdout.trim();
export const pidsOf = (exe, arg) =>
	sh("ps", ["-axww", "-o", "pid=,comm="]).stdout.split("\n").map((l) => /^\s*(\d+) (.+)$/.exec(l)).filter((m) => m !== null && m[2].includes(exe)).map((m) => Number(m[1]))
		.filter((pid) => arg === undefined || sh("ps", ["-ww", "-o", "args=", "-p", String(pid)]).stdout.includes(arg)).map((pid) => (found.has(pid) || found.set(pid, startOf(pid)), pid));
export const helperOf = (kiso) => join(kiso, "Contents/Helpers/Kiso Computer Use.app");
export const program = (app) => join(app, "Contents/MacOS/Kiso Computer Use");

/** Kiso started from `app` (a copy with a debugger), its main asked to start Kiso Computer Use as it does, through src/computer/helper.ts:
 * required, since code evaluated in main cannot import. */
export async function kiso(app, home) {
	const k = await start({ home: mkdtempSync(join(home, "h")), workspace: mkdtempSync(join(home, "w")), page: false, packed: app });
	// start() waits for Electron's module; Kiso's own modules are evaluated after it, and a require of one of them before then meets
	// main's import still running (Node: "may be caused by a race condition", Desktop 2026-12-31). The last line of main.js takes the
	// single-instance lock: once it holds, every module main imports has run. Only this question is asked again: it changes nothing
	if (!(await waitUntil(() => k.main("electron.app.hasSingleInstanceLock()").catch(() => false), 30_000))) throw new Error(`Kiso's main never finished loading:\n${k.said()}`);
	k.helper = (within = 10_000) => k.main(`(async () => { const m = process.getBuiltinModule("module").createRequire("/")(process.resourcesPath + "/app.asar/dist/computer/helper.js"); globalThis.kc = await m.startHelper(m.kisoApp(process.execPath), ${within}); return "failed" in globalThis.kc ? globalThis.kc.failed : "connected"; })()`);
	// every call names a conversation (ADR-0071); the proofs speak for one, unless a row names another
	k.call = (req) => k.main(`globalThis.kc.call(${JSON.stringify({ conversation: "proof", ...req })})`);
	k.close = () => k.main("(globalThis.kc.close?.(), 0)");
	k.stop = async () => {
		try { process.kill(k.pid, "SIGKILL"); } catch {}
		await k.exited;
	};
	return k;
}

/** A copy of `from` (at `to`, or in scratch) whose Kiso Computer Use pins the copy, as `npm run app` pins the app; `change` edits it first. */
export function repinned(from, name, change = () => undefined, to = join(scratch(`computer-${name}`), "Kiso.app")) {
	rmSync(to, { recursive: true, force: true });
	execFileSync("ditto", [from, to]);
	change(to);
	const helper = helperOf(to);
	writeFileSync(join(helper, "Contents/Resources/peer.json"), `${JSON.stringify(JSON.parse(sh(program(helper), ["--pins", to]).stdout))}\n`);
	execFileSync("codesign", ["--force", "--sign", "-", "--options", "runtime", "--identifier", HELPER_ID, helper], { stdio: "ignore" });
	execFileSync("codesign", ["--force", "--sign", "-", "--options", "runtime", "--preserve-metadata=entitlements,identifier,flags", to], { stdio: "ignore" });
	return to;
}

/**
 * The test app: a window with a name field, a password field, a button that counts its presses, a button that opens a sheet (whose
 * own button says so), one that runs a modal alert, which ends itself after 3 s, and one that opens a second window whose button
 * closes that window. `testapp2` is a second build.
 */
export function testBinaries(lab) {
	const source = (title) => `import AppKit
let app = NSApplication.shared
app.setActivationPolicy(.regular)
let w = NSWindow(contentRect: NSRect(x: 60, y: 60, width: 320, height: 220), styleMask: [.titled], backing: .buffered, defer: false)
w.title = "${title}"
let name = NSTextField(frame: NSRect(x: 20, y: 120, width: 280, height: 24)); name.placeholderString = "Name"
let secret = NSSecureTextField(frame: NSRect(x: 20, y: 84, width: 280, height: 24)); secret.placeholderString = "Password"
let said = NSTextField(labelWithString: "pressed 0"); said.frame = NSRect(x: 20, y: 20, width: 280, height: 20)
let sheet = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 240, height: 80), styleMask: [.titled], backing: .buffered, defer: false)
final class Counter: NSObject {
	var n = 0
	@objc func press() { n += 1; said.stringValue = "pressed \\(n)" }
	@objc func openSheet() { w.beginSheet(sheet) }
	@objc func inSheet() { w.endSheet(sheet); said.stringValue = "sheet pressed" }
	@objc func second() {
		let s = NSWindow(contentRect: NSRect(x: 420, y: 60, width: 240, height: 80), styleMask: [.titled], backing: .buffered, defer: false)
		s.title = "Closing"; s.isReleasedWhenClosed = false
		let close = NSButton(title: "Close", target: s, action: #selector(NSWindow.close)); close.frame = NSRect(x: 20, y: 20, width: 100, height: 28)
		s.contentView?.addSubview(close)
		s.makeKeyAndOrderFront(nil)
	}
	@objc func modal() {
		let alert = NSAlert(); alert.messageText = "A modal alert"
		let end = Timer(timeInterval: 3, repeats: false) { _ in NSApp.abortModal() }
		RunLoop.main.add(end, forMode: .modalPanel)
		alert.runModal()
		said.stringValue = "modal ended"
	}
}
let counter = Counter()
let button = NSButton(title: "Press", target: counter, action: #selector(Counter.press)); button.frame = NSRect(x: 20, y: 48, width: 100, height: 28)
let opens = NSButton(title: "Sheet", target: counter, action: #selector(Counter.openSheet)); opens.frame = NSRect(x: 130, y: 48, width: 80, height: 28)
let modal = NSButton(title: "Modal", target: counter, action: #selector(Counter.modal)); modal.frame = NSRect(x: 220, y: 48, width: 80, height: 28)
let window2 = NSButton(title: "Window", target: counter, action: #selector(Counter.second)); window2.frame = NSRect(x: 20, y: 160, width: 100, height: 28)
let inSheet = NSButton(title: "In sheet", target: counter, action: #selector(Counter.inSheet)); inSheet.frame = NSRect(x: 20, y: 20, width: 100, height: 28)
sheet.contentView?.addSubview(inSheet)
// a context menu of known items, for a right click: two to choose, one disabled, one with a submenu; a choice says itself in the label
final class Chooser: NSObject { @objc func chose(_ m: NSMenuItem) { said.stringValue = "chose \\(m.title)" } }
let chooser = Chooser()
let menu = NSMenu(title: "Kiso")
for t in ["Kiso One", "Kiso Two"] { let i = NSMenuItem(title: t, action: #selector(Chooser.chose(_:)), keyEquivalent: ""); i.target = chooser; menu.addItem(i) }
let off = NSMenuItem(title: "Kiso Off", action: nil, keyEquivalent: ""); off.isEnabled = false; menu.autoenablesItems = false; menu.addItem(off)
let more = NSMenuItem(title: "Kiso More", action: nil, keyEquivalent: ""); let inner = NSMenu(title: "More")
let innerItem = NSMenuItem(title: "Kiso Inner", action: #selector(Chooser.chose(_:)), keyEquivalent: ""); innerItem.target = chooser; inner.addItem(innerItem)
more.submenu = inner; menu.addItem(more)
let menuButton = NSButton(title: "Menu", target: nil, action: nil); menuButton.frame = NSRect(x: 130, y: 160, width: 80, height: 28); menuButton.menu = menu
for v in [name, secret, said, button, opens, modal, window2, menuButton] { w.contentView?.addSubview(v) }
w.orderFront(nil)
app.run()
`;
	// for E3's rows, whether a point lands: plain views with no Accessibility action that say in a label how many mouse downs they
	// had, the last click count, and from where to where they were dragged. AppKit's two differ in one thing: the right one takes
	// the first click in a window that is not in front, the left one (AppKit's default) does not
	const pads = `import AppKit
let app = NSApplication.shared
app.setActivationPolicy(.regular)
let w = NSWindow(contentRect: NSRect(x: 80, y: 80, width: 360, height: 260), styleMask: [.titled], backing: .buffered, defer: false)
w.title = "Kiso Proof C"
final class Pad: NSView {
	let first: Bool, said: NSTextField, side: String
	var downs = 0, clicks = 0, from = NSPoint.zero, dragged = "none"
	init(_ f: NSRect, first: Bool, said: NSTextField, side: String) { self.first = first; self.said = said; self.side = side; super.init(frame: f); wantsLayer = true; layer?.backgroundColor = NSColor.systemGray.withAlphaComponent(0.2).cgColor }
	required init?(coder: NSCoder) { nil }
	override func acceptsFirstMouse(for event: NSEvent?) -> Bool { first }
	func show() { said.stringValue = "\\(side) downs \\(downs) clicks \\(clicks) dragged \\(dragged)" }
	override func mouseDown(with e: NSEvent) { downs += 1; clicks = e.clickCount; from = convert(e.locationInWindow, from: nil); show() }
	override func mouseUp(with e: NSEvent) {
		let to = convert(e.locationInWindow, from: nil)
		if hypot(to.x - from.x, to.y - from.y) > 4 { dragged = "\\(Int(from.x)),\\(Int(from.y)) to \\(Int(to.x)),\\(Int(to.y))" }
		show()
	}
}
let saidL = NSTextField(labelWithString: "left downs 0 clicks 0 dragged none"); saidL.frame = NSRect(x: 10, y: 230, width: 340, height: 20)
let saidR = NSTextField(labelWithString: "right downs 0 clicks 0 dragged none"); saidR.frame = NSRect(x: 10, y: 210, width: 340, height: 20)
for v in [saidL, saidR, Pad(NSRect(x: 10, y: 10, width: 160, height: 190), first: false, said: saidL, side: "left"), Pad(NSRect(x: 190, y: 10, width: 160, height: 190), first: true, said: saidR, side: "right")] { w.contentView?.addSubview(v) }
w.orderFront(nil)
app.run()
`;
	const swiftui = `import SwiftUI
@main struct S: App {
	@State var downs = 0
	@State var from: CGPoint?
	@State var dragged = "none"
	var body: some Scene {
		WindowGroup("Kiso Proof S") {
			VStack(spacing: 0) {
				Text("pad downs \\(downs) dragged \\(dragged)").frame(height: 30)
				Rectangle().fill(Color.gray.opacity(0.2)).gesture(DragGesture(minimumDistance: 0)
					.onChanged { g in if from == nil { from = g.startLocation; downs += 1 } }
					.onEnded { g in if hypot(g.location.x - g.startLocation.x, g.location.y - g.startLocation.y) > 4 { dragged = "\\(Int(g.startLocation.x)),\\(Int(g.startLocation.y)) to \\(Int(g.location.x)),\\(Int(g.location.y))" }; from = nil })
			}.frame(width: 360, height: 260)
		}
	}
}
`;
	for (const [file, source, extra] of [["testpads", pads, []], ["testswiftui", swiftui, ["-parse-as-library"]]]) {
		if (existsSync(join(lab, file))) continue;
		writeFileSync(join(lab, `${file}.swift`), source);
		execFileSync("xcrun", ["swiftc", "-O", ...extra, "-target", "arm64-apple-macos15", "-o", join(lab, file), join(lab, `${file}.swift`), "-module-cache-path", join(lab, "mc")]);
	}
	for (const [file, title] of [["testapp", "Test app"], ["testapp2", "Another build"]]) {
		if (existsSync(join(lab, file))) continue;
		writeFileSync(join(lab, `${file}.swift`), source(title));
		// for the macOS the machine runs, not the newest the tools know: an app built for a later one does not open (-10825)
		execFileSync("xcrun", ["swiftc", "-O", "-target", "arm64-apple-macos15", "-o", join(lab, file), join(lab, `${file}.swift`), "-module-cache-path", join(lab, "mc")]);
	}
}

const xml = (o) => `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0">${(function v(x) {
	return typeof x === "string" ? `<string>${x}</string>` : Array.isArray(x) ? `<array>${x.map(v).join("")}</array>` : `<dict>${Object.entries(x).map(([k, y]) => `<key>${k}</key>${v(y)}`).join("")}</dict>`;
})(o)}</plist>`;

/** A test app in `where`: its Info.plist says what it is; signed ad hoc. */
export function testApp(lab, where, name, id, extra = {}, binary = "testapp") {
	const app = join(where, `${name}.app`);
	rmSync(app, { recursive: true, force: true });
	mkdirSync(join(app, "Contents/MacOS"), { recursive: true });
	execFileSync("cp", [join(lab, binary), join(app, "Contents/MacOS/t")]);
	writeFileSync(join(app, "Contents/Info.plist"), xml({ CFBundleIdentifier: id, CFBundleExecutable: "t", CFBundleName: name, CFBundlePackageType: "APPL", ...extra }));
	execFileSync("codesign", ["--force", "--sign", "-", app], { stdio: "ignore" });
	return app;
}

export const launch = async (app) => {
	sh("open", ["-g", "-n", app]);
	await waitUntil(() => pidsOf(`${app}/Contents/MacOS/t`).length > 0, 10_000);
	return pidsOf(`${app}/Contents/MacOS/t`)[0];
};
export const quit = (pid, signal = "SIGKILL") => {
	if (found.has(pid) && startOf(pid) !== found.get(pid)) return void found.delete(pid); // the PID went to another process
	try { process.kill(pid, signal); } catch {}
};
