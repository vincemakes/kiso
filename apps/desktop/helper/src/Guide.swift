import AppKit
import ScreenCaptureKit

/// The permission guide's part in Kiso Computer (guide.ts), read with `{call: "guide", ask?: true, picture?: id}` each tenth of a second:
/// - the page System Settings shows, once Accessibility lets its window be read (nil before);
/// - with `ask: true`, once, the Accessibility ask that lists it under Recently Requested on 27.3 (main's guide, before the page opens);
/// - the first picture, of the guide's own card right after Screen Recording, so that macOS's one question about pictures comes there,
///   announced, and never in a run.
enum Guide {
	nonisolated private static let lock = NSLock()
	nonisolated(unsafe) private static var pictured: String?

	static func call(_ req: [String: Any]) -> [String: Any] {
		if let id = req["picture"] as? Int { picture(id) }
		var out: [String: Any] = ["ok": true, "page": page() ?? NSNull(), "picture": lock.withLock { pictured } ?? NSNull()]
		if req["ask"] as? Bool == true { out["asked"] = ask() }
		return out
	}

	/// The one ask (ADR-0071 §3a): on 27.3 it shows no dialog and lists this app under Recently Requested behind System Settings' +
	/// (measured on the mini, 2026-12-30). Main sends it once a guide, before it opens the page, and only on 27.3 and later
	private static func ask() -> Bool {
		AXIsProcessTrustedWithOptions([kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary)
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
/// Calls.swift names the guide's call `Drag.call` until its one line moves with the engine (`case "guide": return Guide.call(req)`)
typealias Drag = Guide
