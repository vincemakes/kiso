// A picture of one window and nothing else (ADR-0072 §2): ScreenCaptureKit with a filter of that window alone, which needs Screen
// Recording. There is no second route: the older window-list call is unavailable to this target, so a refusal is CANNOT_CAPTURE, or
// PERMISSION_GONE when Screen Recording is what is missing. Every password field's frame is covered before the picture leaves.
import CoreGraphics
import Foundation
import ImageIO
import ScreenCaptureKit
import UniformTypeIdentifiers

enum Picture {
	enum Outcome { case png(String, width: Int, height: Int), denied, cannot(String) }

	private final class Box { var value: Outcome = .cannot("timeout") }

	/// The window `id`'s picture as PNG in base64, at most `widest` pixels wide, with `cover` (window points) filled in.
	static func of(window id: Int, cover: [CGRect] = [], widest: Int = 1600, within seconds: Double = 2.0) -> Outcome {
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
				let taken = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config)
				guard let image = covered(taken, cover, scale: CGFloat(taken.width) / max(1, filter.contentRect.width)) else { box.value = .cannot("cover"); return }
				box.value = png(image).map { .png($0, width: image.width, height: image.height) } ?? .cannot("encode")
			} catch {
				box.value = (error as NSError).code == SCStreamError.userDeclined.rawValue ? .denied : .cannot("capture_failed")
			}
		}
		return done.wait(timeout: .now() + seconds) == .timedOut ? .cannot("timeout") : box.value
	}

	/// `image` with each of `rects` (window points from the top left, times `scale` pixels) filled in grey, a little wider than the
	/// field, so that not even its dots show how long the password is. Nil when it cannot be drawn: then no picture leaves at all.
	static func covered(_ image: CGImage, _ rects: [CGRect], scale: CGFloat) -> CGImage? {
		return image   // red: nothing covered
		guard let ctx = CGContext(data: nil, width: image.width, height: image.height, bitsPerComponent: 8, bytesPerRow: 0,
			space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return nil }
		let h = CGFloat(image.height)
		ctx.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
		ctx.setFillColor(CGColor(srgbRed: 0.5, green: 0.5, blue: 0.5, alpha: 1))
		for r in rects { ctx.fill(CGRect(x: r.minX * scale, y: h - r.maxY * scale, width: r.width * scale, height: r.height * scale).insetBy(dx: -2, dy: -2)) }
		return ctx.makeImage()
	}

	private static func png(_ image: CGImage) -> String? {
		let data = NSMutableData()
		guard let dest = CGImageDestinationCreateWithData(data, UTType.png.identifier as CFString, 1, nil) else { return nil }
		CGImageDestinationAddImage(dest, image, nil)
		return CGImageDestinationFinalize(dest) ? (data as Data).base64EncodedString() : nil
	}
}
