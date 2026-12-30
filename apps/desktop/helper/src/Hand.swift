// The person's hand on a window Kiso holds (2026-12-30): their work in that window, while it is the one in front, refuses the write
// about to be sent and makes the window theirs, bar and all, as if they had pressed Take over. It is asked at every write's gate
// (Gate.claim): before each send, and between the chunks of a long one. Work is a key pressed, or a mouse button pressed with the
// pointer inside the held window, newer than the moment the app came to the front (the key or click that brought it forward is not
// work in it) and than this page's last check, or than 2 s ago at its first, so a slow typist is not missed. Movement, scrolling and
// modifiers alone are not work; when the app came to the front is not known (it was there before the helper started), nothing is.
// Work in another app, or another window of the same app, does not count: an AX write takes no letter of theirs. Kiso's own events
// never count: they go to the app's process (postToPid), not through the HID system, whose state alone is read.
import AppKit
import CoreGraphics

enum Hand {
	/// times in seconds of system uptime: the app came to the front, the page was last checked, the last key and button press
	static func took(front: pid_t?, top: Int?, pid: pid_t, windowId: Int, fronted: Double?, checked: Double?, now: Double, key: Double?, click: Double?, inside: Bool) -> Bool {
		guard front == pid, top == windowId, let fronted else { return false }
		let since = max(fronted, checked ?? now - 2)
		return (key ?? -.infinity) > since || (inside && (click ?? -.infinity) > since)
	}

	private static let lock = NSLock()
	nonisolated(unsafe) private static var fronted: [pid_t: Double] = [:], checked: [Int: Double] = [:]
	private static func locked<T>(_ f: () -> T) -> T { lock.lock(); defer { lock.unlock() }; return f() }
	/// once, at start (Overlay.install): when each app comes to the front
	static func watch() {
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
		let top = list.first { ($0[kCGWindowOwnerPID as String] as? Int32) == pid && ($0[kCGWindowLayer as String] as? Int) == 0 }
		let frame = (top?[kCGWindowBounds as String] as! CFDictionary?).flatMap { CGRect(dictionaryRepresentation: $0) }
		let pointer = CGEvent(source: nil)?.location
		let since = { (t: CGEventType) in now - CGEventSource.secondsSinceLastEventType(s, eventType: t) }
		return took(front: pid, top: top?[kCGWindowNumber as String] as? Int, pid: pid, windowId: windowId, fronted: locked { fronted[pid] }, checked: last, now: now,
			key: since(.keyDown), click: max(since(.leftMouseDown), since(.rightMouseDown)), inside: frame.map { f in pointer.map { f.contains($0) } ?? false } ?? false)
	}
}
