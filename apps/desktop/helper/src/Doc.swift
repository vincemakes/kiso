// The window of Kiso's copy of the person's file (S5, 2026-12-30). `open` with a `document` takes only the window whose document
// resolves to the copy, the frontmost of them when it shows in two windows or tabs, waiting for it within open's own deadline, as a
// document's window comes after its app's. Where the app gives no window a document (many Electron editors), a window that was not
// there at Kiso's last open of the app, or any window if the app started just now; the answer says which way (`found_by`), as only
// the first proves the copy. Never the focused window by default: nothing found is NO_WINDOW, why `document`.
import AppKit
import ApplicationServices

enum Doc {
	private static let lock = NSLock()
	nonisolated(unsafe) private static var seen: [pid_t: Set<Int>] = [:]

	/// a path or a file URL as the file it names: percent-encoding, links and /private resolved; nil for anything else
	static func resolved(_ s: String) -> String? {
		guard let path = s.hasPrefix("file:") ? URL(string: s)?.path : s, path.hasPrefix("/") else { return nil }
		var buf = [CChar](repeating: 0, count: Int(PATH_MAX))
		return realpath(path, &buf) != nil ? String(cString: buf) : (path as NSString).standardizingPath
	}

	/// of the app's windows front to back (their documents resolved, their numbers): the copy's, else a new one where none says
	static func pick(want: String, docs: [String?], numbers: [Int?], before: Set<Int>?) -> Int? {
		if let i = docs.firstIndex(of: want) { return i }
		guard docs.allSatisfy({ $0 == nil }), let before else { return nil }
		return numbers.firstIndex { $0.map { !before.contains($0) } ?? false }
	}

	/// open's window: with no document, as ever (AX.window); with one, picked until `within` seconds have gone, and one that names no
	/// file is none. The app's windows are noted only when one is taken, so main's next try still finds a window that came meanwhile.
	static func window(_ pid: pid_t, _ document: Any?, within: Double) -> Result<(AXUIElement, Int?)?, AXFailure> {
		guard let document else { defer { note(pid) }; return AX.window(pid) }
		guard let want = (document as? String).flatMap(resolved) else { return .success(nil) }
		let fresh = NSRunningApplication(processIdentifier: pid)?.launchDate.map { -$0.timeIntervalSinceNow < 20 } ?? false
		let before = locked { seen[pid] } ?? (fresh ? [] : nil), end = Date().addingTimeInterval(within)
		while true {
			let (got, r) = AX.batch(AX.app(pid), [kAXWindowsAttribute])
			if r != .success { return .failure(AXFailure(code: r)) }
			let ws = AX.elements(got[kAXWindowsAttribute]), nums = ws.map { AX.number(of: $0, pid: pid) }
			if let i = pick(want: want, docs: ws.map { (AX.get($0, kAXDocumentAttribute).0 as? String).flatMap(resolved) }, numbers: nums, before: before) { note(pid); return .success((ws[i], nums[i])) }
			if Date() >= end { return .success(nil) }
			Thread.sleep(forTimeInterval: 0.1)
		}
	}

	/// how the window of a document was found, and how many of the app's windows show it; nothing without a document
	static func by(_ w: AXUIElement, _ document: Any?, _ pid: pid_t) -> [String: Any] {
		guard let d = document as? String, let want = resolved(d) else { return [:] }
		let shows = { (e: AXUIElement) in (AX.get(e, kAXDocumentAttribute).0 as? String).flatMap(resolved) == want }
		return ["found_by": shows(w) ? "document" : "new_window", "windows_with_document": AX.elements(AX.get(AX.app(pid), kAXWindowsAttribute).0).filter(shows).count]
	}

	/// the app's windows now, the next open's "before"
	private static func note(_ pid: pid_t) {
		let list = CGWindowListCopyWindowInfo([.optionAll, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
		let mine = Set(list.filter { ($0[kCGWindowOwnerPID as String] as? Int32) == pid && ($0[kCGWindowLayer as String] as? Int) == 0 }.compactMap { $0[kCGWindowNumber as String] as? Int })
		locked { seen[pid] = mine }
	}
	/// what is noted of the app's windows, for the checks
	static func noted(_ pid: pid_t) -> Set<Int>? { locked { seen[pid] } }
	private static func locked<T>(_ f: () -> T) -> T { lock.lock(); defer { lock.unlock() }; return f() }
}
