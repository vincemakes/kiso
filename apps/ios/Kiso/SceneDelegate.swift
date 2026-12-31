import LocalAuthentication
import UIKit
import UserNotifications

/// One window: the pairing screen until a computer is paired, then the web view around kiso web.
final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
	var window: UIWindow?
	private var cover: LockCover?
	/// asked once each time Kiso comes to the front; a cancelled prompt leaves the cover and its Unlock button, not a new prompt
	private var askedThisTime = false
	/// the cover went up only because Kiso stopped being active (Control Center, the app switcher, a system sheet), and Kiso never
	/// went to the background: it comes down again without a prompt
	private var shadeOnly = false

	func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
		guard let scene = scene as? UIWindowScene else { return }
		let window = UIWindow(windowScene: scene)
		self.window = window
		window.tintColor = Look.ink
		if let response = connectionOptions.notificationResponse { AppDelegate.opened(response.notification.request.content.userInfo) }
		showRoot()
		// up before the first frame: nothing of the page shows until Face ID or the passcode says so
		if Phone.shared.faceIDToOpen { lock() }
		window.makeKeyAndVisible()
		#if DEBUG
			developmentConnect()
		#endif
	}

	/// `signedOutBy`: the computer that has just signed this phone out, named on the pairing screen if no other computer is left.
	func showRoot(signedOutBy: String? = nil) {
		guard let window else { return }
		let root: UIViewController = Phone.shared.computer == nil ? PairViewController(signedOutBy: signedOutBy) : ShellViewController()
		window.rootViewController = root
		if let cover { window.bringSubviewToFront(cover) }
		UIView.transition(with: window, duration: 0.25, options: .transitionCrossDissolve, animations: nil)
	}

	func sceneDidBecomeActive(_ scene: UIScene) {
		// Kiso is in front: the page shows what still waits, so the delivered text leaves Notification Center (ADR-0074 § 4.3)
		UNUserNotificationCenter.current().removeAllDeliveredNotifications()
		if shadeOnly {
			shadeOnly = false
			cover?.removeFromSuperview()
			cover = nil
		} else if cover != nil, !askedThisTime {
			askToUnlock()
		}
	}

	// the app switcher can take its picture while Kiso is only inactive: the cover is up before that
	func sceneWillResignActive(_ scene: UIScene) {
		guard Phone.shared.faceIDToOpen, cover == nil else { return }
		lock()
		shadeOnly = true
	}

	func sceneDidEnterBackground(_ scene: UIScene) {
		askedThisTime = false
		shadeOnly = false
		if Phone.shared.faceIDToOpen { lock() }
	}

	private func lock() {
		guard cover == nil, let window else { return }
		let cover = LockCover { [weak self] in self?.askToUnlock() }
		cover.frame = window.bounds
		cover.autoresizingMask = [.flexibleWidth, .flexibleHeight]
		window.addSubview(cover)
		self.cover = cover
	}

	private func askToUnlock() {
		askedThisTime = true
		let context = LAContext()
		var why: NSError?
		let can = context.canEvaluatePolicy(.deviceOwnerAuthentication, error: &why)
		if LockRule.onAsk(canEvaluate: can, error: why.map { LAError.Code(rawValue: $0.code) } ?? nil) == .openAndTurnOff {
			Phone.shared.faceIDToOpen = false
			cover?.removeFromSuperview()
			cover = nil
			let alert = UIAlertController(title: "Face ID to open Kiso is off", message: "This phone has no passcode any more, so Kiso can't ask for one. Set a passcode in iOS Settings, then turn it on again in Kiso's Settings.", preferredStyle: .alert)
			alert.addAction(UIAlertAction(title: "OK", style: .default))
			window?.rootViewController?.present(alert, animated: true)
			return
		}
		context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: "Open Kiso") { ok, _ in
			DispatchQueue.main.async {
				guard ok else { return }
				self.cover?.removeFromSuperview()
				self.cover = nil
			}
		}
	}

	#if DEBUG
		/// `-KisoDevConnect <origin> <code>`: sign in with the browser's connect code, before a host has the phone doors.
		/// `-KisoDevScreen settings|down|paired`: the screens the page cannot open yet, for a look in the Simulator.
		private func developmentConnect() {
			let args = ProcessInfo.processInfo.arguments
			if let i = args.firstIndex(of: "-KisoDevScreen"), args.count > i + 1 {
				DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) {
					guard let root = self.window?.rootViewController else { return }
					switch args[i + 1] {
					case "settings": root.present(SettingsViewController(), animated: false)
					case "down": (root as? ShellViewController)?.showDownForDevelopment()
					case "paired":
						guard let computer = Phone.shared.computer else { return }
						let paired = PairedViewController(computer: computer)
						paired.modalPresentationStyle = .fullScreen
						root.present(paired, animated: false)
					case "scan":
						let scan = ScannerViewController { _ in }
						scan.modalPresentationStyle = .fullScreen
						root.present(scan, animated: false)
					default: break
					}
				}
			}
			guard let i = args.firstIndex(of: "-KisoDevConnect"), args.count > i + 2,
			      let origin = PairCode.origin(args[i + 1], allowLocal: true) else { return }
			Task { @MainActor in
				do {
					try await Phone.shared.connectForDevelopment(origin: origin, code: args[i + 2])
					if let j = args.firstIndex(of: "-KisoDevName"), args.count > j + 1, var computer = Phone.shared.computer {
						computer = Computer(origin: computer.origin, name: args[j + 1], deviceId: computer.deviceId, keyId: computer.keyId,
						                    relayId: nil, local: true, version: "0.63.0")
						computer.reached = Date(timeIntervalSinceNow: -7200)
						Phone.shared.save(computer)
					}
					showRoot()
				} catch {
					NSLog("Kiso development connect failed: \(error)")
				}
			}
		}
	#endif
}

/// What asking to unlock does, given what the phone says it can do.
enum LockRule: Equatable {
	case ask
	/// the phone has no passcode any more: nothing can ever open the cover, so Kiso opens and the switch goes off
	case openAndTurnOff

	static func onAsk(canEvaluate: Bool, error: LAError.Code?) -> LockRule {
		!canEvaluate && error == .passcodeNotSet ? .openAndTurnOff : .ask
	}
}

/// What covers Kiso until Face ID or the passcode opens it.
final class LockCover: UIView {
	init(unlock: @escaping () -> Void) {
		super.init(frame: .zero)
		Look.pin(WashView(), in: self)
		let icon = UIImageView(image: UIImage(systemName: "lock.fill", withConfiguration: UIImage.SymbolConfiguration(pointSize: 34)))
		icon.tintColor = Look.mute
		icon.contentMode = .center
		let title = Look.label("Kiso is locked", size: 24, weight: .bold)
		title.textAlignment = .center
		let button = Look.button("Unlock", primary: true)
		button.addAction(UIAction { _ in unlock() }, for: .touchUpInside)
		let stack = UIStackView(arrangedSubviews: [icon, title, button])
		stack.axis = .vertical
		stack.spacing = 18
		stack.translatesAutoresizingMaskIntoConstraints = false
		addSubview(stack)
		NSLayoutConstraint.activate([
			stack.centerYAnchor.constraint(equalTo: centerYAnchor),
			stack.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 48),
			stack.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -48),
		])
	}

	@available(*, unavailable)
	required init?(coder: NSCoder) { fatalError() }
}
