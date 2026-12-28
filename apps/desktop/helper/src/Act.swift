// The first actions (ADR-0071, the engine's §2, PR E1), each on a held element and through Accessibility only: click (the element's
// press), set (its value) and menu (the app's own menu bar, along a path). Each re-reads its target first, marks the moment it sends,
// and says what it did; an AX call that could not complete after sending is `uncertain`, never sent again. Every menu it opened is
// closed again, whatever happens.
import ApplicationServices
import Foundation

enum Act {
	static func fail(_ code: String, _ extra: [String: Any] = [:]) -> [String: Any] { var o = extra; o["ok"] = false; o["error"] = code; return o }

	/// After sending: success, or `uncertain` when the app did not answer in time, or the AX error.
	static func sentAnswer(_ r: AXError, _ done: [String: Any]) -> [String: Any] {
		switch r {
		case .success: return done.merging(["ok": true]) { a, _ in a }
		case .cannotComplete: return fail("UNCERTAIN", ["result": "uncertain", "cause": "APP_NOT_RESPONDING"])
		default: return fail(AX.code(r))
		}
	}

	static func fresh(_ held: Held, _ window: AXUIElement) -> [String: Any]? {
		guard let why = Look.stale(held, window: window) else { return nil }
		switch why {
		case "AX_PERMISSION", "NOT_RESPONDING", "CANNOT_READ": return fail(why == "NOT_RESPONDING" ? "APP_NOT_RESPONDING" : why, ["result": "not_sent"])
		default: return fail("STALE_SNAPSHOT", ["changed": true, "why": why])
		}
	}

	static func click(_ held: Held, window: AXUIElement, sent: Sent) -> [String: Any] {
		if let f = fresh(held, window) { return f }
		guard AX.actions(held.element).contains(kAXPressAction) else { return fail("NO_ROUTE", ["why": "no_press", "message": "This control cannot be pressed through Accessibility."]) }
		sent.mark()
		return sentAnswer(AXUIElementPerformAction(held.element, kAXPressAction as CFString), ["effect": "pressed", "route": "ax_press"])
	}

	static func set(_ held: Held, value: String, window: AXUIElement, sent: Sent) -> [String: Any] {
		if held.fields.secure { return fail("REFUSED", ["why": "password_field"]) }
		if let f = fresh(held, window) { return f }
		guard AX.settable(held.element, kAXValueAttribute) else { return fail("NO_ROUTE", ["why": "value_not_settable"]) }
		sent.mark()
		let r = AXUIElementSetAttributeValue(held.element, kAXValueAttribute as CFString, value as CFString)
		if r != .success { return sentAnswer(r, [:]) }
		let (now, _) = AX.get(held.element, kAXValueAttribute)
		return (now as? String) == value ? ["ok": true, "effect": "set", "route": "ax_value"] : fail("UNCERTAIN", ["result": "uncertain", "why": "value_reads_otherwise"])
	}

	/// `path` from the menu bar to an item ("File", "Save"). An item is pressed without opening its menus when AX lists them already;
	/// a menu that is built only when opened is opened, and closed again after.
	static func menu(_ pid: pid_t, path: [String], sent: Sent) -> [String: Any] {
		var opened: [AXUIElement] = []
		var out = choose(pid, path, sent, &opened)
		out["menus_opened"] = opened.count
		out["menus_closed"] = close(opened)
		return out
	}

	private static func choose(_ pid: pid_t, _ path: [String], _ sent: Sent, _ opened: inout [AXUIElement]) -> [String: Any] {
		let app = AX.app(pid)
		let (bar, r) = AX.get(app, kAXMenuBarAttribute)
		if r != .success { return fail(AX.code(r) == "NOT_RESPONDING" ? "APP_NOT_RESPONDING" : AX.code(r), ["result": "not_sent"]) }
		guard var here = AX.element(bar) else { return fail("NO_ROUTE", ["why": "no_menu_bar"]) }
		for (i, title) in path.enumerated() {
			var items = children(here)
			if items.isEmpty, i > 0 {
				sent.mark()
				_ = AXUIElementPerformAction(here, kAXPressAction as CFString)
				opened.append(here)
				items = children(here)
			}
			guard let next = items.first(where: { name($0) == title }) else { return fail("NO_TARGET", ["why": "no_menu_item", "item": title]) }
			here = next
		}
		let (enabled, _) = AX.get(here, kAXEnabledAttribute)
		if (enabled as? Bool) == false { return fail("REFUSED", ["why": "menu_item_disabled"]) }
		sent.mark()
		return sentAnswer(AXUIElementPerformAction(here, kAXPressAction as CFString), ["effect": "chosen", "route": "ax_menu"])
	}

	/// A menu bar item's or menu item's items: its menu's children.
	private static func children(_ e: AXUIElement) -> [AXUIElement] {
		let (got, _) = AX.get(e, kAXChildrenAttribute)
		let kids = AX.elements(got)
		if let menu = kids.first, (AX.get(menu, kAXRoleAttribute).0 as? String) == kAXMenuRole { return AX.elements(AX.get(menu, kAXChildrenAttribute).0) }
		return kids.filter { (AX.get($0, kAXRoleAttribute).0 as? String) == kAXMenuItemRole || (AX.get($0, kAXRoleAttribute).0 as? String) == kAXMenuBarItemRole }
	}

	private static func name(_ e: AXUIElement) -> String { AX.get(e, kAXTitleAttribute).0 as? String ?? "" }

	/// The menus this call opened, deepest first: each is cancelled, then read back. True when none reads open (or none was opened).
	private static func close(_ opened: [AXUIElement]) -> Bool {
		for item in opened.reversed() {
			let kids = AX.elements(AX.get(item, kAXChildrenAttribute).0)
			for menu in kids where (AX.get(menu, kAXRoleAttribute).0 as? String) == kAXMenuRole { _ = AXUIElementPerformAction(menu, kAXCancelAction as CFString) }
			_ = AXUIElementPerformAction(item, kAXCancelAction as CFString)
		}
		return opened.allSatisfy { (AX.get($0, kAXSelectedAttribute).0 as? Bool) != true }
	}
}
