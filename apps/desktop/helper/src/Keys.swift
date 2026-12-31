// press and hotkey (ADR-0072 §2, PR E2): a key event to the app's process, sent only when focus is proven just before each key. A
// key sent to a process goes to that app's key window, whatever element we hold, so both must hold: the held element reads focused
// itself, and its window is the app's focused window. The engine may set focus on the element first, then proves it. Never a key
// while Secure Input is on (a password field focused anywhere): macOS drops it, and it would land nowhere we can see.
import ApplicationServices
import Carbon.HIToolbox
import Foundation

enum Keys {
	/// The keys on the allow-list, as virtual key codes.
	static let codes: [String: CGKeyCode] = [
		"return": CGKeyCode(kVK_Return), "tab": CGKeyCode(kVK_Tab), "escape": CGKeyCode(kVK_Escape), "delete": CGKeyCode(kVK_Delete),
		"space": CGKeyCode(kVK_Space), "up": CGKeyCode(kVK_UpArrow), "down": CGKeyCode(kVK_DownArrow), "left": CGKeyCode(kVK_LeftArrow),
		"right": CGKeyCode(kVK_RightArrow), "home": CGKeyCode(kVK_Home), "end": CGKeyCode(kVK_End), "pageup": CGKeyCode(kVK_PageUp),
		"pagedown": CGKeyCode(kVK_PageDown), "forwarddelete": CGKeyCode(kVK_ForwardDelete),
		"c": CGKeyCode(kVK_ANSI_C), "z": CGKeyCode(kVK_ANSI_Z), "a": CGKeyCode(kVK_ANSI_A), "f": CGKeyCode(kVK_ANSI_F),
	]
	static let modifiers: [String: CGEventFlags] = ["cmd": .maskCommand, "shift": .maskShift]

	/// The key and its modifiers as an event's code and flags; nil for anything not on the list.
	static func event(_ key: String, _ mods: [String]) -> (CGKeyCode, CGEventFlags)? {
		guard let code = codes[key] else { return nil }
		var flags: CGEventFlags = []
		for m in mods {
			guard let f = modifiers[m] else { return nil }
			flags.insert(f)
		}
		return (code, flags)
	}

	static func secureInput() -> Bool { IsSecureEventInputEnabled() }

	/// What a key may change, read as text: the element's value, its selection, and the app's focused element.
	static func state(_ e: AXUIElement, _ pid: pid_t) -> [String] {
		let (v, _) = AX.get(e, kAXValueAttribute), (r, _) = AX.get(e, kAXSelectedTextRangeAttribute), (f, _) = AX.get(AX.app(pid), kAXFocusedUIElementAttribute)
		return [(v as? String).map { "\($0.count):\($0.hashValue)" } ?? "", r.map { "\($0)" } ?? "", AX.element(f).map { "\(CFHash($0))" } ?? ""]
	}

	/// Focus was set on the element, and then no key was sent: known, so a plain answer, never uncertain.
	static func keyNotSent(_ why: String) -> [String: Any] {
		Act.fail("KEY_NOT_SENT", ["why": why, "result": "not_sent", "focus_set": true, "message": "Kiso Computer Use moved focus to the control, then sent no key."])
	}

	/// Focus proven: the element reads focused itself, and its window is the app's focused window.
	static func focused(_ held: Held, _ window: AXUIElement, pid: pid_t) -> Bool {
		guard (AX.get(held.element, kAXFocusedAttribute).0 as? Bool) == true else { return false }
		guard let front = AX.element(AX.get(AX.app(pid), kAXFocusedWindowAttribute).0) else { return false }
		return CFEqual(front, window)
	}

	static func press(_ held: Held, key: String, mods: [String], window: AXUIElement, pid: pid_t, gate: Gate, mine: Bool = false) -> [String: Any] {
		guard let (code, flags) = event(key, mods) else { return Act.fail("REFUSED", ["why": "shortcut_not_on_list"]) }
		if secureInput() { return Act.fail("REFUSED", ["why": "secure_input", "message": "A password field is focused somewhere on this Mac, so macOS drops typed keys."]) }
		if held.fields.masked { return Act.fail("REFUSED", ["why": "password_field"]) }
		if let f = Act.fresh(held, window) { return f }
		// as for a point: without macOS's leave to post events a key is dropped without a word
		if !CGPreflightPostEventAccess() { return Act.fail("NOT_ALLOWED_BY_MACOS", ["why": "post_events", "result": "not_sent", "message": "macOS does not let Kiso Computer Use send keys: this needs Accessibility for Kiso Computer Use itself, not only for chosen apps."]) }
		if let no = Act.moves(front: AX.front(held.element), mine: mine, focused: focused(held, window, pid: pid)) { return no }
		if !focused(held, window, pid: pid) {
			guard AX.settable(held.element, kAXFocusedAttribute) else { return Act.fail("REFUSED", ["why": "focus_unproven", "message": "Kiso Computer Use could not prove where the key would go."]) }
			guard gate.claim() else { return Act.notSent }
			_ = AXUIElementSetAttributeValue(held.element, kAXFocusedAttribute as CFString, kCFBooleanTrue)
			_ = AX.reads(0.5) { focused(held, window, pid: pid) }
		}
		// proven again just before the key, since focus can move between the two
		guard focused(held, window, pid: pid), !secureInput() else { return gate.sent ? keyNotSent("focus_unproven") : Act.fail("REFUSED", ["why": "focus_unproven", "result": "not_sent"]) }
		guard gate.claim(), let down = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: true),
			let up = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: false) else { return gate.sent ? keyNotSent("cancelled") : Act.notSent }
		down.flags = flags
		up.flags = flags
		let before = state(held.element, pid)
		down.postToPid(pid)
		up.postToPid(pid)
		let name = (mods + [key]).joined(separator: "+")
		// a key says ok only when something it reaches changed: the field's text, its selection or caret, or which element has focus
		// (an End in a one-line field moves no caret in AppKit, computer-compare 2026-12-29); nothing changed is uncertain, never done
		let end = Date().addingTimeInterval(0.3)
		var after = state(held.element, pid)
		while after == before, Date() < end { Thread.sleep(forTimeInterval: 0.03); after = state(held.element, pid) }
		if after == before { return Act.fail("UNCERTAIN", ["result": "uncertain", "route": "event_to_pid", "key": name, "why": "nothing_changed", "message": "The key was sent and nothing in the field changed: look before going on."]) }
		return ["ok": true, "effect": "key_sent", "route": "event_to_pid", "key": name, "focus": "proven", "changed": zip(["text", "selection", "focus"], zip(before, after)).filter { $0.1.0 != $0.1.1 }.map { $0.0 }]
	}
}
