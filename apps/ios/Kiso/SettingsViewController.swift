import UIKit
import UserNotifications

/// Whether iOS lets Kiso show notices. The device token, and so the relay row, comes whatever the answer, so a phone that was
/// never asked, or said no, is sent notices it never shows: Settings says so and offers the one way on.
enum NoticePermission: Equatable {
	case notAsked, refused, allowed

	init(_ status: UNAuthorizationStatus) {
		switch status {
		case .notDetermined: self = .notAsked
		case .denied: self = .refused
		default: self = .allowed // authorized, provisional, ephemeral
		}
	}
}

/// The app's own settings, as in the approved picture: the paired computers (one in use), which notices come, and this phone.
final class SettingsViewController: UIViewController {
	private let stack = UIStackView()
	private var previews: UNShowPreviewsSetting = .whenAuthenticated
	private var permission: NoticePermission = .allowed

	init() {
		super.init(nibName: nil, bundle: nil)
		modalPresentationStyle = .fullScreen
	}

	@available(*, unavailable)
	required init?(coder: NSCoder) { fatalError() }

	override func viewDidLoad() {
		super.viewDidLoad()
		Look.pin(WashView(), in: view)
		let scroll = UIScrollView()
		scroll.alwaysBounceVertical = true
		Look.pin(scroll, in: view)
		stack.axis = .vertical
		stack.translatesAutoresizingMaskIntoConstraints = false
		scroll.addSubview(stack)
		let back = GlassView.key("chevron.left", label: "Back") { [weak self] in self?.dismiss(animated: true) }
		let title = Look.label("Settings", size: 17, weight: .semibold)
		title.textAlignment = .center
		for v in [title, back] as [UIView] {
			v.translatesAutoresizingMaskIntoConstraints = false
			view.addSubview(v)
		}
		let guide = view.safeAreaLayoutGuide
		NSLayoutConstraint.activate([
			back.topAnchor.constraint(equalTo: guide.topAnchor, constant: 12),
			back.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 14),
			title.centerYAnchor.constraint(equalTo: back.centerYAnchor),
			title.centerXAnchor.constraint(equalTo: view.centerXAnchor),
			stack.topAnchor.constraint(equalTo: scroll.contentLayoutGuide.topAnchor, constant: 64),
			stack.bottomAnchor.constraint(equalTo: scroll.contentLayoutGuide.bottomAnchor, constant: -24),
			stack.leadingAnchor.constraint(equalTo: scroll.frameLayoutGuide.leadingAnchor, constant: 16),
			stack.trailingAnchor.constraint(equalTo: scroll.frameLayoutGuide.trailingAnchor, constant: -16),
		])
		build()
		readNotices()
		// a choice made in iOS Settings is read again when Kiso comes back
		NotificationCenter.default.addObserver(self, selector: #selector(readNotices), name: UIApplication.willEnterForegroundNotification, object: nil)
	}

	@objc private func readNotices() {
		Task { @MainActor in
			let settings = await UNUserNotificationCenter.current().notificationSettings()
			previews = settings.showPreviewsSetting
			permission = NoticePermission(settings.authorizationStatus)
			build()
		}
	}

	private func build() {
		stack.arrangedSubviews.forEach { $0.removeFromSuperview() }
		let phone = Phone.shared
		let current = phone.computer

		var computers: [UIView] = phone.computers.map { computer in
			let inUse = computer.deviceId == current?.deviceId
			let status: String
			if inUse, Phone.shared.unanswered.contains(computer.deviceId) {
				status = ["Can't reach it", computer.reached.map { "last answered \(RelativeDateTimeFormatter().localizedString(for: $0, relativeTo: Date()))" }].compactMap { $0 }.joined(separator: " · ")
			} else if inUse {
				status = ["Connected", computer.version.map { "kiso \($0)" }].compactMap { $0 }.joined(separator: " · ")
			} else if let reached = computer.reached {
				status = "Last answered \(RelativeDateTimeFormatter().localizedString(for: reached, relativeTo: Date()))"
			} else {
				status = computer.origin.host ?? ""
			}
			let trailing = inUse ? Look.label("In use", size: 15, color: Look.accent) : Look.label("›", size: 20, color: Look.mute)
			return row(tile: true, computer.name, status, trailing: trailing, dot: inUse && !Phone.shared.unanswered.contains(computer.deviceId)) { [weak self] in self?.choose(computer) }
		}
		computers.append(row("Pair another computer", color: Look.accent) { [weak self] in
			self?.present(PairViewController(adding: true), animated: true)
		})
		group("Computers", computers)

		if let current {
			let approval = toggle(current.noticeApproval) { [weak self] on in self?.notices(current, approval: on, done: nil) }
			let done = toggle(current.noticeDone) { [weak self] on in self?.notices(current, approval: nil, done: on) }
			// what cannot arrive is not drawn as on: greyed, the choice kept for when iOS allows notifications
			approval.isEnabled = permission == .allowed
			done.isEnabled = permission == .allowed
			var foot: String
			if Flags.allowOnNotice {
				foot = "Commands are sealed so only this phone can read them. A command too long, or that looks like a secret, offers Open "
					+ "instead of Allow."
				if previews == .always {
					foot += "\n\nYour lock screen shows notice text, so commands Kiso asks about are visible there (iOS Settings › Notifications › Show Previews)."
				}
			} else {
				// the notice says only that Kiso wants to run a command: nothing of it is on the lock screen
				foot = "Notices are sealed so only this phone can read them. Open Kiso to see a command and allow it."
			}
			var rows: [UIView] = []
			switch permission {
			case .notAsked:
				rows.append(row("Turn on notifications", "Kiso can't show notifications until you allow them", color: Look.accent) { [weak self] in
					Task { @MainActor in
						_ = try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge])
						self?.readNotices()
					}
				})
			case .refused:
				rows.append(row("Notifications are off for Kiso", "Turn them on in iOS Settings",
				                trailing: Look.label("Open Settings", size: 15, color: Look.accent)) {
					if let url = URL(string: UIApplication.openNotificationSettingsURLString) { UIApplication.shared.open(url) }
				})
			case .allowed: break
			}
			group("Notifications", rows + [
				row("When Kiso waits for you", trailing: approval),
				row("When a conversation finishes", trailing: done),
			] + (Flags.allowOnNotice ? [row("Allow and Deny on the notice", trailing: allowed())] : []), foot: foot)
		}

		let faceID = toggle(phone.faceIDToOpen) { on in Phone.shared.faceIDToOpen = on }
		var mine: [UIView] = [row("Face ID to open Kiso", trailing: faceID)]
		if let current {
			mine.append(row("Sign this phone out of \(current.name)", color: Look.red) { [weak self] in self?.signOut(current) })
		}
		let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "?"
		group("This phone", mine, foot: "Kiso for iPhone \(version) · Signing out here or on the computer takes effect at once.")
	}

	// MARK: pieces

	private func group(_ title: String, _ rows: [UIView], foot: String? = nil) {
		let header = Look.label(title.uppercased(), size: 13, color: Look.mute)
		let wrap = UIStackView(arrangedSubviews: [header])
		wrap.isLayoutMarginsRelativeArrangement = true
		wrap.layoutMargins = UIEdgeInsets(top: 18, left: 18, bottom: 7, right: 18)
		stack.addArrangedSubview(wrap)
		let card = CardView(CardView.rows(rows), inset: .zero)
		card.layer.shadowOpacity = 0
		card.clipsToBounds = true
		stack.addArrangedSubview(card)
		if let foot {
			let words = Look.label(foot, size: 13, color: Look.mute)
			let footWrap = UIStackView(arrangedSubviews: [words])
			footWrap.isLayoutMarginsRelativeArrangement = true
			footWrap.layoutMargins = UIEdgeInsets(top: 7, left: 18, bottom: 0, right: 18)
			stack.addArrangedSubview(footWrap)
		}
	}

	private func row(tile: Bool = false, _ text: String, _ detail: String? = nil, color: UIColor = Look.ink, trailing: UIView? = nil,
	                 dot: Bool = false, action: (() -> Void)? = nil) -> UIView {
		let words = UIStackView(arrangedSubviews: [Look.label(text, size: 17, color: color)])
		words.axis = .vertical
		if let detail {
			let line = Look.label(dot ? "● \(detail)" : detail, size: 13, color: Look.mute)
			if dot, let range = line.text?.range(of: "●") {
				let styled = NSMutableAttributedString(string: line.text ?? "")
				styled.addAttribute(.foregroundColor, value: Look.green, range: NSRange(range, in: line.text ?? ""))
				line.attributedText = styled
			}
			words.addArrangedSubview(line)
		}
		var parts: [UIView] = []
		if tile { parts.append(Look.computerTile(34)) }
		parts.append(words)
		if let trailing {
			trailing.setContentHuggingPriority(.required, for: .horizontal)
			parts.append(trailing)
		}
		let line = UIStackView(arrangedSubviews: parts)
		line.spacing = 12
		line.alignment = .center
		line.isLayoutMarginsRelativeArrangement = true
		line.layoutMargins = UIEdgeInsets(top: 10, left: 16, bottom: 10, right: 16)
		line.heightAnchor.constraint(greaterThanOrEqualToConstant: 52).isActive = true
		guard let action else { return line }
		let button = UIControl()
		Look.pin(line, in: button)
		line.isUserInteractionEnabled = false
		button.accessibilityLabel = text
		button.accessibilityTraits = .button
		button.isAccessibilityElement = true
		button.addAction(UIAction { _ in action() }, for: .touchUpInside)
		return button
	}

	/** Allow and Deny on the notice: shown with the feature only, set by the build. */
	private func allowed() -> UISwitch {
		let allow = toggle(true) { _ in }
		allow.isEnabled = false
		return allow
	}

	private func toggle(_ on: Bool, _ changed: @escaping (Bool) -> Void) -> UISwitch {
		let toggle = UISwitch()
		toggle.isOn = on
		toggle.addAction(UIAction { _ in changed(toggle.isOn) }, for: .valueChanged)
		return toggle
	}

	// MARK: what the rows do

	private func choose(_ computer: Computer) {
		guard computer.deviceId != Phone.shared.computer?.deviceId else { return }
		Phone.shared.use(computer.deviceId)
		let scene = view.window?.windowScene?.delegate as? SceneDelegate
		dismiss(animated: true) { scene?.showRoot() }
	}

	private func notices(_ computer: Computer, approval: Bool?, done: Bool?) {
		Task { @MainActor in
			do {
				try await Phone.shared.setNotices(computer, approval: approval ?? computer.noticeApproval, done: done ?? computer.noticeDone)
			} catch {
				let alert = UIAlertController(title: "Couldn't tell \(computer.name)", message: "Your choice is kept as it was. Try again when the computer can be reached.", preferredStyle: .alert)
				alert.addAction(UIAlertAction(title: "OK", style: .default))
				present(alert, animated: true)
			}
			build()
		}
	}

	private func signOut(_ computer: Computer) {
		let ask = UIAlertController(title: "Sign out of \(computer.name)?", message: "To use it here again, pair this phone again.", preferredStyle: .actionSheet)
		ask.addAction(UIAlertAction(title: "Sign out", style: .destructive) { [weak self] _ in
			Task { @MainActor in
				await Phone.shared.signOut(computer)
				let scene = self?.view.window?.windowScene?.delegate as? SceneDelegate
				self?.dismiss(animated: true) { scene?.showRoot() }
			}
		})
		ask.addAction(UIAlertAction(title: "Cancel", style: .cancel))
		present(ask, animated: true)
	}
}
