// Read-only facts of a page's window for the model's tool (ADR-0072): its file, its default button, its size.
import ApplicationServices
import Foundation

extension Look {
	/// The window's file, as its document attribute's URL string, or null when the app gives none.
	static func document(_ window: AXUIElement) -> Any { (AX.get(window, kAXDocumentAttribute).0 as? String) ?? NSNull() }

	/// The window's default button (the one Return presses) as its index in this outline, or null when there is none or it is not in
	/// the outline; and the window's size in points, when this look carried a picture.
	static func facts(_ window: AXUIElement, _ elements: [Int: Held], pictured: Bool) -> [String: Any] {
		let (got, _) = AX.batch(window, [kAXDefaultButtonAttribute, kAXSizeAttribute])
		var out = facts(elements, default: AX.element(got[kAXDefaultButtonAttribute]), size: pictured ? AX.size(got[kAXSizeAttribute]) : nil)
		out["document"] = document(window)
		out["dialog"] = dialog(elements).map { [$0.lowerBound, $0.upperBound] } ?? NSNull()
		return out
	}

	/// The window's frontmost sheet or dialog and everything in it, as a range of the outline's indices (the walk reads a sheet's
	/// contents right after it, deeper than it): so that "OK" is judged by the sheet's words. Nil when there is none. Of several,
	/// the last one not inside another is taken, since a sheet comes after the window's own controls.
	static func dialog(_ elements: [Int: Held]) -> ClosedRange<Int>? {
		let keys = elements.keys.sorted()
		let isDialog = { (h: Held) in h.fields.role == kAXSheetRole || ["AXDialog", "AXSystemDialog"].contains(h.fields.subrole) }
		var ranges: [ClosedRange<Int>] = []
		for (i, k) in keys.enumerated() where isDialog(elements[k]!) && !ranges.contains(where: { $0.contains(k) }) {
			let depth = elements[k]!.depth
			let end = keys[(i + 1)...].prefix { elements[$0]!.depth > depth }.last ?? k
			ranges.append(k...end)
		}
		return ranges.last
	}

	static func hidden(minimised: Bool, target: [String: Any]?, above: [[String: Any]], me: pid_t) -> Bool { false }   // red: to be written

	static func facts(_ elements: [Int: Held], default button: AXUIElement?, size: CGSize?) -> [String: Any] {
		let index = button.flatMap { b in elements.keys.sorted().first { CFEqual(elements[$0]!.element, b) } }
		return ["default_button": index ?? NSNull(), "window_size": size.map { [Double($0.width), Double($0.height)] } ?? NSNull()]
	}
}
