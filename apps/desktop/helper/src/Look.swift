// A look at a window (ADR-0072 §2): one walk of its Accessibility tree, each element read in one round trip, and the elements
// themselves held for the snapshot, so that an action later reaches the same element or is refused (a rebuilt but identical row no
// longer answers). What decides that an element is still the one looked at: role, name, value, enabled and its window; a moved frame
// alone does not. A list's rows no one sees are read last, and a look that stops at its most, or a value shown cut, says so.
import ApplicationServices
import Foundation

/// What is compared before an action: the frame is kept apart, and counts only for an action by point.
struct Fields: Equatable {
	let role: String, subrole: String, name: String, value: String, enabled: Bool
	/// The value's whole length in characters, of which at most `shownMost` are shown.
	let length: Int

	static let shownMost = 500, keptMost = 10_000
	static let read = [kAXRoleAttribute, kAXSubroleAttribute, kAXTitleAttribute, kAXDescriptionAttribute, "AXPlaceholderValue",
		kAXValueAttribute, kAXEnabledAttribute, kAXPositionAttribute, kAXSizeAttribute, kAXVisibleRowsAttribute]

	init(role: String, subrole: String, name: String, value: String, enabled: Bool, length: Int? = nil) {
		self.role = role; self.subrole = subrole; self.name = name; self.value = String(value.prefix(Fields.keptMost)); self.enabled = enabled
		self.length = length ?? value.count
	}

	init(_ got: [String: Any]) {
		let text = { (k: String) in (got[k] as? String).flatMap { $0.isEmpty ? nil : $0 } }
		let value: String
		switch got[kAXValueAttribute] {
		case let s as String: value = s
		case let n as NSNumber: value = n.stringValue
		default: value = ""
		}
		self.init(role: got[kAXRoleAttribute] as? String ?? "", subrole: got[kAXSubroleAttribute] as? String ?? "",
			name: text(kAXTitleAttribute) ?? text(kAXDescriptionAttribute) ?? text("AXPlaceholderValue") ?? "", value: value,
			enabled: (got[kAXEnabledAttribute] as? Bool) ?? true)
	}

	var secure: Bool { subrole == "AXSecureTextField" || role == "AXSecureTextField" }
	/// A run of mask characters: a password field that does not say it is one.
	var masked: Bool { secure || (!value.isEmpty && value.allSatisfy { "•●*".contains($0) }) }
	var cut: Bool { length > Fields.shownMost }

	/// What the model is shown: never a password field's value, nor a run of mask characters.
	var shown: String { masked ? "<hidden>" : String(value.prefix(Fields.shownMost)) }
}

/// A held element, its fields, its frame in window points, and its depth in the walk (a sheet's contents lie deeper than it).
struct Held { let element: AXUIElement; let fields: Fields; let frame: CGRect; var depth = 0 }

/// A look: its elements, whether a picture was asked and whether one came, and the window's frame on screen when it was taken.
struct Snapshot {
	let id: String; let elements: [Int: Held]; let picture: Bool; var pictured = false; var window = CGRect.null
	/// The picture as the model was shown it, and its pixels per window point: a point is given in its pixels and checked against it.
	var image: CGImage?; var scale = 1.0
}

/// One element as the walk reads it: its fields and frame, its children, and which of them (by place) no one sees: read last.
struct Node<T> { let fields: Fields; let frame: CGRect; let children: [T]; let unseen: Set<Int> }

enum Look {
	/// deepest: as deep as Web.place climbs, since deep pages put real inputs below 40; the most and the time still bound the walk
	static let most = 800, deepest = 200, within = 2.0

	struct Walked<T> { var elements: [(T, Fields, CGRect)] = []; var depths: [Int] = []; var truncated = false; var error: AXError? }

	/// The tree from `root` in reading order, at most `most` elements below it; what no one sees after everything that can be seen.
	/// `read` gives an element, or an error: one that ends the walk (AX off, the app not answering), or nil to skip the element.
	static func walk<T>(_ root: T, most: Int = most, within: Double = within, read: (T) -> Result<Node<T>, AXFailure>?) -> Walked<T> {
		var out = Walked<T>()
		let end = Date().addingTimeInterval(within)
		var seen: [(T, Int, Bool)] = [(root, 0, true)], unseen: [(T, Int, Bool)] = []
		while let (e, depth, isRoot) = seen.popLast() ?? unseen.popLast() {
			if out.elements.count >= most { out.truncated = true; break }
			if Date() > end { out.error = .cannotComplete; break }
			switch read(e) {
			case nil: continue
			case .failure(let f)?: out.error = f.code; return out
			case .success(let node)?:
				if !isRoot { out.elements.append((e, node.fields, node.frame)); out.depths.append(depth) }
				guard depth < deepest else { continue }
				// the rows on screen, in order; the others once every row that can be seen has been read, in order too
				let kids = node.children.enumerated()
				seen.append(contentsOf: kids.filter { !node.unseen.contains($0.offset) }.reversed().map { ($0.element, depth + 1, false) })
				unseen.insert(contentsOf: kids.filter { node.unseen.contains($0.offset) }.reversed().map { ($0.element, depth + 1, false) }, at: 0)
			}
		}
		return out
	}

	/// The window's elements in reading order, numbered from 1; whether the walk stopped at its most; an AX error that ended it, or nil.
	static func take(_ window: AXUIElement) -> (elements: [Int: Held], truncated: Bool, error: AXError?) {
		let (top, r) = AX.batch(window, [kAXPositionAttribute])
		if r != .success { return ([:], false, r) }
		let origin = AX.point(top[kAXPositionAttribute]) ?? .zero
		let walked = walk(window) { (e: AXUIElement) -> Result<Node<AXUIElement>, AXFailure>? in
			let (got, r) = AX.batch(e, Fields.read + [kAXChildrenAttribute])
			if r == .apiDisabled || r == .cannotComplete { return .failure(AXFailure(code: r)) }
			if r != .success { return nil }
			let p = AX.point(got[kAXPositionAttribute]) ?? .zero, s = AX.size(got[kAXSizeAttribute]) ?? .zero
			let children = AX.elements(got[kAXChildrenAttribute])
			let visible = AX.elements(got[kAXVisibleRowsAttribute])
			// a table, outline or list that names its visible rows: the others are read last
			let unseen = visible.isEmpty ? [] : Set(children.indices.filter { i in !visible.contains { CFEqual($0, children[i]) } })
			return .success(Node(fields: Fields(got), frame: CGRect(x: p.x - origin.x, y: p.y - origin.y, width: s.width, height: s.height), children: children, unseen: unseen))
		}
		var out: [Int: Held] = [:]
		for (i, (e, f, frame)) in walked.elements.enumerated() { out[i + 1] = Held(element: e, fields: f, frame: frame, depth: walked.depths[i]) }
		return (out, walked.truncated, walked.error)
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
			var row: [String: Any] = ["element_index": k, "role": h.fields.role, "label": h.fields.name, "value": h.fields.shown, "password": h.fields.masked,
				"enabled": h.fields.enabled, "frame": AX.whole(h.frame) ?? NSNull()]
			if h.fields.cut && !h.fields.masked { row["value_cut"] = true; row["value_length"] = h.fields.length }
			return row
		}
	}

	/// The held elements' frames now, from the window's top left; nil for one that cannot be read.
	static func frames(_ held: [Held], _ window: AXUIElement) -> [CGRect?] {
		let o = AX.point(AX.batch(window, [kAXPositionAttribute]).0[kAXPositionAttribute]) ?? .zero
		return held.map { h in
			let (got, r) = AX.batch(h.element, [kAXPositionAttribute, kAXSizeAttribute])
			guard r == .success, let p = AX.point(got[kAXPositionAttribute]), let s = AX.size(got[kAXSizeAttribute]) else { return nil }
			return CGRect(x: p.x - o.x, y: p.y - o.y, width: s.width, height: s.height)
		}
	}

	/// The cover drawn still lies where the fields are: each read, none moved by more than half a point.
	static func coverHolds(_ drawn: [CGRect], _ now: [CGRect?]) -> Bool {
		drawn.count == now.count && zip(drawn, now).allSatisfy { d, n in
			guard let n else { return false }
			return abs(d.minX - n.minX) <= 0.5 && abs(d.minY - n.minY) <= 0.5 && abs(d.width - n.width) <= 0.5 && abs(d.height - n.height) <= 0.5
		}
	}

	/// Where the picture must be covered: every password field, and every field that shows a run of mask characters.
	static func covered(_ elements: [Int: Held]) -> [CGRect] { elements.values.filter { $0.fields.masked }.map { $0.frame } }
}
