import LocalAuthentication
import UIKit
import UserNotifications

/// One window: the pairing screen until a computer is paired, then the web view around kiso web.
final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
	var window: UIWindow?
	private var cover: UIView?
	private var unlocked = false

	func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
		guard let scene = scene as? UIWindowScene else { return }
		let window = UIWindow(windowScene: scene)
		self.window = window
		window.tintColor = Look.accent
		showRoot()
		window.makeKeyAndVisible()
		if let response = connectionOptions.notificationResponse {
			ShellViewController.pendingSession = response.notification.request.content.userInfo["session"] as? String
		}
		#if DEBUG
			developmentConnect()
		#endif
	}

	func showRoot() {
		guard let window else { return }
		let root: UIViewController = Phone.shared.computer == nil ? PairViewController() : ShellViewController()
		window.rootViewController = root
		UIView.transition(with: window, duration: 0.25, options: .transitionCrossDissolve, animations: nil)
	}

	func sceneDidBecomeActive(_ scene: UIScene) {
		// Kiso is in front: the page shows what still waits, so the delivered text leaves Notification Center (ADR-0073 § 4.3)
		UNUserNotificationCenter.current().removeAllDeliveredNotifications()
		if Phone.shared.faceIDToOpen, !unlocked { askToUnlock() }
	}

	func sceneDidEnterBackground(_ scene: UIScene) {
		guard Phone.shared.faceIDToOpen, let window else { return }
		unlocked = false
		let cover = UIVisualEffectView(effect: UIBlurEffect(style: .systemMaterial))
		cover.frame = window.bounds
		cover.autoresizingMask = [.flexibleWidth, .flexibleHeight]
		window.addSubview(cover)
		self.cover = cover
	}

	private func askToUnlock() {
		let context = LAContext()
		context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: "Open Kiso") { ok, _ in
			DispatchQueue.main.async {
				guard ok else { return }
				self.unlocked = true
				self.cover?.removeFromSuperview()
				self.cover = nil
			}
		}
	}

	#if DEBUG
		/// `-KisoDevConnect <origin> <code>`: sign in with the browser's connect code, before a host has the phone doors.
		private func developmentConnect() {
			let args = ProcessInfo.processInfo.arguments
			if let i = args.firstIndex(of: "-KisoDevScreen"), args.count > i + 1 {
				// `-KisoDevScreen settings|down`: the two screens the page cannot open yet, for a look in the Simulator
				DispatchQueue.main.asyncAfter(deadline: .now() + 1) {
					guard let shell = self.window?.rootViewController as? ShellViewController else { return }
					args[i + 1] == "settings" ? shell.openSettings() : shell.showDownForDevelopment()
				}
			}
			guard let i = args.firstIndex(of: "-KisoDevConnect"), args.count > i + 2,
			      let origin = PairCode.origin(args[i + 1], allowLocal: true) else { return }
			Task { @MainActor in
				do {
					try await Phone.shared.connectForDevelopment(origin: origin, code: args[i + 2])
					showRoot()
				} catch {
					NSLog("Kiso development connect failed: \(error)")
				}
			}
		}
	#endif
}
