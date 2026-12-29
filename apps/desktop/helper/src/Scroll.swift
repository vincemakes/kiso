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
		return min(1, max(0, value + ((way == .down || way == .right) ? step : -step)))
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
		// 2. by the page: an element about one view past the visible edge, scrolled into view, and the page read back
		if way == .up || way == .down, let aim = target(area, view: frame, way: way, read: { e in
			let (got, r) = AX.batch(e, [kAXPositionAttribute, kAXSizeAttribute, kAXChildrenAttribute])
			guard r == .success else { return nil }
			let f = AX.point(got[kAXPositionAttribute]).flatMap { p in AX.size(got[kAXSizeAttribute]).map { CGRect(origin: p, size: $0) } }
			return (f, AX.elements(got[kAXChildrenAttribute]))
		}), AX.actions(aim).contains("AXScrollToVisible") {
			let before = position(aim)
			guard gate.claim() else { return Act.notSent }
			let r = AXUIElementPerformAction(aim, "AXScrollToVisible" as CFString)
			if r != .success { return Act.sentAnswer(r, [:]) }
			return moved(before, settled(before) { position(aim) }, "scroll_to_visible")
		}
		// 3. a wheel event to the app at the area's centre
		if !CGPreflightPostEventAccess() { return Act.fail("NOT_ALLOWED_BY_MACOS", ["why": "post_events", "result": "not_sent", "message": "macOS does not let Kiso Computer send a wheel event: this needs Accessibility for Kiso Computer itself, not only for chosen apps."]) }
		let amount = Int32((vertical ? size.height : size.width) * 0.9)
		let delta = (way == .down || way == .right) ? -amount : amount
		guard let wheel = CGEvent(scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 2, wheel1: vertical ? delta : 0, wheel2: vertical ? 0 : delta, wheel3: 0) else { return Act.fail("NO_ROUTE", ["why": "no_event"]) }
		wheel.location = CGPoint(x: frame.midX, y: frame.midY)
		let marker = AX.elements(got[kAXChildrenAttribute]).first, before = marker.flatMap(position)
		guard gate.claim() else { return Act.notSent }
		wheel.postToPid(pid)
		return moved(before, settled(before) { marker.flatMap(position) }, "wheel_to_pid")
	}

	private static func position(_ e: AXUIElement) -> CGPoint? { AX.point(AX.get(e, kAXPositionAttribute).0) }

	/// The position read until it differs from `before`, for at most `within` seconds: a page that scrolls smoothly has not moved
	/// yet when the call returns.
	static func settled(_ before: CGPoint?, within: Double = 0.3, every: Double = 0.03, _ read: () -> CGPoint?) -> CGPoint? {
		let end = Date().addingTimeInterval(within)
		var now = read()
		while now == before, before != nil, Date() < end {
			Thread.sleep(forTimeInterval: every)
			now = read()
		}
		return now
	}

	/// Whether the page moved, read back: nothing moved is not "scrolled".
	static func moved(_ before: CGPoint?, _ after: CGPoint?, _ route: String) -> [String: Any] {
		guard let b = before, let a = after else { return Act.fail("UNCERTAIN", ["result": "uncertain", "route": route, "why": "position_unread"]) }
		let by = Int((a.y - b.y).rounded()), across = Int((a.x - b.x).rounded())
		if by == 0 && across == 0 { return Act.fail("NO_EFFECT", ["result": "sent_nothing_moved", "route": route, "message": "The scroll was sent and nothing moved: the area may be at its end."]) }
		return ["ok": true, "effect": "scrolled", "route": route, "moved": [across, by]]
	}

	/// The element to scroll into view so that the page moves about one view: wholly past the edge, no taller than half the view,
	/// and the farthest one still within one view of it. The walk skips what lies outside that band (budget: 3,000 elements read), and
	/// a long list's children (laid out top to bottom) are searched by halves for where the band begins, so that a long page is searched
	/// where the view is, not from its top.
	static func target<T>(_ root: T, view: CGRect, way: Way, budget: Int = 3_000, read: (T) -> (CGRect?, [T])?) -> T? {
		let band = way == .down ? CGRect(x: view.minX, y: view.maxY, width: view.width, height: view.height)
			: CGRect(x: view.minX, y: view.minY - view.height, width: view.width, height: view.height)
		var stack: [T] = [root], looked = 0, best: (T, CGFloat)? = nil
		while let e = stack.popLast(), looked < budget {
			looked += 1
			guard let (frame, kids) = read(e) else { continue }
			if let f = frame, f.height > 0 {
				if f.maxY <= band.minY || f.minY >= band.maxY { continue }   // nothing of it in the band
				if f.height <= view.height / 2 && f.minY >= band.minY && f.maxY <= band.maxY {
					// down: the lowest that ends within the band; up: the highest that starts within it
					let score = way == .down ? f.maxY : -f.minY
					if best == nil || score > best!.1 { best = (e, score) }
				}
			}
			stack.append(contentsOf: inBand(kids).reversed())
		}
		return best?.0

		/// The children that may reach into the band: all of a short list; of a long one, from the first that ends below the band's top
		/// to the first that starts below its bottom.
		func inBand(_ kids: [T]) -> ArraySlice<T> {
			guard kids.count > 64 else { return kids[...] }
			var lo = 0, hi = kids.count
			while lo < hi {
				let mid = (lo + hi) / 2
				looked += 1
				if let f = read(kids[mid])?.0, f.height > 0, f.maxY <= band.minY { lo = mid + 1 } else { hi = mid }
			}
			var end = lo
			while end < kids.count, end - lo < budget {
				if let f = read(kids[end])?.0, f.minY >= band.maxY { break }
				end += 1
			}
			return kids[lo..<end]
		}
	}
}
