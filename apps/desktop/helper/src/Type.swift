// type (ADR-0072 §2, PR E2): text inserted at the held field's selection by setting its selected text. 200 characters or fewer
// go in one write, so that undo is one step; longer text in chunks of 32 characters, cut only between grapheme clusters, so that no
// surrogate pair or combined character is ever split. After each chunk the field's whole value is compared with what it should
// be: if the person or the app changed it, the run stops and says what went in. Every chunk claims the call's gate, so stop and the
// deadline take effect within one chunk.
import ApplicationServices
import Foundation

enum Type {
	static let oneWrite = 200, chunk = 32

	/// The text in the pieces it is written in.
	static func pieces(_ text: String) -> [String] {
		if text.count <= oneWrite { return [text] }
		// red: cut every 32 UTF-16 units, wherever that falls
		let u = Array(text.utf16)
		return stride(from: 0, to: u.count, by: chunk).map { String(decoding: u[$0..<min($0 + chunk, u.count)], as: UTF16.self) }
	}

	/// `value` with `range` (UTF-16, as Accessibility counts) replaced by `with`; nil when the range is not inside the value.
	static func replaced(_ value: String, _ range: CFRange, with text: String) -> String? {
		// red: counted in characters
		guard range.location >= 0, range.location + range.length <= value.count else { return nil }
		let a = value.index(value.startIndex, offsetBy: range.location), b = value.index(a, offsetBy: range.length)
		return value.replacingCharacters(in: a..<b, with: text)
	}

	/// How long a type may take before its deadline: a chunk can take a tenth of a second in a slow app.
	static func within(_ text: String) -> Double { 2.5 + Double(pieces(text).count) * 0.25 }

	static func type(_ held: Held, text: String, window: AXUIElement, gate: Gate) -> [String: Any] {
		if held.fields.masked { return Act.fail("REFUSED", ["why": "password_field", "message": "Kiso Computer never types into a password field."]) }
		if text.isEmpty { return Act.fail("BAD_REQUEST", ["why": "no_text"]) }
		if let f = Act.fresh(held, window) { return f }
		let e = held.element
		guard AX.settable(e, kAXSelectedTextAttribute) else { return Act.fail("NO_ROUTE", ["why": "selected_text_not_settable", "message": "This field takes no typed text through Accessibility."]) }
		let (v0, _) = AX.get(e, kAXValueAttribute), (r0, _) = AX.get(e, kAXSelectedTextRangeAttribute)
		guard let start = v0 as? String, let range = cfRange(r0), replaced(start, range, with: "") != nil else { return Act.fail("NO_ROUTE", ["why": "no_selection"]) }
		let parts = pieces(text)
		var went = ""
		for (i, part) in parts.enumerated() {
			guard gate.claim() else { return went.isEmpty ? Act.notSent : stopped(went, text, "stopped") }
			let r = AXUIElementSetAttributeValue(e, kAXSelectedTextAttribute as CFString, part as CFString)
			if r != .success { return went.isEmpty ? Act.sentAnswer(r, [:]) : stopped(went, text, "uncertain", cause: AX.code(r)) }
			let (now, _) = AX.get(e, kAXValueAttribute)
			guard let expected = replaced(start, range, with: went + part), (now as? String) == expected else {
				return stopped(went, text, i == 0 ? "uncertain" : "changed_meanwhile")
			}
			went += part
		}
		return ["ok": true, "effect": "typed", "route": "ax_selected_text", "characters": text.count, "undo_steps": parts.count]
	}

	/// What went in before the run stopped, judged by the field's value.
	private static func stopped(_ went: String, _ text: String, _ why: String, cause: String? = nil) -> [String: Any] {
		var o: [String: Any] = ["result": "partial", "why": why, "went_in": went.count, "of": text.count,
			"message": "\(went.count) of \(text.count) characters went in before the typing stopped (\(why))."]
		if let cause { o["cause"] = cause }
		if why == "uncertain" { o["result"] = "uncertain" }
		return Act.fail(why == "stopped" ? "STOPPED" : "PARTIAL", o)
	}

	static func cfRange(_ v: Any?) -> CFRange? {
		guard let v, CFGetTypeID(v as CFTypeRef) == AXValueGetTypeID() else { return nil }
		var r = CFRange()
		return AXValueGetValue(v as! AXValue, .cfRange, &r) ? r : nil
	}
}
