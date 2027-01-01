import AppKit

/// While our menu may be up, the person's keys go to the app in front, not into it (ADR-0072). Only two times are kept, never a key.
enum KeyTap {
	private static let lock = NSLock()
	private static let turn = NSRecursiveLock()   // one tap goes up or down at a time; on() takes an old one down itself
	nonisolated(unsafe) private static var port: CFMachPort?
	nonisolated(unsafe) private static var behind: pid_t = 0
	nonisolated(unsafe) private static var generation = 0
	private static let tag = "work.kiso.desktop.computer.tap"
	nonisolated(unsafe) private static var ending = false   // set by its owner's off(): every key let by, and never shared again
	nonisolated(unsafe) static var taken = Date.distantPast   // the last key it took: any key after it may have reached the app
	nonisolated(unsafe) static var passed = Date.distantPast   // the last key it let by while it stood
	// made, enabled, sent and asked through these, so that a check runs every closure with no live tap over the person's typing
	nonisolated(unsafe) static var create: () -> CFMachPort? = { CGEvent.tapCreate(tap: .cgSessionEventTap, place: .headInsertEventTap, options: .defaultTap, eventsOfInterest: CGEventMask(1 << CGEventType.keyDown.rawValue | 1 << CGEventType.keyUp.rawValue), callback: callback, userInfo: nil) }
	nonisolated(unsafe) static var enable: (CFMachPort, Bool) -> Void = { CGEvent.tapEnable(tap: $0, enable: $1) }
	nonisolated(unsafe) static var send: (CGEvent, pid_t) -> Void = { $0.postToPid($1) }
	nonisolated(unsafe) static var front: () -> pid_t = { NSWorkspace.shared.frontmostApplication?.processIdentifier ?? 0 }
	/// A panel (Spotlight, a launcher) holds the keyboard, its app neither in front nor `besides`, whose menu tracks. A failed read is none.
	static func elsewhere(besides: pid_t = 0) -> Bool {
		var p: pid_t = 0
		return AX.element(AX.get(AX.timed(AXUIElementCreateSystemWide()), kAXFocusedApplicationAttribute).0).map { AXUIElementGetPid($0, &p) == .success && p != front() && p != besides } ?? false
	}
	/// nil lets a key by (ours, a Cmd or Ctrl chord, a modifier or lock key, the menu's app or none in front, the end); else the front app, read each key.
	static func route(own: Bool, flags: CGEventFlags, key: Int64, front: pid_t, behind: pid_t, ending: Bool) -> pid_t? {
		own || ending || !flags.isDisjoint(with: [.maskCommand, .maskControl]) || (54...63).contains(key) || front <= 0 || front == behind || front == getpid() ? nil : front
	}
	static let callback: CGEventTapCallBack = { _, type, event, _ in
		if type == .tapDisabledByTimeout { KeyTap.lock.lock(); let p = KeyTap.ending ? nil : KeyTap.port; KeyTap.lock.unlock(); if let p { KeyTap.enable(p, true) } }
		guard type == .keyDown || type == .keyUp else { return Unmanaged.passUnretained(event) }
		let own = event.getIntegerValueField(.eventSourceUnixProcessID) == Int64(getpid())
		KeyTap.lock.lock(); let b = KeyTap.behind, e = KeyTap.ending; KeyTap.lock.unlock()
		guard let to = KeyTap.route(own: own, flags: event.flags, key: event.getIntegerValueField(.keyboardEventKeycode), front: KeyTap.front(), behind: b, ending: e), let copy = event.copy() else {
			if type == .keyDown, !own { KeyTap.lock.lock(); KeyTap.passed = Date(); KeyTap.lock.unlock() }
			return Unmanaged.passUnretained(event)
		}
		KeyTap.send(copy, to)   // at once, inside the callback: the next key waits for it, so none overtakes another
		KeyTap.lock.lock(); KeyTap.taken = Date(); KeyTap.lock.unlock()
		return nil
	}
	/// Up for an opening in `pid`, before its act, on the main run loop; false where another app's opening holds one or macOS refuses it.
	/// Never shared: one on its way out, or this app's own (an opening inside an opening), is taken down, and a new one has its own second.
	static func on(_ pid: pid_t) -> Bool {
		turn.lock(); defer { turn.unlock() }
		lock.lock(); let held = port.map { _ in behind }, leaving = ending, old = generation; lock.unlock()
		if let held {
			guard held == pid || leaving else { return false }
			stop(old)
		}
		guard let p = create() else { return false }
		CFRunLoopAddSource(CFRunLoopGetMain(), CFMachPortCreateRunLoopSource(nil, p, 0), .commonModes)
		lock.lock(); port = p; behind = pid; ending = false; generation += 1; let g = generation; lock.unlock()
		Thread.current.threadDictionary[tag] = g   // its off() comes on this thread: an opening's defer, a watch's block
		enable(p, true)
		DispatchQueue.global().asyncAfter(deadline: .now() + 1) { stop(g) }   // never more than a second, whatever happens to the opening
		return true
	}
	/// Down by its opening, once its menu is closed; the answer does not wait for it. Only the tap this thread put up: never another's.
	static func off(_ pid: pid_t) {
		lock.lock(); let g = generation, mine = port != nil && behind == pid && Thread.current.threadDictionary[tag] as? Int == g; if mine { ending = true }; lock.unlock()
		if mine { DispatchQueue.global().async { stop(g) } }
	}
	/// Keys let by first, the port's queue answered, and only then gone: none is caught or dropped as it goes (the lab lost one there).
	static func stop(_ g: Int) {
		turn.lock(); defer { turn.unlock() }
		lock.lock()
		guard generation == g, let p = port else { lock.unlock(); return }
		ending = true   // the cap's too
		lock.unlock()
		usleep(20_000)
		enable(p, false)
		usleep(20_000)
		CFMachPortInvalidate(p)   // its source leaves the run loop with it
		lock.lock(); port = nil; generation += 1; lock.unlock()
	}
	/// Seconds since the person's last input of `type` that may have reached the app: a key the tap took went to the app in front.
	static func last(_ type: CGEventType) -> Double {
		let hid = CGEventSource.secondsSinceLastEventType(.hidSystemState, eventType: type)
		lock.lock(); let t = taken, p = passed; lock.unlock()
		return type == .keyDown ? keyed(hid: hid, now: Date(), taken: t, passed: p) : hid
	}
	/// The keyboard's last key, unless the tap took it: then the last it let by. A key it never saw counts, whatever the reason.
	static func keyed(hid: Double, now: Date, taken: Date, passed: Date) -> Double { now.addingTimeInterval(-hid) > taken ? hid : now.timeIntervalSince(passed) }
}
