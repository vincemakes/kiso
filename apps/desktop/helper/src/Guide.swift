import AppKit
import ScreenCaptureKit

/// The permission guide's part in Kiso Computer Use (guide.ts), read with `{call: "guide", ask?: permission, picture?: id}` each tenth of a
/// second:
/// - the page System Settings shows, once Accessibility lets its window be read (nil before);
/// - macOS's question about a permission, where it stands on screen (from the window list, by its bundle id: no permission needed);
/// - with `ask`, once a permission and only while it is off (main's guide, before the page opens), the one ask of ADR-0071 §3a;
/// - the first picture, of the guide's own card right after Screen Recording, so that macOS's one question about pictures comes there,
///   announced, and never in a run.
enum Guide {
	nonisolated private static let lock = NSLock()
	nonisolated(unsafe) private static var pictured: String?

	static func call(_ req: [String: Any]) -> [String: Any] {
		if let id = req["picture"] as? Int { picture(id) }
		var out: [String: Any] = ["ok": true, "page": page() ?? NSNull(), "picture": lock.withLock { pictured } ?? NSNull(), "question": question() ?? NSNull()]
		if let kind = req["ask"] as? String { out["asked"] = ask(kind) }
		return out
	}

	/// The one ask of a permission (ADR-0071 §3a). Accessibility: on 27.3 no dialog, and the app is under Recently Requested behind
	/// System Settings' + (measured on the mini, 2026-12-30); up to 26, macOS's question, which puts its row in the list (reported).
	/// Screen Recording: macOS's question, kept until answered, and its row in the list, switch off, even after a Deny (measured)
	private static func ask(_ kind: String) -> Bool {
		switch kind {
		case "accessibility": AXIsProcessTrustedWithOptions([kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary)
		case "screenRecording": CGRequestScreenCaptureAccess()
		default: false
		}
	}

	/// macOS's question about a permission, as Electron's points from the first screen's top left (the window list's own); nil when none
	private static func question() -> [Int]? {
		let pids = Set(NSRunningApplication.runningApplications(withBundleIdentifier: "com.apple.accessibility.universalAccessAuthWarn").map(\.processIdentifier))
		guard !pids.isEmpty, let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] else { return nil }
		guard let w = list.first(where: { pids.contains($0[kCGWindowOwnerPID as String] as? pid_t ?? 0) }), let b = w[kCGWindowBounds as String] as! CFDictionary?, let r = CGRect(dictionaryRepresentation: b) else { return nil }
		return [Int(r.minX), Int(r.minY), Int(r.width), Int(r.height)]
	}

	/// System Settings' window title, which names its page; read only when Accessibility is on, and briefly
	private static func page() -> String? {
		guard AXIsProcessTrusted(), let pid = NSRunningApplication.runningApplications(withBundleIdentifier: "com.apple.systempreferences").first?.processIdentifier else { return nil }
		let app = AXUIElementCreateApplication(pid)
		AXUIElementSetMessagingTimeout(app, 0.3)
		var w: CFTypeRef?, t: CFTypeRef?
		guard AXUIElementCopyAttributeValue(app, kAXFocusedWindowAttribute as CFString, &w) == .success, let win = w, CFGetTypeID(win) == AXUIElementGetTypeID(),
			AXUIElementCopyAttributeValue(win as! AXUIElement, kAXTitleAttribute as CFString, &t) == .success else { return nil }
		return (t as? String).map(Overlay.plain)
	}

	/// Once: a small picture of that window, through the very call a look makes. "pending" until macOS's question is answered.
	private static func picture(_ id: Int) {
		guard lock.withLock({ () -> Bool in let first = pictured == nil; if first { pictured = "pending" }; return first }) else { return }
		Task.detached {
			var said = "cannot"
			do {
				let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false)
				if let w = content.windows.first(where: { $0.windowID == CGWindowID(id) }) {
					let c = SCStreamConfiguration()
					c.width = 64; c.height = 16
					_ = try await SCScreenshotManager.captureImage(contentFilter: SCContentFilter(desktopIndependentWindow: w), configuration: c)
					said = "ok"
				}
			} catch { said = (error as NSError).code == SCStreamError.userDeclined.rawValue ? "denied" : "cannot" }
			lock.withLock { pictured = said }
		}
	}
}
