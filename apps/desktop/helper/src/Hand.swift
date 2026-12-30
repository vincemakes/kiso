// The person's hand on a window Kiso holds (2026-12-30): their input in that window, while it is the one in front, refuses the write
// about to be sent and makes the window theirs, bar and all, as if they had pressed Take over. It is asked at every write's gate
// (Gate.claim): before each send, and between the chunks of a long one. Their work in another app, or in another window of the same
// app, does not count: an AX write names an element of Kiso's window and takes no letter of theirs. Kiso's own events never count:
// they go to the app's process (postToPid), not through the HID system, whose state alone is read. The window coming to the front
// with no input does not count either (Show brings it there).
import AppKit
import CoreGraphics

enum Hand {
	/// the person's input recent, the app in front, and its frontmost window the held one
	static func took(active: Bool, front: pid_t?, top: Int?, pid: pid_t, windowId: Int) -> Bool { active && front == pid && top == windowId }

	/// now, for the app `pid` and its window `windowId`; the checks set their own
	nonisolated(unsafe) static var now: (pid_t, Int) -> Bool = { pid, windowId in
		guard Point.personActive(), NSWorkspace.shared.frontmostApplication?.processIdentifier == pid else { return false }
		let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
		let top = list.first { ($0[kCGWindowOwnerPID as String] as? Int32) == pid && ($0[kCGWindowLayer as String] as? Int) == 0 }?[kCGWindowNumber as String] as? Int
		return took(active: true, front: pid, top: top, pid: pid, windowId: windowId)
	}
}
