// type (ADR-0072 §2, PR E2): text inserted at the held field's selection by setting its selected text. 200 characters or fewer
// go in one write, so that undo is one step; longer text in chunks of 32 characters, cut only between grapheme clusters, so that no
// surrogate pair or combined character is ever split. After each chunk the field's whole value is compared with what it should
// be: if the person or the app changed it (or corrected or formatted it), the run stops and says what is confirmed, and that the
// last piece may be in too. Every chunk claims the call's gate, so stop and the deadline take effect within one chunk. One call
// types at most 10,000 characters.
import AppKit
import ApplicationServices
import Foundation

enum Type {
	static let oneWrite = 200, chunk = 32, most = 10_000

	/// The text in the pieces it is written in.
	static func pieces(_ text: String) -> [String] {
		if text.count <= oneWrite { return [text] }
		var out: [String] = [], here = ""
		for c in text {
			here.append(c)
			if here.count == chunk { out.append(here); here = "" }
		}
		if !here.isEmpty { out.append(here) }
		return out
	}

	/// `value` with `range` (UTF-16, as Accessibility counts) replaced by `with`; nil when the range is not inside the value.
	static func replaced(_ value: String, _ range: CFRange, with text: String) -> String? {
		let ns = value as NSString
		guard range.location >= 0, range.length >= 0, range.location + range.length <= ns.length else { return nil }
		return ns.replacingCharacters(in: NSRange(location: range.location, length: range.length), with: text)
	}

	/// How long a type may take before its deadline: a chunk can take a tenth of a second in a slow app.
	static func within(_ text: String) -> Double { 2.5 + Double(pieces(String(text.prefix(most))).count) * 0.25 }

	/// In front with the field focused, the caret may be the person's, paused (the lead, 2026-12-31): refused with Web.before's cause,
	/// unless Kiso gave the field its focus on this page itself (`mine`: its click, or its type). Not focused, the focus rule decides.
	static func paused(front: Bool, focused: Bool, mine: Bool) -> String? { mine ? nil : Web.before(front: front, focused: focused, same: true) }
	static func paused(_ e: AXUIElement, mine: Bool) -> String? { paused(front: AX.front(e), focused: AX.get(e, kAXFocusedAttribute).0 as? Bool == true, mine: mine) }

	/// The caret to the field's end, with nothing selected: what is typed next is added, never put over a selection.
	static func toEnd(_ e: AXUIElement) {
		guard let n = (AX.get(e, kAXValueAttribute).0 as? String).map({ ($0 as NSString).length }) else { return }
		var r = CFRange(location: n, length: 0)
		if let v = AXValueCreate(.cfRange, &r) { _ = AXUIElementSetAttributeValue(e, kAXSelectedTextRangeAttribute as CFString, v) }
	}

	static func type(_ held: Held, text: String, window: AXUIElement, gate: Gate, mine: Bool = false) -> [String: Any] {
		if held.fields.masked { return Act.fail("REFUSED", ["why": "password_field", "message": "Kiso Computer Use never types into a password field."]) }
		if text.isEmpty { return Act.fail("BAD_REQUEST", ["why": "no_text"]) }
		if text.count > most { return Act.fail("REFUSED", ["why": "too_long", "message": "One type takes at most \(most) characters; this is \(text.count). Type it in parts."]) }
		if let f = Act.fresh(held, window) { return f }
		if let web = Web.put(held, names: Web.names(held.element), text: text, whole: false, gate: gate) { return web }
		let e = held.element
		if let why = paused(e, mine: mine) { return Web.refused(why) }
		guard gate.claim() else { return Act.notSent }
		let focus = focus(e), end = focus.took || !mine   // not Kiso's focus here means behind: the person's caret is left alone (N4)
		guard focus.taken else { return Act.fail("NO_ROUTE", ["why": "focus_not_taken", "result": "not_sent"].merging(focus.back().map { ["focus": $0] } ?? [:]) { x, _ in x }) }
		let was = end && !focus.took ? cfRange(AX.get(e, kAXSelectedTextRangeAttribute).0) : nil   // the person's selection, put back after
		// a field focused for this, or left focused by the person, types at its end, whatever was selected (an AppKit field selects all)
		if end { toEnd(e) }
		var out = typed(e, text, gate, atEnd: end), held = AX.get(e, kAXValueAttribute).0 as? String   // read again once the focus is back: a field may commit or correct on leaving
		if var r = was, let v = AXValueCreate(.cfRange, &r) { out["selection"] = AXUIElementSetAttributeValue(e, kAXSelectedTextRangeAttribute as CFString, v) == .success && cfRange(AX.get(e, kAXSelectedTextRangeAttribute).0).map { $0.location == r.location && $0.length == r.length } == true ? "restored" : "moved" }
		if let b = focus.back() { out["focus"] = b; if out["ok"] as? Bool == true && AX.get(e, kAXValueAttribute).0 as? String != held { out = Act.fail("UNCERTAIN", ["result": "uncertain", "why": "value_changed_on_leaving", "focus": b]) } }
		return out
	}

	static func typed(_ e: AXUIElement, _ text: String, _ gate: Gate, atEnd: Bool) -> [String: Any] {
		// nothing is sent yet: a read that says no may be the field not yet answering (AppKit, the first long type, 1 in 10,
		// computer-compare 2026-12-30); it is asked once more after 80 ms, and never again after anything was sent
		guard AX.settable(e, kAXSelectedTextAttribute) || { Thread.sleep(forTimeInterval: 0.08); return AX.settable(e, kAXSelectedTextAttribute) }() else { return Act.fail("NO_ROUTE", ["why": "selected_text_not_settable", "message": "This field takes no typed text through Accessibility."]) }
		let (v0, _) = AX.get(e, kAXValueAttribute), (r0, _) = AX.get(e, kAXSelectedTextRangeAttribute)
		guard let start = v0 as? String, let range = cfRange(r0), replaced(start, range, with: "") != nil, !atEnd || (range.location == (start as NSString).length && range.length == 0) else { return Act.fail("NO_ROUTE", ["why": "no_selection"]) }
		let parts = pieces(text)
		var went = ""
		for (i, part) in parts.enumerated() {
			guard gate.claim() else { return went.isEmpty ? Act.notSent : partial(went, nil, text, "stopped") }
			let r = AXUIElementSetAttributeValue(e, kAXSelectedTextAttribute as CFString, part as CFString)
			if r != .success { return went.isEmpty && i == 0 ? Act.sentAnswer(r, [:]) : partial(went, part, text, "uncertain", cause: AX.code(r)) }
			let (now, _) = AX.get(e, kAXValueAttribute)
			guard let expected = replaced(start, range, with: went + part), (now as? String) == expected else {
				return partial(went, part, text, "field_reads_otherwise")
			}
			went += part
		}
		return ["ok": true, "effect": "typed", "route": "ax_selected_text", "characters": text.count, "undo_steps": parts.count]
	}

	/// What is known of a run that stopped: the characters confirmed by the field's value, and the last piece written that may be in
	/// too (the field reads otherwise than expected, or the app did not say). Never "nothing went in" after a write that succeeded.
	static func partial(_ confirmed: String, _ last: String?, _ text: String, _ why: String, cause: String? = nil) -> [String: Any] {
		let c = confirmed.count, maybe = last?.count ?? 0
		var o: [String: Any] = ["result": maybe > 0 ? "uncertain" : "partial", "why": why, "confirmed": c, "maybe_in": maybe, "of": text.count]
		o["message"] = maybe == 0 ? "\(c) of \(text.count) characters went in before the typing stopped."
			: c == 0 ? "The first \(maybe) characters were written, but the field reads otherwise than expected (the app may have corrected or formatted them): look at it before typing again."
			: "\(c) of \(text.count) characters are confirmed in the field, and the next \(maybe) were written and may be in too: look at it before typing the rest."
		if let cause { o["cause"] = cause }
		return Act.fail(why == "stopped" ? "STOPPED" : "PARTIAL", o)
	}

	/// A native field not focused gets the focus first, as a person's click gives it (the lead, 2026-12-31): an unfocused SwiftUI field
	/// takes a value write into its view and not the app's own value, a false done; focused, set and type hold (Kiso Proof N, slot 5).
	/// Only while the app is behind: in front, the focus is the person's and is never moved. taken: the field reads focused; took: it was moved;
	/// and what puts it back (also when not read focused, then said "moved"): "restored", "moved", or nil (nothing was focused, or not moved).
	static func focus(_ e: AXUIElement) -> (taken: Bool, took: Bool, back: () -> String?) {
		var pid: pid_t = 0; AXUIElementGetPid(e, &pid)
		return focus(e, focused: { AX.get($0, kAXFocusedAttribute).0 as? Bool == true }, front: NSWorkspace.shared.frontmostApplication?.processIdentifier == pid,
			current: AX.element(AX.get(AX.app(pid), kAXFocusedUIElementAttribute).0), take: { AXUIElementSetAttributeValue($0, kAXFocusedAttribute as CFString, kCFBooleanTrue) == .success })
	}
	static func focus<E>(_ e: E, focused: @escaping (E) -> Bool, front: Bool, current: E?, take: @escaping (E) -> Bool) -> (taken: Bool, took: Bool, back: () -> String?) {
		if focused(e) { return (true, false, { nil }) }
		guard !front, take(e) else { return (false, false, { nil }) }
		let taken = AX.reads(0.5, { focused(e) })   // not read focused: where the focus ends cannot be known (it may move late), so "moved", unread
		return (taken, true, { current.map { b in _ = take(b); return taken && AX.reads(0.5) { focused(b) } ? "restored" : "moved" } })
	}
	static func cfRange(_ v: Any?) -> CFRange? { AX.value(v, .cfRange, CFRange()) }
}
