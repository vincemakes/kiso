// type (ADR-0072 §2, PR E2): text inserted at the held field's selection by setting its selected text. 200 characters or fewer
// go in one write, so that undo is one step; longer text in chunks of 32 characters, cut only between grapheme clusters, so that no
// surrogate pair or combined character is ever split. After each chunk the field's whole value is compared with what it should
// be: if the person or the app changed it (or corrected or formatted it), the run stops and says what is confirmed, and that the
// last piece may be in too. Every chunk claims the call's gate, so stop and the deadline take effect within one chunk. One call
// types at most 10,000 characters.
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

	static func type(_ held: Held, text: String, window: AXUIElement, gate: Gate) -> [String: Any] {
		if held.fields.masked { return Act.fail("REFUSED", ["why": "password_field", "message": "Kiso Computer never types into a password field."]) }
		if text.isEmpty { return Act.fail("BAD_REQUEST", ["why": "no_text"]) }
		if text.count > most { return Act.fail("REFUSED", ["why": "too_long", "message": "One type takes at most \(most) characters; this is \(text.count). Type it in parts."]) }
		if let f = Act.fresh(held, window) { return f }
		if let web = Web.put(held, names: Web.names(held.element), text: text, whole: false, gate: gate) { return web }
		let e = held.element
		// nothing is sent yet: a read that says no may be the field not yet answering (AppKit, the first long type, 1 in 10,
		// computer-compare 2026-12-30); it is asked once more after 80 ms, and never again after anything was sent
		guard AX.settable(e, kAXSelectedTextAttribute) || { Thread.sleep(forTimeInterval: 0.08); return AX.settable(e, kAXSelectedTextAttribute) }() else { return Act.fail("NO_ROUTE", ["why": "selected_text_not_settable", "message": "This field takes no typed text through Accessibility."]) }
		let (v0, _) = AX.get(e, kAXValueAttribute), (r0, _) = AX.get(e, kAXSelectedTextRangeAttribute)
		guard let start = v0 as? String, let range = cfRange(r0), replaced(start, range, with: "") != nil else { return Act.fail("NO_ROUTE", ["why": "no_selection"]) }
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

	static func focus<E>(_ e: E, focused: (E) -> Bool, front: Bool, current: E?, take: (E) -> Bool) -> (took: Bool, back: () -> String?)? { nil }   // red: to be written
	static func cfRange(_ v: Any?) -> CFRange? { AX.value(v, .cfRange, CFRange()) }
}
