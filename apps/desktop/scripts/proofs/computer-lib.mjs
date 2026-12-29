// What the two proofs of Kiso Computer share (ADR-0071): its paths, Kiso's main asked to start it, a copy of Kiso whose helper is pinned
// to it, and small test apps told apart by their Info.plist.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HELPER_ID } from "../helper.mjs";
import { scratch, start, waitUntil } from "./lib.mjs";

export const sh = (cmd, args, opts = {}) => spawnSync(cmd, args, { encoding: "utf8", ...opts });
export const pidsOf = (pattern) => sh("pgrep", ["-f", pattern]).stdout.split("\n").filter(Boolean).map(Number);
export const helperOf = (kiso) => join(kiso, "Contents/Helpers/Kiso Computer.app");
export const program = (app) => join(app, "Contents/MacOS/Kiso Computer");

/** Kiso started from `app` (a copy with a debugger), its main asked to start Kiso Computer as it does, through src/computer/helper.ts:
 * required, since code evaluated in main cannot import. */
export async function kiso(app, home) {
	const k = await start({ home: mkdtempSync(join(home, "h")), workspace: mkdtempSync(join(home, "w")), page: false, packed: app });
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

/** A copy of `from` (at `to`, or in scratch) whose Kiso Computer pins the copy, as `npm run app` pins the app; `change` edits it first. */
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
for v in [name, secret, said, button, opens, modal, window2] { w.contentView?.addSubview(v) }
w.orderFront(nil)
app.run()
`;
	// a SwiftUI one too, for E3's front-app rows: a counter and its button
	const swiftui = `import SwiftUI
@main struct S: App {
	@State var n = 0
	var body: some Scene { WindowGroup("Kiso Proof S") { VStack(spacing: 12) { Text("pressed \\(n)"); Button("Press") { n += 1 } }.frame(width: 320, height: 220) } }
}
`;
	if (!existsSync(join(lab, "testswiftui"))) {
		writeFileSync(join(lab, "testswiftui.swift"), swiftui);
		execFileSync("xcrun", ["swiftc", "-O", "-parse-as-library", "-target", "arm64-apple-macos15", "-o", join(lab, "testswiftui"), join(lab, "testswiftui.swift"), "-module-cache-path", join(lab, "mc")]);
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
export const quit = (pid) => {
	try { process.kill(pid, "SIGKILL"); } catch {}
};
