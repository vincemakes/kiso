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
		return out
	}

	static func facts(_ elements: [Int: Held], default button: AXUIElement?, size: CGSize?) -> [String: Any] {
		let index = button.flatMap { b in elements.keys.sorted().first { CFEqual(elements[$0]!.element, b) } }
		return ["default_button": index ?? NSNull(), "window_size": size.map { [Double($0.width), Double($0.height)] } ?? NSNull()]
	}
}
