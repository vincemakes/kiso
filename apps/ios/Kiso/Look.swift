import UIKit

/// kiso web's colours and materials (`apps/web/src/renderer/styles/tokens.css`), so the few native screens sit beside its page
/// unnoticed: the tinted wash, glass keys, raised cards, ink buttons. As in the approved pictures (kiso-doc ios-2026-12-30).
enum Look {
	static let paper = pair(0xFBFBFD, 0x1E1F23)
	static let raise = pair(0xFFFFFF, 0x2A2B30)
	static let ink = pair(0x1B1C20, 0xECECF0)
	static let ink2 = pair(0x4C4E56, 0xC3C5CD)
	static let mute = pair(0x62656F, 0xA2A5B0)
	static let accent = pair(0x2F6FE0, 0x6EA2FF)
	static let red = pair(0xE5484D, 0xE5484D)
	static let green = rgb(0x1FA35A)
	static let numberWell = pair(0xECEEF3, 0x3A3B41)
	static let line = UIColor { $0.userInterfaceStyle == .dark ? UIColor(white: 1, alpha: 0.08) : UIColor(red: 22 / 255, green: 26 / 255, blue: 38 / 255, alpha: 0.085) }

	static func pair(_ light: UInt32, _ dark: UInt32) -> UIColor {
		UIColor { $0.userInterfaceStyle == .dark ? rgb(dark) : rgb(light) }
	}

	static func rgb(_ hex: UInt32, _ alpha: CGFloat = 1) -> UIColor {
		UIColor(red: CGFloat(hex >> 16 & 0xFF) / 255, green: CGFloat(hex >> 8 & 0xFF) / 255, blue: CGFloat(hex & 0xFF) / 255, alpha: alpha)
	}

	static func label(_ text: String, size: CGFloat, weight: UIFont.Weight = .regular, color: UIColor = ink) -> UILabel {
		let label = UILabel()
		label.text = text
		label.font = UIFontMetrics.default.scaledFont(for: .systemFont(ofSize: size, weight: weight))
		label.adjustsFontForContentSizeCategory = true
		label.textColor = color
		label.numberOfLines = 0
		return label
	}

	/// Words with some parts in semibold: `**Settings › Devices**`.
	static func rich(_ text: String, size: CGFloat, color: UIColor = ink) -> UILabel {
		let label = Look.label("", size: size, color: color)
		let out = NSMutableAttributedString()
		for (i, part) in text.components(separatedBy: "**").enumerated() {
			let weight: UIFont.Weight = i % 2 == 1 ? .semibold : .regular
			out.append(NSAttributedString(string: part, attributes: [.font: UIFontMetrics.default.scaledFont(for: .systemFont(ofSize: size, weight: weight))]))
		}
		label.attributedText = out
		return label
	}

	/// The page's own buttons: ink with paper words, or words alone.
	static func button(_ title: String, primary: Bool) -> UIButton {
		var config: UIButton.Configuration = primary ? .filled() : .plain()
		config.title = title
		config.cornerStyle = .capsule
		config.titleTextAttributesTransformer = UIConfigurationTextAttributesTransformer { attributes in
			var a = attributes
			a.font = UIFontMetrics.default.scaledFont(for: .systemFont(ofSize: 17, weight: .semibold))
			return a
		}
		config.baseBackgroundColor = ink
		config.baseForegroundColor = primary ? pair(0xFFFFFF, 0x1B1C20) : ink
		let button = UIButton(configuration: config)
		button.heightAnchor.constraint(greaterThanOrEqualToConstant: 52).isActive = true
		return button
	}

	/// A computer in a small rounded square, as in Settings and the paired card.
	static func computerTile(_ side: CGFloat) -> UIView {
		let tile = UIView()
		tile.backgroundColor = pair(0xEEF0F5, 0x36373D)
		tile.layer.cornerRadius = side * 0.28
		let icon = UIImageView(image: UIImage(systemName: "desktopcomputer"))
		icon.tintColor = ink
		icon.contentMode = .scaleAspectFit
		icon.translatesAutoresizingMaskIntoConstraints = false
		tile.addSubview(icon)
		tile.translatesAutoresizingMaskIntoConstraints = false
		NSLayoutConstraint.activate([
			tile.widthAnchor.constraint(equalToConstant: side), tile.heightAnchor.constraint(equalToConstant: side),
			icon.centerXAnchor.constraint(equalTo: tile.centerXAnchor), icon.centerYAnchor.constraint(equalTo: tile.centerYAnchor),
			icon.widthAnchor.constraint(equalToConstant: side * 0.52),
		])
		return tile
	}

	static func pin(_ view: UIView, in parent: UIView) {
		view.translatesAutoresizingMaskIntoConstraints = false
		parent.addSubview(view)
		NSLayoutConstraint.activate([
			view.leadingAnchor.constraint(equalTo: parent.leadingAnchor), view.trailingAnchor.constraint(equalTo: parent.trailingAnchor),
			view.topAnchor.constraint(equalTo: parent.topAnchor), view.bottomAnchor.constraint(equalTo: parent.bottomAnchor),
		])
	}
}

/// `--wash-s`: a blue glow at the top left and a warm one at the bottom right, over paper.
final class WashView: UIView {
	private let blue = CAGradientLayer(), warm = CAGradientLayer()

	override init(frame: CGRect) {
		super.init(frame: frame)
		backgroundColor = Look.paper
		for g in [blue, warm] {
			g.type = .radial
			g.locations = [0, 0.8]
			layer.addSublayer(g)
		}
		registerForTraitChanges([UITraitUserInterfaceStyle.self]) { (self: WashView, _: UITraitCollection) in self.paint() }
		paint()
	}

	@available(*, unavailable)
	required init?(coder: NSCoder) { fatalError() }

	private func paint() {
		let dark = traitCollection.userInterfaceStyle == .dark
		// each colour fades to itself at alpha 0: UIColor.clear is black at alpha 0, and fading to it greys the light screens
		let blueColor = dark ? Look.rgb(0x5474B2, 0.34) : Look.rgb(0x92B0E8, 0.42), warmColor = dark ? Look.rgb(0xA86C50, 0.28) : Look.rgb(0xEEBEA4, 0.4)
		blue.colors = [blueColor.cgColor, blueColor.withAlphaComponent(0).cgColor]
		warm.colors = [warmColor.cgColor, warmColor.withAlphaComponent(0).cgColor]
	}

	override func layoutSubviews() {
		super.layoutSubviews()
		let w = max(bounds.width, 1), h = max(bounds.height, 1)
		for g in [blue, warm] { g.frame = bounds }
		blue.startPoint = CGPoint(x: 0.04, y: 0.06)
		blue.endPoint = CGPoint(x: 0.04 + 460 / w, y: 0.06 + 420 / h)
		warm.startPoint = CGPoint(x: 0.98, y: 0.96)
		warm.endPoint = CGPoint(x: 0.98 + 460 / w, y: 0.96 + 460 / h)
	}
}

/// A raised card: `--raise`, a hairline, a soft shadow.
final class CardView: UIView {
	init(_ content: UIView, inset: UIEdgeInsets = UIEdgeInsets(top: 6, left: 18, bottom: 6, right: 18)) {
		super.init(frame: .zero)
		backgroundColor = Look.raise
		layer.cornerRadius = 22
		layer.cornerCurve = .continuous
		layer.borderWidth = 0.5
		layer.shadowOffset = CGSize(width: 0, height: 6)
		layer.shadowRadius = 10
		content.translatesAutoresizingMaskIntoConstraints = false
		addSubview(content)
		NSLayoutConstraint.activate([
			content.leadingAnchor.constraint(equalTo: leadingAnchor, constant: inset.left),
			content.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -inset.right),
			content.topAnchor.constraint(equalTo: topAnchor, constant: inset.top),
			content.bottomAnchor.constraint(equalTo: bottomAnchor, constant: -inset.bottom),
		])
		registerForTraitChanges([UITraitUserInterfaceStyle.self]) { (self: CardView, _: UITraitCollection) in self.paint() }
		paint()
	}

	@available(*, unavailable)
	required init?(coder: NSCoder) { fatalError() }

	private func paint() {
		let dark = traitCollection.userInterfaceStyle == .dark
		layer.borderColor = Look.line.resolvedColor(with: traitCollection).cgColor
		layer.shadowColor = UIColor.black.cgColor
		layer.shadowOpacity = dark ? 0.25 : 0.06
	}

	/// Rows one under another, a hairline between each.
	static func rows(_ views: [UIView]) -> UIStackView {
		let stack = UIStackView()
		stack.axis = .vertical
		for (i, v) in views.enumerated() {
			if i > 0 {
				let hair = UIView()
				hair.backgroundColor = Look.line
				hair.heightAnchor.constraint(equalToConstant: 0.5).isActive = true
				stack.addArrangedSubview(hair)
			}
			stack.addArrangedSubview(v)
		}
		return stack
	}
}

/// The page's floating glass: a round key or a capsule with words.
final class GlassView: UIView {
	init(_ content: UIView, round: Bool) {
		super.init(frame: .zero)
		let blur = UIVisualEffectView(effect: UIBlurEffect(style: .systemUltraThinMaterial))
		blur.layer.cornerRadius = 22
		blur.clipsToBounds = true
		let tint = UIView()
		tint.backgroundColor = UIColor { $0.userInterfaceStyle == .dark ? UIColor(white: 1, alpha: 0.12) : UIColor(white: 1, alpha: 0.72) }
		tint.isUserInteractionEnabled = false
		Look.pin(blur, in: self)
		Look.pin(tint, in: blur.contentView)
		tint.layer.cornerRadius = 22
		layer.cornerRadius = 22
		layer.borderWidth = 0.5
		layer.shadowColor = UIColor.black.cgColor
		layer.shadowOffset = CGSize(width: 0, height: 4)
		layer.shadowRadius = 7
		content.translatesAutoresizingMaskIntoConstraints = false
		blur.contentView.addSubview(content)
		heightAnchor.constraint(equalToConstant: 44).isActive = true
		if round { widthAnchor.constraint(equalToConstant: 44).isActive = true }
		NSLayoutConstraint.activate([
			content.centerYAnchor.constraint(equalTo: centerYAnchor),
			round ? content.centerXAnchor.constraint(equalTo: centerXAnchor) : content.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 18),
		])
		if !round { content.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -18).isActive = true }
		registerForTraitChanges([UITraitUserInterfaceStyle.self]) { (self: GlassView, _: UITraitCollection) in self.paint() }
		paint()
	}

	@available(*, unavailable)
	required init?(coder: NSCoder) { fatalError() }

	private func paint() {
		let dark = traitCollection.userInterfaceStyle == .dark
		layer.borderColor = (dark ? UIColor(white: 1, alpha: 0.12) : Look.rgb(0x161A26, 0.1)).cgColor
		layer.shadowOpacity = dark ? 0.3 : 0.09
	}

	/// A round glass key holding a symbol, that does `action` when pressed.
	static func key(_ symbol: String, label: String, action: @escaping () -> Void) -> UIView {
		let button = UIButton(type: .system)
		button.setImage(UIImage(systemName: symbol, withConfiguration: UIImage.SymbolConfiguration(pointSize: 17, weight: .semibold)), for: .normal)
		button.tintColor = Look.ink
		button.accessibilityLabel = label
		button.addAction(UIAction { _ in action() }, for: .touchUpInside)
		let glass = GlassView(button, round: true)
		button.widthAnchor.constraint(equalToConstant: 44).isActive = true
		button.heightAnchor.constraint(equalToConstant: 44).isActive = true
		return glass
	}
}

/// Kiso's mark (apps/web/resources/favicon.svg): the rounded four-lobed shape with a star cut out, in its blue-violet-orange.
final class KisoMark: UIView {
	private static let path = "M50 13C57.5 13 65.5 2 79.5 2C90.5 2 98 9.5 98 20.5C98 34.5 87 42.5 87 50C87 57.5 98 65.5 98 79.5C98 90.5 90.5 98 79.5 98C65.5 98 57.5 87 50 87C42.5 87 34.5 98 20.5 98C9.5 98 2 90.5 2 79.5C2 65.5 13 57.5 13 50C13 42.5 2 34.5 2 20.5C2 9.5 9.5 2 20.5 2C34.5 2 42.5 13 50 13ZM50 19C51.2 38.5 61.5 48.8 81 50C61.5 51.2 51.2 61.5 50 81C48.8 61.5 38.5 51.2 19 50C38.5 48.8 48.8 38.5 50 19Z"
	private let gradient = CAGradientLayer(), shape = CAShapeLayer()

	init() {
		super.init(frame: .zero)
		gradient.colors = [Look.rgb(0x6A9BF6).cgColor, Look.rgb(0xA593DF).cgColor, Look.rgb(0xF79A6C).cgColor]
		gradient.startPoint = CGPoint(x: 0.08, y: 0.08)
		gradient.endPoint = CGPoint(x: 0.92, y: 0.92)
		shape.fillRule = .evenOdd
		gradient.mask = shape
		layer.addSublayer(gradient)
	}

	@available(*, unavailable)
	required init?(coder: NSCoder) { fatalError() }

	override func layoutSubviews() {
		super.layoutSubviews()
		gradient.frame = bounds
		shape.path = Self.draw(Self.path, scale: min(bounds.width, bounds.height) / 100)
	}

	/// The SVG path's M, C and Z, which is all the mark uses.
	static func draw(_ d: String, scale: CGFloat) -> CGPath {
		let path = CGMutablePath()
		var numbers: [CGFloat] = [], command: Character = "M"
		func flush() {
			let p = numbers.map { $0 * scale }
			if command == "M", p.count == 2 { path.move(to: CGPoint(x: p[0], y: p[1])) }
			if command == "C" { for i in stride(from: 0, to: p.count - 5, by: 6) { path.addCurve(to: CGPoint(x: p[i + 4], y: p[i + 5]), control1: CGPoint(x: p[i], y: p[i + 1]), control2: CGPoint(x: p[i + 2], y: p[i + 3])) } }
			numbers = []
		}
		var token = ""
		for ch in d + " " {
			if ch.isNumber || ch == "." || (ch == "-" && token.isEmpty) { token.append(ch); continue }
			if let n = Double(token) { numbers.append(CGFloat(n)) }
			token = ""
			if "MCZ".contains(ch) { flush(); command = ch; if ch == "Z" { path.closeSubpath() } }
		}
		flush()
		return path
	}
}
