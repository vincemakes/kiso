// A menu Kiso opens, by a right click (ADR-0072 §2a) or by an act on a pop-up or a menu button, is never left open:
// behind, it takes the person's next click or key (the lab, 2027-01-01). Its items are read, the one named pressed, or the menu
// cancelled and read back closed; a stop, a take over, sleep and a deadline cancel it too. An item with a menu of its own is refused by
// place. Only a menu we asked for, or one a watch saw come after an act, is ours: one that stood before, or may be the person's, is left.
import ApplicationServices
import CoreGraphics
import Foundation

enum ContextMenu {
	private static let lock = NSLock()
	struct Ask { let conversation: String; let before: Set<Int>; let front: Bool; let since: Date }   // and the menu windows that stood before
	nonisolated(unsafe) private static var asks: [pid_t: Ask] = [:]   // the apps we asked for a menu, or whose menu a watch closes
	nonisolated(unsafe) private static var watched: [String: [[String: Any]]] = [:]   // the items of a menu a watch closed, for its conversation's next look

	static let stands = "A menu stands open in this app and Kiso Computer Use cannot close it: stop, and ask the person to press Escape."
	/// Kept on the page by Calls: the items of a pop-up's menu, with its control; none, items that die with it; nil drops them.
	nonisolated(unsafe) static var keep: (_ page: Int, _ control: AXUIElement, _ items: [AXUIElement]?) -> Void = { _, _, _ in }
	nonisolated(unsafe) private static var opened: [pid_t: AXUIElement] = [:]   // the menu the app's menu-opened notification handed over
	private static func isMenu(_ e: AXUIElement) -> Bool { (AX.get(e, kAXRoleAttribute).0 as? String) == kAXMenuRole }

	/// The app's open menu: the one its notification handed over, else among its children. A context menu of a control may be in
	/// neither the app's children nor the control's (macOS 27, the lab 2026-12-29), and is then only witnessed by its window.
	static func find(_ pid: pid_t) -> AXUIElement? {
		lock.lock(); let got = opened[pid]; lock.unlock()
		if let got, isMenu(got), AX.get(got, kAXRoleAttribute).1 == .success { return got }
		return AX.elements(AX.get(AX.app(pid), kAXChildrenAttribute).0).first(where: isMenu)
	}
	/// The menu a control says it shows, of it or of a parent.
	static func shown(by e: AXUIElement) -> AXUIElement? {
		var at: AXUIElement? = e
		for _ in 0..<4 {
			guard let el = at else { return nil }
			if let m = AX.get(el, "AXShownMenuUIElement").0, CFGetTypeID(m as CFTypeRef) == AXUIElementGetTypeID() { return (m as! AXUIElement) }
			if let m = AX.elements(AX.get(el, kAXChildrenAttribute).0).first(where: isMenu) { return m }
			at = parent(el)
		}
		return nil
	}
	private static func parent(_ e: AXUIElement) -> AXUIElement? { AX.get(e, kAXParentAttribute).0.flatMap { CFGetTypeID($0 as CFTypeRef) == AXUIElementGetTypeID() ? ($0 as! AXUIElement) : nil } }
	/// A pop-up in a web page (a <select>): its open menu's items are out of Accessibility's reach (the lab, 2027-01-01).
	static func web(_ e: AXUIElement?, _ depth: Int = Look.deepest) -> Bool {
		guard let e, depth > 0 else { return false }
		return AX.get(e, kAXRoleAttribute).0 as? String == "AXWebArea" || web(parent(e), depth - 1)
	}
	/// An item kept or read, read again before it is pressed: still there, the same name, enabled, with no menu of its own.
	static func usable(_ e: AXUIElement, _ item: String) -> Bool {
		let (got, r) = AX.batch(e, [kAXTitleAttribute, kAXEnabledAttribute, kAXChildrenAttribute])
		return r == .success && got[kAXTitleAttribute] as? String == item && got[kAXEnabledAttribute] as? Bool == true && !AX.elements(got[kAXChildrenAttribute]).contains(where: isMenu)
	}
	/// An item pressed with its menu closed (the lab, 2027-01-01: it chooses it, and opens nothing); claimed here when no act claimed it.
	static func press(_ e: AXUIElement, item: String, route: String, gate: Gate?) -> [String: Any] {
		if let gate, !gate.claim() { return Act.notSent }
		return Act.sentAnswer(AXUIElementPerformAction(e, kAXPressAction as CFString), ["effect": "menu_item_chosen", "route": route, "item": item])
	}
	/// An observer of the app's menu-opened notification, on this thread's run loop, made before the menu is asked for.
	static func observe(_ pid: pid_t) -> AXObserver? {
		var o: AXObserver?
		guard AXObserverCreate(pid, { _, element, _, _ in
			var p: pid_t = 0; AXUIElementGetPid(element, &p)
			ContextMenu.lock.lock(); ContextMenu.opened[p] = element; ContextMenu.lock.unlock()
		}, &o) == .success, let o else { return nil }
		AXObserverAddNotification(o, AX.app(pid), kAXMenuOpenedNotification as CFString, nil)
		CFRunLoopAddSource(CFRunLoopGetCurrent(), AXObserverGetRunLoopSource(o), .defaultMode)
		return o
	}
	static func unobserve(_ o: AXObserver?, _ pid: pid_t) {
		if let o { CFRunLoopRemoveSource(CFRunLoopGetCurrent(), AXObserverGetRunLoopSource(o), .defaultMode) }
	}
	/// The app's windows at the pop-up menu level, by number, as the window server lists them: the witness that a menu stands open.
	static func windows(_ pid: pid_t) -> Set<Int> {
		let level = Int(CGWindowLevelForKey(.popUpMenuWindow))
		let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]] ?? []
		return Set(list.filter { ($0[kCGWindowOwnerPID as String] as? Int32) == pid && ($0[kCGWindowLayer as String] as? Int) == level }.compactMap { $0[kCGWindowNumber as String] as? Int })
	}
	/// A menu of the app stands open that did not stand before (`before`).
	static func standsOpen(_ pid: pid_t, before: Set<Int> = []) -> Bool { !windows(pid).subtracting(before).isEmpty }
	/// A menu Accessibility cannot see, closed by an Escape to the app only while its window stands: true when it is gone.
	static func escape(_ pid: pid_t, before: Set<Int> = []) -> Bool {
		guard standsOpen(pid, before: before) else { return true }
		for down in [true, false] { CGEvent(keyboardEventSource: nil, virtualKey: 53, keyDown: down)?.postToPid(pid) }
		return AX.reads(0.5) { !standsOpen(pid, before: before) }
	}

	/// Kept just before the menu is asked for, so that a deadline or a stop that comes while the app is inside its tracking closes it.
	@discardableResult static func asked(_ pid: pid_t, conversation: String, before: Set<Int> = [], front: Bool? = nil, since: Date = Date(), free: Bool = false) -> Bool {
		let ask = Ask(conversation: conversation, before: before, front: front ?? AX.front(pid), since: since)
		lock.lock(); defer { lock.unlock() }
		if free, asks[pid] != nil { return false }   // a watch never takes over an app an act holds
		asks[pid] = ask
		return true
	}
	/// The menu may be the person's, so Kiso closes nothing: the app came to the front since the act, or was in front and they
	/// clicked or typed since. Behind, keys that reach it are the very thing it is closed for.
	static func theirs(wasFront: Bool, isFront: Bool, acted: Bool) -> Bool { isFront && (!wasFront || acted) }
	static func theirs(_ pid: pid_t) -> Bool {
		lock.lock(); let a = asks[pid]; lock.unlock()
		guard let a else { return false }
		return theirs(wasFront: a.front, isFront: AX.front(pid), acted: [CGEventType.keyDown, .leftMouseDown, .rightMouseDown].contains { CGEventSource.secondsSinceLastEventType(.hidSystemState, eventType: $0) < Date().timeIntervalSince(a.since) })
	}
	/// The apps whose menu is ours, of one conversation or of all (nil).
	static func ours(conversation: String?) -> [pid_t] {
		lock.lock(); defer { lock.unlock() }
		return asks.filter { conversation == nil || $0.value.conversation == conversation }.map { $0.key }
	}

	/// The app's menu cancelled and read back closed, if we asked for it: true when no menu of ours is open. Any other is left alone.
	@discardableResult static func cancel(_ pid: pid_t) -> Bool {
		let mine = !theirs(pid)   // one that may be the person's is ours no more, and left open
		lock.lock(); let ask = asks.removeValue(forKey: pid); lock.unlock()
		defer { lock.lock(); opened[pid] = nil; lock.unlock() }
		guard let ask, mine, ask.before.isEmpty || standsOpen(pid, before: ask.before) else { return true }
		guard let menu = find(pid) else { return escape(pid, before: ask.before) }
		_ = AXUIElementPerformAction(menu, kAXCancelAction as CFString)
		return AX.reads(0.5) { find(pid) == nil } && escape(pid, before: ask.before)
	}

	/// Where an act is expected to open a menu: a pop-up or a menu button, clicked or sent Space, Down or Return (a combo box is set by its text).
	static func expects(call: String, role: String, key: String?, button: String?) -> Bool {
		["click", "press"].contains(call) && button == nil && [kAXPopUpButtonRole, kAXMenuButtonRole].contains(role) && (key.map { ["space", "down", "return"].contains($0.lowercased()) } ?? true)
	}
	/// Every act on a page: where a menu is expected, `opening`; an item where none is, refused unsent; any other answered at once.
	static func around(_ call: String, _ held: Held?, page: Page, req: [String: Any], gate: Gate, _ act: () -> [String: Any]) -> [String: Any] {
		guard let held, expects(call: call, role: held.fields.role, key: req["key"] as? String, button: (req["button"] ?? req["count"]).map { "\($0)" }) else {
			if req["item"] != nil, req["button"] == nil { return Act.fail("NO_TARGET", ["result": "not_sent"]) }
			let before = windows(page.pid), front = AX.front(page.pid), since = Date()
			defer { if gate.sent, ["click", "press"].contains(call) { watch(page.pid, before: before, front: front, since: since, conversation: page.conversation) } }
			return act()
		}
		let id = req["page"] as? Int ?? -1
		if web(held.element) { return Act.fail("NO_ROUTE", ["why": "events_not_proven", "result": "not_sent"]) }
		if let item = req["item"] as? String, let kept = page.kept.first(where: { CFEqual($0.control, held.element) }) {
			if let f = Act.ready(held, page.window) { return f }
			if kept.items.isEmpty { return opening(page.pid, conversation: page.conversation, item: item, right: false, gate: gate, from: held.element, act) }
			if held.fields.enabled, let hit = kept.items.first(where: { usable($0, item) }) { return press(hit, item: item, route: "kept_item", gate: gate) }
			keep(id, held.element, nil)   // stale: dropped, and opened again under the check
		}
		return opening(page.pid, conversation: page.conversation, item: req["item"] as? String, right: false, stand: false, gate: gate, from: held.element, keep: { keep(id, held.element, $0) }, act)
	}
	/// One call where a menu is expected: refused while the person types, as events are, or while a menu stands; registered, so that a
	/// stop, a take over, sleep or a deadline closes it; then `item` pressed or the items read, and closed. No menu came: the act's answer.
	static func opening(_ pid: pid_t, conversation: String, item: String?, right: Bool = true, stand: Bool = true, gate: Gate, from: AXUIElement? = nil, keep: (([AXUIElement]) -> Void)? = nil, _ act: () -> [String: Any]) -> [String: Any] {
		if let open = busy(pid) { return open }
		if Point.personActive(quiet: 2) { return Act.fail("REFUSED", ["why": "person_active", "result": "not_sent"]) }
		asked(pid, conversation: conversation)
		let o = observe(pid); defer { unobserve(o, pid) }
		let since = Date(), out = act()
		let menu = out["ok"] as? Bool == true ? settle(pid: pid, item: item, route: out["route"] as? String ?? "event_to_pid", gate: gate, opened: since, from: from, stand: stand, keep: keep) : nil
		// its items died with the menu: once more under the same check, the item pressed while the menu stands
		if menu?["why"] as? String == "item_dead" { return reread(opening(pid, conversation: conversation, item: item, gate: gate, from: from, act), menu) }
		if menu == nil { cancel(pid) }
		return menu.map { $0["why"] as? String == "menu_unseen" && $0["menu_window"] as? Bool != true && item == nil && !right ? out : $0 } ?? out
	}
	/// The second opening's answer as it is, unless nothing was sent or no menu came and none stands: then the first reading, nothing chosen.
	static func reread(_ again: [String: Any], _ first: [String: Any]?) -> [String: Any] {
		guard again["result"] as? String == "not_sent" || again["why"] as? String == "menu_unseen" && again["menu_window"] as? Bool != true else { return again }
		return ["ok": true, "effect": "menu_read", "route": first?["route"] ?? "", "menu_items": first?["menu_items"] ?? [], "why": again["why"] ?? NSNull()]
	}
	/// After a click or a key that expects no menu, off the worker: a menu that comes within half a second, did not stand before and
	/// Accessibility reads as a menu is closed, unless it may be the person's or an act holds the app; its items kept for the
	/// conversation's next look. Not after set, type or scroll, nor any other new window (a list of completions): those are left.
	static func watch(_ pid: pid_t, before: Set<Int>, front: Bool, since: Date, conversation: String) {
		DispatchQueue.global().async {
			guard AX.reads(0.5, { standsOpen(pid, before: before) }), find(pid) != nil, asked(pid, conversation: conversation, before: before, front: front, since: since, free: true) else { return }
			let names = find(pid).map { items($0).map { ["name": $0.name, "enabled": $0.enabled] as [String: Any] } } ?? []
			let mine = !theirs(pid)   // the person's is left, and ours no more
			guard cancel(pid), mine else { return }
			lock.lock(); watched["\(pid) \(conversation)"] = names; lock.unlock()
		}
	}
	/// The items of a menu a watch closed in the app since this conversation's last look, given once.
	static func taken(_ pid: pid_t, conversation: String) -> [[String: Any]]? {
		lock.lock(); defer { lock.unlock() }
		return watched.removeValue(forKey: "\(pid) \(conversation)")
	}

	/// The menus we left open, of one app, of one conversation, or all, cancelled off the caller's thread (a stop, a take over, sleep).
	static func cancelAll(_ pid: pid_t? = nil, conversation: String? = nil) {
		let pids = ours(conversation: conversation).filter { pid == nil || $0 == pid }
		if !pids.isEmpty { DispatchQueue.global().async { for p in pids { cancel(p) } } }
	}

	/// Refused before a right click: the app shows a menu already, which may be the person's.
	static func busy(_ pid: pid_t) -> [String: Any]? {
		find(pid) == nil && !standsOpen(pid) ? nil : Act.fail("REFUSED", ["why": "menu_open", "result": "not_sent", "message": "The app shows a menu already, which may be yours: Kiso Computer Use leaves it alone."])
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
	static func settle(pid: pid_t, item: String?, route: String, gate: Gate, opened: Date, from: AXUIElement? = nil, stand: Bool = true, keep: (([AXUIElement]) -> Void)? = nil) -> [String: Any] {
		// at most a second: an app whose Accessibility does not answer inside the menu's tracking must not read as hung
		var menu: AXUIElement?
		let end = Date().addingTimeInterval(1.0)
		while menu == nil && Date() < end {
			_ = CFRunLoopRunInMode(.defaultMode, 0.05, true)   // the observer's notification arrives here
			menu = find(pid) ?? from.flatMap(shown(by:))
		}
		if theirs(pid), cancel(pid) { return Act.fail("UNCERTAIN", ["result": "uncertain", "why": "person_active"]) }   // perhaps theirs now: left
		guard let menu else {
			// unseen by Accessibility: the window list witnesses it, and it is closed by an Escape to the app; never left open
			let stood = standsOpen(pid), closed = cancel(pid)
			return Act.fail("UNCERTAIN", ["result": "uncertain", "why": "menu_unseen", "menu_window": stood, "menu_closed": closed, "message": closed
				? "A menu was asked for, and Kiso Computer Use cannot read it; it was closed again. Right click is not available in this app."
				: stands])
		}
		let all = items(menu)
		let named = all.map { i -> [String: Any] in var o: [String: Any] = ["name": i.name, "enabled": i.enabled]; if i.submenu { o["refused"] = "has_submenu" }; return o }
		let ms = Int(Date().timeIntervalSince(opened) * 1000), hit = all.first { $0.name == item && $0.enabled && !$0.submenu }
		// a context menu, or items that die with it: pressed as soon as it is read, while the menu stands (the lab, 2027-01-01)
		if stand, !gate.isCancelled, let item, let hit {
			var out = press(hit.element, item: item, route: route, gate: nil)
			out["menu_open_ms"] = ms; out["menu_closed"] = cancel(pid)
			return out
		}
		let closed = cancel(pid)
		if closed, !stand { keep?(all.map { $0.element }) }   // its items, kept with the page and that control
		guard closed else { return Act.fail("UNCERTAIN", ["result": "uncertain", "why": "menu_open", "menu_closed": false, "message": stands]) }
		if !gate.isCancelled, let item, let hit {
			if usable(hit.element, item) {
				var out = press(hit.element, item: item, route: route, gate: nil)
				out["menu_open_ms"] = ms; out["menu_closed"] = closed
				return out
			}
			keep?([])   // they die with the menu (Numbers, the lab): kept as such, and it is opened once more
			return ["ok": false, "why": "item_dead", "menu_items": named, "route": route]
		}
		var out: [String: Any] = gate.isCancelled ? Act.fail("CANCELLED", ["result": "uncertain", "message": "Stopped: the menu was closed again."])
			: item == nil ? ["ok": true, "effect": "menu_read", "route": route, "menu_items": named, "message": "The menu was read and closed again: right click again with item to choose one."]
			: Act.fail("REFUSED", ["why": all.contains { $0.name == item && $0.submenu } ? "has_submenu" : "no_such_item", "menu_items": named, "message": "That item cannot be chosen here; the menu was closed again."])
		out["menu_open_ms"] = ms; out["menu_closed"] = closed
		return out
	}
}
