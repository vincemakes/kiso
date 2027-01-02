// A menu Kiso opens, by a right click (ADR-0072 §2a) or by an act on a pop-up or a menu button, is never left open:
// behind, it takes the person's next click or key (the lab, 2027-01-01). Its items are read, the one named pressed, or the menu
// cancelled and read back closed; a stop, a take over, sleep and a deadline cancel it too. An item with a menu of its own is refused by
// place. Only a menu we asked for, or one a watch saw come after an act, is ours: one that stood before, or may be the person's, is left.
import ApplicationServices
import CoreGraphics
import Foundation

enum ContextMenu {
	private static let lock = NSLock()
	/// Who asked for a menu: its owner closes it, even after a stop took it off the list (the menu windows that stood before, too).
	struct Ask { let conversation: String; let before: Set<Int>; let front: Bool; let since: Date; var control: AXUIElement? = nil; var asked = false; let id = UUID(); var work: (() -> Void)? = nil; var running = false; var call = "click" }   // its control; asked: an opening's own
	nonisolated(unsafe) private static var asks: [pid_t: Ask] = [:]   // the apps we asked for a menu, or whose menu a watch closes
	nonisolated(unsafe) private static var watched: [String: [[String: Any]]] = [:]   // the items of a menu a watch closed, for its conversation's next look

	static let stands = "A menu stands open in this app and Kiso Computer Use cannot close it: stop, and ask the person to press Escape."
	/// Kept on the page by Calls: the items of a pop-up's menu, with its control; none, items that die with it; nil drops them.
	nonisolated(unsafe) static var keep: (_ page: Int, _ control: AXUIElement, _ items: [AXUIElement]?) -> Void = { _, _, _ in }
	nonisolated(unsafe) static var opened: [pid_t: AXUIElement] = [:]   // the menu the app's menu-opened notification handed over (a check puts one in)
	private static func isMenu(_ e: AXUIElement) -> Bool { (AX.get(e, kAXRoleAttribute).0 as? String) == kAXMenuRole }

	/// The app's open menu: the one its notification handed over, else among its children; else only its window witnesses it.
	nonisolated(unsafe) static var find: (pid_t) -> AXUIElement? = { pid in
		lock.lock(); let got = opened[pid]; lock.unlock()
		// only while a menu window stands: a closed menu's element answers its role for seconds (computer-compare, 2027-01-01)
		if let got, isMenu(got), AX.get(got, kAXRoleAttribute).1 == .success, standsOpen(pid) { return got }
		return AX.elements(AX.get(AX.app(pid), kAXChildrenAttribute).0).first(where: isMenu)
	}
	/// The menu a control says it shows, of it or of a parent.
	nonisolated(unsafe) static var shown: (AXUIElement) -> AXUIElement? = { e in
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
	/// In a web page: a <select> and a page's own menu button read alike, and a <select>'s open menu's items are out of reach.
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
	/// An observer of the app's menu-opened notification, on this thread's run loop or `loop`, made before the menu is asked for.
	static func observe(_ pid: pid_t, _ loop: CFRunLoop = CFRunLoopGetCurrent()) -> AXObserver? {
		var o: AXObserver?
		guard AXObserverCreate(pid, { _, element, _, _ in
			var p: pid_t = 0; AXUIElementGetPid(element, &p)
			ContextMenu.lock.lock(); ContextMenu.opened[p] = element; ContextMenu.lock.unlock()
		}, &o) == .success, let o else { return nil }
		AXObserverAddNotification(o, AX.app(pid), kAXMenuOpenedNotification as CFString, nil)
		CFRunLoopAddSource(loop, AXObserverGetRunLoopSource(o), .defaultMode)
		return o
	}
	static func unobserve(_ o: AXObserver?, _ pid: pid_t, _ loop: CFRunLoop = CFRunLoopGetCurrent()) {
		if let o { CFRunLoopRemoveSource(loop, AXObserverGetRunLoopSource(o), .defaultMode) }
	}
	/// The app's windows at the pop-up menu level, by number, as the window server lists them: the witness that a menu stands open.
	/// With `others`, those of every process but the app and the helper: macOS tracks one menu at a time, so a menu Kiso opens in a
	/// window behind closed the person's in the app in front (the mini, 2027-01-01: every time, within 0.2 s). `ready` refuses then; a
	/// click or press refuses for the app in front's only (`of`), so that one that always stands cannot refuse them all. Alpha 0 is none.
	static func windows(_ pid: pid_t, others: Bool = false, of front: pid_t? = nil) -> Set<Int> {
		let level = Int(CGWindowLevelForKey(.popUpMenuWindow))
		let counts = { (w: [String: Any]) in let o = w[kCGWindowOwnerPID as String] as? Int32; return others ? o != pid && o != getpid() && (front == nil || o == front) && w[kCGWindowAlpha as String] as? Double != 0 : o == pid }
		return Set(list().filter { counts($0) && ($0[kCGWindowLayer as String] as? Int) == level }.compactMap { $0[kCGWindowNumber as String] as? Int })
	}
	/// With the app itself in front, its own menu standing refuses (`own`; not on the menu path, whose own menus stand as it goes).
	static func personMenu(_ pid: pid_t, own: Bool = true) -> [String: Any]? { let f = KeyTap.front(); return f == pid ? (own && standsOpen(pid) ? shows : nil) : windows(pid, others: true, of: f).isEmpty ? nil : Act.fail("REFUSED", ["why": "person_active", "result": "not_sent"]) }
	static let shows = Act.fail("REFUSED", ["why": "menu_open", "result": "not_sent", "message": "The app shows a menu already, which may be yours: Kiso Computer Use leaves it alone."])
	nonisolated(unsafe) static var list = { CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]] ?? [] }   // these three: a check runs a watch with no app
	nonisolated(unsafe) static var perform = { (e: AXUIElement, action: String) in AXUIElementPerformAction(e, action as CFString) }
	/// A menu of the app stands open that did not stand before (`before`).
	static func standsOpen(_ pid: pid_t, before: Set<Int> = []) -> Bool { !windows(pid).subtracting(before).isEmpty }
	/// A menu Accessibility cannot see, closed by an Escape to the app only while its window stands: true when it is gone.
	static func escape(_ pid: pid_t, before: Set<Int> = []) -> Bool {
		guard standsOpen(pid, before: before) else { return true }
		for down in [true, false] { CGEvent(keyboardEventSource: nil, virtualKey: 53, keyDown: down).map { KeyTap.send($0, pid) } }
		return AX.reads(0.5) { !standsOpen(pid, before: before) }
	}

	/// Kept just before the menu is asked for, so that a deadline or a stop that comes while the app is inside its tracking closes it.
	@discardableResult static func asked(_ pid: pid_t, conversation: String, before: Set<Int> = [], control: AXUIElement? = nil) -> Ask {
		let ask = Ask(conversation: conversation, before: before, front: AX.front(pid), since: Date(), control: control, asked: true)
		lock.lock(); asks[pid] = ask; opened[pid] = nil; lock.unlock()   // an old menu's element goes with the old ask, before the observer is made
		return ask
	}
	/// A watch's ask, made before its observer: an old menu's element is dropped, unless an act holds the app (that one is its own).
	static func fresh(_ page: Page, control: AXUIElement?, call: String = "click") -> Ask {
		lock.lock(); if asks[page.pid] == nil { opened[page.pid] = nil }; lock.unlock()
		return Ask(conversation: page.conversation, before: windows(page.pid), front: AX.front(page.pid), since: Date(), control: control, call: call)
	}
	/// A watch's: only where no act holds the app.
	static func watching(_ pid: pid_t, _ ask: Ask) -> Bool {
		lock.lock(); defer { lock.unlock() }
		guard asks[pid] == nil else { return false }
		asks[pid] = ask
		return true
	}
	/// The menu may be the person's, so Kiso closes nothing: they clicked in this app since, or it came to the front since, or, after a
	/// plain click, it was in front while they typed. A key opens no menu we asked for: it only goes into it, so that one is closed.
	static func theirs(wasFront: Bool, isFront: Bool, clicked: Bool, typed: Bool, asked: Bool = false) -> Bool { clicked || isFront && (!wasFront || typed && !asked) }
	static func theirs(_ pid: pid_t, _ a: Ask) -> Bool {
		theirs(wasFront: a.front, isFront: AX.front(pid), clicked: acted(since: a.since, [.leftMouseDown, .rightMouseDown]) && under(pid), typed: acted(since: a.since, [.keyDown]), asked: a.asked)
	}
	/// An opening's, in front with a key since: the person's may be open too, so only its control's menu is ours, never by Escape (M1).
	static func keyed(_ pid: pid_t, _ a: Ask) -> Bool { a.asked && AX.front(pid) && acted(since: a.since, [.keyDown]) }
	/// The topmost window under the pointer is this app's: a click there went to it.
	static func under(_ pid: pid_t) -> Bool {
		let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
		return under(list, at: CGEvent(source: nil)?.location ?? .zero, pid: pid, own: getpid(), front: AX.front(pid))
	}
	/// Our frame over the app lets clicks through, and is left out, told by its name; our bar takes them (review 7). The menu bar is the front app's.
	static func under(_ list: [[String: Any]], at: CGPoint, pid: pid_t, own: pid_t, front: Bool) -> Bool {
		let top = list.first { !($0[kCGWindowOwnerPID as String] as? Int32 == own && $0[kCGWindowName as String] as? String == Mark.through) && ($0[kCGWindowBounds as String] as? NSDictionary).flatMap { CGRect(dictionaryRepresentation: $0 as CFDictionary) }?.contains(at) == true }
		if top?[kCGWindowLayer as String] as? Int == Int(CGWindowLevelForKey(.mainMenuWindow)) { return front }
		return top?[kCGWindowOwnerPID as String] as? Int32 == pid
	}
	/// The person pressed a key or a button since then; a key the key tap took went to the app in front, and is not one (ADR-0072).
	static func acted(since: Date, _ types: [CGEventType] = [.keyDown, .leftMouseDown, .rightMouseDown], last: (CGEventType) -> Double = KeyTap.last) -> Bool {
		types.contains { last($0) < Date().timeIntervalSince(since) }
	}
	/// After the closing: a key or button of the person's since the ask may have gone into the menu, so a sent answer is never plain done.
	static func after(_ out: [String: Any], since: Date, sent: Bool, last: (CGEventType) -> Double = KeyTap.last) -> [String: Any] {
		guard sent, out["result"] as? String != "uncertain", acted(since: since, last: last) else { return out }
		return out.merging(["ok": false, "error": "UNCERTAIN", "result": "uncertain", "why": "person_active"]) { $1 }
	}

	/// The menu `ask` was for, closed by its owner, read back closed by its window: true when none stands. One that may be the person's
	/// is left, and never said closed (false); so is one of an act that holds the app now.
	@discardableResult static func close(_ pid: pid_t, _ ask: Ask, read: AXUIElement? = nil, only: Bool = false, keep: Bool = false) -> Bool {
		let mine = !theirs(pid, ask)
		lock.lock(); let held = asks[pid]; lock.unlock()
		guard held == nil || held?.id == ask.id else { return false }
		defer { lock.lock(); if !keep, asks[pid]?.id == ask.id { asks[pid] = nil }; opened[pid] = nil; lock.unlock() }   // the ask held until the menu is gone (22.1)
		// one it read, cancelled whether or not its window is on screen yet; else only with a window (a page's own role=menu has none)
		let menu = mine && (read != nil || standsOpen(pid, before: ask.before)) ? only ? read : find(pid) ?? read ?? ask.control.flatMap(shown) : nil
		if let menu { _ = perform(menu, kAXCancelAction) }
		guard standsOpen(pid, before: ask.before) || ask.before.isEmpty && find(pid) != nil else { return true }
		guard mine else { return false }
		return AX.reads(0.5) { !standsOpen(pid, before: ask.before) } || !only && escape(pid, before: ask.before)
	}
	/// A watch's close, kept with its ask and run once on the app's worker: queued there, or before the next send of an act that runs.
	static func park(_ pid: pid_t, _ ask: Ask, _ work: @escaping () -> Void) { lock.lock(); if asks[pid]?.id == ask.id { asks[pid]?.work = work }; lock.unlock(); onWorker(pid, ask.call) { due(pid) } }
	static func due(_ pid: pid_t) { lock.lock(); let w = asks[pid]?.work; asks[pid]?.work = nil; if w != nil { asks[pid]?.running = true }; lock.unlock(); w?() }   // taken once: never run twice, nor from within
	nonisolated(unsafe) static var onWorker: (pid_t, String, @escaping () -> Void) -> Void = { _, _, f in f() }   // the app's worker, as the call that started the watch; a check runs it here
	static func drop(_ pid: pid_t, _ ask: Ask) { lock.lock(); if asks[pid]?.id == ask.id { asks[pid] = nil }; lock.unlock() }   // `opened` may be a waiting watch's
	/// The app's menu closed, if we asked for it.
	@discardableResult static func cancel(_ pid: pid_t) -> Bool {
		lock.lock(); let ask = asks[pid]; lock.unlock()
		return ask.map { close(pid, $0) } ?? true
	}

	/// Where an act is expected to open a menu: a pop-up or a menu button, clicked or sent Space, Down, Up or Return (a combo box is set by its text).
	static func expects(call: String, role: String, key: String?, button: String?) -> Bool {
		["click", "press"].contains(call) && button == nil && [kAXPopUpButtonRole, kAXMenuButtonRole].contains(role) && (key.map { ["space", "down", "up", "return"].contains($0.lowercased()) } ?? true)
	}
	/// Every act on a page: where a menu is expected, `opening`; an item where none is, refused unsent; any other answered at once.
	static func around(_ call: String, _ held: Held?, page: Page, req: [String: Any], gate: Gate, _ act: () -> [String: Any]) -> [String: Any] {
		guard let held, expects(call: call, role: held.fields.role, key: req["key"] as? String, button: (req["button"] ?? req["count"]).map { "\($0)" }) else {
			if req["item"] != nil, req["button"] == nil { return Act.fail("NO_TARGET", ["result": "not_sent"]) }
			// a double click or a drag from a pop-up: its menu would open outside the rule
			if [kAXPopUpButtonRole, kAXMenuButtonRole].contains(held?.fields.role ?? ""), call == "drag" || req["count"] != nil { return Act.fail("NO_ROUTE", ["why": "events_not_proven", "result": "not_sent"]) }
			if ["click", "press"].contains(call), let no = personMenu(page.pid) { return no }
			// started before the act and as long as its deadline (AppKit holds a press while it tracks), heard on the main run loop
			let ask = fresh(page, control: held?.element, call: call)
			if ["click", "press"].contains(call) { watch(page.pid, ask, within: 2.5, heard: observe(page.pid, CFRunLoopGetMain()), gate: gate) }
			return act()
		}
		let id = req["page"] as? Int ?? -1
		if web(held.element) {
			// a <select> found before, or an item: refused unsent; else the window tells (computer-compare, 2027-01-01)
			if req["item"] != nil || page.kept.contains(where: { CFEqual($0.control, held.element) }) { return Act.fail("NO_ROUTE", ["why": "events_not_proven", "result": "not_sent"]) }
			return select(page.pid, held.element, conversation: page.conversation, gate: gate, found: { keep(id, held.element, []) }, act)
		}
		if let item = req["item"] as? String, let kept = page.kept.first(where: { CFEqual($0.control, held.element) }) {
			if let f = Act.ready(held, page.window) { return f }
			if kept.items.isEmpty { return opening(page.pid, conversation: page.conversation, item: item, right: false, gate: gate, from: held.element, act) }
			let hits = kept.items.filter { usable($0, item) }   // two of one name: opened again, and refused with its list
			if held.fields.enabled, hits.count == 1 { return press(hits[0], item: item, route: "kept_item", gate: gate) }
			keep(id, held.element, nil)   // stale: dropped, and opened again under the check
		}
		return opening(page.pid, conversation: page.conversation, item: req["item"] as? String, right: false, stand: false, gate: gate, from: held.element, keep: { keep(id, held.element, $0) }, act)
	}
	/// One call where a menu is expected: refused while the person types, as events are, or while a menu stands; registered, so that a
	/// stop, a take over, sleep or a deadline closes it; then `item` pressed or the items read, and closed. No menu came: the act's answer.
	static func opening(_ pid: pid_t, conversation: String, item: String?, right: Bool = true, stand: Bool = true, gate: Gate, from: AXUIElement? = nil, keep: (([AXUIElement]) -> Void)? = nil, _ act: () -> [String: Any]) -> [String: Any] {
		if let no = ready(pid) { return no }
		defer { KeyTap.off(pid) }
		let ask = asked(pid, conversation: conversation, control: from)
		let o = observe(pid); defer { unobserve(o, pid) }
		let since = Date(), out = act(), ok = out["ok"] as? Bool == true
		// whatever the act answered, once anything was sent: a menu may come all the same, and is read and closed (nothing pressed)
		let menu = gate.sent ? settle(pid: pid, ask: ask, item: ok ? item : nil, route: out["route"] as? String ?? "event_to_pid", gate: gate, opened: since, from: from, stand: stand, keep: ok ? keep : nil) : nil
		// its items died with the menu: once more under the same check, the item pressed while the menu stands
		if menu?["why"] as? String == "item_dead" { return after(reread(opening(pid, conversation: conversation, item: item, gate: gate, from: from, act), menu), since: ask.since, sent: gate.sent) }
		if menu == nil { drop(pid, ask) }   // nothing sent: no menu is ours, and a close could reach only someone else's
		if menu?["menu_window"] as? Bool == false || menu?["menu_closed"] as? Bool == false && menu?["why"] as? String == "person_active" { watch(pid, ask, within: 2, unread: true) }   // no menu yet, or theirs left: ours, late, is closed (G)
		return after(menu.map { $0["why"] as? String == "menu_unseen" && $0["menu_window"] as? Bool != true && item == nil && !right || !ok && $0["menu_closed"] as? Bool != false ? out : $0 } ?? out, since: ask.since, sent: gate.sent)
	}
	/// A pop-up in a web page, under the same check: no menu window within a moment, it was the page's own menu, and the act's answer
	/// stands. A window is a <select>'s: pressed once more while it stands (it opens again otherwise), which closes it where a cancel
	/// cannot, Escape only after that; refused, with nothing chosen, and remembered with the page.
	static func select(_ pid: pid_t, _ control: AXUIElement, conversation: String, gate: Gate, found: () -> Void, _ act: () -> [String: Any]) -> [String: Any] {
		if let no = ready(pid) { return no }
		defer { KeyTap.off(pid) }
		let ask = asked(pid, conversation: conversation, control: control), out = act()
		guard gate.sent, AX.reads(0.3, { standsOpen(pid, before: ask.before) }) else {
			if gate.sent { close(pid, ask) } else { drop(pid, ask) }
			if gate.sent { watch(pid, ask, within: 2, unread: true) }   // one that comes late is closed
			return after(out, since: ask.since, sent: gate.sent)
		}
		found()
		if standsOpen(pid, before: ask.before) { _ = AXUIElementPerformAction(control, kAXPressAction as CFString) }
		_ = AX.reads(0.5) { !standsOpen(pid, before: ask.before) }
		let closed = close(pid, ask)
		return after(Act.fail("NO_ROUTE", ["why": "events_not_proven", "menu_closed": closed]), since: ask.since, sent: true)   // their key may have chosen
	}
	/// The second opening's answer as it is, unless nothing was sent or no menu came and none stands: then the first reading, nothing chosen.
	static func reread(_ again: [String: Any], _ first: [String: Any]?) -> [String: Any] {
		guard again["result"] as? String == "not_sent" || again["why"] as? String == "menu_unseen" && again["menu_window"] as? Bool != true else { return again }
		return ["ok": true, "effect": "menu_read", "route": first?["route"] ?? "", "menu_items": first?["menu_items"] ?? [], "why": again["why"] ?? NSNull()]
	}
	/// Around a click or a key that expects no menu, off the worker: a menu that comes once it was sent, did not stand before and
	/// Accessibility reads as a menu is closed, unless it may be the person's or an act holds the app; its items kept for the
	/// conversation's next look, unless the person typed while it stood. Not after set, type or scroll, nor any other new window (a list
	/// of completions): those are left. After an opening that saw no menu, for two seconds, and one it cannot read too.
	static func watch(_ pid: pid_t, _ ask: Ask, within: TimeInterval = 0.5, unread: Bool = false, heard: AXObserver? = nil, gate: Gate? = nil) {
		DispatchQueue.global().async {
			defer { unobserve(heard, pid, CFRunLoopGetMain()) }
			var seen: AXUIElement?   // the menu as first read: a later act's ask may clear `opened` (L)
			let menu = { () -> AXUIElement? in if let m = find(pid) ?? ask.control.flatMap(shown) { seen = m }; return seen }
			var panel = !unread, only = false, own: AXUIElement?   // a panel seen before the menu came, kept while the menu's app has the focus; a plain click's, none asked yet, counts one; an opening asked in `ready` (M2a)
			// the window and its menu in one wait: a notification after the window still counts (review 6). A window still unread at the
			// end is left: a plain click's own effect may be that window (a panel, a page's pop-over), and Kiso closes only a menu it read.
			guard AX.reads(within, {
				let up = gate?.sent != false && standsOpen(pid, before: ask.before)
				if !up { if KeyTap.elsewhere(pid) { panel = true } else if !KeyTap.elsewhere(0) { panel = false } }
				only = unread && keyed(pid, ask); own = only ? ask.control.flatMap(shown) : nil   // M1; a window not ours is waited past (D)
				return up && (only ? own != nil : unread || menu() != nil) && watching(pid, ask)   // waits on while an act holds the app
			}) else { return }
			park(pid, ask) {   // on the app's worker, between acts or before an act's next send: never beside one
				guard standsOpen(pid, before: ask.before) else { return drop(pid, ask) }   // gone, or closed by an act: nothing of it is told
				let names = menu().map { items($0).map { ["name": $0.name, "enabled": $0.enabled] as [String: Any] } } ?? []
				let left = theirs(pid, ask) || acted(since: ask.since, [.keyDown])   // the person's is left, and ours no more
				let tapped = !panel && !theirs(pid, ask) && !Keys.secureInput() && !KeyTap.elsewhere(pid) && !AX.front(pid) && KeyTap.on(pid)   // ours, closing: keys to the app in front
				defer { if tapped { KeyTap.off(pid) } }
				guard close(pid, ask, read: only ? own : seen, only: only, keep: true), !left, !acted(since: ask.since) else { return drop(pid, ask) }   // a key during the close may have chosen (M4)
				lock.lock(); if asks[pid]?.id == ask.id { asks[pid] = nil; watched["\(pid) \(ask.conversation)"] = names }; lock.unlock()   // ended by a stop meanwhile: nothing told
			}
		}
	}
	/// The items of a menu a watch closed in the app since this conversation's last look, given once.
	static func taken(_ pid: pid_t, conversation: String) -> [[String: Any]]? {
		lock.lock(); defer { lock.unlock() }
		return watched.removeValue(forKey: "\(pid) \(conversation)")
	}

	/// The menus we left open, of one app, of one conversation, or all, cancelled off the caller's thread (a stop, a take over, sleep).
	static func cancelAll(_ pid: pid_t? = nil, conversation: String? = nil, wait: Double = 0) {
		lock.lock(); let held = asks.filter { (pid == nil || $0.key == pid) && (conversation == nil || $0.value.conversation == conversation) }; for (p, a) in held where a.running { asks[p] = nil }; lock.unlock()
		let done = DispatchSemaphore(value: 0)   // a watch's close already running is only ended: it closes its menu, once, and tells nothing
		DispatchQueue.global().async { for (p, a) in held where !a.running { close(p, a) }; done.signal() }
		_ = done.wait(timeout: .now() + wait)   // quitting waits for them, a second at most
	}

	/// Before an opening or a <select>: not busy, no secure input, 0.5 s of quiet, no panel holding the keyboard, and the key tap up; with
	/// the app itself in front (the tap lets its keys by) or no tap, 2 s of quiet, as without it (ADR-0072, review 7).
	static func ready(_ pid: pid_t) -> [String: Any]? {
		if find(pid) != nil || standsOpen(pid) { return shows }
		if Keys.secureInput() { return Act.fail("REFUSED", ["why": "secure_input", "result": "not_sent", "message": "A password field is focused somewhere on this Mac, so macOS drops typed keys."]) }
		if Point.personActive() || KeyTap.elsewhere(0) || !windows(pid, others: true).isEmpty || (AX.front(pid) || !KeyTap.on(pid)) && Point.personActive(quiet: 2) { return Act.fail("REFUSED", ["why": "person_active", "result": "not_sent"]) }
		return nil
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
	static func settle(pid: pid_t, ask: Ask, item: String?, route: String, gate: Gate, opened: Date, from: AXUIElement? = nil, stand: Bool = true, keep: (([AXUIElement]) -> Void)? = nil) -> [String: Any] {
		// at most a second: an app whose Accessibility does not answer inside the menu's tracking must not read as hung
		var menu: AXUIElement?
		let end = Date().addingTimeInterval(1.0)
		while menu == nil && Date() < end {
			_ = CFRunLoopRunInMode(.defaultMode, 0.05, true)   // the observer's notification arrives here
			menu = find(pid) ?? from.flatMap(shown)
		}
		// perhaps theirs now, or they typed or clicked while it stood: nothing pressed, and never "nothing was chosen"
		let touched = { theirs(pid, ask) || acted(since: ask.since) }, person = { Act.fail("UNCERTAIN", ["result": "uncertain", "why": "person_active", "menu_closed": $0, "menu_window": standsOpen(pid)]) }
		if touched() { let only = from != nil && keyed(pid, ask); return person(close(pid, ask, read: only ? from.flatMap(shown) : menu, only: only)) }
		guard let menu else {
			// unseen by Accessibility: the window list witnesses it, and it is closed by an Escape to the app; never left open
			let stood = standsOpen(pid), closed = close(pid, ask)
			return Act.fail("UNCERTAIN", ["result": "uncertain", "why": "menu_unseen", "menu_window": stood, "menu_closed": closed, "message": closed
				? "A menu was asked for, and Kiso Computer Use cannot read it; it was closed again. Right click is not available in this app."
				: stands])
		}
		// a menu reads up to 19 ms before its window is on screen (the mini, 140 of 140): no close or press runs ahead of the window
		if !AX.reads(0.5, { standsOpen(pid, before: ask.before) }) { watch(pid, ask, within: 2, unread: true) }
		let all = items(menu)
		let named = all.map { i -> [String: Any] in var o: [String: Any] = ["name": i.name, "enabled": i.enabled]; if i.submenu { o["refused"] = "has_submenu" }; return o }
		let ms = Int(Date().timeIntervalSince(opened) * 1000), hits = all.filter { $0.name == item && $0.enabled && !$0.submenu }, hit = hits.count == 1 ? hits.first : nil
		// a context menu, or items that die with it: pressed as soon as it is read, while the menu stands (the lab, 2027-01-01)
		if stand, !gate.isCancelled, let item, let hit {
			var out = press(hit.element, item: item, route: route, gate: nil)
			out["menu_open_ms"] = ms; out["menu_closed"] = close(pid, ask, read: menu)
			return out
		}
		let closed = close(pid, ask, read: menu)
		if closed, !stand { keep?(all.map { $0.element }) }   // its items, kept with the page and that control
		guard closed else { return Act.fail("UNCERTAIN", ["result": "uncertain", "why": "menu_open", "menu_closed": false, "message": stands]) }
		if touched() { return person(true) }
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
			: Act.fail("REFUSED", ["why": hits.count > 1 ? "same_name" : all.contains { $0.name == item && $0.submenu } ? "has_submenu" : "no_such_item", "menu_items": named, "message": "That item cannot be chosen here; the menu was closed again."])
		out["menu_open_ms"] = ms; out["menu_closed"] = closed
		return out
	}
}
extension Page {
	/// One control's items replace its last; nil drops them. Written inside the page itself, so no read of the pages overlaps the write.
	mutating func keep(_ control: AXUIElement, _ items: [AXUIElement]?) { kept = kept.filter { !CFEqual($0.control, control) } + (items.map { [(control, $0)] } ?? []) }
}
