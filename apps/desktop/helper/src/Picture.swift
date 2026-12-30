// A picture of one window and nothing else (ADR-0072 §2): ScreenCaptureKit with a filter of that window alone, which needs Screen
// Recording. There is no second route: the older window-list call is unavailable to this target, so a refusal is CANNOT_CAPTURE, or
// PERMISSION_GONE when Screen Recording is what is missing. Every password field's frame is covered before the picture leaves.
import CoreGraphics
import Foundation
import ImageIO
import ScreenCaptureKit
import UniformTypeIdentifiers

enum Picture {
	enum Outcome { case png(String, width: Int, height: Int, image: CGImage), denied, cannot(String) }

	private final class Box { var value: Outcome = .cannot("timeout") }

	/// What a picture may be at most: its long edge, and its cells of `cell` pixels a side, as a model counts a picture. Main's when it
	/// sends one; else the standard tier of the provider's documentation (2026-12-30), which refuses a larger picture in a tool's answer.
	struct Budget {
		/// short: the short edge at most, for models that shrink a picture's short side without saying so; none unless main sends one
		var edge = 1568, cells = 1568, cell = 28, short: Int?
		init(_ v: Any? = nil) {
			guard let b = v as? [String: Any] else { return }
			if let e = b["edge"] as? Int, (64...8192).contains(e) { edge = e }
			if let c = b["cells"] as? Int, (16...65536).contains(c) { cells = c }
			if let c = b["cell"] as? Int, (1...512).contains(c) { cell = c }
			if let s = b["short"] as? Int, (64...8192).contains(s) { short = s }
		}
		/// the largest size of a w x h picture, its shape kept, within the budget; never larger than it is
		func fit(_ w: CGFloat, _ h: CGFloat) -> (Int, Int) {
			guard w >= 1, h >= 1 else { return (max(1, Int(w)), max(1, Int(h))) }
			let n = { (a: Int) in (a + cell - 1) / cell }, high = { (wide: Int) in max(1, Int((h * CGFloat(wide) / w + 1e-6).rounded(.down))) }
			let f = min(1, CGFloat(edge) / max(w, h), (CGFloat(cells * cell * cell) / (w * h)).squareRoot(), CGFloat(short ?? Int.max) / min(w, h))
			var wide = max(1, Int((w * f + 1e-6).rounded(.down)))
			while wide > 1 && (n(wide) * n(high(wide)) > cells || high(wide) > edge || min(wide, high(wide)) > short ?? Int.max) { wide -= 1 }
			return (wide, high(wide))
		}
	}

	/// The window `id`'s picture as PNG in base64, within `budget`, with `cover` (window points) filled in.
	static func of(window id: Int, cover: [CGRect] = [], budget: Budget = Budget(), within seconds: Double = 2.0) -> Outcome {
		let box = Box(), done = DispatchSemaphore(value: 0)
		Task.detached {
			defer { done.signal() }
			do {
				let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false)
				guard let w = content.windows.first(where: { $0.windowID == CGWindowID(id) }) else { box.value = .cannot("no_such_window"); return }
				let filter = SCContentFilter(desktopIndependentWindow: w)
				let config = SCStreamConfiguration()
				let scale = CGFloat(filter.pointPixelScale)
				(config.width, config.height) = budget.fit(filter.contentRect.width * scale, filter.contentRect.height * scale)
				config.showsCursor = false
				let taken = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config)
				guard let image = covered(taken, cover, scale: CGFloat(taken.width) / max(1, filter.contentRect.width)) else { box.value = .cannot("cover"); return }
				box.value = png(image).map { .png($0, width: image.width, height: image.height, image: image) } ?? .cannot("encode")
			} catch {
				box.value = (error as NSError).code == SCStreamError.userDeclined.rawValue ? .denied : .cannot("capture_failed")
			}
		}
		return done.wait(timeout: .now() + seconds) == .timedOut ? .cannot("timeout") : box.value
	}

	private final class Shot { var image: CGImage? }

	/// A part of the window (window points), at `scale` pixels per point, covered as the look's picture was: to compare a point's
	/// surroundings with what the model was shown. Nil when it cannot be taken.
	static func region(window id: Int, _ rect: CGRect, scale: CGFloat, cover: [CGRect], within seconds: Double = 1.0) -> CGImage? {
		let shot = Shot(), done = DispatchSemaphore(value: 0)
		Task.detached {
			defer { done.signal() }
			guard let content = try? await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false),
				let w = content.windows.first(where: { $0.windowID == CGWindowID(id) }) else { return }
			let config = SCStreamConfiguration()
			config.sourceRect = rect
			config.width = max(1, Int((rect.width * scale).rounded()))
			config.height = max(1, Int((rect.height * scale).rounded()))
			config.showsCursor = false
			guard let taken = try? await SCScreenshotManager.captureImage(contentFilter: SCContentFilter(desktopIndependentWindow: w), configuration: config) else { return }
			shot.image = covered(taken, cover.map { $0.offsetBy(dx: -rect.minX, dy: -rect.minY) }, scale: scale)
		}
		return done.wait(timeout: .now() + seconds) == .timedOut ? nil : shot.image
	}

	/// `image` with each of `rects` (window points from the top left, times `scale` pixels) filled in grey, a little wider than the
	/// field, so that not even its dots show how long the password is. Nil when it cannot be drawn: then no picture leaves at all.
	static func covered(_ image: CGImage, _ rects: [CGRect], scale: CGFloat) -> CGImage? {
		if rects.isEmpty { return image }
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
