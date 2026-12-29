// A point into an app that is not in front (plan section 17): the only private calls of this helper, all here, looked up at run
// time, never linked. A window server event record makes the target window key in its own app's eyes without raising it or taking
// the front, and the same record gives key back afterwards; the click may go by SkyLight's per-pid post. When a symbol is missing,
// the way is unavailable and a point says so plainly; nothing else falls back to it. Under trial: which parts are needed is measured.
import ApplicationServices
import CoreGraphics
import Darwin
import Foundation

enum Behind {
	private typealias PostRecord = @convention(c) (UnsafePointer<ProcessSerialNumber>, UnsafePointer<UInt8>) -> CGError
	private typealias PostToPid = @convention(c) (pid_t, CGEvent) -> Void
	private typealias PsnOf = @convention(c) (pid_t, UnsafeMutablePointer<ProcessSerialNumber>) -> OSStatus
	private static let sky = dlopen("/System/Library/PrivateFrameworks/SkyLight.framework/SkyLight", RTLD_LAZY)
	private static let hi = dlopen("/System/Library/Frameworks/ApplicationServices.framework/ApplicationServices", RTLD_LAZY)
	private static func sym<T>(_ h: UnsafeMutableRawPointer?, _ name: String, _: T.Type) -> T? { dlsym(h, name).map { unsafeBitCast($0, to: T.self) } }
	private static let record = sym(sky, "SLPSPostEventRecordTo", PostRecord.self)
	private static let slPost = sym(sky, "SLEventPostToPid", PostToPid.self)
	private static let psnOf = sym(hi, "GetProcessForPID", PsnOf.self)
	private typealias GetWin = @convention(c) (CGEvent) -> CGPoint
	private typealias SetWin = @convention(c) (CGEvent, CGPoint) -> Void
	private static let getWin = sym(sky, "SLEventGetWindowLocation", GetWin.self)
	private static let setWin = sym(sky, "SLEventSetWindowLocation", SetWin.self)

	/// The event's window-local point (top left), kept apart from its screen place; nil when this macOS has no such call.
	static func windowPoint(_ e: CGEvent) -> CGPoint? { getWin.map { $0(e) } }
	/// Sets the event's window-local point (top left); false when this macOS has no such call.
	static func setWindowPoint(_ e: CGEvent, _ p: CGPoint) -> Bool { guard let setWin else { return false }; setWin(e, p); return true }

	/// The self-test: which of the private calls this macOS has.
	static var test: [String: Bool] {
		["focus_record": record != nil && psnOf != nil, "sky_post": slPost != nil, "window_point": getWin != nil && setWin != nil, "trusted": AXIsProcessTrusted(), "post_events": CGPreflightPostEventAccess()]
	}

	/// The window server's focus record for one window of one process: 0x01 makes it key in its app's eyes, 0x02 takes that away.
	private static func focus(_ pid: pid_t, window: Int, _ how: UInt8) -> Bool {
		guard let record, let psnOf else { return false }
		var psn = ProcessSerialNumber()
		guard psnOf(pid, &psn) == noErr else { return false }
		var bytes = [UInt8](repeating: 0, count: 0xf8)
		bytes[0x04] = 0xf8; bytes[0x08] = 0x0d; bytes[0x8a] = how
		var wid = UInt32(truncatingIfNeeded: window)
		withUnsafeBytes(of: &wid) { for (i, b) in $0.enumerated() { bytes[0x3c + i] = b } }
		return withUnsafePointer(to: &psn) { p in bytes.withUnsafeBufferPointer { record(p, $0.baseAddress!) == .success } }
	}

	/// The front app's key window, as the window server lists it: the first window at layer 0 of the front process.
	static func frontWindow(_ pid: pid_t) -> Int? {
		let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
		return list.first { ($0[kCGWindowOwnerPID as String] as? Int32) == pid && ($0[kCGWindowLayer as String] as? Int) == 0 }?[kCGWindowNumber as String] as? Int
	}

	/// The target window made key without raising it, the front window losing key; `back` undoes it. nil when unavailable.
	static func borrow(pid: pid_t, window: Int, front: pid_t?) -> (() -> Void)? {
		let frontWid = front.flatMap(frontWindow)
		if let front, let frontWid { _ = focus(front, window: frontWid, 0x02) }
		guard focus(pid, window: window, 0x01) else { return nil }
		return {
			_ = focus(pid, window: window, 0x02)
			if let front, let frontWid { _ = focus(front, window: frontWid, 0x01) }
		}
	}

	/// The event posted to the process by SkyLight's own per-pid post; false when this macOS has none.
	static func post(_ e: CGEvent, pid: pid_t) -> Bool {
		guard let slPost else { return false }
		slPost(pid, e)
		return true
	}
}
