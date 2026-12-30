// A field in Chromium's web content (the lead, 2026-12-30). Chromium drops a selected-text write in the browser process
// (BrowserAccessibility::AccessibilityPerformAction has no case for kReplaceSelectedText) and still answers success, so the text
// goes by the value: the whole value with the text spliced in at the selection, written once, done only once it holds. Only a real
// <input> or <textarea> is written: a contenteditable can show the same roles, and its value write is setInnerText, which would
// replace a document with no input event. The proof is the platform tree: Chromium hides a real field's children (AXNode::IsLeaf)
// and never a contenteditable's, so only a field with no children is written; anything not proven is refused with nothing sent.
// A range's bounds prove nothing: on F every element answered them. Known cost: the write is no undo step of the field's.
import AppKit
import ApplicationServices
import Foundation

enum Web {
	/// Chromium's content: an attribute only Chromium has.
	/// The element's attribute names; nil when they cannot be read, which is an answer of its own: nothing can be told from it.
	static func names(_ e: AXUIElement) -> [String]? {
		var names: CFArray?
		guard AXUIElementCopyAttributeNames(e, &names) == .success, let n = names as? [String] else { return nil }
		return n
	}
	enum Place: Equatable { case web, outside, unknown }
	/// Where the element is: in a web page (a web area above it), outside one (the walk reached the window or the application without
	/// one: Chromium's own views carry ChromeAXNodeId too), or unknown: a parent read failed, or Look.deepest parents gave no answer. The walk stops at the first answer.
	static func place(_ e: AXUIElement) -> Place {
		var at = e
		return place { _ in
			guard let role = AX.get(at, kAXRoleAttribute).0 as? String else { return nil }
			if let up = AX.element(AX.get(at, kAXParentAttribute).0) { at = up } else if !["AXWindow", "AXApplication", "AXWebArea"].contains(role) { return nil }
			return role
		}
	}
	/// `role(i)`: the role of the i-th element up (0: the element itself), nil when it cannot be read.
	static func place(most: Int = Look.deepest, _ role: (Int) -> String?) -> Place {
		for i in 0...most {
			guard let r = role(i) else { return .unknown }
			if r == "AXWebArea" { return .web }
			if r == "AXWindow" || r == "AXApplication" { return .outside }
		}
		return .unknown
	}
	enum Take: Equatable { case web, present, refuse(String) }
	/// Whether this route takes the element: Chromium's content (ChromeAXNodeId, only Chromium has it) with a text role or anything
	/// editable (Chromium lists AXEditableAncestor only for those; a contenteditable may show any role), in a web page. Outside one
	/// (Chromium's views), and anything else (sliders, dates, WebKit, native apps), the present route. Where it cannot be told (the
	/// names unread, for a text role or a settable value; the place unknown) nothing is sent, since the present set writes the value.
	static func take(role: String, names: [String]?, settable: Bool, place: () -> Place) -> Take {
		// an incrementor is no text role (an ARIA spinbutton, a date's part): a number field comes in as editable
		let text = ["AXTextField", "AXTextArea", "AXComboBox"].contains(role)
		guard let names else { return text || settable ? .refuse("names_unread") : .present }
		guard names.contains("ChromeAXNodeId"), text || names.contains("AXEditableAncestor") else { return .present }
		switch place() {
		case .web: return .web
		case .outside: return .present
		case .unknown: return .refuse("place_unknown")
		}
	}
	/// The present set's own guard: a Chromium element that is editable and not proven an atomic field is never written by value.
	static func presentSetRefused(chromium: Bool, editable: Bool, atomic: Bool) -> Bool { chromium && editable && !atomic }

	/// A real input or textarea: a leaf, its children read and none (a failed read is never none). An empty contenteditable is a leaf
	/// too, and nothing tells it from an empty field before the write: after it, `grown` does. A leaf of only blanks with a line break
	/// is a rich editor's empty state (<br>, <p><br></p>), never an <input>'s: refused, a textarea of blank lines with it.
	static func atomic(_ e: AXUIElement) -> Bool { atomic(children: children(e), value: AX.get(e, kAXValueAttribute).0 as? String) }
	static func atomic(children: Int?, value: String? = nil) -> Bool { children == 0 && !(value.map(emptyEditor) ?? false) }
	/// A rich editor's empty state: blank, and holding a line break.
	static func emptyEditor(_ v: String) -> Bool { blank(v) && v.unicodeScalars.contains { CharacterSet.newlines.contains($0) } }
	/// Nothing but spaces, line breaks and zero-width characters (or nothing at all).
	static func blank(_ v: String) -> Bool { v.unicodeScalars.allSatisfy { CharacterSet.whitespacesAndNewlines.contains($0) || [0x200B, 0x200C, 0x200D, 0x2060, 0xFEFF].contains($0.value) } }
	static func children(_ e: AXUIElement) -> Int? { let (k, r) = AX.get(e, kAXChildrenAttribute); return r == .success ? (k as? [AXUIElement])?.count : nil }
	/// After writing a leaf that was blank: a child within `within` (setInnerText gives a contenteditable one), or children unread: no done.
	static let grow = 1.0
	static func grown(was: String, within: Double = grow, _ children: () -> Int?) -> Bool { blank(was) && AX.reads(within) { children() != 0 } }
	/// Where typed text goes: the selection only while the field itself reads focused; else the end (an unfocused field of Chromium's
	/// reads 0,0, which put the text before the old).
	static func at(_ r: CFRange?, focused: Bool, value: String?) -> CFRange? { focused ? r : value.map { CFRange(location: ($0 as NSString).length, length: 0) } }

	/// The value to write, or why nothing may be. `whole`: the text replaces the value (set); else it goes in at the selection, whose
	/// edges must fall between characters (UTF-16, as Accessibility counts), and the value must be read whole.
	static func plan(role: String, atomic: Bool, settable: Bool = true, value: String?, count: Int?, range: CFRange?, whole: Bool, text: String) -> (value: String?, cause: String?) {
		// a combo box (<input role=combobox>, a datalist) and a number field (an incrementor) are atomic fields too, when proven
		guard ["AXTextField", "AXTextArea", "AXComboBox", "AXIncrementor"].contains(role) else { return (nil, "not_a_text_field") }
		guard atomic else { return (nil, "not_atomic") }
		guard settable else { return (nil, "value_not_settable") }
		guard let value, let count, count == (value as NSString).length else { return (nil, "value_cut") }
		guard let out = whole ? text : range.flatMap({ r in edge(value, r.location) && edge(value, r.location + r.length) ? Type.replaced(value, r, with: text) : nil }) else { return (nil, "no_selection") }
		// the field already reads so: a write would prove nothing, and nothing is claimed of it
		return out == value ? (nil, "same_value") : (out, nil)
	}
	static func edge(_ value: String, _ at: Int) -> Bool {
		let ns = value as NSString
		return at >= 0 && at <= ns.length && (at == ns.length || ns.rangeOfComposedCharacterSequence(at: at).location == at)
	}

	/// What stops the write just before it: the value changed since it was read, or this app in front with this field focused, where
	/// the person may be typing into it (refused, never raced). The person's hand on the window is the gate's (Hand.swift).
	static func before(front: Bool, focused: Bool, same: Bool) -> String? {
		if !same { return "value_changed" }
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

	/// The causes that mean a text box of a web page without the proof of a real field: the owner's sentence (2026-12-30), shown
	/// as is where main's WHY has no entry for it; every other cause keeps its own answer.
	static let rich: Set<String> = ["not_atomic", "not_a_text_field", "place_unknown"]
	static let richText = "Kiso cannot write into this kind of text box in a web page: put the text in your reply and ask the person to paste it"
	static func refused(_ cause: String) -> [String: Any] {
		rich.contains(cause) ? Act.fail("REFUSED", ["why": "rich_text", "cause": cause, "result": "not_sent", "message": richText])
			: Act.fail("REFUSED", ["why": "events_not_proven", "cause": cause, "result": "not_sent", "message": "Kiso Computer does not send that here."])
	}

	/// Type (`whole` false) or set in a field of Chromium's; nil when the element is not Chromium's, which keeps the present route.
	static func put(_ held: Held, names: [String]?, text: String, whole: Bool, gate: Gate) -> [String: Any]? {
		let e = held.element
		switch take(role: held.fields.role, names: names, settable: AX.settable(e, kAXValueAttribute), place: { place(e) }) {
		case .present: return nil
		case .refuse(let cause): return refused(cause)
		case .web: break
		}
		let v = AX.get(e, kAXValueAttribute).0 as? String, r = at(Type.cfRange(AX.get(e, kAXSelectedTextRangeAttribute).0), focused: AX.get(e, kAXFocusedAttribute).0 as? Bool == true, value: v)
		let p = plan(role: held.fields.role, atomic: atomic(e), settable: AX.settable(e, kAXValueAttribute), value: v, count: (AX.get(e, kAXNumberOfCharactersAttribute).0 as? NSNumber)?.intValue, range: r, whole: whole, text: text)
		guard let new = p.value, let old = v else {
			switch p.cause {
			case "value_not_settable": return Act.fail("NO_ROUTE", ["why": "value_not_settable"])
			case "same_value": return Act.fail("NO_EFFECT", ["why": "same_value", "result": "not_sent"])
			default: return refused(p.cause ?? "no_value")
			}
		}
		var pid: pid_t = 0
		AXUIElementGetPid(e, &pid)
		let front = NSWorkspace.shared.frontmostApplication?.processIdentifier == pid
		if let why = before(front: front, focused: front && AX.get(e, kAXFocusedAttribute).0 as? Bool == true, same: AX.get(e, kAXValueAttribute).0 as? String == old) {
			return why == "value_changed" ? Act.fail("STALE_SNAPSHOT", ["changed": true, "why": why]) : refused(why)
		}
		guard gate.claim() else { return Act.notSent }
		let sent = Date(), w = AXUIElementSetAttributeValue(e, kAXValueAttribute as CFString, new as CFString)
		if w != .success { return Act.sentAnswer(w, [:]) }
		guard settle(want: new, old: old, { AX.get(e, kAXValueAttribute).0 as? String }) == "held" else {
			return whole ? Act.fail("UNCERTAIN", ["result": "uncertain", "why": "value_reads_otherwise", "route": "ax_value"]) : Type.partial("", text, text, "field_reads_otherwise")
		}
		if grown(was: old, { children(e) }) {   // grew_ms: from the write to the child's first read, for the wait to be set from
			let ms = Int(Date().timeIntervalSince(sent) * 1000)
			return (whole ? Act.fail("UNCERTAIN", ["result": "uncertain", "why": "value_reads_otherwise", "cause": "not_a_leaf_after_write", "route": "ax_value"]) : Type.partial("", text, text, "field_reads_otherwise", cause: "not_a_leaf_after_write")).merging(["grew_ms": ms]) { $1 }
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
