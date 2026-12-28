// A picture of one window and nothing else (ADR-0071, the engine's §2): ScreenCaptureKit with a filter of that window alone, which
// needs Screen Recording. There is no second route: the older window-list call is unavailable to this target, so a refusal is
// CANNOT_CAPTURE, or PERMISSION_GONE when Screen Recording is what is missing.
import CoreGraphics
import Foundation
import ImageIO
import ScreenCaptureKit
import UniformTypeIdentifiers

enum Picture {
	enum Outcome { case png(String, width: Int, height: Int), denied, cannot(String) }

	private final class Box { var value: Outcome = .cannot("timeout") }

	/// The window `id`'s picture as PNG in base64, at most `widest` pixels wide.
	static func of(window id: Int, widest: Int = 1600, within seconds: Double = 2.0) -> Outcome {
		let box = Box(), done = DispatchSemaphore(value: 0)
		Task.detached {
			defer { done.signal() }
			do {
				let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false)
				guard let w = content.windows.first(where: { $0.windowID == CGWindowID(id) }) else { box.value = .cannot("no_such_window"); return }
				let filter = SCContentFilter(desktopIndependentWindow: w)
				let config = SCStreamConfiguration()
				let scale = CGFloat(filter.pointPixelScale)
				let fit = min(1, CGFloat(widest) / max(1, filter.contentRect.width * scale))
				config.width = max(1, Int(filter.contentRect.width * scale * fit))
				config.height = max(1, Int(filter.contentRect.height * scale * fit))
				config.showsCursor = false
				let image = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config)
				box.value = png(image).map { .png($0, width: image.width, height: image.height) } ?? .cannot("encode")
			} catch {
				box.value = (error as NSError).code == SCStreamError.userDeclined.rawValue ? .denied : .cannot("capture_failed")
			}
		}
		return done.wait(timeout: .now() + seconds) == .timedOut ? .cannot("timeout") : box.value
	}

	private static func png(_ image: CGImage) -> String? {
		let data = NSMutableData()
		guard let dest = CGImageDestinationCreateWithData(data, UTType.png.identifier as CFString, 1, nil) else { return nil }
		CGImageDestinationAddImage(dest, image, nil)
		return CGImageDestinationFinalize(dest) ? (data as Data).base64EncodedString() : nil
	}
}
