import AppKit
import ScreenCaptureKit

/// The permission guide's part in Kiso Computer (guide.ts), read with `{call: "guide", icon: [x, y, w, h] | null, picture?: id}` each
/// tenth of a second:
/// - over the bar's icon, a see-through panel of its own that starts a native drag of this very app, with Finder's operations
///   (Electron's drag offers copy alone outside the app, and System Settings' list refused it at the sitting), and says how it ended;
/// - the page System Settings shows, once Accessibility lets its window be read (nil before);
/// - with `ask: true`, once, the Accessibility ask that lists it under Recently Requested on 27.3 (main's guide, before the page opens);
/// - the first picture, of the guide's own bar right after Screen Recording, so that macOS's one question about pictures comes there,
///   announced, and never in a run.
final class Drag: NSView, NSDraggingSource {
	nonisolated(unsafe) private static var panel: NSPanel?
	nonisolated private static let lock = NSLock()
	nonisolated(unsafe) private static var on = false, ended: String?, pictured: String?

	static func call(_ req: [String: Any]) -> [String: Any] {
		let icon = (req["icon"] as? [Double]).flatMap { $0.count == 4 ? $0 : nil }
		DispatchQueue.main.sync { place(icon) }
		if let id = req["picture"] as? Int { picture(id) }
		let shown = page()
		lock.lock(); defer { lock.unlock() }
		var out: [String: Any] = ["ok": true, "drag": on ? "on" : "idle", "page": shown ?? NSNull(), "picture": pictured ?? NSNull()]
		if let e = ended { out["ended"] = e; ended = nil }
		if req["ask"] as? Bool == true { out["asked"] = ask() }
		return out
	}

	/// The one ask (ADR-0071 §3a): on 27.3 it shows no dialog and lists this app under Recently Requested behind System Settings' +
	/// (measured on the mini, 2026-12-30). Main sends it once a guide, before it opens the page, and only on 27.3 and later
	private static func ask() -> Bool {
		AXIsProcessTrustedWithOptions([kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary)
	}

	/// Electron's points from the first screen's top left, as the bar's own bounds; nil hides it (never during a drag: it is its source)
	private static func place(_ r: [Double]?) {
		guard let r else { if !lock.withLock({ on }) { panel?.orderOut(nil) }; return }
		let top = NSScreen.screens.first?.frame.maxY ?? 0, frame = NSRect(x: r[0], y: top - r[1] - r[3], width: r[2], height: r[3])
		let p = panel ?? {
			let p = NSPanel(contentRect: frame, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
			p.isOpaque = false; p.backgroundColor = .clear; p.hasShadow = false; p.sharingType = .none; p.ignoresMouseEvents = false
			p.level = NSWindow.Level(rawValue: NSWindow.Level.floating.rawValue + 1)   // over the guide's bar, which floats
			p.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
			p.contentView = Drag(frame: NSRect(origin: .zero, size: frame.size))
			panel = p
			return p
		}()
		if p.frame != frame { p.setFrame(frame, display: true) }
		p.orderFrontRegardless()
	}

	// see-through, as the bar's own icon is under it, yet it takes the mouse; it never becomes key, nor makes this app active
	override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
	override func draw(_ dirty: NSRect) { NSColor(white: 1, alpha: 0.004).setFill(); dirty.fill() }
	override func mouseDown(with event: NSEvent) {}
	override func mouseDragged(with event: NSEvent) {
		guard !Drag.lock.withLock({ Drag.on }) else { return }
		let app = Bundle.main.bundleURL
		let item = NSDraggingItem(pasteboardWriter: app as NSURL)
		item.setDraggingFrame(bounds, contents: NSWorkspace.shared.icon(forFile: app.path))
		Drag.lock.withLock { Drag.on = true }
		Seam.push(["event": "drag", "state": "on"])
		beginDraggingSession(with: [item], event: event, source: self)
	}
	// copy and link, never move, generic or delete: a drop on the Trash, the desktop or a folder must leave this very bundle in place
	// (Finder takes generic as a move on one volume)
	static let mask: NSDragOperation = [.copy, .link]
	func draggingSession(_ s: NSDraggingSession, sourceOperationMaskFor context: NSDraggingContext) -> NSDragOperation { Drag.mask }
	func draggingSession(_ s: NSDraggingSession, endedAt point: NSPoint, operation: NSDragOperation) {
		let said = Drag.ops(operation)
		Drag.lock.withLock { Drag.on = false; Drag.ended = said }
		Seam.push(["event": "drag", "state": "ended", "operation": said])
	}
	static func ops(_ m: NSDragOperation) -> String {
		let names: [(NSDragOperation, String)] = [(.copy, "copy"), (.link, "link"), (.generic, "generic"), (.private, "private"), (.move, "move"), (.delete, "delete")]
		let a = names.filter { m.contains($0.0) }.map { $0.1 }
		return a.isEmpty ? "none" : a.joined(separator: "|")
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
