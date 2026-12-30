import UIKit

/// kiso web's colours (`apps/web/src/renderer/styles/tokens.css`), so the few native screens sit beside its page unnoticed.
enum Look {
	static let ground = pair(0xE9ECF1, 0x18191D)
	static let paper = pair(0xFFFFFF, 0x212226)
	static let ink = pair(0x1B1C20, 0xECECF0)
	static let mute = pair(0x62656F, 0xA2A5B0)
	static let accent = pair(0x2F6BFF, 0x6B98FF)
	static let red = pair(0xB83232, 0xF08A84)

	private static func pair(_ light: UInt32, _ dark: UInt32) -> UIColor {
		UIColor { $0.userInterfaceStyle == .dark ? rgb(dark) : rgb(light) }
	}

	private static func rgb(_ hex: UInt32) -> UIColor {
		UIColor(red: CGFloat(hex >> 16 & 0xFF) / 255, green: CGFloat(hex >> 8 & 0xFF) / 255, blue: CGFloat(hex & 0xFF) / 255, alpha: 1)
	}

	static func label(_ text: String, size: CGFloat, weight: UIFont.Weight = .regular, color: UIColor = ink) -> UILabel {
		let label = UILabel()
		label.text = text
		label.font = .systemFont(ofSize: size, weight: weight)
		label.adjustsFontForContentSizeCategory = true
		label.textColor = color
		label.numberOfLines = 0
		return label
	}

	static func button(_ title: String, filled: Bool) -> UIButton {
		var config: UIButton.Configuration = filled ? .filled() : .gray()
		config.title = title
		config.cornerStyle = .capsule
		config.buttonSize = .large
		if filled { config.baseBackgroundColor = accent }
		return UIButton(configuration: config)
	}
}
