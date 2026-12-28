// scroll (ADR-0072 §2, PR E2): the area around the held element, by about one view. First its scroll bar's value; then, for content
// with no bar Accessibility can move (web content), the first element just past the visible edge scrolled into view; last, a wheel
// event to the app's process at the area's centre. Each says how far it went.
import ApplicationServices
import Foundation

enum Scroll {
	enum Way: String { case up, down, left, right }

	/// The bar's value after one step: `visible` of `total` is shown, the bar's value runs from 0 to 1.
	static func next(_ value: Double, way: Way, visible: Double, total: Double) -> Double {
		let step = total > visible && total > 0 ? visible / (total - visible) : 1
		return value + ((way == .down || way == .right) ? step : -step)   // red: past either end
	}

	/// The held element's scroll area: itself, or the nearest one around it.
	static func area(_ e: AXUIElement) -> AXUIElement? {
		var here: AXUIElement? = e
		for _ in 0..<12 {
			guard let h = here else { return nil }
			if (AX.get(h, kAXRoleAttribute).0 as? String) == kAXScrollAreaRole { return h }
			here = AX.element(AX.get(h, kAXParentAttribute).0)
		}
		return nil
	}

	static func scroll(_ held: Held, way: Way, window: AXUIElement, pid: pid_t, gate: Gate) -> [String: Any] {
		if let f = Act.fresh(held, window) { return f }
		guard let area = area(held.element) else { return Act.fail("NO_ROUTE", ["why": "no_scroll_area"]) }
		let vertical = way == .up || way == .down
		let (got, _) = AX.batch(area, [kAXPositionAttribute, kAXSizeAttribute, kAXChildrenAttribute, vertical ? kAXVerticalScrollBarAttribute : kAXHorizontalScrollBarAttribute])
		let origin = AX.point(got[kAXPositionAttribute]) ?? .zero, size = AX.size(got[kAXSizeAttribute]) ?? .zero
		let frame = CGRect(origin: origin, size: size)
		// 1. the bar
		if let bar = AX.element(got[vertical ? kAXVerticalScrollBarAttribute : kAXHorizontalScrollBarAttribute]), AX.settable(bar, kAXValueAttribute),
			let value = (AX.get(bar, kAXValueAttribute).0 as? NSNumber)?.doubleValue {
			let content = AX.elements(got[kAXChildrenAttribute]).first.flatMap { AX.size(AX.get($0, kAXSizeAttribute).0) } ?? size
			let to = next(value, way: way, visible: Double(vertical ? size.height : size.width), total: Double(vertical ? content.height : content.width))
			if to == value { return ["ok": true, "effect": "at_end", "route": "scroll_bar", "from": value, "to": value] }
			guard gate.claim() else { return Act.notSent }
			let r = AXUIElementSetAttributeValue(bar, kAXValueAttribute as CFString, NSNumber(value: to))
			if r != .success { return Act.sentAnswer(r, [:]) }
			let now = (AX.get(bar, kAXValueAttribute).0 as? NSNumber)?.doubleValue ?? -1
			return abs(now - to) < 0.001 ? ["ok": true, "effect": "scrolled", "route": "scroll_bar", "from": value, "to": now] : Act.fail("UNCERTAIN", ["result": "uncertain", "why": "bar_reads_otherwise"])
		}
		// 2. by the page: the first element just past the visible edge
		if let past = firstPast(area, frame, way), AX.actions(past).contains("AXScrollToVisible") {
			guard gate.claim() else { return Act.notSent }
			return Act.sentAnswer(AXUIElementPerformAction(past, "AXScrollToVisible" as CFString), ["effect": "scrolled", "route": "scroll_to_visible"])
		}
		// 3. a wheel event to the app at the area's centre
		let amount = Int32((vertical ? size.height : size.width) * 0.9)
		let delta = (way == .down || way == .right) ? -amount : amount
		guard let wheel = CGEvent(scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 2, wheel1: vertical ? delta : 0, wheel2: vertical ? 0 : delta, wheel3: 0) else { return Act.fail("NO_ROUTE", ["why": "no_event"]) }
		wheel.location = CGPoint(x: frame.midX, y: frame.midY)
		guard gate.claim() else { return Act.notSent }
		wheel.postToPid(pid)
		return ["ok": true, "effect": "wheel_sent", "route": "wheel_to_pid", "pixels": Int(amount)]
	}

	/// The first element, in reading order, that lies wholly past the area's visible edge in `way`; at most 400 looked at.
	private static func firstPast(_ area: AXUIElement, _ frame: CGRect, _ way: Way) -> AXUIElement? {
		var stack = AX.elements(AX.get(area, kAXChildrenAttribute).0).reversed() as [AXUIElement], looked = 0
		var last: AXUIElement?   // up or left: the last one past the edge is the nearest
		while let e = stack.popLast(), looked < 400 {
			looked += 1
			let (got, r) = AX.batch(e, [kAXPositionAttribute, kAXSizeAttribute, kAXChildrenAttribute])
			if r != .success { continue }
			if let p = AX.point(got[kAXPositionAttribute]), let s = AX.size(got[kAXSizeAttribute]), s.width > 0, s.height > 0 {
				let past: Bool
				switch way {
				case .down: past = p.y >= frame.maxY
				case .up: past = p.y + s.height <= frame.minY
				case .right: past = p.x >= frame.maxX
				case .left: past = p.x + s.width <= frame.minX
				}
				if past && (way == .down || way == .right) { return e }
				if past { last = e; continue }
			}
			stack.append(contentsOf: AX.elements(got[kAXChildrenAttribute]).reversed())
		}
		return last
	}
}
