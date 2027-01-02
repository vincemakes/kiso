// The bar under a window Kiso Computer Use holds (Overlay.swift draws it in its Mark): who has the window, and its keys, drawn as kiso's
// page draws its own. Words on it are plain text, never markup.
import AppKit

/// The bar, as kiso's page draws its own (.kp-bar): a white pill, Kiso's mark (an amber dot when the person has it), who has the window,
/// and its keys. Dark when the Mac is dark.
final class BarView: NSView {
	private let dot = CALayer()
	private let who = NSTextField(labelWithString: ""), note = NSTextField(labelWithString: "Kiso is waiting")
	private let stop: Key, main: Key
	private let app: String
	var holder: Overlay.Holder = .agent { didSet { lay() } }
	/// no run is going: nothing is waiting, so the note is left out
	var idle = false { didSet { lay() } }

	init(app: String, press: @escaping (String) -> Void) {
		self.app = app
		stop = Key("Stop", main: false) { press("stop") }
		main = Key("Take over", main: true) {}
		super.init(frame: .zero)
		wantsLayer = true
		layer!.cornerRadius = 19
		layer!.shadowOpacity = 0.18; layer!.shadowRadius = 12; layer!.shadowOffset = CGSize(width: 0, height: -4)
		dot.cornerRadius = 3.5
		layer!.addSublayer(dot)
		who.font = .systemFont(ofSize: 13, weight: .semibold); note.font = .systemFont(ofSize: 13)
		for v in [who, note, stop, main] as [NSView] { addSubview(v) }
		main.action = { [weak self] in press(self?.holder == .human ? "give" : "take") }
		lay()
	}
	required init?(coder: NSCoder) { nil }

	override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
	override func viewDidChangeEffectiveAppearance() { lay() }

	var fitting: CGSize { lay(); return frame.size }

	private func lay() {
		let dark = effectiveAppearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
		layer!.backgroundColor = dark ? NSColor(srgbRed: 0.165, green: 0.169, blue: 0.188, alpha: 1).cgColor : NSColor.white.cgColor
		layer!.borderWidth = 0.5
		layer!.borderColor = dark ? NSColor(white: 1, alpha: 0.14).cgColor : NSColor(srgbRed: 0.09, green: 0.1, blue: 0.15, alpha: 0.15).cgColor
		let human = holder == .human
		dot.backgroundColor = human ? NSColor(srgbRed: 0.85, green: 0.54, blue: 0.1, alpha: 1).cgColor : nil
		dot.contents = human ? nil : Mark.mark; dot.cornerRadius = human ? 3.5 : 0
		who.stringValue = human ? "You have control" : "Kiso is using \(app)"
		who.textColor = dark ? NSColor(srgbRed: 0.925, green: 0.925, blue: 0.94, alpha: 1) : NSColor(srgbRed: 0.106, green: 0.11, blue: 0.125, alpha: 1)
		note.textColor = dark ? NSColor(srgbRed: 0.635, green: 0.647, blue: 0.69, alpha: 1) : NSColor(srgbRed: 0.384, green: 0.396, blue: 0.435, alpha: 1)
		note.isHidden = !human || idle
		main.title = human ? "Return control" : "Take over"
		stop.dark = dark; main.dark = dark
		var x: CGFloat = 14
		dot.frame = human ? CGRect(x: x, y: 15.5, width: 7, height: 7) : CGRect(x: x - 2, y: 11.5, width: 15, height: 15); x += 17
		// with no run going, Stop stops nothing: a taken bar leaves it out
		stop.isHidden = human && idle
		for v in ([who] + (human && !idle ? [note] : []) + (human && idle ? [] : [stop]) + [main]) as [NSView] {
			let w = v is Key ? (v as! Key).width : ceil(v.fittingSize.width)
			v.frame = CGRect(x: x, y: v is Key ? 5 : 10, width: w, height: v is Key ? 28 : 18)
			x += w + (v is Key ? 6 : 10)
		}
		setFrameSize(CGSize(width: x - 1, height: 38))
	}
}

/// A key of the bar: a pill, the main one dark (white when the Mac is dark), the other a ring.
private final class Key: NSView {
	var action: () -> Void
	private let label = NSTextField(labelWithString: "")
	private let isMain: Bool
	var dark = false { didSet { paint() } }
	var title: String { get { label.stringValue } set { label.stringValue = newValue; paint() } }
	var width: CGFloat { ceil(label.fittingSize.width) + 24 }

	init(_ title: String, main: Bool, action: @escaping () -> Void) {
		self.action = action; isMain = main
		super.init(frame: .zero)
		wantsLayer = true; layer!.cornerRadius = 14
		label.font = .systemFont(ofSize: 13); label.stringValue = title; label.alignment = .center
		addSubview(label)
		paint()
	}
	required init?(coder: NSCoder) { nil }
	override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
	override func mouseDown(with event: NSEvent) { layer!.opacity = 0.7 }
	override func mouseUp(with event: NSEvent) {
		layer!.opacity = 1
		if bounds.contains(convert(event.locationInWindow, from: nil)) { action() }
	}
	override func layout() { label.frame = CGRect(x: 0, y: 5, width: bounds.width, height: 18) }

	private func paint() {
		let ink = NSColor(srgbRed: 0.106, green: 0.11, blue: 0.125, alpha: 1), paper = NSColor(srgbRed: 0.925, green: 0.925, blue: 0.94, alpha: 1)
		if isMain {
			layer!.backgroundColor = (dark ? NSColor.white : ink).cgColor
			label.textColor = dark ? NSColor(srgbRed: 0.09, green: 0.094, blue: 0.106, alpha: 1) : .white
			layer!.borderWidth = 0
		} else {
			layer!.backgroundColor = (dark ? NSColor(srgbRed: 0.24, green: 0.247, blue: 0.275, alpha: 1) : .white).cgColor
			label.textColor = dark ? paper : ink
			layer!.borderWidth = 0.5
			layer!.borderColor = (dark ? NSColor(white: 1, alpha: 0.14) : NSColor(srgbRed: 0.09, green: 0.1, blue: 0.15, alpha: 0.15)).cgColor
		}
		needsLayout = true
	}
}
