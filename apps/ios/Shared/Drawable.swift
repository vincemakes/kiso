import Foundation

/// ADR-0074 § 4.1: a command is shown on the lock screen, with Allow beside it, only if every character in it is drawn as itself.
/// The text is never altered: a newline turned into a space would make two commands read as one harmless line. A command that
/// fails here gets no Allow; the person opens Kiso to see it. The host applies the same rule; where the two disagree (a Unicode
/// version apart), the stricter wins, since both must pass.
enum Drawable {
	/// Long enough for most commands a person reads at a glance; the long view of a notice shows them whole.
	static let maxScalars = 160

	static func command(_ text: String) -> Bool {
		let scalars = Array(text.unicodeScalars)
		guard !scalars.isEmpty, scalars.count <= maxScalars else { return false }
		// A space at either end, or two in a row, can push the rest of a command out of sight while still being "drawn".
		if scalars.first == " " || scalars.last == " " { return false }
		var previous: Unicode.Scalar?
		for scalar in scalars {
			if scalar == " " {
				if previous == " " { return false }
			} else if !drawnAsItself(scalar) {
				return false
			}
			previous = scalar
		}
		return true
	}

	/// Right-to-left letters and digits (Hebrew, Arabic, Syriac, Thaana, NKo and the rest, with their presentation forms): with no
	/// format character at all they reorder the text around them on screen, so what is read is not what runs. The same blocks as the
	/// host's.
	static let rightToLeft: [ClosedRange<UInt32>] = [0x0590 ... 0x08FF, 0xFB1D ... 0xFDFF, 0xFE70 ... 0xFEFF, 0x10800 ... 0x10FFF, 0x1E800 ... 0x1EFFF]

	private static func drawnAsItself(_ scalar: Unicode.Scalar) -> Bool {
		if rightToLeft.contains(where: { $0.contains(scalar.value) }) { return false }
		switch scalar.properties.generalCategory {
		// Cc: newlines, tabs, escapes. Cf: the bidirectional controls, zero-width characters, tag characters.
		// Cn, Co, Cs: nothing a font is known to draw. Zl, Zp, Zs: separators other than U+0020, which is handled above.
		// Mn, Me: marks that change the character before them, variation selectors among them.
		case .control, .format, .unassigned, .privateUse, .surrogate, .lineSeparator, .paragraphSeparator, .spaceSeparator,
		     .nonspacingMark, .enclosingMark:
			return false
		default:
			return true
		}
	}
}
