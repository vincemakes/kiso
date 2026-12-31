import UIKit
import UniformTypeIdentifiers
import UserNotifications

/// First launch, or Settings › Pair another computer: what Kiso needs, in three steps, then the camera or a paste. The code is
/// never typed: a keyboard that composes text (Pinyin, for one) changes it before it is sent.
final class PairViewController: UIViewController {
	private let status = Look.label("The code works once, for two minutes.", size: 13, color: Look.mute)
	private var busy = false
	/// shown from Settings, to add a computer: it can be closed, and pairing ends by closing it
	private let adding: Bool

	/// `signedOutBy`: the computer that signed this phone out, so the screen says why it is back here
	init(adding: Bool = false, signedOutBy: String? = nil) {
		self.adding = adding
		super.init(nibName: nil, bundle: nil)
		if let signedOutBy { status.text = Self.signedOut(by: signedOutBy) }
	}

	static func signedOut(by computer: String) -> String { "\(computer) signed this phone out. Pair it again to use Kiso here." }

	@available(*, unavailable)
	required init?(coder: NSCoder) { fatalError() }

	override func viewDidLoad() {
		super.viewDidLoad()
		Look.pin(WashView(), in: view)
		pasteConfiguration = UIPasteConfiguration(acceptableTypeIdentifiers: [UTType.plainText.identifier])

		let title = Look.label(adding ? "Pair another computer" : "Use Kiso on your computer from this phone", size: 32, weight: .bold)
		let lead = Look.label("Your conversations stay on your computer. This app opens them here and tells you when Kiso waits for you.",
		                      size: 17, color: Look.ink2)
		let steps = CardView(CardView.rows([
			step(1, "Put **Tailscale** on this phone and your computer, signed in to the same account."),
			step(2, "On your computer, open Kiso: **Settings › Devices › Pair a phone**."),
			step(3, "Scan the code it shows."),
		]))
		status.textAlignment = .center

		let scan = Look.button("Scan the code", primary: true)
		scan.addAction(UIAction { [weak self] _ in self?.openScanner() }, for: .touchUpInside)
		let how = Look.button("How it works", primary: false)
		how.addAction(UIAction { [weak self] _ in self?.explain() }, for: .touchUpInside)
		// the code copied on the computer and pasted here, for when the camera is not allowed; no paste prompt
		let pasteConfig = UIPasteControl.Configuration()
		pasteConfig.displayMode = .iconAndLabel
		pasteConfig.cornerStyle = .capsule
		// the control insists on a solid, legible fill; the page's quiet key colour
		pasteConfig.baseBackgroundColor = Look.numberWell
		pasteConfig.baseForegroundColor = Look.ink
		let paste = UIPasteControl(configuration: pasteConfig)
		paste.target = self
		let second = UIStackView(arrangedSubviews: [how, paste])
		second.distribution = .fillEqually

		let foot = UIStackView(arrangedSubviews: [status, scan, second])
		foot.axis = .vertical
		foot.spacing = 6
		foot.setCustomSpacing(12, after: status)
		let head = UIStackView(arrangedSubviews: [title, lead, steps])
		head.axis = .vertical
		head.spacing = 14
		head.setCustomSpacing(28, after: lead)

		for v in [head, foot] as [UIView] {
			v.translatesAutoresizingMaskIntoConstraints = false
			view.addSubview(v)
		}
		let guide = view.safeAreaLayoutGuide
		NSLayoutConstraint.activate([
			head.topAnchor.constraint(equalTo: guide.topAnchor, constant: adding ? 60 : 88),
			head.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 28),
			head.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -28),
			foot.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 28),
			foot.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -28),
			foot.bottomAnchor.constraint(equalTo: guide.bottomAnchor, constant: -8),
			foot.topAnchor.constraint(greaterThanOrEqualTo: head.bottomAnchor, constant: 16),
			paste.heightAnchor.constraint(equalToConstant: 52),
		])
		if adding {
			let close = GlassView.key("xmark", label: "Close") { [weak self] in self?.dismiss(animated: true) }
			close.translatesAutoresizingMaskIntoConstraints = false
			view.addSubview(close)
			close.topAnchor.constraint(equalTo: guide.topAnchor, constant: 12).isActive = true
			close.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 14).isActive = true
		}
	}

	private func step(_ n: Int, _ text: String) -> UIView {
		let badge = Look.label("\(n)", size: 14, weight: .semibold)
		badge.textAlignment = .center
		badge.backgroundColor = Look.numberWell
		badge.layer.cornerRadius = 13
		badge.clipsToBounds = true
		badge.widthAnchor.constraint(equalToConstant: 26).isActive = true
		badge.heightAnchor.constraint(equalToConstant: 26).isActive = true
		let row = UIStackView(arrangedSubviews: [badge, Look.rich(text, size: 16)])
		row.spacing = 14
		row.alignment = .top
		row.isLayoutMarginsRelativeArrangement = true
		row.layoutMargins = UIEdgeInsets(top: 14, left: 0, bottom: 14, right: 0)
		return row
	}

	private func explain() {
		let text = """
		Kiso runs on your computer. This app opens its page here, over Tailscale, which joins your phone and your computer \
		privately. Nothing passes through anyone else's server except notices, which are sealed so that only this phone can read them.
		"""
		let alert = UIAlertController(title: "How it works", message: text, preferredStyle: .alert)
		alert.addAction(UIAlertAction(title: "OK", style: .default))
		present(alert, animated: true)
	}

	private func openScanner() {
		let scanner = ScannerViewController { [weak self] text in self?.received(text) }
		scanner.modalPresentationStyle = .fullScreen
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
			return say("That is not a Kiso pairing code. On your computer, open Settings › Devices › Pair a phone.")
		}
		busy = true
		say("Pairing…")
		Task { @MainActor in
			defer { busy = false }
			do {
				let computer = try await Phone.shared.pair(code)
				let paired = PairedViewController(computer: computer)
				paired.modalPresentationStyle = .fullScreen
				present(paired, animated: true)
			} catch HostError.codeRefused {
				say("This code was already used or has expired. Make a new one on your computer.")
			} catch HostError.unreachable {
				say("Couldn't reach your computer. Is Tailscale on, on both?")
			} catch HostError.turnedAway {
				say("Your computer turned this phone away. Is it the same Tailscale account?")
			} catch {
				say("Pairing failed. Make a new code and try again.")
			}
		}
	}

	private func say(_ text: String) {
		status.text = text
		UIAccessibility.post(notification: .announcement, argument: text)
	}
}

/// Paired; then one question about notices, with an example of what one looks like.
final class PairedViewController: UIViewController {
	private let computer: Computer

	init(computer: Computer) {
		self.computer = computer
		super.init(nibName: nil, bundle: nil)
	}

	@available(*, unavailable)
	required init?(coder: NSCoder) { fatalError() }

	override func viewDidLoad() {
		super.viewDidLoad()
		Look.pin(WashView(), in: view)
		let check = UIImageView(image: UIImage(systemName: "checkmark", withConfiguration: UIImage.SymbolConfiguration(pointSize: 26, weight: .bold)))
		check.tintColor = .white
		check.contentMode = .center
		check.backgroundColor = Look.green
		check.layer.cornerRadius = 32
		check.widthAnchor.constraint(equalToConstant: 64).isActive = true
		check.heightAnchor.constraint(equalToConstant: 64).isActive = true
		let checkRow = UIStackView(arrangedSubviews: [check, UIView()])

		let title = Look.label("Paired with \(computer.name)", size: 28, weight: .bold)
		let detail = [computer.origin.host, computer.version.map { "kiso \($0)" }].compactMap { $0 }.joined(separator: " · ")
		let words = UIStackView(arrangedSubviews: [Look.label(computer.name, size: 17, weight: .semibold), Look.label(detail, size: 14, color: Look.mute)])
		words.axis = .vertical
		let card = UIStackView(arrangedSubviews: [Look.computerTile(42), words])
		card.spacing = 14
		card.alignment = .center
		let lead = Look.label("Kiso can tell you when it waits for an answer or finishes, even when this app is closed. A notice looks like this:", size: 17)

		// what a notice really says today: Allow on the notice is off until it is tried on a real iPhone
		let example = Flags.allowOnNotice ? "Allow running npm test -- test/frost.test.js?" : "It wants to run a command. Open Kiso to see it."
		let noteWords = UIStackView(arrangedSubviews: [Look.label("garden-planner is waiting for you", size: 15, weight: .semibold),
		                                               Look.label(example, size: 15, color: Look.mute)])
		noteWords.axis = .vertical
		// the notice's app icon: Kiso's mark on its tile
		let appIcon = UIView()
		let mark = KisoMark()
		mark.translatesAutoresizingMaskIntoConstraints = false
		appIcon.addSubview(mark)
		NSLayoutConstraint.activate([mark.centerXAnchor.constraint(equalTo: appIcon.centerXAnchor), mark.centerYAnchor.constraint(equalTo: appIcon.centerYAnchor),
		                             mark.widthAnchor.constraint(equalToConstant: 24), mark.heightAnchor.constraint(equalToConstant: 24)])
		appIcon.backgroundColor = Look.pair(0xFFFFFF, 0x3A3B41)
		appIcon.layer.cornerRadius = 9
		appIcon.layer.borderWidth = 0.5
		appIcon.layer.borderColor = Look.line.cgColor
		appIcon.widthAnchor.constraint(equalToConstant: 38).isActive = true
		appIcon.heightAnchor.constraint(equalToConstant: 38).isActive = true
		let note = UIStackView(arrangedSubviews: [appIcon, noteWords])
		note.spacing = 12
		note.alignment = .top

		let head = UIStackView(arrangedSubviews: [checkRow, title, CardView(card, inset: UIEdgeInsets(top: 16, left: 18, bottom: 16, right: 18)), lead,
		                                          CardView(note, inset: UIEdgeInsets(top: 12, left: 14, bottom: 12, right: 14))])
		head.axis = .vertical
		head.spacing = 14
		head.setCustomSpacing(22, after: checkRow)
		head.setCustomSpacing(26, after: head.arrangedSubviews[2])

		let on = Look.button("Turn on notifications", primary: true)
		on.addAction(UIAction { [weak self] _ in
			Task { @MainActor in
				_ = try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge])
				self?.finish()
			}
		}, for: .touchUpInside)
		let later = Look.button("Not now", primary: false)
		later.addAction(UIAction { [weak self] _ in self?.finish() }, for: .touchUpInside)
		let foot = UIStackView(arrangedSubviews: [on, later])
		foot.axis = .vertical
		foot.spacing = 6

		for v in [head, foot] as [UIView] {
			v.translatesAutoresizingMaskIntoConstraints = false
			view.addSubview(v)
		}
		let guide = view.safeAreaLayoutGuide
		NSLayoutConstraint.activate([
			head.topAnchor.constraint(equalTo: guide.topAnchor, constant: 78),
			head.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 28),
			head.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -28),
			foot.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 28),
			foot.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -28),
			foot.bottomAnchor.constraint(equalTo: guide.bottomAnchor, constant: -8),
		])
	}

	private func finish() {
		(view.window?.windowScene?.delegate as? SceneDelegate)?.showRoot()
	}
}
