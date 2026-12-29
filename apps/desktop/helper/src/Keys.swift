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

	/// Focus was set on the element, and then no key was sent: known, so a plain answer, never uncertain.
	static func keyNotSent(_ why: String) -> [String: Any] {
		Act.fail("KEY_NOT_SENT", ["why": why, "result": "not_sent", "focus_set": true, "message": "Kiso Computer moved focus to the control, then sent no key."])
	}

	/// Focus proven: the element reads focused itself, and its window is the app's focused window.
	static func focused(_ held: Held, _ window: AXUIElement, pid: pid_t) -> Bool {
		guard (AX.get(held.element, kAXFocusedAttribute).0 as? Bool) == true else { return false }
		guard let front = AX.element(AX.get(AX.app(pid), kAXFocusedWindowAttribute).0) else { return false }
		return CFEqual(front, window)
	}

	static func press(_ held: Held, key: String, mods: [String], window: AXUIElement, pid: pid_t, gate: Gate) -> [String: Any] {
		guard let (code, flags) = event(key, mods) else { return Act.fail("REFUSED", ["why": "shortcut_not_on_list"]) }
		if secureInput() { return Act.fail("REFUSED", ["why": "secure_input", "message": "A password field is focused somewhere on this Mac, so macOS drops typed keys."]) }
		if held.fields.masked { return Act.fail("REFUSED", ["why": "password_field"]) }
		if let f = Act.fresh(held, window) { return f }
		// as for a point: without macOS's leave to post events a key is dropped without a word
		if !CGPreflightPostEventAccess() { return Act.fail("NOT_ALLOWED_BY_MACOS", ["why": "post_events", "result": "not_sent", "message": "macOS does not let Kiso Computer send keys: this needs Accessibility for Kiso Computer itself, not only for chosen apps."]) }
		if !focused(held, window, pid: pid) {
			guard AX.settable(held.element, kAXFocusedAttribute) else { return Act.fail("REFUSED", ["why": "focus_unproven", "message": "Kiso Computer could not prove where the key would go."]) }
			guard gate.claim() else { return Act.notSent }
			_ = AXUIElementSetAttributeValue(held.element, kAXFocusedAttribute as CFString, kCFBooleanTrue)
			Thread.sleep(forTimeInterval: 0.05)
		}
		// proven again just before the key, since focus can move between the two
		guard focused(held, window, pid: pid), !secureInput() else { return gate.sent ? keyNotSent("focus_unproven") : Act.fail("REFUSED", ["why": "focus_unproven", "result": "not_sent"]) }
		guard gate.claim(), let down = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: true),
			let up = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: false) else { return gate.sent ? keyNotSent("cancelled") : Act.notSent }
		down.flags = flags
		up.flags = flags
		down.postToPid(pid)
		up.postToPid(pid)
		return ["ok": true, "effect": "key_sent", "route": "event_to_pid", "key": (mods + [key]).joined(separator: "+"), "focus": "proven"]
	}
}
