import UIKit
import UniformTypeIdentifiers
import UserNotifications

/// First launch: what Kiso needs, in three steps, then the camera or a paste. The code is never typed: a keyboard that composes
/// text (Pinyin, for one) changes it before it is sent.
final class PairViewController: UIViewController {
	private let status = Look.label("", size: 15, color: Look.mute)
	private let scan = Look.button("Scan the code", filled: true)
	private var busy = false

	override func viewDidLoad() {
		super.viewDidLoad()
		view.backgroundColor = Look.ground
		pasteConfiguration = UIPasteConfiguration(acceptableTypeIdentifiers: [UTType.plainText.identifier])

		let title = Look.label("Pair with your computer", size: 30, weight: .bold)
		let lead = Look.label("Kiso on your iPhone is your computer's Kiso, reached over Tailscale.", size: 17, color: Look.mute)
		let steps = UIStackView(arrangedSubviews: [
			step(1, "Turn on Tailscale on this iPhone and on your computer, with the same account."),
			step(2, "On your computer, open Kiso: Settings › Phones › Pair a phone."),
			step(3, "Scan the code it shows, here in Kiso."),
		])
		steps.axis = .vertical
		steps.spacing = 14

		scan.addAction(UIAction { [weak self] _ in self?.openScanner() }, for: .touchUpInside)
		let pasteConfig = UIPasteControl.Configuration()
		pasteConfig.displayMode = .iconAndLabel
		pasteConfig.cornerStyle = .capsule
		pasteConfig.baseBackgroundColor = Look.paper
		pasteConfig.baseForegroundColor = Look.accent
		let paste = UIPasteControl(configuration: pasteConfig)
		paste.target = self

		let stack = UIStackView(arrangedSubviews: [title, lead, steps, UIView(), scan, paste, status])
		stack.axis = .vertical
		stack.spacing = 18
		stack.setCustomSpacing(28, after: lead)
		stack.translatesAutoresizingMaskIntoConstraints = false
		view.addSubview(stack)
		let guide = view.safeAreaLayoutGuide
		NSLayoutConstraint.activate([
			stack.leadingAnchor.constraint(equalTo: guide.leadingAnchor, constant: 24),
			stack.trailingAnchor.constraint(equalTo: guide.trailingAnchor, constant: -24),
			stack.topAnchor.constraint(equalTo: guide.topAnchor, constant: 40),
			stack.bottomAnchor.constraint(equalTo: guide.bottomAnchor, constant: -16),
			paste.heightAnchor.constraint(equalToConstant: 50),
		])
	}

	private func step(_ n: Int, _ text: String) -> UIView {
		let badge = Look.label("\(n)", size: 15, weight: .semibold, color: .white)
		badge.textAlignment = .center
		badge.backgroundColor = Look.accent
		badge.layer.cornerRadius = 13
		badge.clipsToBounds = true
		badge.widthAnchor.constraint(equalToConstant: 26).isActive = true
		badge.heightAnchor.constraint(equalToConstant: 26).isActive = true
		let row = UIStackView(arrangedSubviews: [badge, Look.label(text, size: 17)])
		row.spacing = 12
		row.alignment = .firstBaseline
		return row
	}

	private func openScanner() {
		let scanner = ScannerViewController { [weak self] text in self?.received(text) }
		present(scanner, animated: true)
	}

	override func paste(itemProviders: [NSItemProvider]) {
		guard let provider = itemProviders.first(where: { $0.canLoadObject(ofClass: String.self) }) else { return }
		_ = provider.loadObject(ofClass: String.self) { [weak self] text, _ in
			DispatchQueue.main.async { if let text { self?.received(text) } }
		}
	}

	private func received(_ text: String) {
		guard !busy else { return }
		#if DEBUG
			let local = true
		#else
			let local = false
		#endif
		guard let code = PairCode(text, allowLocal: local) else {
			return say("That is not a Kiso pairing code. On your computer, open Settings › Phones › Pair a phone.")
		}
		busy = true
		say("Pairing…")
		Task { @MainActor in
			defer { busy = false }
			do {
				try await Phone.shared.pair(code)
				_ = try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge])
				(view.window?.windowScene?.delegate as? SceneDelegate)?.showRoot()
			} catch HostError.codeRefused {
				say("This code was already used or has expired. Make a new one on your computer.")
			} catch HostError.unreachable {
				say("Couldn't reach your computer. Is Tailscale on, on both?")
			} catch {
				say("Pairing failed (\(error)). Make a new code and try again.")
			}
		}
	}

	private func say(_ text: String) {
		status.text = text
		UIAccessibility.post(notification: .announcement, argument: text)
	}
}
