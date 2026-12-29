// A context menu, opened by a right click (ADR-0072 §2a), is never left open: while it is open it takes the person's next click or
// key. Its items are read, the one named pressed, or the menu cancelled and read back closed; a stop, a take over, sleep and a
// deadline cancel it too. An item with a menu of its own (Services, Share, Speech) is refused by place, whatever its name.
import ApplicationServices
import Foundation

enum ContextMenu {
	private static let lock = NSLock()
	nonisolated(unsafe) private static var open: [pid_t: AXUIElement] = [:]

	static func find(_ pid: pid_t) -> AXUIElement? {
		AX.elements(AX.get(AX.app(pid), kAXChildrenAttribute).0).first { (AX.get($0, kAXRoleAttribute).0 as? String) == kAXMenuRole }
	}

	/// The app's open context menu cancelled and read back closed: true when it is closed.
	@discardableResult static func cancel(_ pid: pid_t) -> Bool {
		lock.lock(); let known = open.removeValue(forKey: pid); lock.unlock()
		guard let menu = known ?? find(pid) else { return true }
		_ = AXUIElementPerformAction(menu, kAXCancelAction as CFString)
		let end = Date().addingTimeInterval(0.5)
		while Date() < end {
			if find(pid) == nil { return true }
			Thread.sleep(forTimeInterval: 0.05)
		}
		return false
	}

	/// Every menu a right click left open, cancelled off the caller's thread (a stop, a take over, sleep).
	static func cancelAll(_ pid: pid_t? = nil) {
		lock.lock(); let pids = pid.map { [$0] } ?? Array(open.keys); lock.unlock()
		DispatchQueue.global().async { for p in pids { cancel(p) } }
	}

	/// The items of a menu as the model is shown them: an item with a menu of its own is listed as refused.
	static func items(_ menu: AXUIElement) -> [(element: AXUIElement, name: String, enabled: Bool, submenu: Bool)] {
		AX.elements(AX.get(menu, kAXChildrenAttribute).0).map { e in
			let (got, _) = AX.batch(e, [kAXTitleAttribute, kAXEnabledAttribute, kAXChildrenAttribute])
			let sub = AX.elements(got[kAXChildrenAttribute]).contains { (AX.get($0, kAXRoleAttribute).0 as? String) == kAXMenuRole }
			return (e, got[kAXTitleAttribute] as? String ?? "", got[kAXEnabledAttribute] as? Bool ?? false, sub)
		}.filter { !$0.name.isEmpty }
	}

	/// What a right click opened: the item named pressed, else the menu cancelled and its items answered.
	static func settle(pid: pid_t, item: String?, route: String, gate: Gate, opened: Date) -> [String: Any] {
		// at most a second: an app whose Accessibility does not answer inside the menu's tracking must not read as hung
		var menu: AXUIElement?
		let end = Date().addingTimeInterval(1.0)
		while menu == nil && Date() < end {
			Thread.sleep(forTimeInterval: 0.05)
			menu = find(pid)
		}
		guard let menu else { return Act.fail("UNCERTAIN", ["result": "uncertain", "why": "menu_unseen", "message": "A menu was asked for, and Kiso Computer cannot see it. If one is open, Escape closes it."]) }
		lock.lock(); open[pid] = menu; lock.unlock()
		let all = items(menu)
		let named = all.map { i -> [String: Any] in var o: [String: Any] = ["name": i.name, "enabled": i.enabled]; if i.submenu { o["refused"] = "has_submenu" }; return o }
		let ms = { Int(Date().timeIntervalSince(opened) * 1000) }
		if !gate.isCancelled, let item, let hit = all.first(where: { $0.name == item && $0.enabled && !$0.submenu }) {
			lock.lock(); open[pid] = nil; lock.unlock()
			let r = AXUIElementPerformAction(hit.element, kAXPressAction as CFString)
			let closed = cancel(pid)
			var out = Act.sentAnswer(r, ["effect": "menu_item_chosen", "route": route, "item": item])
			out["menu_open_ms"] = ms(); out["menu_closed"] = closed
			return out
		}
		let closed = cancel(pid)
		var out: [String: Any] = gate.isCancelled ? Act.fail("CANCELLED", ["result": "uncertain", "message": "Stopped: the menu was closed again."])
			: item == nil ? ["ok": true, "effect": "menu_read", "route": route, "menu_items": named, "message": "The menu was read and closed again: right click again with item to choose one."]
			: Act.fail("REFUSED", ["why": all.contains { $0.name == item && $0.submenu } ? "has_submenu" : "no_such_item", "menu_items": named, "message": "That item cannot be chosen here; the menu was closed again."])
		out["menu_open_ms"] = ms(); out["menu_closed"] = closed
		if !closed { out["message"] = "Kiso Computer could not close the menu: press Escape to close it." }
		return out
	}

	/// A right click on a held element by its AXShowMenu. The call may not return until the app answers from inside the menu's
	/// tracking: it is bounded by Accessibility's timeout, and a timeout there still goes on to find and close the menu.
	static func show(_ held: Held, window: AXUIElement, pid: pid_t, item: String?, gate: Gate) -> [String: Any]? {
		guard AX.actions(held.element).contains(kAXShowMenuAction) else { return nil }
		if let f = Act.fresh(held, window) { return f }
		guard gate.claim() else { return Act.notSent }
		let opened = Date()
		let r = AXUIElementPerformAction(held.element, kAXShowMenuAction as CFString)
		let took = Int(Date().timeIntervalSince(opened) * 1000)
		if r != .success && r != .cannotComplete { return Act.sentAnswer(r, [:]) }
		var out = settle(pid: pid, item: item, route: "ax_show_menu", gate: gate, opened: opened)
		out["show_menu_ms"] = took
		return out
	}
}
