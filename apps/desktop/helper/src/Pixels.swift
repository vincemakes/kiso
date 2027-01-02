// Whether what lies under a point is still what the model was shown (ADR-0072 §2a): a small square around it, taken again just
// before the event, against the same square of the look's picture. A window that did not move says nothing about its contents.
import CoreGraphics
import Foundation

enum Pixels {
	/// The square around a point, `side` points wide, in window points, kept inside the window.
	static func around(_ p: CGPoint, side: CGFloat = 32, in size: CGSize) -> CGRect {
		let r = CGRect(x: p.x - side / 2, y: p.y - side / 2, width: side, height: side)
		return r.intersection(CGRect(origin: .zero, size: size)).integral
	}

	/// The square's pixels in a picture of the whole window at `scale` pixels a point: the look's and the one taken again, on one grid.
	static func cut(_ image: CGImage, _ square: CGRect, scale s: CGFloat) -> CGImage? { image.cropping(to: CGRect(x: square.minX * s, y: square.minY * s, width: square.width * s, height: square.height * s).integral) }

	/// The share of pixels that differ by more than `tolerance` in any channel; 1 when the two cannot be compared.
	static func changed(_ a: CGImage, _ b: CGImage, tolerance: Int = 32) -> Double {
		let w = a.width, h = a.height
		guard w > 0, h > 0, abs(b.width - w) <= 1, abs(b.height - h) <= 1, let pa = rgba(a, w, h), let pb = rgba(b, w, h) else { return 1 }
		var differ = 0
		for i in stride(from: 0, to: pa.count, by: 4) where (0..<3).contains(where: { abs(Int(pa[i + $0]) - Int(pb[i + $0])) > tolerance }) { differ += 1 }
		return Double(differ) / Double(w * h)
	}

	private static func rgba(_ image: CGImage, _ w: Int, _ h: Int) -> [UInt8]? {
		var data = [UInt8](repeating: 0, count: w * h * 4)
		let drawn = data.withUnsafeMutableBytes { buf -> Bool in
			guard let ctx = CGContext(data: buf.baseAddress, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4,
				space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return false }
			ctx.draw(image, in: CGRect(x: 0, y: 0, width: w, height: h))
			return true
		}
		return drawn ? data : nil
	}

	/// Above this share the square is not what the model saw: a caret (about 1 by 16 points in 32 by 32, under 2%) passes, a moving
	/// picture or a changed control does not.
	static let most = 0.04
}
