// The lab's own switches, compiled only into the lab's engine (swiftc -D KISO_LAB): the helper that ships has none of them, and a
// check holds that every lab word in the sources stands between these lines. Never named by the model's tool.
#if KISO_LAB
import AppKit
import ApplicationServices
import CoreGraphics

enum Lab {
	/// The person check off: the bare window of risk, measured.
	nonisolated(unsafe) static var noCheck = false

	/// A lab call riding on a point's proof: the typist, or the self-test; nil for a point itself.
	static func act(_ proof: Set<String>, page: Page) -> [String: Any]? {
		noCheck = proof.contains("nocheck")
		if proof.contains("typist") { return LabTypist.start() }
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

/// The lab's typing check only (the lead's narrow leave, 2026-12-29): 200 plain letters by the HID tap, one each 100 ms, while the
/// receiver (or its second build) is the front app; anything else in front stops it at once. Never named by the model's tool.
enum LabTypist {
	static let keys: [(Character, CGKeyCode)] = [("a", 0), ("s", 1), ("d", 2), ("f", 3), ("h", 4), ("g", 5), ("z", 6), ("x", 7), ("c", 8), ("v", 9), ("b", 11), ("q", 12), ("w", 13), ("e", 14), ("r", 15), ("y", 16), ("t", 17), ("o", 31), ("u", 32), ("i", 34), ("p", 35), ("l", 37), ("j", 38), ("k", 40), ("n", 45), ("m", 46)]
	static func start() -> [String: Any] {
		let sent = keys.map { String($0.0) }
		Thread.detachNewThread {
			for i in 0..<200 {
				guard ["test.kiso-lab.receiver", "test.kiso-lab.receiver2"].contains(NSWorkspace.shared.frontmostApplication?.bundleIdentifier ?? "") else { NSLog("typist stopped at %d", i); return }
				let k = keys[i % keys.count].1
				for down in [true, false] { if let e = CGEvent(keyboardEventSource: nil, virtualKey: k, keyDown: down) { e.flags = []; e.post(tap: .cghidEventTap) } }
				Thread.sleep(forTimeInterval: 0.1)
			}
		}
		return ["ok": true, "typist": "started", "letters": sent.joined()]
	}
}
#endif
