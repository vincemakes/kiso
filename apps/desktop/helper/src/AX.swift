// What the engine asks of Accessibility (ADR-0071, the engine's §2), public calls only: every element with a messaging timeout, an
// element's attributes in one round trip, an app's windows whether shown or not, and AX's errors turned into the helper's.
import AppKit
import ApplicationServices

/// An AX error as a Swift error.
struct AXFailure: Error { let code: AXError }

enum AX {
	/// A frame as whole points, or nil when it has none or is not finite: Int() of an infinite or NaN value stops the process
	/// (a SwiftUI list on the mini, 2026-12-29: CGRect.null for an element without a position).
	static func whole(_ r: CGRect) -> [Int]? {
		let v = [r.minX, r.minY, r.width, r.height]
		guard !r.isNull, v.allSatisfy({ $0.isFinite && abs($0) < 1e9 }) else { return nil }
		return v.map { Int($0.rounded()) }
	}
	/// A distance as whole points; 0 when not finite.
	static func whole(_ d: CGFloat) -> Int { d.isFinite && abs(d) < 1e9 ? Int(d.rounded()) : 0 }

	/// Each AX message to an app waits at most this long: a hung app answers kAXErrorCannotComplete instead of blocking.
	static let timeout: Float = 1.0

	/// the element's app is the one in front
	static func front(_ pid: pid_t) -> Bool { NSWorkspace.shared.frontmostApplication?.processIdentifier == pid }
	static func front(_ e: AXUIElement) -> Bool { var pid: pid_t = 0; AXUIElementGetPid(e, &pid); return NSWorkspace.shared.frontmostApplication?.processIdentifier == pid }
	static func timed(_ e: AXUIElement) -> AXUIElement { AXUIElementSetMessagingTimeout(e, timeout); return e }
	static func app(_ pid: pid_t) -> AXUIElement { timed(AXUIElementCreateApplication(pid)) }

	/// What an AX error means to the helper.
	static func code(_ e: AXError) -> String {
		switch e {
		case .apiDisabled: return "AX_PERMISSION"
		case .invalidUIElement: return "STALE"
		case .cannotComplete: return "NOT_RESPONDING"
		case .actionUnsupported, .attributeUnsupported, .notImplemented: return "NO_ROUTE"
		default: return "CANNOT_READ"
		}
	}

	static func get(_ e: AXUIElement, _ name: String) -> (Any?, AXError) {
		var v: CFTypeRef?
		let r = AXUIElementCopyAttributeValue(e, name as CFString, &v)
		return r == .noValue || r == .attributeUnsupported ? (nil, .success) : (v, r)
	}

	/// Several attributes in one round trip; one the element lacks is left out.
	static func batch(_ e: AXUIElement, _ names: [String]) -> ([String: Any], AXError) {
		var values: CFArray?
		let r = AXUIElementCopyMultipleAttributeValues(e, names as CFArray, AXCopyMultipleAttributeOptions(rawValue: 0), &values)
		guard r == .success, let list = values as? [Any] else { return ([:], r == .success ? .failure : r) }
		var out: [String: Any] = [:]
		for (n, v) in zip(names, list) {
			if CFGetTypeID(v as CFTypeRef) == AXValueGetTypeID(), AXValueGetType(v as! AXValue) == .axError { continue }
			out[n] = v
		}
		return (out, .success)
	}

	/// An AXValue of `type`, read into a copy of `empty`; nil when `v` is none or no AXValue.
	static func value<T>(_ v: Any?, _ type: AXValueType, _ empty: T) -> T? {
		guard let v, CFGetTypeID(v as CFTypeRef) == AXValueGetTypeID() else { return nil }
		var out = empty
		return AXValueGetValue(v as! AXValue, type, &out) ? out : nil
	}
	static func point(_ v: Any?) -> CGPoint? { value(v, .cgPoint, CGPoint.zero) }
	static func size(_ v: Any?) -> CGSize? { value(v, .cgSize, CGSize.zero) }

	static func elements(_ v: Any?) -> [AXUIElement] {
		guard let list = v as? [Any] else { return [] }
		return list.compactMap { CFGetTypeID($0 as CFTypeRef) == AXUIElementGetTypeID() ? timed($0 as! AXUIElement) : nil }
	}

	static func element(_ v: Any?) -> AXUIElement? { elements(v.map { [$0] }).first }

	static func actions(_ e: AXUIElement) -> [String] {
		var a: CFArray?
		return AXUIElementCopyActionNames(e, &a) == .success ? (a as? [String] ?? []) : []
	}

	/// True once `ok` reads true, read for at most `within` seconds: Chromium answers a write after its renderer's next update.
	static func reads(_ within: Double, _ ok: () -> Bool) -> Bool {
		let end = Date().addingTimeInterval(within)
		while !ok() { if Date() >= end { return false }; Thread.sleep(forTimeInterval: 0.03) }
		return true
	}

	static func settable(_ e: AXUIElement, _ name: String) -> Bool {
		var b: DarwinBoolean = false
		return AXUIElementIsAttributeSettable(e, name as CFString, &b) == .success && b.boolValue
	}

	/// The app's window to work on: its focused one, else its main one, else its first; shown or not (an app opened in the background
	/// may have its window off screen). Its window-server number: see number(exact:...).
	static func window(_ pid: pid_t) -> Result<(AXUIElement, Int?)?, AXFailure> {
		let app = app(pid)
		let (got, r) = batch(app, [kAXFocusedWindowAttribute, kAXMainWindowAttribute, kAXWindowsAttribute])
		if r != .success { return .failure(AXFailure(code: r)) }
		guard let w = element(got[kAXFocusedWindowAttribute]) ?? element(got[kAXMainWindowAttribute]) ?? elements(got[kAXWindowsAttribute]).first else { return .success(nil) }
		return .success((w, number(of: w, pid: pid)))
	}

	static func number(of window: AXUIElement, pid: pid_t) -> Int? {
		let (got, r) = batch(window, [kAXPositionAttribute, kAXSizeAttribute, kAXTitleAttribute])
		guard r == .success, let p = point(got[kAXPositionAttribute]), let s = size(got[kAXSizeAttribute]) else { return nil }
		let list = CGWindowListCopyWindowInfo([.optionAll, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
		return number(exact: Behind.windowNumber(window), list: list, pid: pid, position: p, size: s, title: got[kAXTitleAttribute] as? String ?? "")
	}
	/// The window server's own number for the AX window (`exact`) when it is a window of the app on the windows' layer; else the one
	/// window of the app with its frame and title, where exactly one has them (two on one frame with no title to tell, none).
	static func number(exact: Int?, list: [[String: Any]], pid: pid_t, position p: CGPoint, size s: CGSize, title: String) -> Int? {
		let ours = { (w: [String: Any], alert: Bool) in (w[kCGWindowOwnerPID as String] as? Int32) == pid && [0, alert ? 8 : 0].contains(w[kCGWindowLayer as String] as? Int ?? -1) }
		if let exact, list.contains(where: { ours($0, true) && ($0[kCGWindowNumber as String] as? Int) == exact }) { return exact }   // 8: the app's own alert (should 12)
		let near = { (a: CGFloat, b: CGFloat) in abs(a - b) <= 1 }
		let same = list.filter { w in
			guard ours(w, false), let b = w[kCGWindowBounds as String] as? [String: CGFloat] else { return false }
			let name = w[kCGWindowName as String] as? String ?? ""
			return near(b["X"] ?? -1, p.x) && near(b["Y"] ?? -1, p.y) && near(b["Width"] ?? -1, s.width) && near(b["Height"] ?? -1, s.height)
				&& (name.isEmpty || title.isEmpty || name == title)
		}
		return same.count == 1 ? same[0][kCGWindowNumber as String] as? Int : nil
	}
}
