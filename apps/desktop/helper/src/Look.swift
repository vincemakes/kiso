// A look at a window (ADR-0071, the engine's §2): one walk of its Accessibility tree, each element read in one round trip, and the
// elements themselves held for the snapshot, so that an action later reaches the same element or is refused (a rebuilt but
// identical row no longer answers). What decides that an element is still the one looked at: role, name, value, enabled and its
// window; a moved frame alone does not.
import ApplicationServices
import Foundation

/// What is compared before an action: the frame is kept apart, and counts only for an action by point.
struct Fields: Equatable {
	let role: String, subrole: String, name: String, value: String, enabled: Bool

	static let read = [kAXRoleAttribute, kAXSubroleAttribute, kAXTitleAttribute, kAXDescriptionAttribute, "AXPlaceholderValue",
		kAXValueAttribute, kAXEnabledAttribute, kAXPositionAttribute, kAXSizeAttribute]

	init(role: String, subrole: String, name: String, value: String, enabled: Bool) {
		self.role = role; self.subrole = subrole; self.name = name; self.value = value; self.enabled = enabled
	}

	init(_ got: [String: Any]) {
		let text = { (k: String) in (got[k] as? String).flatMap { $0.isEmpty ? nil : $0 } }
		let value: String
		switch got[kAXValueAttribute] {
		case let s as String: value = String(s.prefix(10_000))
		case let n as NSNumber: value = n.stringValue
		default: value = ""
		}
		self.init(role: got[kAXRoleAttribute] as? String ?? "", subrole: got[kAXSubroleAttribute] as? String ?? "",
			name: text(kAXTitleAttribute) ?? text(kAXDescriptionAttribute) ?? text("AXPlaceholderValue") ?? "", value: value,
			enabled: (got[kAXEnabledAttribute] as? Bool) ?? true)
	}

	var secure: Bool { subrole == "AXSecureTextField" || role == "AXSecureTextField" }

	/// What the model is shown: never a password field's value, nor a run of mask characters.
	var shown: String {
		if secure || (!value.isEmpty && value.allSatisfy { "•●*".contains($0) }) { return "<hidden>" }
		return String(value.prefix(500))
	}
}

struct Held { let element: AXUIElement; let fields: Fields; let frame: CGRect }

struct Snapshot { let id: String; let elements: [Int: Held]; let picture: Bool }

enum Look {
	static let most = 800, deepest = 40, within = 2.0

	/// The window's elements in reading order, numbered from 1; an AX error that ends the walk, or nil.
	static func take(_ window: AXUIElement) -> ([Int: Held], AXError?) {
		let (top, r) = AX.batch(window, [kAXPositionAttribute])
		if r != .success { return ([:], r) }
		let origin = AX.point(top[kAXPositionAttribute]) ?? .zero
		let end = Date().addingTimeInterval(within)
		var out: [Int: Held] = [:]
		var stack: [(AXUIElement, Int)] = [(window, 0)]
		while let (e, depth) = stack.popLast(), out.count < most {
			if Date() > end { return (out, .cannotComplete) }
			let (got, r) = AX.batch(e, Fields.read + [kAXChildrenAttribute])
			if r == .apiDisabled || r == .cannotComplete { return (out, r) }
			if r != .success { continue }
			let f = Fields(got)
			if e != window {
				let p = AX.point(got[kAXPositionAttribute]) ?? .zero, s = AX.size(got[kAXSizeAttribute]) ?? .zero
				out[out.count + 1] = Held(element: e, fields: f, frame: CGRect(x: p.x - origin.x, y: p.y - origin.y, width: s.width, height: s.height))
			}
			if depth < deepest { stack.append(contentsOf: AX.elements(got[kAXChildrenAttribute]).reversed().map { ($0, depth + 1) }) }
		}
		return (out, nil)
	}

	/// nil when the held element is still the one looked at, in the same window; else why not.
	static func stale(_ held: Held, window: AXUIElement, byPoint: Bool = false) -> String? {
		let (got, r) = AX.batch(held.element, Fields.read + [kAXWindowAttribute])
		if r != .success { return r == .invalidUIElement ? "gone" : AX.code(r) }
		if Fields(got) != held.fields { return "changed" }
		if let w = AX.element(got[kAXWindowAttribute]), !CFEqual(w, window) { return "window_changed" }
		if byPoint {
			let p = AX.point(got[kAXPositionAttribute]), s = AX.size(got[kAXSizeAttribute])
			let (top, _) = AX.batch(window, [kAXPositionAttribute])
			let o = AX.point(top[kAXPositionAttribute]) ?? .zero
			if p.map({ CGPoint(x: $0.x - o.x, y: $0.y - o.y) }) != held.frame.origin || s != held.frame.size { return "moved" }
		}
		return nil
	}

	static func rows(_ elements: [Int: Held]) -> [[String: Any]] {
		elements.keys.sorted().map { k in
			let h = elements[k]!
			return ["element_index": k, "role": h.fields.role, "label": h.fields.name, "value": h.fields.shown, "password": h.fields.secure,
				"enabled": h.fields.enabled, "frame": [h.frame.minX, h.frame.minY, h.frame.width, h.frame.height].map { Int($0.rounded()) }]
		}
	}
}
