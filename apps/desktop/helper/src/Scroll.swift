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

	/// Why the bar is not set, if it is not: at the limit of this way (a claim the wheel proves), or no step known, since content no
	/// taller than the view says nothing of how far one view is (CMP SwiftUI's lazy outline is the view's own size, and one step took
	/// the whole list, the mini, 2026-12-30); the wheel goes one view instead.
	static func barFirst(_ value: Double, to: Double, visible: Double, total: Double) -> String? {
		to == value ? "bar_at_limit" : total <= visible ? "bar_step_unknown" : nil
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

	static func scroll(_ held: Held, way: Way, window: AXUIElement, windowId: Int?, pid: pid_t, gate: Gate) -> [String: Any] {
		if let f = Act.fresh(held, window) { return f }
		guard let area = area(held.element) else { return Act.fail("NO_ROUTE", ["why": "no_scroll_area"]) }
		let vertical = way == .up || way == .down
		let (got, _) = AX.batch(area, [kAXPositionAttribute, kAXSizeAttribute, kAXChildrenAttribute, vertical ? kAXVerticalScrollBarAttribute : kAXHorizontalScrollBarAttribute])
		let origin = AX.point(got[kAXPositionAttribute]) ?? .zero, size = AX.size(got[kAXSizeAttribute]) ?? .zero
		let frame = CGRect(origin: origin, size: size)
		var fellFrom: String?
		// 1. the bar
		if fellFrom == nil, let bar = AX.element(got[vertical ? kAXVerticalScrollBarAttribute : kAXHorizontalScrollBarAttribute]), AX.settable(bar, kAXValueAttribute),
			let value = (AX.get(bar, kAXValueAttribute).0 as? NSNumber)?.doubleValue {
			let content = AX.elements(got[kAXChildrenAttribute]).first.flatMap { AX.size(AX.get($0, kAXSizeAttribute).0) } ?? size
			let visible = Double(vertical ? size.height : size.width), total = Double(vertical ? content.height : content.width)
			let to = next(value, way: way, visible: visible, total: total)
			// the bar at the limit of this way is a claim to be proven: a wheel step that way must move nothing (CMP SwiftUI's bar read
			// its top while the list stood at its bottom, computer-compare 2026-12-29)
			fellFrom = barFirst(value, to: to, visible: visible, total: total)
			if fellFrom == nil {
				let marks = Marks(area, view: frame)
				guard gate.claim() else { return Act.notSent }
				let r = AXUIElementSetAttributeValue(bar, kAXValueAttribute as CFString, NSNumber(value: to))
				if r != .success { return Act.sentAnswer(r, [:]) }
				let now = (AX.get(bar, kAXValueAttribute).0 as? NSNumber)?.doubleValue ?? -1
				// the bar's own value is not the page: a view may take the value and not move (Preview, computer-compare 2026-12-29),
				// so the page's content is read back; only what moved is "scrolled", and a page that did not move goes on to the wheel
				if let by = marks.moved() { return ["ok": true, "effect": "scrolled", "route": "scroll_bar", "from": value, "to": now, "moved": by] }
				if marks.empty { return Act.fail("UNCERTAIN", ["result": "uncertain", "route": "scroll_bar", "why": "content_unread", "from": value, "to": now]) }
				fellFrom = "scroll_bar_did_not_move"
			}
		}
		// 2. by the page: an element about one view past the visible edge, scrolled into view, and the page read back
		if fellFrom == nil, way == .up || way == .down, let aim = target(area, view: frame, way: way, read: { e in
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
		if !CGPreflightPostEventAccess() { return Act.fail("NOT_ALLOWED_BY_MACOS", ["why": "post_events", "result": "not_sent", "message": "macOS does not let Kiso Computer Use send a wheel event: this needs Accessibility for Kiso Computer Use itself, not only for chosen apps."]) }
		let amount = Int32((vertical ? size.height : size.width) * 0.9)
		let delta = (way == .down || way == .right) ? -amount : amount
		guard let wheel = CGEvent(scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 2, wheel1: vertical ? delta : 0, wheel2: vertical ? 0 : delta, wheel3: 0) else { return Act.fail("NO_ROUTE", ["why": "no_event"]) }
		let at = CGPoint(x: frame.midX, y: frame.midY)
		wheel.location = at
		// named to its window, as a point's events are: a wheel event without the window's number reaches no window not in front
		if let number = windowId {
			let origin = Point.frame(window).origin
			wheel.setIntegerValueField(CGEventField(rawValue: 51)!, value: Int64(number))
			wheel.setIntegerValueField(.mouseEventWindowUnderMousePointer, value: Int64(number))
			wheel.setIntegerValueField(.mouseEventWindowUnderMousePointerThatCanHandleThisEvent, value: Int64(number))
			_ = Behind.setWindowPoint(wheel, CGPoint(x: at.x - origin.x, y: at.y - origin.y))
		}
		let marks = Marks(area, view: frame)
		guard gate.claim() else { return Act.notSent }
		wheel.postToPid(pid)
		var answer = marks.empty ? Act.fail("UNCERTAIN", ["result": "uncertain", "route": "wheel_to_pid", "why": "content_unread"])
			: marks.moved().map { ["ok": true, "effect": "scrolled", "route": "wheel_to_pid", "moved": $0] as [String: Any] }
			?? (fellFrom == "bar_at_limit" ? ["ok": true, "effect": "at_end", "route": "wheel_to_pid", "proof": "bar_at_limit_and_wheel_moved_nothing"]
			: Act.fail("NO_EFFECT", ["result": "sent_nothing_moved", "route": "wheel_to_pid", "why": fellFrom ?? "wheel_moved_nothing", "message": "The scroll was sent and nothing moved, and the bar does not stand at its end: look before going on."]))
		if let f = fellFrom { answer["first"] = f }
		return answer
	}

	/// Up to 40 elements shown in the view, each with where it was: what the page's content did is read from them, not from a bar.
	struct Marks {
		let held: [(AXUIElement, CGPoint)]
		var empty: Bool { held.isEmpty }
		init(_ area: AXUIElement, view: CGRect) {
			var out: [(AXUIElement, CGPoint)] = [], queue = AX.elements(AX.get(area, kAXChildrenAttribute).0), read = 0
			while !queue.isEmpty, out.count < 40, read < 400 {
				let e = queue.removeFirst(); read += 1
				let (got, r) = AX.batch(e, [kAXRoleAttribute, kAXPositionAttribute, kAXSizeAttribute, kAXChildrenAttribute])
				guard r == .success else { continue }
				let role = got[kAXRoleAttribute] as? String ?? ""
				if let p = AX.point(got[kAXPositionAttribute]), let z = AX.size(got[kAXSizeAttribute]), CGRect(origin: p, size: z).intersects(view),
					role != kAXScrollBarRole { out.append((e, p)) }   // a long text is one tall element that moves whole (TextEdit)
				if role != kAXScrollBarRole { queue.append(contentsOf: Marks.shown(AX.elements(got[kAXChildrenAttribute]), view: view)) }
			}
			held = out
		}
		/// At most 60 children, from the first that reaches the view: a long list's rows are in order, so the first is found by halves.
		/// The first 60 alone held no row in view once a list was scrolled past them (CMP SwiftUI's 261 rows, the mini, 2026-12-30).
		static func shown(_ kids: [AXUIElement], view: CGRect) -> ArraySlice<AXUIElement> {
			guard kids.count > 60 else { return kids[...] }
			let start = first(kids.count) { i in
				let (got, _) = AX.batch(kids[i], [kAXPositionAttribute, kAXSizeAttribute])
				guard let p = AX.point(got[kAXPositionAttribute]), let z = AX.size(got[kAXSizeAttribute]) else { return false }
				return p.y + z.height > view.minY && p.x + z.width > view.minX
			}
			return kids[min(start, kids.count - 60)..<min(kids.count, min(start, kids.count - 60) + 60)]
		}
		/// The first index of 0..<count where `reached` holds, by halves, `reached` turning true once and staying true; count if never.
		static func first(_ count: Int, _ reached: (Int) -> Bool) -> Int {
			var lo = 0, hi = count
			while lo < hi { let mid = (lo + hi) / 2; if reached(mid) { hi = mid } else { lo = mid + 1 } }
			return lo
		}
		/// How far most of them moved, read until they move or for 0.4 s; nil when none moved.
		func moved(within: Double = 0.4) -> [Int]? {
			let end = Date().addingTimeInterval(within)
			repeat {
				var counts: [[Int]: Int] = [:]
				for (e, p) in held { if let q = AX.point(AX.get(e, kAXPositionAttribute).0) { let d = [AX.whole(q.x - p.x), AX.whole(q.y - p.y)]; if d != [0, 0] { counts[d, default: 0] += 1 } } }
				if let best = counts.max(by: { $0.value < $1.value }) { return best.key }
				Thread.sleep(forTimeInterval: 0.03)
			} while Date() < end
			return nil
		}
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
		let by = AX.whole(a.y - b.y), across = AX.whole(a.x - b.x)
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
