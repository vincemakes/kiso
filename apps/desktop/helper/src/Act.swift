// The first actions (ADR-0072 §2, PR E1), each on a held element and through Accessibility only: click (the element's press), set
// (its value) and menu (the app's own menu bar, along a path). Each re-reads its target first and claims its send through the call's
// gate: a call cancelled first sends nothing and is `not_sent`; after a claimed send only an error that proves nothing was done (the
// action unsupported, AX off) is plain, and every other is `uncertain`, never sent again. Every menu it opened is closed again, whatever happens.
import ApplicationServices
import Foundation

enum Act {
	static func fail(_ code: String, _ extra: [String: Any] = [:]) -> [String: Any] { var o = extra; o["ok"] = false; o["error"] = code; return o }

	static let notSent = fail("CANCELLED", ["result": "not_sent", "message": "The call was ended before anything was sent."])

	/// After a claimed send: success; a plain error only where it proves nothing was done; else `uncertain`.
	static func sentAnswer(_ r: AXError, _ done: [String: Any]) -> [String: Any] {
		switch r {
		case .success: return done.merging(["ok": true]) { a, _ in a }
		// a press that closes its own window may answer invalidUIElement after acting: not proof of nothing done
		case .actionUnsupported, .apiDisabled: return fail(AX.code(r), ["result": "not_done"])
		case .cannotComplete: return fail("UNCERTAIN", ["result": "uncertain", "cause": "APP_NOT_RESPONDING"])
		default: return fail("UNCERTAIN", ["result": "uncertain", "cause": AX.code(r)])
		}
	}

	static func fresh(_ held: Held, _ window: AXUIElement) -> [String: Any]? {
		guard let why = Look.stale(held, window: window) else { return nil }
		switch why {
		case "AX_PERMISSION", "NOT_RESPONDING", "CANNOT_READ": return fail(why == "NOT_RESPONDING" ? "APP_NOT_RESPONDING" : why, ["result": "not_sent"])
		default: return fail("STALE_SNAPSHOT", ["changed": true, "why": why])
		}
	}

	static func number(_ current: Any?, _ value: String) -> NSNumber? { current is NSNumber && value.allSatisfy({ "0123456789.-".contains($0) }) ? Double(value).map { NSNumber(value: $0) } : nil }

	/// One gate for click, type, set and press: in front the focus and the caret are the person's, paused (the lead, 2026-12-31), so they go only to Kiso's own focus (Hand.mine) that still has it (M5)
	static func moves(front: Bool, mine: Bool, focused: Bool) -> [String: Any]? { front && !(mine && focused) ? Web.refused("front_focused") : nil }
	static func moves(_ e: AXUIElement, mine: Bool) -> [String: Any]? { moves(front: AX.front(e), mine: mine, focused: AX.get(e, kAXFocusedAttribute).0 as? Bool == true) }

	/// What a click asks before it sends, and a kept menu item before it is pressed: fresh, and text in front only where Kiso focused it.
	static func ready(_ held: Held, _ window: AXUIElement, mine: Bool = false) -> [String: Any]? {
		fresh(held, window) ?? (Point.editable(held) ? moves(held.element, mine: mine) : nil)
	}
	static func click(_ held: Held, window: AXUIElement, gate: Gate, mine: Bool = false) -> [String: Any] {
		if let f = ready(held, window, mine: mine) { return f }
		// editable text is never pressed and never sent events: a click only gives it the focus, read back (the lead, 2026-12-30)
		if Point.editable(held) {
			guard AX.settable(held.element, kAXFocusedAttribute) else { return fail("NO_ROUTE", ["why": "no_press", "message": "This control cannot be pressed through Accessibility."]) }
			guard gate.claim() else { return notSent }
			let r = AXUIElementSetAttributeValue(held.element, kAXFocusedAttribute as CFString, kCFBooleanTrue)
			if r != .success { return sentAnswer(r, [:]) }
			guard AX.reads(0.5, { AX.get(held.element, kAXFocusedAttribute).0 as? Bool == true }) else { return fail("UNCERTAIN", ["result": "uncertain", "why": "nothing_changed"]) }
			Type.toEnd(held.element)   // AppKit selects all of a field it focuses: a type after the click adds, never replaces (S11)
			return ["ok": true, "effect": "focused", "route": "ax_focus"]
		}
		guard AX.actions(held.element).contains(kAXPressAction) else { return fail("NO_ROUTE", ["why": "no_press", "message": "This control cannot be pressed through Accessibility."]) }
		guard gate.claim() else { return notSent }
		return sentAnswer(AXUIElementPerformAction(held.element, kAXPressAction as CFString), ["effect": "pressed", "route": "ax_press"])
	}

	/// Why a value may not be set here: a password field; a value the model was shown cut, unless the call replaces the whole of it.
	static func setRefusal(_ f: Fields, replaceWhole: Bool) -> String? {
		if f.masked { return "password_field" }
		if f.cut && !replaceWhole { return "value_shown_cut" }
		return nil
	}

	static func set(_ held: Held, value: String, replaceWhole: Bool, window: AXUIElement, gate: Gate, mine: Bool = false) -> [String: Any] {
		if let why = setRefusal(held.fields, replaceWhole: replaceWhole) {
			return fail("REFUSED", ["why": why, "message": why == "password_field" ? "Kiso Computer Use never writes into a password field." :
				"This field holds \(held.fields.length) characters and only the first \(Fields.shownMost) were shown: writing it back would cut the rest. Say replace_whole to replace all of it."])
		}
		if let f = fresh(held, window) { return f }
		// the names read once, for both guards: unread, a settable value is refused by the first
		let names = Web.names(held.element)
		if let web = Web.put(held, names: names, text: value, whole: true, gate: gate) { return web }
		if Web.presentSetRefused(chromium: names?.contains("ChromeAXNodeId") ?? true, editable: names?.contains("AXEditableAncestor") ?? true, atomic: Web.atomic(held.element)) { return Web.refused("not_atomic") }
		guard AX.settable(held.element, kAXValueAttribute) else { return fail("NO_ROUTE", ["why": "value_not_settable"]) }
		if let no = moves(held.element, mine: mine) { return no }
		guard gate.claim() else { return notSent }
		let focus = Type.focus(held.element)   // not taken: written as before, and never done (an unfocused SwiftUI field's own value may not change)
		let number = number(AX.get(held.element, kAXValueAttribute).0, value)   // a slider's or a stepper's value is a number: written and read back as one (should 14)
		let r = AXUIElementSetAttributeValue(held.element, kAXValueAttribute as CFString, number.map { $0 as CFTypeRef } ?? value as CFString)
		let back = focus.back()   // put back before the read: a field may commit or revert as it loses the focus
		if r != .success { return sentAnswer(r, back.map { ["focus": $0] } ?? [:]) }
		let (now, _) = AX.get(held.element, kAXValueAttribute)
		let out = focus.taken && ((now as? String) == value || number != nil && (now as? NSNumber)?.doubleValue == number?.doubleValue) ? ["ok": true, "effect": "set", "route": "ax_value"] : fail("UNCERTAIN", ["result": "uncertain", "why": !focus.taken ? "focus_not_taken" : "value_reads_otherwise"])
		return back.map { b in out.merging(["focus": b]) { $1 } } ?? out
	}

	/// Menus no path may reach, by position and structure, in any language: the Apple menu (the menu bar's first item: Restart, Shut
	/// Down, Lock Screen, Force Quit, System Settings), and in the app's own menu (the second) any item with a menu of its own, which is
	/// Services (it runs other programs).
	static func menuRefusal(barIndex: Int, depth: Int, hasMenu: Bool) -> String? {
		if barIndex == 0 { return "apple_menu" }
		if barIndex == 1 && depth == 1 && hasMenu { return "services_menu" }
		return nil
	}

	/// `path` from the menu bar to an item ("File", "Save"). An item is pressed without opening its menus when AX lists them already;
	/// a menu that is built only when opened is opened, and closed again after.
	static func menu(_ pid: pid_t, window: AXUIElement, path: [String], gate: Gate, kiso: AXUIElement?, mine: Bool, conversation: String = "") -> [String: Any] {
		if let no = kiso.map({ moves($0, mine: mine) }) ?? moves(front: AX.front(AX.app(pid)), mine: false, focused: false) ?? ContextMenu.personMenu(pid, own: false) { return no }
		ContextMenu.cancel(pid)   // a watch's menu first: once in `before`, it would be no one's
		let ask = ContextMenu.asked(pid, conversation: conversation, before: ContextMenu.windows(pid))   // so that a stop, a take over or sleep closes what the path opens
		var opened: [AXUIElement] = []
		var out = choose(pid, window, path, gate, &opened)
		out["menus_opened"] = opened.count
		out["menus_closed"] = close(opened)
		ContextMenu.close(pid, ask)   // ours no more, and anything it left closed
		return out
	}

	/// A menu's command goes to the app's focused window, else its main one (Apple): only when that is the page's window (must 1)
	/// With neither named, as an app started in the background may leave it, the app's only window (`only`) stands for them (S2).
	static func keyed(focused: AXUIElement?, main: AXUIElement?, only: AXUIElement? = nil, window: AXUIElement) -> Bool { (focused ?? main ?? only).map { CFEqual($0, window) } ?? false }

	private static func choose(_ pid: pid_t, _ window: AXUIElement, _ path: [String], _ gate: Gate, _ opened: inout [AXUIElement]) -> [String: Any] {
		let app = AX.app(pid), other = fail("REFUSED", ["why": "LOOK_FIRST", "cause": "other_window", "result": "not_sent"])
		let away = { !keyed(focused: AX.element(AX.get(app, kAXFocusedWindowAttribute).0), main: AX.element(AX.get(app, kAXMainWindowAttribute).0), only: (AX.get(app, kAXWindowsAttribute).0 as? [AXUIElement]).flatMap { $0.count == 1 ? $0[0] : nil }, window: window) }
		let (bar, r) = AX.get(app, kAXMenuBarAttribute)
		if r != .success { return fail(AX.code(r) == "NOT_RESPONDING" ? "APP_NOT_RESPONDING" : AX.code(r), ["result": "not_sent"]) }
		guard var here = AX.element(bar) else { return fail("NO_ROUTE", ["why": "no_menu_bar"]) }
		var barIndex = -1
		for (depth, title) in path.enumerated() {
			var items = children(here)
			if items.isEmpty, depth > 0 {
				if let no = away() ? other : ContextMenu.personMenu(pid, own: false) { return no }   // asked again as it goes
				guard gate.claim() else { return gate.sent ? fail("UNCERTAIN", ["result": "uncertain", "why": "cancelled_after_opening"]) : notSent }
				_ = AXUIElementPerformAction(here, kAXPressAction as CFString)
				opened.append(here)
				items = children(here)
			}
			guard let at = items.firstIndex(where: { name($0) == title }) else { return fail("NO_TARGET", ["why": "no_menu_item", "item": title, "menu_items": items.prefix(30).map { ["name": name($0), "enabled": AX.get($0, kAXEnabledAttribute).0 as? Bool != false] }]) }
			if depth == 0 { barIndex = at }
			if let why = menuRefusal(barIndex: barIndex, depth: depth, hasMenu: hasMenu(items[at])) { return fail("REFUSED", ["why": why]) }
			here = items[at]
		}
		let (enabled, _) = AX.get(here, kAXEnabledAttribute)
		if (enabled as? Bool) == false { return fail("REFUSED", ["why": "menu_item_disabled"]) }
		if let no = away() ? other : ContextMenu.personMenu(pid, own: false) { return no }
		guard gate.claim() else { return gate.sent ? fail("UNCERTAIN", ["result": "uncertain", "why": "cancelled_after_opening"]) : notSent }
		return sentAnswer(AXUIElementPerformAction(here, kAXPressAction as CFString), ["effect": "chosen", "route": "ax_menu"])
	}

	/// A menu bar item's or menu item's items: its menu's children.
	private static func children(_ e: AXUIElement) -> [AXUIElement] {
		let kids = AX.elements(AX.get(e, kAXChildrenAttribute).0)
		if let menu = kids.first, role(menu) == kAXMenuRole { return AX.elements(AX.get(menu, kAXChildrenAttribute).0) }
		return kids.filter { role($0) == kAXMenuItemRole || role($0) == kAXMenuBarItemRole }
	}

	private static func hasMenu(_ e: AXUIElement) -> Bool { AX.elements(AX.get(e, kAXChildrenAttribute).0).contains { role($0) == kAXMenuRole } }
	private static func role(_ e: AXUIElement) -> String { AX.get(e, kAXRoleAttribute).0 as? String ?? "" }
	private static func name(_ e: AXUIElement) -> String { AX.get(e, kAXTitleAttribute).0 as? String ?? "" }

	/// The menus this call opened, deepest first: each is cancelled, then read back. True when none reads open (or none was opened).
	private static func close(_ opened: [AXUIElement]) -> Bool {
		for item in opened.reversed() {
			for menu in AX.elements(AX.get(item, kAXChildrenAttribute).0) where role(menu) == kAXMenuRole { _ = AXUIElementPerformAction(menu, kAXCancelAction as CFString) }
			_ = AXUIElementPerformAction(item, kAXCancelAction as CFString)
		}
		return opened.allSatisfy { (AX.get($0, kAXSelectedAttribute).0 as? Bool) != true }
	}
}
