import UIKit

/// The computer cannot be reached, turned this phone away, or the phone is locked. Tries again by itself every few seconds.
final class DownView: UIView {
	enum Why { case unreachable, turnedAway, locked }

	var onRetry: (() -> Void)?
	var onSettings: (() -> Void)?

	private let name = Look.label("", size: 17, weight: .semibold)
	private let title = Look.label("", size: 24, weight: .bold)
	private let when = Look.label("", size: 15, color: Look.mute)
	private let reasons = UIStackView()
	private let other = Look.button("Settings", primary: false)
	private var timer: Timer?
	private var left = 0
	private var reached: Date?

	override init(frame: CGRect) {
		super.init(frame: frame)
		Look.pin(WashView(), in: self)

		let dot = UIView()
		dot.backgroundColor = Look.rgb(0x9AA0AA)
		dot.layer.cornerRadius = 4
		dot.widthAnchor.constraint(equalToConstant: 8).isActive = true
		dot.heightAnchor.constraint(equalToConstant: 8).isActive = true
		let capsule = UIStackView(arrangedSubviews: [dot, name])
		capsule.spacing = 10
		capsule.alignment = .center
		let top = UIStackView(arrangedSubviews: [GlassView(capsule, round: false), UIView(),
		                                         GlassView.key("gearshape", label: "Settings") { [weak self] in self?.onSettings?() }])
		top.alignment = .center

		let icon = UIImageView(image: UIImage(systemName: "desktopcomputer", withConfiguration: UIImage.SymbolConfiguration(pointSize: 36, weight: .light)))
		icon.tintColor = Look.mute
		icon.contentMode = .center
		title.textAlignment = .center
		when.textAlignment = .center
		reasons.axis = .vertical
		let retry = Look.button("Try again", primary: true)
		retry.addAction(UIAction { [weak self] _ in self?.onRetry?() }, for: .touchUpInside)
		other.addAction(UIAction { [weak self] _ in self?.onSettings?() }, for: .touchUpInside)
		let buttons = UIStackView(arrangedSubviews: [retry, other])
		buttons.axis = .vertical
		buttons.spacing = 6

		let middle = UIStackView(arrangedSubviews: [icon, title, when, CardView(reasons, inset: UIEdgeInsets(top: 4, left: 18, bottom: 4, right: 18))])
		middle.axis = .vertical
		middle.spacing = 6
		middle.setCustomSpacing(18, after: icon)
		middle.setCustomSpacing(28, after: when)

		for v in [top, middle, buttons] as [UIView] {
			v.translatesAutoresizingMaskIntoConstraints = false
			addSubview(v)
		}
		let guide = safeAreaLayoutGuide
		NSLayoutConstraint.activate([
			top.topAnchor.constraint(equalTo: guide.topAnchor, constant: 12),
			top.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 14),
			top.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -14),
			middle.topAnchor.constraint(equalTo: top.bottomAnchor, constant: 64),
			middle.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 32),
			middle.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -32),
			buttons.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 32),
			buttons.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -32),
			buttons.bottomAnchor.constraint(equalTo: guide.bottomAnchor, constant: -8),
			buttons.topAnchor.constraint(greaterThanOrEqualTo: middle.bottomAnchor, constant: 16),
		])
	}

	@available(*, unavailable)
	required init?(coder: NSCoder) { fatalError() }

	func show(computer: Computer, why: Why, others: Bool) {
		name.text = computer.name
		reached = computer.reached
		other.configuration?.title = others ? "Choose another computer" : "Settings"
		reasons.arrangedSubviews.forEach { $0.removeFromSuperview() }
		let items: [(String, String)]
		switch why {
		case .unreachable:
			title.text = "Can't reach \(computer.name)"
			items = [
				("Is the computer awake?", "A sleeping computer answers nobody. On power, macOS can be set to stay awake."),
				("Is Tailscale on, on this phone?", "An iPhone runs one VPN at a time; another one turns Tailscale off."),
				("Is Kiso open on the computer?", "The app, or kiso web --remote."),
			]
		case .turnedAway:
			title.text = "\(computer.name) turned this phone away"
			items = [
				("Same Tailscale account?", "The computer lets in only the account it was set up with."),
				("Started for phones?", "The app, or kiso web --remote, which listens on the Tailscale address."),
				("Still paired?", "This phone stays paired; nothing was deleted here."),
			]
		case .locked:
			title.text = "Unlock your iPhone"
			items = [("Kiso keeps its key while the phone is locked", "Unlock it, and Kiso opens \(computer.name) again.")]
		}
		for (i, item) in items.enumerated() {
			let number = Look.label(items.count > 1 ? "\(i + 1)" : "", size: 15, color: Look.ink2)
			number.setContentHuggingPriority(.required, for: .horizontal)
			let words = Look.rich("**\(item.0)**\n\(item.1)", size: 15, color: Look.ink2)
			let row = UIStackView(arrangedSubviews: [number, words])
			row.spacing = 12
			row.alignment = .firstBaseline
			row.isLayoutMarginsRelativeArrangement = true
			row.layoutMargins = UIEdgeInsets(top: 13, left: 0, bottom: 13, right: 0)
			if i > 0 {
				let hair = UIView()
				hair.backgroundColor = Look.line
				hair.heightAnchor.constraint(equalToConstant: 0.5).isActive = true
				reasons.addArrangedSubview(hair)
			}
			reasons.addArrangedSubview(row)
		}
		isHidden = false
		left = 9
		tick()
		timer?.invalidate()
		timer = Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [weak self] _ in MainActor.assumeIsolated { self?.tick() } }
	}

	func stop() {
		timer?.invalidate()
		timer = nil
		isHidden = true
	}

	private func tick() {
		left -= 1
		if left <= 0 {
			timer?.invalidate()
			onRetry?()
			return
		}
		var parts: [String] = []
		if let reached {
			let ago = RelativeDateTimeFormatter()
			ago.unitsStyle = .short
			parts.append("Last answered \(ago.localizedString(for: reached, relativeTo: Date()))")
		}
		parts.append("Trying again in \(left) s")
		when.text = parts.joined(separator: " · ")
	}
}
