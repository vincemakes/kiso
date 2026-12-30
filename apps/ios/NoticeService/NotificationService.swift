import UserNotifications

/// Opens a sealed notice and decides what it shows (ADR-0073 § 4.2). If it cannot open the notice in time, iOS shows the push
/// as it came: "Kiso is waiting for you", with no Allow, because no push ever names the category that has one.
final class NotificationService: UNNotificationServiceExtension {
	private var handler: ((UNNotificationContent) -> Void)?
	private var original: UNNotificationContent?

	override func didReceive(_ request: UNNotificationRequest, withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void) {
		handler = contentHandler
		original = request.content
		guard let content = request.content.mutableCopy() as? UNMutableNotificationContent,
		      let shown = NoticeView.unseal(userInfo: request.content.userInfo, key: Keychain.shared.noticeKey) else {
			return finish(request.content)
		}
		content.title = shown.title
		content.body = shown.body
		content.categoryIdentifier = shown.category
		content.threadIdentifier = shown.thread
		// the sealed blob does not stay with the notice; what the app needs to answer, and never the command, does
		content.userInfo = shown.info
		finish(content)
	}

	override func serviceExtensionTimeWillExpire() {
		if let original { finish(original) }
	}

	private func finish(_ content: UNNotificationContent) {
		handler?(content)
		handler = nil
	}
}
