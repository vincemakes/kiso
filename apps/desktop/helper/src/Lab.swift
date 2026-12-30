// The lab's own switches, compiled only into the lab's engine (swiftc -D KISO_LAB): the helper that ships has none of them, and a
// check holds that every lab word in the sources stands between these lines. Never named by the model's tool. One proof switch is not
// here: right click's `proof: ["menu"]` (Point.swift) ships, as the sitting's proof (computer-mini.mjs) sends it to the shipped helper.
#if KISO_LAB
import AppKit
import ApplicationServices
import CoreGraphics

enum Lab {
	/// The person check off: the bare window of risk, measured.
	nonisolated(unsafe) static var noCheck = false
	nonisolated(unsafe) static var focusWait = 0.03
	nonisolated(unsafe) static var warm = false
	nonisolated(unsafe) static var warmed: [String: Any] = [:]
	nonisolated(unsafe) static var chain: [[String: Any]] = []
	/// After the focus record: until the app's focused window reads as focused, or 150 ms; how long, and whether it came, kept
	/// for the lab's next ask (the "warmed" call)
	static func waitFocused(_ pid: pid_t) {
		let start = Date(), app = AX.app(pid)
		var came = false
		while Date().timeIntervalSince(start) < 0.15 {
			if let w = AX.element(AX.get(app, kAXFocusedWindowAttribute).0), AX.get(w, kAXFocusedAttribute).0 as? Bool == true { came = true; break }
			Thread.sleep(forTimeInterval: 0.005)
		}
		warmed = ["focused": came, "ms": Int(Date().timeIntervalSince(start) * 1000)]
	}

	/// A lab call riding on a point's proof: the typist, or the self-test; nil for a point itself.
	static func act(_ proof: Set<String>, page: Page) -> [String: Any]? {
		noCheck = proof.contains("nocheck")
		if let t = proof.first(where: { $0.hasPrefix("typist") }) { return LabTypist.start(Int(t.dropFirst(6)) ?? 200) }   // typist<N>: N letters
		if proof.contains("warmed") { return ["ok": true, "warmed": warmed] }   // what the last warm-up saw; nothing sent
		if proof.contains("chained") { return ["ok": true, "chain": chain] }   // what the last point found, element and parents; nothing sent
		if proof.contains("webprobe") { return ["ok": true, "fields": webProbe(page.window)] }   // each field's facts for the web route; nothing sent
		if proof.contains("statewatch") { watch(page) }   // and the call goes on as it would
		// how long the focus record is given before a point's events: wait<ms> in the proof, else as shipped
		warm = proof.contains("warm")
		focusWait = proof.compactMap { $0.hasPrefix("wait") ? Double($0.dropFirst(4)).map { $0 / 1000 } : nil }.first ?? 0.03
		guard proof.contains("selftest") else { return nil }
		let asked = proof.contains("askpost") ? CGRequestPostEventAccess() : nil   // a lab's one ask, on the person's yes
		let st = CGEventSourceStateID.hidSystemState
		let person: [String: Any] = ["flags": CGEventSource.flagsState(st).rawValue, "buttons": NSEvent.pressedMouseButtons,
			"cg_buttons": (0..<5).filter { CGEventSource.buttonState(st, button: CGMouseButton(rawValue: UInt32($0))!) },
			"keys": (0..<128).filter { CGEventSource.keyState(st, key: CGKeyCode($0)) },
			"since": CGEventSource.secondsSinceLastEventType(st, eventType: CGEventType(rawValue: ~0)!), "active": Point.personActive()]
		let cg = (CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]] ?? []).filter { ($0[kCGWindowOwnerPID as String] as? Int32) == page.pid }.map { [$0[kCGWindowNumber as String] ?? 0, $0[kCGWindowLayer as String] ?? 0, $0[kCGWindowBounds as String] ?? [:]] }
		return Act.fail("REFUSED", ["why": "selftest", "test": Behind.test, "asked": asked as Any, "person": person, "window_id": page.windowId as Any, "frame": "\(Point.frame(page.window))", "cg": cg])
	}
}

extension Lab {
	/// Every text-role or editable element of the window, with what the web route reads of it before a write: read only.
	static func webProbe(_ window: AXUIElement) -> [[String: Any]] {
		var out: [[String: Any]] = [], todo: [(AXUIElement, Int)] = [(window, 0)], seen = 0
		while let (e, d) = todo.popLast(), seen < 3000 {
			seen += 1
			let role = AX.get(e, kAXRoleAttribute).0 as? String ?? "", n = Web.names(e) ?? []
			if ["AXTextField", "AXTextArea", "AXComboBox", "AXIncrementor", "AXWebArea"].contains(role) || n.contains("AXEditableAncestor") {   // the web area: its raw child count
				let v = AX.get(e, kAXValueAttribute).0
				out.append(["role": role, "label": AX.get(e, kAXDescriptionAttribute).0 as? String ?? AX.get(e, kAXTitleAttribute).0 as? String ?? "",
					"chromium": n.contains("ChromeAXNodeId"), "editable": n.contains("AXEditableAncestor"), "place": "\(Web.place(e))", "place_ms": { let t = Date(); _ = Web.place(e); return Int(Date().timeIntervalSince(t) * 1000) }(), "atomic": Web.atomic(e), "children": { let (k, r) = AX.get(e, kAXChildrenAttribute); return r == .success ? "\((k as? [AXUIElement])?.count ?? -1)" : "error \(r.rawValue)" }(),
					"range": Type.cfRange(AX.get(e, kAXSelectedTextRangeAttribute).0).map { "\($0.location),\($0.length)" } ?? "none", "focused": AX.get(e, kAXFocusedAttribute).0 as? Bool ?? false, "scalars": (v as? String).map { $0.unicodeScalars.prefix(12).map { String($0.value) }.joined(separator: " ") } ?? "none", "settable": AX.settable(e, kAXValueAttribute), "count": (AX.get(e, kAXNumberOfCharactersAttribute).0 as? NSNumber)?.intValue ?? -1,
					"value_type": v.map { String(describing: type(of: $0)) } ?? "none", "value_len": ((v as? String) as NSString?)?.length ?? -1, "names": n.sorted().joined(separator: " "), "selected_settable": AX.settable(e, kAXSelectedTextAttribute), "up": { var at = e, up: [String] = []; for _ in 0..<4 { guard let p = AX.element(AX.get(at, kAXParentAttribute).0) else { break }; at = p; up.append("\(AX.get(p, kAXRoleAttribute).0 as? String ?? "?")/\(AX.get(p, kAXSubroleAttribute).0 as? String ?? "")/\(AX.get(p, "AXIdentifier").0 as? String ?? "")") }; return up.joined(separator: " < ") }()])   // the names, selected-text settable and four parents: what tells a SwiftUI field (2026-12-31)
			}
			if d < Look.deepest, let kids = AX.get(e, kAXChildrenAttribute).0 as? [AXUIElement] { todo += kids.map { ($0, d + 1) } }
		}
		return out
	}

	/// For 2.5 s, every 30 ms, what Accessibility and AppKit say of the page's app and window, and any menu it shows, one line
	/// each to ~/kiso-bench/numstate.log: read only, while the call goes on.
	static func watch(_ page: Page) {
		let path = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("kiso-bench/numstate.log").path
		FileManager.default.createFile(atPath: path, contents: nil)
		let out = FileHandle(forWritingAtPath: path)
		let app = AX.app(page.pid), start = Date()
		Thread.detachNewThread {
			var last = ""
			while Date().timeIntervalSince(start) < 2.5 {
				let (a, _) = AX.batch(app, [kAXFrontmostAttribute, kAXFocusedWindowAttribute, kAXChildrenAttribute])
				let (w, _) = AX.batch(page.window, [kAXMainAttribute, kAXFocusedAttribute])
				let focusedIsPage = AX.element(a[kAXFocusedWindowAttribute]).map { CFEqual($0, page.window) } ?? false
				let kids = AX.elements(a[kAXChildrenAttribute]).map { AX.get($0, kAXRoleAttribute).0 as? String ?? "?" }
				let running = NSRunningApplication(processIdentifier: page.pid)
				let line = "front=\(a[kAXFrontmostAttribute] as? Bool ?? false) active=\(running?.isActive ?? false) focusedWindowIsPage=\(focusedIsPage) main=\(w[kAXMainAttribute] as? Bool ?? false) focused=\(w[kAXFocusedAttribute] as? Bool ?? false) appKids=\(kids.joined(separator: ","))"
				if line != last { out?.write("\(Int(Date().timeIntervalSince(start) * 1000)) \(line)\n".data(using: .utf8)!); last = line }
				Thread.sleep(forTimeInterval: 0.03)
			}
			try? out?.close()
		}
	}
}

/// The lab's typing check only (the lead's narrow leave, 2026-12-29): 200 plain letters by the HID tap, one each 100 ms, while the
/// receiver (or its second build) is the front app, or Kiso Proof F with a text field focused (the person's hand, 2026-12-30), so
/// every letter lands in a field and none beeps; anything else in front stops it at once. Never named by the model's tool.
enum LabTypist {
	static let keys: [(Character, CGKeyCode)] = [("a", 0), ("s", 1), ("d", 2), ("f", 3), ("h", 4), ("g", 5), ("z", 6), ("x", 7), ("c", 8), ("v", 9), ("b", 11), ("q", 12), ("w", 13), ("e", 14), ("r", 15), ("y", 16), ("t", 17), ("o", 31), ("u", 32), ("i", 34), ("p", 35), ("l", 37), ("j", 38), ("k", 40), ("n", 45), ("m", 46)]
	/// the app's focused element is a text field or area
	static func textFocused(_ pid: pid_t) -> Bool {
		guard let e = AX.element(AX.get(AX.app(pid), kAXFocusedUIElementAttribute).0) else { return false }
		return ["AXTextField", "AXTextArea"].contains(AX.get(e, kAXRoleAttribute).0 as? String ?? "")
	}
	static func start(_ count: Int) -> [String: Any] {
		let sent = keys.map { String($0.0) }
		Thread.detachNewThread {
			for i in 0..<min(max(count, 0), 200) {
				let front = NSWorkspace.shared.frontmostApplication
				guard ["test.kiso-lab.receiver", "test.kiso-lab.receiver2"].contains(front?.bundleIdentifier ?? "") || (front?.bundleIdentifier == "test.kiso-proof.f" && textFocused(front!.processIdentifier)) else { NSLog("typist stopped at %d", i); return }
				let k = keys[i % keys.count].1
				for down in [true, false] { if let e = CGEvent(keyboardEventSource: nil, virtualKey: k, keyDown: down) { e.flags = []; e.post(tap: .cghidEventTap) } }
				Thread.sleep(forTimeInterval: 0.1)
			}
		}
		return ["ok": true, "typist": "started", "letters": sent.joined()]
	}
}
#endif
