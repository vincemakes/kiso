import UIKit
import UserNotifications

@main
final class AppDelegate: UIResponder, UIApplicationDelegate, UNUserNotificationCenterDelegate {
	func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
		let center = UNUserNotificationCenter.current()
		center.delegate = self
		center.setNotificationCategories(Self.categories)
		if !Phone.shared.computers.isEmpty { application.registerForRemoteNotifications() }
		return true
	}

	/// ADR-0073 § 4.2. Allow and Deny ask for Face ID or the passcode first, Deny too: a stranger's Deny stops your run.
	/// The title is hidden on a locked phone with previews hidden, since it names the folder.
	static var categories: Set<UNNotificationCategory> {
		let allow = UNNotificationAction(identifier: Action.allow, title: "Allow", options: [.authenticationRequired])
		let deny = UNNotificationAction(identifier: Action.deny, title: "Deny", options: [.authenticationRequired, .destructive])
		let open = UNNotificationAction(identifier: Action.open, title: "Open the conversation", options: [.foreground])
		let placeholder = "Kiso is waiting for you"
		return [
			UNNotificationCategory(identifier: Category.approval, actions: [allow, deny, open], intentIdentifiers: [],
			                       hiddenPreviewsBodyPlaceholder: placeholder, options: []),
			UNNotificationCategory(identifier: Category.approvalOpen, actions: [deny, open], intentIdentifiers: [],
			                       hiddenPreviewsBodyPlaceholder: placeholder, options: []),
			UNNotificationCategory(identifier: Category.done, actions: [open], intentIdentifiers: [],
			                       hiddenPreviewsBodyPlaceholder: placeholder, options: []),
		]
	}

	func application(_ application: UIApplication, configurationForConnecting connectingSceneSession: UISceneSession,
	                 options: UIScene.ConnectionOptions) -> UISceneConfiguration {
		let config = UISceneConfiguration(name: nil, sessionRole: connectingSceneSession.role)
		config.delegateClass = SceneDelegate.self
		return config
	}

	func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
		Phone.shared.received(token: deviceToken)
	}

	func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
		Phone.shared.received(token: nil)
	}

	/// In front of Kiso the page shows what waits; a banner on top of it would say it twice.
	func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
		[]
	}

	func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
		let info = response.notification.request.content.userInfo
		switch response.actionIdentifier {
		case Action.allow, Action.deny:
			let verdict = response.actionIdentifier
			let task = UIApplication.shared.beginBackgroundTask()
			await Phone.shared.answer(verdict: verdict, info: info)
			center.removeDeliveredNotifications(withIdentifiers: [response.notification.request.identifier])
			UIApplication.shared.endBackgroundTask(task)
		default:
			// Open, or a tap on the notice: the conversation it is about, on the computer it came from
			if Self.opened(info), let scene = UIApplication.shared.connectedScenes.first?.delegate as? SceneDelegate {
				scene.showRoot()
			} else {
				NotificationCenter.default.post(name: .kisoOpenSession, object: nil, userInfo: ["session": info["session"] as? String ?? ""])
			}
		}
	}

	/// Remembers which conversation a notice opens and turns to its computer. True when that is another computer than the one in
	/// use, so the web view must start again there.
	@discardableResult
	static func opened(_ info: [AnyHashable: Any]) -> Bool {
		guard let keyId = info["keyId"] as? String, let computer = Phone.shared.computer(keyId: keyId) else { return false }
		ShellViewController.pendingSession = info["session"] as? String
		guard computer.deviceId != Phone.shared.computer?.deviceId else { return false }
		Phone.shared.use(computer.deviceId)
		return true
	}
}

extension Notification.Name {
	static let kisoOpenSession = Notification.Name("kiso.open-session")
}
