// A field in Chromium's web content (the lead, 2026-12-30). Chromium drops a selected-text write in the browser process
// (BrowserAccessibility::AccessibilityPerformAction has no case for kReplaceSelectedText) and still answers success, so the text
// goes by the value: the whole value with the text spliced in at the selection, written once, done only once it holds. Only a real
// <input> or <textarea> is written: a contenteditable can show the same roles, and its value write is setInnerText, which would
// replace a document with no input event. Chromium answers a range's bounds only in such a field or in text (frameForRange), so
// that answer is the proof; anything not proven is refused with nothing sent. Known cost: the write is no undo step of the field's.
import AppKit
import ApplicationServices
import Foundation

enum Web {
	/// Chromium's content: an attribute only Chromium has.
	static func chromium(_ e: AXUIElement) -> Bool {
		var names: CFArray?
		guard AXUIElementCopyAttributeNames(e, &names) == .success, let n = names as? [String] else { return false }
		return n.contains("ChromeAXNodeId")
	}

	/// A real input or textarea: a range's bounds, which Chromium gives only in one (or in text).
	static func atomic(_ e: AXUIElement) -> Bool {
		var r = CFRange(location: 0, length: 0), rect = CGRect.null
		var out: CFTypeRef?
		guard let range = AXValueCreate(.cfRange, &r),
			AXUIElementCopyParameterizedAttributeValue(e, kAXBoundsForRangeParameterizedAttribute as CFString, range, &out) == .success,
			let out, CFGetTypeID(out) == AXValueGetTypeID(), AXValueGetValue(out as! AXValue, .cgRect, &rect) else { return false }
		return !rect.isNull
	}

	/// The value to write, or why nothing may be. `whole`: the text replaces the value (set); else it goes in at the selection, whose
	/// edges must fall between characters (UTF-16, as Accessibility counts), and the value must be read whole.
	static func plan(role: String, atomic: Bool, value: String?, count: Int?, range: CFRange?, whole: Bool, text: String) -> (value: String?, cause: String?) {
		guard ["AXTextField", "AXTextArea"].contains(role) else { return (nil, "not_a_text_field") }
		guard atomic else { return (nil, "not_atomic") }
		guard let value, let count, count == (value as NSString).length else { return (nil, "value_cut") }
		if whole { return (text, nil) }
		guard let range, let out = Type.replaced(value, range, with: text), edge(value, range.location), edge(value, range.location + range.length) else { return (nil, "no_selection") }
		return (out, nil)
	}
	static func edge(_ value: String, _ at: Int) -> Bool {
		let ns = value as NSString
		return at == ns.length || ns.rangeOfComposedCharacterSequence(at: at).location == at
	}

	/// What stops the write just before it: the value changed since it was read, the person at the keyboard or mouse, or this app in
	/// front with this field focused, where the person may be typing into it (refused, never raced).
	static func before(front: Bool, focused: Bool, active: Bool, same: Bool) -> String? {
		if !same { return "value_changed" }
		if active { return "person_active" }
		return front && focused ? "front_focused" : nil
	}

	/// After the write: "held" once two reads at least `hold` apart both give `want`, nothing else between; else "old" when the old
	/// value reads at the end, "other" for anything else (the page reverted, formatted or changed it).
	static func settle(want: String, old: String, within: Double = 1, hold: Double = 0.15, every: Double = 0.03, _ read: () -> String?) -> String {
		let end = Date().addingTimeInterval(within)
		var since: Date?, last: String?
		while true {
			last = read()
			let now = Date()
			if last == want { if let s = since, now.timeIntervalSince(s) >= hold { return "held" }; since = since ?? now } else { since = nil }
			if now >= end.addingTimeInterval(since == nil ? 0 : hold) { break }
			Thread.sleep(forTimeInterval: every)
		}
		return last == old ? "old" : "other"
	}

	static func refused(_ cause: String) -> [String: Any] {
		Act.fail("REFUSED", ["why": "events_not_proven", "cause": cause, "result": "not_sent", "message": "Kiso Computer does not send that here."])
	}

	/// Type (`whole` false) or set in a field of Chromium's; nil when the element is not Chromium's, which keeps the present route.
	static func put(_ held: Held, text: String, whole: Bool, gate: Gate) -> [String: Any]? {
		let e = held.element
		guard chromium(e) else { return nil }
		let v = AX.get(e, kAXValueAttribute).0 as? String, r = Type.cfRange(AX.get(e, kAXSelectedTextRangeAttribute).0)
		let p = plan(role: held.fields.role, atomic: atomic(e), value: v, count: (AX.get(e, kAXNumberOfCharactersAttribute).0 as? NSNumber)?.intValue, range: r, whole: whole, text: text)
		guard let new = p.value, let old = v else { return refused(p.cause ?? "no_value") }
		var pid: pid_t = 0
		AXUIElementGetPid(e, &pid)
		if !Point.pause() { return Act.fail("REFUSED", ["why": "person_active", "result": "not_sent", "message": "The person kept using the keyboard or mouse for 3 seconds: try again later."]) }
		let front = NSWorkspace.shared.frontmostApplication?.processIdentifier == pid
		if let why = before(front: front, focused: front && AX.get(e, kAXFocusedAttribute).0 as? Bool == true, active: Point.personActive(), same: AX.get(e, kAXValueAttribute).0 as? String == old) {
			return why == "value_changed" ? Act.fail("STALE_SNAPSHOT", ["changed": true, "why": why]) : why == "person_active" ? Act.fail("REFUSED", ["why": why, "result": "not_sent"]) : refused(why)
		}
		guard gate.claim() else { return Act.notSent }
		let w = AXUIElementSetAttributeValue(e, kAXValueAttribute as CFString, new as CFString)
		if w != .success { return Act.sentAnswer(w, [:]) }
		guard settle(want: new, old: old, { AX.get(e, kAXValueAttribute).0 as? String }) == "held" else {
			return whole ? Act.fail("UNCERTAIN", ["result": "uncertain", "why": "value_reads_otherwise", "route": "ax_value"]) : Type.partial("", text, text, "field_reads_otherwise")
		}
		var out: [String: Any] = ["ok": true, "effect": whole ? "set" : "typed", "route": "ax_value", "undo_steps": 0]
		if !whole { out["characters"] = text.count }
		// the caret back after the text (the write leaves it at the end); said only as read. Setting it focuses the field in Chromium
		// (AXSelection::Select), which would take the focus from the person's field, so only while the app is behind
		if !whole, let r, !front {
			var at = CFRange(location: r.location + (text as NSString).length, length: 0)
			if Type.cfRange(AX.get(e, kAXSelectedTextRangeAttribute).0).map({ $0.location == at.location && $0.length == 0 }) != true, let v = AXValueCreate(.cfRange, &at) {
				_ = AXUIElementSetAttributeValue(e, kAXSelectedTextRangeAttribute as CFString, v)
			}
			out["caret"] = AX.reads(0.3) { Type.cfRange(AX.get(e, kAXSelectedTextRangeAttribute).0).map { $0.location == at.location && $0.length == 0 } == true } ? "after_text" : "unproven"
		}
		return out
	}
}
