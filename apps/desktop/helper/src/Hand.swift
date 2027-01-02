// The person's hand on a window Kiso holds (2026-12-30): their work in that window, while it is the one in front, refuses the write
// about to be sent and makes the window theirs, bar and all, as if they had pressed Take over. It is asked at every write's gate
// (Gate.claim): before each send, and between the chunks of a long one. Work is a key pressed, or a mouse button pressed with the
// pointer inside the held window, newer than the moment the app came to the front (the key or click that brought it forward is not
// work in it) and than this page's last check, or than 2 s ago at its first, so a slow typist is not missed. Movement, scrolling and
// modifiers alone are not work. An app in front since before the helper started came there at the helper's start. A press on Kiso's
// own bar is not work either: giving back stamps the last check of each page of the window (Overlay.set).
// Work in another app, or another window of the same app, does not count: an AX write takes no letter of theirs. Kiso's own events
// never count: they go to the app's process (postToPid), not through the HID system, whose state alone is read. A post at the HID tap
// does not move that state either (measured on the mini, 2027-01-01: 0.69 s since the last key, that tool's key 0.009 s old; the combined session state the same).
import AppKit
import CoreGraphics

enum Hand {
	/// times in seconds of system uptime: the app came to the front, the page was last checked, the last key and button press
	static func took(front: pid_t?, top: Int?, pid: pid_t, windowId: Int, fronted: Double?, checked: Double?, now: Double, key: Double?, click: Double?, inside: Bool) -> Bool {
		guard front == pid, top == windowId, let fronted else { return false }
		let since = max(fronted, checked ?? now - 2)
		return (key ?? -.infinity) > since || (inside && (click ?? -.infinity) > since)
	}

	/// Kiso's own focus on page `p` for `e` (M7): with the app in front, only while the person has pressed no key or button since Kiso left the field and it reads as Kiso left it (dictation and Voice Control type with no key); behind, as before
	static func mine(_ p: Page?, _ e: AXUIElement) -> Bool { p?.focused.map { f in CFEqual(f.element, e) && mine(front: AX.front(e), pressed: [CGEventType.keyDown, .leftMouseDown, .rightMouseDown, .otherMouseDown].map { ProcessInfo.processInfo.systemUptime - CGEventSource.secondsSinceLastEventType(.hidSystemState, eventType: $0) }.max() ?? 0, since: f.since, left: f.left, now: Type.trace(e)) } ?? false }
	static func mine(front: Bool, pressed: Double, since: Double, left: String, now: String) -> Bool { !front || (pressed < since && left == now) }
	private static let lock = NSLock()
	nonisolated(unsafe) private static var fronted: [pid_t: Double] = [:], checked: [Int: Double] = [:]
	private static func locked<T>(_ f: () -> T) -> T { lock.lock(); defer { lock.unlock() }; return f() }
	nonisolated(unsafe) private static var started: Double?
	/// when the app last came to the front, or the helper's start; nil before watch()
	static func frontTime(_ pid: pid_t) -> Double? { locked { fronted[pid] ?? started } }
	/// the page's last check; stamped by a check and by giving the window back
	static func last(_ page: Int) -> Double? { locked { checked[page] } }
	static func stamp(_ page: Int) { let now = ProcessInfo.processInfo.systemUptime; locked { checked[page] = now } }
	/// once, at start (Overlay.install): when each app comes to the front
	static func watch() {
		locked { started = ProcessInfo.processInfo.systemUptime }
		NSWorkspace.shared.notificationCenter.addObserver(forName: NSWorkspace.didActivateApplicationNotification, object: nil, queue: nil) { n in
			guard let app = n.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication else { return }
			let at = ProcessInfo.processInfo.systemUptime
			locked { fronted[app.processIdentifier] = at }
		}
	}

	/// now, for the page of the app `pid` and its window `windowId`; the checks set their own
	nonisolated(unsafe) static var now: (Int, pid_t, Int) -> Bool = { page, pid, windowId in
		let now = ProcessInfo.processInfo.systemUptime, s = CGEventSourceStateID.hidSystemState
		let last = locked { () -> Double? in defer { checked[page] = now }; return checked[page] }
		guard NSWorkspace.shared.frontmostApplication?.processIdentifier == pid else { return false }
		let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
		let top = list.first { ($0[kCGWindowOwnerPID as String] as? Int32) == pid && [0, 8].contains($0[kCGWindowLayer as String] as? Int ?? -1) }   // 8: the app's own alert, a page by its number
		let frame = (top?[kCGWindowBounds as String] as! CFDictionary?).flatMap { CGRect(dictionaryRepresentation: $0) }
		let pointer = CGEvent(source: nil)?.location
		let since = { (t: CGEventType) in now - CGEventSource.secondsSinceLastEventType(s, eventType: t) }
		return took(front: pid, top: top?[kCGWindowNumber as String] as? Int, pid: pid, windowId: windowId, fronted: frontTime(pid), checked: last, now: now,
			key: since(.keyDown), click: max(since(.leftMouseDown), since(.rightMouseDown)), inside: frame.map { f in pointer.map { f.contains($0) } ?? false } ?? false)
	}
}
