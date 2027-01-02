// Read-only facts of a page's window for the model's tool (ADR-0072): its file, its default button, its size.
import ApplicationServices
import Foundation

extension Look {
	/// The window's file, as its document attribute's URL string, or null when the app gives none.
	static func document(_ window: AXUIElement) -> Any { (AX.get(window, kAXDocumentAttribute).0 as? String) ?? NSNull() }

	/// The window's default button (the one Return presses) as its index in this outline, or null when there is none or it is not in
	/// the outline; and the window's size in points, when this look carried a picture.
	static func facts(_ window: AXUIElement, _ elements: [Int: Held], pictured: Bool, pid: pid_t = 0, conversation: String = "") -> [String: Any] {
		let (got, _) = AX.batch(window, [kAXDefaultButtonAttribute, kAXSizeAttribute, kAXSubroleAttribute])
		var out = facts(elements, default: AX.element(got[kAXDefaultButtonAttribute]), size: pictured ? AX.size(got[kAXSizeAttribute]) : nil)
		out["document"] = document(window)
		out["dialog"] = dialog(elements, window: got[kAXSubroleAttribute] as? String ?? "").map { [$0.lowerBound, $0.upperBound] } ?? NSNull()
		out["hidden"] = hidden(window)
		if let m = ContextMenu.taken(pid, conversation: conversation) { out["menu_watched"] = m }   // a menu a watch closed since the last look
		return out
	}

	/// A list that reuses its views may give a held control to another item while the card waits (should 1): true when the texts of
	/// the row it was in (or that it is), as the look read them, are not all in the row it is in now. False when it was in no row.
	static func rowChanged(_ snap: Snapshot, _ i: Int) -> Bool {
		guard let h = snap.elements[i], let r = h.fields.role == kAXRowRole ? i : stride(from: i - 1, to: 0, by: -1).first(where: { snap.elements[$0].map { $0.fields.role == kAXRowRole && $0.depth < h.depth } ?? false }), let row = snap.elements[r] else { return false }
		let then = ((r + 1)...).prefix { snap.elements[$0].map { $0.depth > row.depth } ?? false }.compactMap { snap.elements[$0] }.filter { $0.fields.role == kAXStaticTextRole }.map { $0.fields.value }
		return !sameRow(then, rowOf(h.element).map { texts($0) } ?? [])
	}
	/// the row `e` is in now, or `e` if it is one, climbed to as far as a look reads deep
	static func rowOf(_ e: AXUIElement, _ up: Int = 0) -> AXUIElement? {
		up > deepest ? nil : AX.get(e, kAXRoleAttribute).0 as? String == kAXRowRole ? e : AX.element(AX.get(e, kAXParentAttribute).0).flatMap { rowOf($0, up + 1) }
	}
	/// the row's texts then all still there now (a row read in part at the cut has more), less what runs between the card and the yes
	static func sameRow(_ then: [String], _ now: [String]) -> Bool { Set(then.map(still)).isSubset(of: Set(now.map(still))) }
	/// a percentage and a size ("45%", "12.3 MB"); then as the browser leaves them out (its stakes, TIMES): a clock, seconds, minutes and
	/// hours, in English and Chinese. Never days, months, years or plain digits, which tell one bill or invoice from another.
	static let times = try! NSRegularExpression(pattern: #"\b\d+(?:[.,]\d+)?\s*(?:%|bytes?|[KMGT]i?B|KB)(?![A-Za-z])|\b\d+(?::\d\d)+(?!\d)|\b\d+\s*(?:s|secs?|seconds?|m|mins?|minutes?|h|hrs?|hours?)(?![a-z])|\d+\s*(?:\x{79d2}|\x{5206}\x{949f}|\x{5c0f}\x{65f6})"#)
	static func still(_ s: String) -> String { times.stringByReplacingMatches(in: s, range: NSRange(s.startIndex..., in: s), withTemplate: "") }
	/// the static texts under `e`, as a look reads them
	static func texts(_ e: AXUIElement, _ depth: Int = 0) -> [String] {
		depth > deepest ? [] : (AX.get(e, kAXChildrenAttribute).0 as? [AXUIElement] ?? []).flatMap { c in (AX.get(c, kAXRoleAttribute).0 as? String == kAXStaticTextRole ? [Fields(AX.batch(c, Fields.read).0).value] : []) + texts(c, depth + 1) }
	}
	/// Return presses the window's default button: still the one main judged it by (`judged`, its index, or none) (should 5); else refused
	static func defaultMoved(_ window: AXUIElement, _ snap: Snapshot, judged: Any?) -> [String: Any]? {
		let now = AX.element(AX.get(window, kAXDefaultButtonAttribute).0), was = (judged as? Int).flatMap { snap.elements[$0]?.element }
		return now.map { n in was.map { CFEqual(n, $0) } ?? false } ?? (was == nil) ? nil : Act.fail("STALE_SNAPSHOT", ["why": "default_button_changed", "result": "not_sent"])
	}

	/// A page whose own window is a dialog (`window`, its subrole) is judged by its whole outline, as the walk leaves the window out.
	/// The window's frontmost sheet or dialog and everything in it, as a range of the outline's indices (the walk reads a sheet's
	/// contents right after it, deeper than it): so that "OK" is judged by the sheet's words. Nil when there is none. Of several,
	/// the last one not inside another is taken, since a sheet comes after the window's own controls.
	static func dialog(_ elements: [Int: Held], window: String = "") -> ClosedRange<Int>? {
		let keys = elements.keys.sorted(), dialogs = ["AXDialog", "AXSystemDialog", "AXApplicationDialog", "AXApplicationAlertDialog"]   // the last two: a web-based app's own
		if dialogs.contains(window), let a = keys.first, let b = keys.last { return a...b }
		let isDialog = { (h: Held) in h.fields.role == kAXSheetRole || dialogs.contains(h.fields.subrole) }
		var ranges: [ClosedRange<Int>] = []
		for (i, k) in keys.enumerated() where isDialog(elements[k]!) && !ranges.contains(where: { $0.contains(k) }) {
			let depth = elements[k]!.depth
			let end = keys[(i + 1)...].prefix { elements[$0]!.depth > depth }.last ?? k
			ranges.append(k...end)
		}
		return ranges.last
	}

	/// Minimised, on another Space or hidden, or held whole by the windows above on the windows' layer, opaque by their alpha and not
	/// Kiso Computer Use's own (the lead, 2026-12-31): Chromium paints nothing and sends no accessibility update for such a window, so
	/// its outline can miss controls and its picture be old (lab-occl). False where it cannot be told: no window number, none read.
	static func hidden(_ window: AXUIElement) -> Bool {
		let n = Behind.windowNumber(window), list = { (o: CGWindowListOption) in n.flatMap { CGWindowListCopyWindowInfo(o, CGWindowID($0)) as? [[String: Any]] } ?? [] }
		return hidden(minimised: AX.get(window, kAXMinimizedAttribute).0 as? Bool == true, target: list(.optionIncludingWindow).first, above: list(.optionOnScreenAboveWindow), me: getpid())
	}
	static func hidden(minimised: Bool, target: [String: Any]?, above: [[String: Any]], me: pid_t) -> Bool {
		guard !minimised else { return true }
		guard let t = target else { return false }
		guard t[kCGWindowIsOnscreen as String] as? Bool == true else { return true }   // the key is left out for a window off screen
		guard let f = bounds(t) else { return false }
		let cover = above.filter { $0[kCGWindowLayer as String] as? Int == 0 && $0[kCGWindowOwnerPID as String] as? pid_t != me && ($0[kCGWindowAlpha as String] as? Double ?? 0) >= 1 }.compactMap(bounds)
		// held whole between them: the covers' edges cut the frame into cells, each wholly in a cover or wholly out of all, so a cell is
		// held when its centre is (exact for rectangles: no strip, however narrow, is overlooked)
		let cuts = { (lo: CGFloat, hi: CGFloat, edges: [CGFloat]) in Array(Set([lo, hi] + edges.filter { $0 > lo && $0 < hi })).sorted() }
		let xs = cuts(f.minX, f.maxX, cover.flatMap { [$0.minX, $0.maxX] }), ys = cuts(f.minY, f.maxY, cover.flatMap { [$0.minY, $0.maxY] })
		return zip(xs, xs.dropFirst()).allSatisfy { x in zip(ys, ys.dropFirst()).allSatisfy { y in cover.contains { $0.contains(CGPoint(x: (x.0 + x.1) / 2, y: (y.0 + y.1) / 2)) } } }
	}
	static func bounds(_ w: [String: Any]) -> CGRect? { (w[kCGWindowBounds as String] as? NSDictionary).flatMap { CGRect(dictionaryRepresentation: $0) } }

	static func facts(_ elements: [Int: Held], default button: AXUIElement?, size: CGSize?) -> [String: Any] {
		let index = button.flatMap { b in elements.keys.sorted().first { CFEqual(elements[$0]!.element, b) } }
		return ["default_button": index ?? NSNull(), "window_size": size.map { [Double($0.width), Double($0.height)] } ?? NSNull()]
	}
}
