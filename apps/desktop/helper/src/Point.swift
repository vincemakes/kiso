// Right and double click, a click at a point, and drag (ADR-0072 §2, PR E3). Accessibility first: a right click is the element's
// AXShowMenu, a double click its AXOpen. Only where there is no such action, or for a point, mouse events are posted to the app's
// process (public CGEvent.postToPid, as E2's keys): never to the system, so the pointer never moves. A point is allowed only against
// the look that carried the picture, in a window that has not moved since, where no window of its own app covers it and Accessibility finds no control
// there to use instead. Nothing goes while the person holds a key or a button or has just used one; the pointer and the front app are
// read before and after every event, and if either changed the engine stops and says so. Private calls only in Behind.swift.
import AppKit
import ApplicationServices
import Foundation

enum Point {
	/// The window's frame on screen, in points, top left first (as Accessibility and CGEvent give them).
	static func frame(_ window: AXUIElement) -> CGRect {
		let (got, r) = AX.batch(window, [kAXPositionAttribute, kAXSizeAttribute])
		guard r == .success, let p = AX.point(got[kAXPositionAttribute]), let s = AX.size(got[kAXSizeAttribute]) else { return .null }
		return CGRect(origin: p, size: s)
	}

	/// The app's window in front at a screen point: its first on-screen window holding it. Only the page's own app covers it (a sheet,
	/// a popover, a menu, a second window): events go to its process with the window's number, and another app's window over the
	/// point, the Dock's included, receives none of them (the lab, 2026-12-29).
	static func top(at p: CGPoint, in list: [[String: Any]], of app: pid_t) -> (id: Int, owner: String)? {
		for w in list where (w[kCGWindowOwnerPID as String] as? Int32) == app && (w[kCGWindowAlpha as String] as? Double ?? 1) > 0 {
			guard let b = w[kCGWindowBounds as String] as? [String: Double], (w[kCGWindowOwnerName as String] as? String) != "Window Server" else { continue }
			if CGRect(x: b["X"] ?? 0, y: b["Y"] ?? 0, width: b["Width"] ?? 0, height: b["Height"] ?? 0).contains(p) {
				return (w[kCGWindowNumber as String] as? Int ?? 0, w[kCGWindowOwnerName as String] as? String ?? "")
			}
		}
		return nil
	}

	/// What Accessibility finds at the point: a control the model should use by its index instead, a password field, or nothing usable.
	enum Hit: Equatable { case nothing, password, use(Int?), text(Int?), unchecked }
	static let usable: Set<String> = [kAXPressAction, kAXConfirmAction, kAXPickAction, kAXIncrementAction, kAXDecrementAction, "AXOpen"]
	/// Real controls: one with a route for the act is used by its index. Every other role (a group, a web area, a picture, a scroll
	/// area) lets the point through whatever it claims, since where one clicks in a drawing or a map is the meaning, and Chromium
	/// marks a whole drawing area pressable (the lab 2026-12-29). Editable text is a control: it is set, never clicked into.
	static let controls: Set<String> = ["AXButton", "AXLink", "AXCheckBox", "AXRadioButton", "AXPopUpButton", "AXMenuButton", "AXTextField", "AXTextArea", "AXComboBox",
		"AXSlider", "AXIncrementor", "AXTab", "AXMenuItem", "AXMenuBarItem", "AXRow", "AXDisclosureTriangle", "AXColorWell", "AXDateField", "AXSegmentedControl"]
	static func hit(role: String, subrole: String, actions: [String], settable: Bool, index: Int?, text: Bool = false) -> Hit {
		if subrole == (kAXSecureTextFieldSubrole as String) { return .password }
		if editable(role: role, text: text) { return .text(index) }   // editable text, by the one rule; what may be sent there is the act's to say (refusal)
		guard controls.contains(role) else { return .nothing }
		if settable || actions.contains(where: usable.contains) { return .use(index) }
		return .nothing
	}

	/// What is known of an element at the point and of its parents, from the element up.
	struct Facts { let role: String, subrole: String, actions: [String], settable: Bool, index: Int?; var text = false }

	/// Editable text: one rule for it, whichever way it is named (the lead, 2026-12-30). At a point it is a control; by index a click
	/// only focuses it through Accessibility, and a double, a right click or a drag is refused; never with "use its index", which by index would send it in a circle.
	static func editable(role: String, text: Bool) -> Bool { text || ["AXTextField", "AXTextArea", "AXComboBox"].contains(role) }
	static func editable(_ held: Held) -> Bool { editable(role: held.fields.role, text: AX.settable(held.element, kAXSelectedTextAttribute)) }
	/// By index there is no other entry to send the model to: what Kiso does not send, in words already approved (main's WHY).
	static func textByIndex(_ i: Int?) -> [String: Any] {
		Act.fail("REFUSED", ["why": "events_not_proven", "element_index": i ?? NSNull(), "message": "Kiso Computer Use does not send that to editable text."])
	}
	static func useElement(_ i: Int?) -> [String: Any] {
		Act.fail("REFUSED", ["why": "use_element", "element_index": i ?? NSNull(), "message": i == nil ? "A control is there that the outline did not reach: look again, and use it by its index." : "A control is there: use it by its index."])
	}
	/// The element at the point and at most four parents, stopping at the window: a label or a picture inside a button is the button.
	/// Past a web area or a scroll area the parents are the window's own frame: their selected text says nothing of the point (an
	/// Electron window's outer groups claim it, the mini, 2026-12-30, and every point on E's pad read as text).
	static func hit(_ chain: [Facts]) -> Hit {
		var past = false
		for f in chain.prefix(5) {
			if f.role == (kAXWindowRole as String) { break }
			let h = hit(role: f.role, subrole: f.subrole, actions: f.actions, settable: f.settable, index: f.index, text: f.text && !past)
			if h != .nothing { return h }
			if ["AXWebArea", "AXScrollArea"].contains(f.role) { past = true }
		}
		return .nothing
	}
	/// The hit test's answer: an element (nil here: read on), nothing there, or no answer, which is never taken for nothing.
	static func probed(_ r: AXError) -> Hit? { r == .success ? nil : r == .noValue ? .nothing : .unchecked }

	/// Why no event may go at a point now; nil when it may. `point` is in window points, as the outline's frames are.
	static func refusal(point: CGPoint, window: CGRect, looked: CGRect, pictured: Bool, top: Int?, page: Int?, hit: Hit, single: Bool = true, moves: (Int?) -> [String: Any]? = { _ in nil }) -> [String: Any]? {
		if !pictured { return Act.fail("REFUSED", ["why": "no_picture", "message": "A point is used only against the look that carried the picture: look again with a picture."]) }
		if window.isNull || window != looked { return Act.fail("STALE_SNAPSHOT", ["why": "moved", "message": "The window moved since the picture: look again."]) }
		if point.x < 0 || point.y < 0 || point.x >= window.width || point.y >= window.height { return Act.fail("REFUSED", ["why": "outside_window"]) }
		if page == nil || top != page { return Act.fail("REFUSED", ["why": "covered", "message": "Something covers the window at that point."]) }
		switch hit {
		case .password: return Act.fail("REFUSED", ["why": "password_field"])
		case .unchecked: return Act.fail("REFUSED", ["why": "unchecked", "message": "Accessibility did not say what lies at that point, so nothing was sent."])
		case .use(let i): return useElement(i)
		case .text(let i): return single ? moves(i) ?? useElement(i) : textByIndex(i)   // a single click there is sent to its index (Act.click focuses it); a double, a drag or a right click is refused by index too (acted, place), so it is refused here in those words: a refusal never names a way that is refused in turn
		case .nothing: return nil
		}
	}

	/// The person at the keyboard or mouse: a key, a modifier or a button held, or any input in the last half second.
	static func personActive() -> Bool {
		#if KISO_LAB
		if Lab.noCheck { return false }
		#endif
		let s = CGEventSourceStateID.hidSystemState
		return active(flags: CGEventSource.flagsState(s), buttons: NSEvent.pressedMouseButtons, keyHeld: (0..<128).contains { CGEventSource.keyState(s, key: CGKeyCode($0)) },
			sinceAny: CGEventSource.secondsSinceLastEventType(s, eventType: CGEventType(rawValue: ~0)!), sinceKey: CGEventSource.secondsSinceLastEventType(s, eventType: .keyDown))
	}
	/// A key reads held only with a key down in the last 2 s: a held key repeats, while a key state left down without its up (the mini,
	/// 2026-12-29: key 0 read held 11 minutes after the last input) is no hand on the keyboard. Modifiers and buttons count as they read.
	static func active(flags: CGEventFlags, buttons: Int, keyHeld: Bool, sinceAny: Double, sinceKey: Double) -> Bool {
		if !flags.intersection([.maskCommand, .maskShift, .maskAlternate, .maskControl, .maskSecondaryFn]).isEmpty { return true }
		if buttons != 0 { return true }
		if keyHeld && sinceKey < 2 { return true }
		return sinceAny < 0.5
	}

	enum Button: String { case left, right }
	/// The events of one click (count 1 or 2) or a drag, at screen points, for the page's window whose top left is `origin`; the
	/// flags empty. Built as AppKit builds them, so they carry the window's number; each has its screen place and its window place.
	static func events(_ button: Button, count: Int, at p: CGPoint, to end: CGPoint? = nil, window: Int, origin: CGPoint) -> [CGEvent] {
		let (down, up): (CGEventType, CGEventType) = button == .right ? (.rightMouseDown, .rightMouseUp) : (.leftMouseDown, .leftMouseUp)
		let make = { (t: CGEventType, at: CGPoint, n: Int) in mouse(t, at: at, count: n, window: window, origin: origin) }
		if let end {
			let steps = (1...10).map { i in CGPoint(x: p.x + (end.x - p.x) * Double(i) / 10, y: p.y + (end.y - p.y) * Double(i) / 10) }
			return ([make(down, p, 1)] + steps.map { make(.leftMouseDragged, $0, 1) } + [make(up, end, 1)]).compactMap { $0 }
		}
		return (1...max(1, min(count, 2))).flatMap { n in [make(down, p, n), make(up, p, n)] }.compactMap { $0 }
	}

	/// One mouse event: NSEvent's own, for the window by its number (a CGEvent's window fields alone never reach a window: the lab's
	/// receiver 2026-12-29), its place on the screen set after, then its place in the window, which setting that clears.
	static func mouse(_ t: CGEventType, at: CGPoint, count n: Int, window: Int, origin: CGPoint) -> CGEvent? {
		let kinds: [CGEventType: NSEvent.EventType] = [.leftMouseDown: .leftMouseDown, .leftMouseUp: .leftMouseUp, .rightMouseDown: .rightMouseDown, .rightMouseUp: .rightMouseUp, .leftMouseDragged: .leftMouseDragged]
		let inside = CGPoint(x: at.x - origin.x, y: at.y - origin.y)
		guard let kind = kinds[t], let ns = NSEvent.mouseEvent(with: kind, location: inside, modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window,
			context: nil, eventNumber: 0, clickCount: n, pressure: [.leftMouseDown, .rightMouseDown, .leftMouseDragged].contains(t) ? 1 : 0), let e = ns.cgEvent else { return nil }
		e.location = at
		_ = Behind.setWindowPoint(e, inside)
		e.flags = []
		e.setIntegerValueField(.mouseEventClickState, value: Int64(n))
		e.setIntegerValueField(.mouseEventWindowUnderMousePointer, value: Int64(window))
		e.setIntegerValueField(.mouseEventWindowUnderMousePointerThatCanHandleThisEvent, value: Int64(window))
		return e
	}

	/// The up that the events sent so far leave owed: the last down's, at its own place (where a drag began), or nil.
	static func ending(_ sent: [CGEvent]) -> CGEvent? {
		guard let down = sent.last(where: { [.leftMouseDown, .rightMouseDown].contains($0.type) }),
			!sent.drop(while: { $0 !== down }).contains(where: { [.leftMouseUp, .rightMouseUp].contains($0.type) }) else { return nil }
		let inside = Behind.windowPoint(down) ?? .zero
		return mouse(down.type == .rightMouseDown ? .rightMouseUp : .leftMouseUp, at: down.location, count: Int(down.getIntegerValueField(.mouseEventClickState)),
			window: Int(down.getIntegerValueField(.mouseEventWindowUnderMousePointer)), origin: CGPoint(x: down.location.x - inside.x, y: down.location.y - inside.y))
	}

	/// Apps that brought themselves to the front on a posted event: no more points for them while this helper runs.
	private static let lock = NSLock()
	nonisolated(unsafe) private static var activates: Set<pid_t> = []
	static func refused(_ pid: pid_t) -> Bool { lock.lock(); defer { lock.unlock() }; return activates.contains(pid) }

	/// Waits, at most `within`, for the person to pause (no key, modifier or button held, nothing for half a second): true once they have.
	static func pause(within: Double = 3) -> Bool { AX.reads(within) { !personActive() } }

	/// The person's app put back in front after an app took it: how long theirs was away, from the event to its return.
	static func putBack(_ front: NSRunningApplication?, since: Date) -> [String: Any] {
		front?.activate()
		let back = AX.reads(1.0) { NSWorkspace.shared.frontmostApplication?.processIdentifier == front?.processIdentifier }
		return ["away_ms": Int(Date().timeIntervalSince(since) * 1000), "put_back": back]
	}

	/// Posts the events to the app's process, each with the pointer and the front app read after it.
	static func post(_ events: [CGEvent], pid: pid_t, gate: Gate, effect: String) -> [String: Any] {
		if personActive() { return Act.fail("REFUSED", ["why": "person_active", "result": "not_sent", "message": "The person is using the keyboard or mouse: try again later."]) }
		let front = NSWorkspace.shared.frontmostApplication, pointer = CGEvent(source: nil)?.location
		// without macOS's leave to post events they are dropped without a word (a per-app Accessibility grant, the lab 2026-12-29)
		if !CGPreflightPostEventAccess() { return Act.fail("NOT_ALLOWED_BY_MACOS", ["why": "post_events", "result": "not_sent", "message": "macOS does not let Kiso Computer Use send clicks: this needs Accessibility for Kiso Computer Use itself, not only for chosen apps."]) }
		if !Behind.ready { return Act.fail("NOT_SUPPORTED", ["why": "behind_unavailable", "result": "not_sent", "test": Behind.test, "message": "This macOS lacks what Kiso Computer Use needs to click an app behind yours: use the app's controls by their index instead."]) }
		guard gate.claim() else { return Act.notSent }
		// the window made key in its own app without raising it, for every point: a view that refuses the first mouse takes none otherwise
		guard let back = Behind.borrow(pid: pid) else {
			return Act.fail("NOT_SUPPORTED", ["why": "focus_refused", "result": "not_sent", "message": "The window server refused to make the app's window key; no click was sent: use the app's controls by their index instead."])
		}
		defer { back() }
		#if KISO_LAB
		if Lab.warm { Lab.waitFocused(pid) } else { Thread.sleep(forTimeInterval: Lab.focusWait) }
		#else
		Thread.sleep(forTimeInterval: 0.03)
		#endif
		// a stop between events leaves no button down: the open down gets its up, where it was pressed
		let stopped = { (i: Int, out: [String: Any]) -> [String: Any] in
			if let up = ending(Array(events.prefix(i))) { up.postToPid(pid) }
			return out
		}
		for (i, e) in events.enumerated() {
			if i > 0 && gate.isCancelled { return stopped(i, Act.fail("CANCELLED", ["result": "uncertain", "sent": i, "message": "Stopped part way; no button was left down."])) }
			let sent = Date()
			e.timestamp = CGEventTimestamp(ProcessInfo.processInfo.systemUptime * 1e9)   // uptime in ns, read back as NSEvent.timestamp (measured, Apple silicon, 2026-12-31): as it goes, a drag's events 20 ms apart
			e.postToPid(pid)
			Thread.sleep(forTimeInterval: 0.02)
			if NSWorkspace.shared.frontmostApplication?.processIdentifier != front?.processIdentifier {
				// the app took the front by itself: the person's app is put back, and this app gets no more points
				lock.lock(); activates.insert(pid); lock.unlock()
				let up = stopped(i + 1, [:])
				return Act.fail("FRONT_APP_CHANGED", putBack(front, since: sent).merging(up.merging(["result": "uncertain", "sent": i + 1, "message": "The app came to the front by itself; Kiso Computer Use put your app back and will not send it events again."]) { a, _ in a }) { a, _ in a })
			}
			if CGEvent(source: nil)?.location != pointer || personActive() && i + 1 < events.count {
				return stopped(i + 1, Act.fail("PERSON_ACTIVE", ["result": "uncertain", "sent": i + 1, "message": "The person moved the mouse or used a key, so Kiso Computer Use stopped."]))
			}
		}
		return ["ok": true, "result": "uncertain", "effect": effect, "route": "event_to_pid", "message": "Sent to the app; nothing confirms it landed: look again to see."]
	}

	/// A double click on a held element: its AXOpen, which may open another window or file, or start another app. What came up is
	/// said; Kiso Computer Use follows none of it (a new app needs its own grant), and an app that took the front is put back.
	static func open(_ held: Held, window: AXUIElement, pid: pid_t, gate: Gate) -> [String: Any]? {
		guard AX.actions(held.element).contains("AXOpen") else { return nil }
		if let f = Act.fresh(held, window) { return f }
		let running = { Set(NSWorkspace.shared.runningApplications.filter { $0.activationPolicy == .regular }.map { $0.processIdentifier }) }
		let windows = { AX.elements(AX.get(AX.app(pid), kAXWindowsAttribute).0).count }
		let (before, had, front) = (running(), windows(), NSWorkspace.shared.frontmostApplication)
		guard gate.claim() else { return Act.notSent }
		let sent = Date()
		var out = Act.sentAnswer(AXUIElementPerformAction(held.element, "AXOpen" as CFString), ["effect": "opened", "route": "ax_open"])
		Thread.sleep(forTimeInterval: 1.0)
		let new = running().subtracting(before).compactMap { NSRunningApplication(processIdentifier: $0) }
		out["came_up"] = ["apps": new.map { ["name": $0.localizedName ?? "", "bundle_id": $0.bundleIdentifier ?? ""] }, "windows": max(0, windows() - had), "followed": false]
		if NSWorkspace.shared.frontmostApplication?.processIdentifier != front?.processIdentifier { out["front_app_changed"] = putBack(front, since: sent) }
		return out
	}

	/// What Accessibility finds at a screen point of the app, and its index in the outline (itself or its parent).
	static func found(at p: CGPoint, pid: pid_t, snap: Snapshot, drag: Bool) -> Hit {
		var at: AXUIElement?
		let r = AXUIElementCopyElementAtPosition(AX.app(pid), Float(p.x), Float(p.y), &at)
		if let known = probed(r) { return known }
		guard var e = at else { return .unchecked }
		// the element and at most four parents up to the window; each by its index in the outline when it is there
		var chain: [Facts] = []
		for _ in 0..<5 {
			let (got, _) = AX.batch(e, [kAXRoleAttribute, kAXSubroleAttribute, kAXParentAttribute])
			let index = snap.elements.keys.sorted().first { CFEqual(snap.elements[$0]!.element, e) }
			// a drag may start on an item (a file, a row); only a control whose value can be set (a slider) is used by set instead
			chain.append(Facts(role: got[kAXRoleAttribute] as? String ?? "", subrole: got[kAXSubroleAttribute] as? String ?? "", actions: drag ? [] : AX.actions(e), settable: AX.settable(e, kAXValueAttribute), index: index, text: AX.settable(e, kAXSelectedTextAttribute)))
			guard let parent = AX.element(got[kAXParentAttribute]) else { break }
			e = parent
		}
		#if KISO_LAB
		Lab.chain = chain.map { ["role": $0.role, "text": $0.text, "settable": $0.settable, "index": $0.index as Any, "actions": $0.actions] }
		#endif
		return hit(chain)
	}

	/// A point given in the picture's own pixels, as the model sees it, in window points: the helper does the sum, never the model.
	static func points(_ v: Any?, scale: Double) -> CGPoint? {
		guard let xy = v as? [String: Any], let x = (xy["x"] as? NSNumber)?.doubleValue, let y = (xy["y"] as? NSNumber)?.doubleValue, scale > 0 else { return nil }
		return CGPoint(x: x / scale, y: y / scale)
	}

	/// A context menu holds the app's main thread while it is open (the mini, 2026-12-29): right click waits for its own proof.
	static let noMenus = Act.fail("NOT_BUILT", ["why": "menus_not_proven", "message": "Kiso Computer Use does not yet right click: that waits for a proof."])

	/// A click (right, double, at a point) or a drag that Accessibility cannot do, as events to the app's process.
	static func act(_ call: String, _ req: [String: Any], id: Int, page: Page, snap: Snapshot, gate: Gate, cover: [CGRect]) -> [String: Any] {
		byIndex(acted(call, req, id: id, page: page, snap: snap, gate: gate, cover: cover), req)
	}
	/// A refusal that says "use the controls by their index" is a circle for a call that named an index: there it is what Kiso
	/// does not send, in approved words, the first why kept as the cause
	static func byIndex(_ out: [String: Any], _ req: [String: Any]) -> [String: Any] {
		guard [req["target"], req["from"], req["to"]].contains(where: { $0 is Int }), ["focus_refused", "behind_unavailable", "use_element"].contains(out["why"] as? String ?? ""),
			out["result"] as? String != "uncertain" else { return out }   // an uncertain answer is worded by main, without the message
		var o = out; o["cause"] = out["why"]; o["why"] = "events_not_proven"; o["message"] = "Kiso Computer Use does not send that here."
		return o
	}
	static func acted(_ call: String, _ req: [String: Any], id: Int, page: Page, snap: Snapshot, gate: Gate, cover: [CGRect]) -> [String: Any] {
		let button = Button(rawValue: req["button"] as? String ?? "left") ?? .left, count = req["count"] as? Int ?? 1, item = req["item"] as? String
		// only a proof names these (its list of what it measures); the model's tool never sends the key
		let proof = Set(req["proof"] as? [String] ?? [])
		if button == .right && !proof.contains("menu") { return noMenus }
		if call == "click", let t = req["target"] as? Int, let held = snap.elements[t] {
			if editable(held) { return textByIndex(t) }   // a double or a right click into editable text, refused as at a point
			if button == .right, let done = ContextMenu.show(held, window: page.window, pid: page.pid, conversation: page.conversation, item: item, gate: gate) { return done }
			if count == 2, let done = open(held, window: page.window, pid: page.pid, gate: gate) { return done }
		}
		#if KISO_LAB
		if let lab = Lab.act(proof, page: page) { return lab }
		let uncovered = proof.contains("uncovered")
		#else
		let uncovered = false
		#endif
		if refused(page.pid) { return Act.fail("REFUSED", ["why": "front_app_changed", "message": "This app came to the front by itself on an event before; Kiso Computer Use will not send it events again."]) }
		guard let windowId = page.windowId else { return Act.fail("NO_ROUTE", ["why": "no_window_number", "message": "Kiso Computer Use could not tell this window from the app's others, so it sends no event."]) }
		// the person's pause waited for before anything is read: a list they scroll meanwhile is read as it then stands (must 2)
		if call != "at", !pause() { return Act.fail("REFUSED", ["why": "person_active", "result": "not_sent", "message": "The person kept using the keyboard or mouse for 3 seconds: try again later."]) }
		let window = frame(page.window)
		let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]] ?? []
		// a place in window points: an element's centre (still where it was looked at), or a point against the picture's look, whose
		// surroundings must still be what the picture showed
		func place(_ v: Any?, drag: Bool) -> Result<CGPoint, Refusal> {
			if let t = v as? Int {
				guard let held = snap.elements[t] else { return .failure(Refusal(Act.fail("NO_TARGET"))) }
				if let why = Look.stale(held, window: page.window, byPoint: true) { return .failure(Refusal(Act.fail("STALE_SNAPSHOT", ["changed": true, "why": why]))) }
				if held.fields.masked { return .failure(Refusal(Act.fail("REFUSED", ["why": "password_field"]))) }
				if editable(held) { return .failure(Refusal(textByIndex(t))) }   // a drag from or to editable text, refused as at a point
				let c = CGPoint(x: held.frame.midX, y: held.frame.midY)
				let on = CGPoint(x: window.minX + c.x, y: window.minY + c.y)
				return uncovered || top(at: on, in: list, of: page.pid)?.id == windowId ? .success(c) : .failure(Refusal(Act.fail("REFUSED", ["why": "covered"])))
			}
			guard let c = points(v, scale: snap.scale) else { return .failure(Refusal(Act.fail("NO_TARGET"))) }
			let on = CGPoint(x: window.minX + c.x, y: window.minY + c.y)
			if let no = refusal(point: c, window: window, looked: snap.window, pictured: snap.pictured, top: uncovered ? windowId : top(at: on, in: list, of: page.pid)?.id, page: windowId, hit: found(at: on, pid: page.pid, snap: snap, drag: drag), single: !drag && count == 1 && button == .left,
				moves: { i in Act.moves(front: AX.front(AX.app(page.pid)), mine: i.flatMap { snap.elements[$0] }.map { Hand.mine(page, $0.element) } ?? false, focused: i.flatMap { snap.elements[$0] }.map { AX.get($0.element, kAXFocusedAttribute).0 as? Bool == true } ?? false) }) { return .failure(Refusal(no)) }
			let square = Pixels.around(c, in: window.size), s = CGFloat(snap.scale)
			guard let shown = snap.image, let was = Pixels.cut(shown, square, scale: s),
				let now = Picture.region(window: windowId, width: shown.width, height: shown.height, cover: cover).flatMap({ Pixels.cut($0, square, scale: s) }) else { return .failure(Refusal(Act.fail("REFUSED", ["why": "unchecked", "message": "Kiso Computer Use could not check what lies at that point now."]))) }
			let changed = Pixels.changed(was, now)
			if changed > Pixels.most { return .failure(Refusal(Act.fail("STALE_SNAPSHOT", ["why": "content_changed", "changed": (changed * 100).rounded() / 100, "message": "What lies at that point is not what the picture showed: look again."]))) }
			return .success(c)
		}
		// `at` (main's read-only question): what a click at this point would hit, by the same checks, sending nothing. A control with
		// a route answers its index, for main to judge by its name and send by index; anything else is a point; a refusal is the same
		if call == "at" {
			switch place(["x": req["x"] ?? NSNull(), "y": req["y"] ?? NSNull()], drag: false) {
			case .success: return ["ok": true, "element_index": NSNull(), "sends": "point"]
			case .failure(let r):
				if r.answer["why"] as? String == "use_element", let i = r.answer["element_index"] as? Int { return ["ok": true, "element_index": i, "sends": "element"] }
				return r.answer
			}
		}
		let screen = { (c: CGPoint) in CGPoint(x: window.minX + c.x, y: window.minY + c.y) }
		if call == "drag" {
			switch (place(req["from"], drag: true), place(req["to"], drag: true)) {
			case (.failure(let r), _), (_, .failure(let r)): return r.answer
			case (.success(let a), .success(let b)):
				Seam.acting(id, screen(a))
				return post(events(.left, count: 1, at: screen(a), to: screen(b), window: windowId, origin: window.origin), pid: page.pid, gate: gate, effect: "dragged")
			}
		}
		let at = req["target"] ?? ["x": req["x"] ?? NSNull(), "y": req["y"] ?? NSNull()]
		switch place(at, drag: false) {
		case .failure(let r): return r.answer
		case .success(let c):
			if button == .right, let open = ContextMenu.busy(page.pid) { return open }
			Seam.acting(id, screen(c))
			if button == .right { ContextMenu.asked(page.pid, conversation: page.conversation) }
			let watch = button == .right ? ContextMenu.observe(page.pid) : nil; defer { ContextMenu.unobserve(watch, page.pid) }
			let opened = Date()
			let sent = post(events(button, count: count, at: screen(c), window: windowId, origin: window.origin), pid: page.pid, gate: gate, effect: count == 2 ? "double_clicked" : button == .right ? "right_clicked" : "clicked")
			// a right click by events may open a menu too: never left open
			guard button == .right, sent["ok"] as? Bool == true else { if button == .right { ContextMenu.cancel(page.pid) }; return sent }
			let menu = ContextMenu.settle(pid: page.pid, item: item, route: "event_to_pid", gate: gate, opened: opened)
			// no menu came: the click itself, unless an item was named; then the item was not chosen, and the answer says so
			if menu["why"] as? String == "menu_unseen" && menu["menu_window"] as? Bool != true && item == nil { return sent }
			return menu
		}
	}
	struct Refusal: Error { let answer: [String: Any]; init(_ a: [String: Any]) { answer = a } }
}
