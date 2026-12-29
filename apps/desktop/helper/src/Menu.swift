// A context menu, opened by a right click (ADR-0072 §2a), is never left open: while it is open it takes the person's next click or
// key. Its items are read, the one named pressed, or the menu cancelled and read back closed; a stop, a take over, sleep and a
// deadline cancel it too. An item with a menu of its own (Services, Share, Speech) is refused by place, whatever its name. Only a
// menu we asked for is ours: a right click is refused while the app shows a menu already, and nothing else is ever closed.
import ApplicationServices
import Foundation

enum ContextMenu {
	private static let lock = NSLock()
	nonisolated(unsafe) private static var asks: [pid_t: String] = [:]   // the apps we asked for a menu, and for which conversation

	static func find(_ pid: pid_t) -> AXUIElement? {
		AX.elements(AX.get(AX.app(pid), kAXChildrenAttribute).0).first { (AX.get($0, kAXRoleAttribute).0 as? String) == kAXMenuRole }
	}

	/// Kept just before the menu is asked for, so that a deadline or a stop that comes while the app is inside its tracking closes it.
	static func asked(_ pid: pid_t, conversation: String) { lock.lock(); asks[pid] = conversation; lock.unlock() }
	/// The apps whose menu is ours, of one conversation or of all (nil).
	static func ours(conversation: String?) -> [pid_t] {
		lock.lock(); defer { lock.unlock() }
		return asks.filter { conversation == nil || $0.value == conversation }.map { $0.key }
	}

	/// The app's menu cancelled and read back closed, if we asked for it: true when no menu of ours is open. Any other is left alone.
	@discardableResult static func cancel(_ pid: pid_t) -> Bool {
		lock.lock(); let ours = asks.removeValue(forKey: pid) != nil; lock.unlock()
		guard ours, let menu = find(pid) else { return true }
		_ = AXUIElementPerformAction(menu, kAXCancelAction as CFString)
		let end = Date().addingTimeInterval(0.5)
		while Date() < end {
			if find(pid) == nil { return true }
			Thread.sleep(forTimeInterval: 0.05)
		}
		return false
	}

	/// The menus we left open, of one app, of one conversation, or all, cancelled off the caller's thread (a stop, a take over, sleep).
	static func cancelAll(_ pid: pid_t? = nil, conversation: String? = nil) {
		let pids = ours(conversation: conversation).filter { pid == nil || $0 == pid }
		if !pids.isEmpty { DispatchQueue.global().async { for p in pids { cancel(p) } } }
	}

	/// Refused before a right click: the app shows a menu already, which may be the person's.
	static func busy(_ pid: pid_t) -> [String: Any]? {
		find(pid) == nil ? nil : Act.fail("REFUSED", ["why": "menu_open", "result": "not_sent", "message": "The app shows a menu already, which may be yours: Kiso Computer leaves it alone."])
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
		let all = items(menu)
		let named = all.map { i -> [String: Any] in var o: [String: Any] = ["name": i.name, "enabled": i.enabled]; if i.submenu { o["refused"] = "has_submenu" }; return o }
		let ms = { Int(Date().timeIntervalSince(opened) * 1000) }
		if !gate.isCancelled, let item, let hit = all.first(where: { $0.name == item && $0.enabled && !$0.submenu }) {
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
	static func show(_ held: Held, window: AXUIElement, pid: pid_t, conversation: String, item: String?, gate: Gate) -> [String: Any]? {
		guard AX.actions(held.element).contains(kAXShowMenuAction) else { return nil }
		if let f = Act.fresh(held, window) { return f }
		if let open = busy(pid) { return open }
		guard gate.claim() else { return Act.notSent }
		asked(pid, conversation: conversation)
		let opened = Date()
		let r = AXUIElementPerformAction(held.element, kAXShowMenuAction as CFString)
		let took = Int(Date().timeIntervalSince(opened) * 1000)
		if r != .success && r != .cannotComplete { cancel(pid); return Act.sentAnswer(r, [:]) }
		var out = settle(pid: pid, item: item, route: "ax_show_menu", gate: gate, opened: opened)
		out["show_menu_ms"] = took
		return out
	}
}
