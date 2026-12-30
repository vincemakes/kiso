import UIKit
import WebKit

/// The web view around kiso web's phone page. The page does everything; this signs it in, keeps it to its own computer, and says
/// so plainly when the computer cannot be reached.
final class ShellViewController: UIViewController, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler {
	/// a conversation a notice asked to open before the page was there
	static var pendingSession: String?

	private var web: WKWebView!
	private let down = DownView()
	private var signedInAt: Date?
	private var retriedSignIn = false

	override func viewDidLoad() {
		super.viewDidLoad()
		view.backgroundColor = Look.ground
		let config = WKWebViewConfiguration()
		// memory only: the session cookie and anything the page stores go when the app quits (ADR-0073 § 3)
		config.websiteDataStore = .nonPersistent()
		config.allowsInlineMediaPlayback = true
		config.userContentController.add(WeakHandler(self), name: "kiso")
		web = WKWebView(frame: view.bounds, configuration: config)
		web.autoresizingMask = [.flexibleWidth, .flexibleHeight]
		web.isOpaque = false
		web.backgroundColor = Look.ground
		// the page lays itself out under the status bar and home indicator (viewport-fit=cover, env(safe-area-inset-*))
		web.scrollView.contentInsetAdjustmentBehavior = .never
		web.navigationDelegate = self
		web.uiDelegate = self
		#if DEBUG
			web.isInspectable = true
		#endif
		view.addSubview(web)

		down.frame = view.bounds
		down.autoresizingMask = [.flexibleWidth, .flexibleHeight]
		down.isHidden = true
		down.retry.addAction(UIAction { [weak self] _ in self?.start() }, for: .touchUpInside)
		down.settings.addAction(UIAction { [weak self] _ in self?.openSettings() }, for: .touchUpInside)
		view.addSubview(down)

		NotificationCenter.default.addObserver(forName: .kisoOpenSession, object: nil, queue: .main) { [weak self] note in
			guard let id = note.userInfo?["session"] as? String, !id.isEmpty else { return }
			MainActor.assumeIsolated { self?.open(session: id) }
		}
		NotificationCenter.default.addObserver(forName: UIApplication.willEnterForegroundNotification, object: nil, queue: .main) { [weak self] _ in
			MainActor.assumeIsolated { self?.refreshIfOld() }
		}
		start()
	}

	private func start() {
		guard let computer = Phone.shared.computer else { return }
		down.isHidden = true
		Task { @MainActor in
			do {
				try await signIn()
				var address = computer.origin.absoluteString
				if let id = Self.pendingSession, let escaped = id.addingPercentEncoding(withAllowedCharacters: .alphanumerics) {
					address += "#session=\(escaped)"
				}
				Self.pendingSession = nil
				web.load(URLRequest(url: URL(string: address) ?? computer.origin))
			} catch HostError.signedOut {
				(view.window?.windowScene?.delegate as? SceneDelegate)?.showRoot()
			} catch {
				show(down: computer)
			}
		}
	}

	private func signIn() async throws {
		let cookie = try await Phone.shared.signIn()
		await web.configuration.websiteDataStore.httpCookieStore.setCookie(cookie)
		signedInAt = Date()
	}

	/// The session lasts a day; a phone left in a pocket longer gets a new one quietly when it comes back.
	private func refreshIfOld() {
		guard let at = signedInAt, Date().timeIntervalSince(at) > 12 * 3600 else { return }
		Task { @MainActor in try? await signIn() }
	}

	private func open(session id: String) {
		guard web.url != nil else {
			Self.pendingSession = id
			return
		}
		let quoted = String(data: (try? JSONEncoder().encode(id)) ?? Data(), encoding: .utf8) ?? "\"\""
		web.evaluateJavaScript("location.hash = 'session=' + encodeURIComponent(\(quoted)); location.reload()")
	}

	private func show(down computer: Computer) {
		down.say(computer: computer.name)
		down.isHidden = false
	}

	#if DEBUG
		func showDownForDevelopment() {
			if let computer = Phone.shared.computer { show(down: computer) }
		}
	#endif

	func openSettings() {
		let settings = UINavigationController(rootViewController: SettingsViewController())
		present(settings, animated: true)
	}

	// MARK: the page stays on its computer

	private func sameOrigin(_ url: URL?) -> Bool {
		guard let url, let origin = Phone.shared.computer?.origin else { return false }
		return url.scheme == origin.scheme && url.host == origin.host && url.port == origin.port
	}

	func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
		guard let url = action.request.url else { return .cancel }
		if sameOrigin(url) || url.scheme == "about" || url.scheme == "blob" || url.scheme == "data" { return .allow }
		// a link out of Kiso opens in Safari, never inside the signed-in view
		if url.scheme == "https" || url.scheme == "http" || url.scheme == "mailto" { await UIApplication.shared.open(url) }
		return .cancel
	}

	func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse) async -> WKNavigationResponsePolicy {
		if response.isForMainFrame, (response.response as? HTTPURLResponse)?.statusCode == 401, !retriedSignIn {
			retriedSignIn = true
			start()
			return .cancel
		}
		retriedSignIn = false
		return .allow
	}

	func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction,
	             windowFeatures: WKWindowFeatures) -> WKWebView? {
		if let url = action.request.url {
			if sameOrigin(url) { webView.load(action.request) } else { UIApplication.shared.open(url) }
		}
		return nil
	}

	func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
		if (error as NSError).code == NSURLErrorCancelled { return }
		if let computer = Phone.shared.computer { show(down: computer) }
	}

	func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
		webView.reload()
	}

	// MARK: what the page may ask of the app

	/// `window.webkit.messageHandlers.kiso.postMessage({ open: "settings" })`; nothing else is read.
	func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
		guard sameOrigin(message.frameInfo.request.url), message.frameInfo.isMainFrame,
		      let body = message.body as? [String: Any], body["open"] as? String == "settings" else { return }
		openSettings()
	}
}

/// WKUserContentController holds its handlers strongly; this keeps the view controller free to go.
private final class WeakHandler: NSObject, WKScriptMessageHandler {
	weak var target: WKScriptMessageHandler?
	init(_ target: WKScriptMessageHandler) { self.target = target }
	func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
		target?.userContentController(controller, didReceive: message)
	}
}

/// The computer sleeps, or Tailscale is off.
final class DownView: UIView {
	let retry = Look.button("Try again", filled: true)
	let settings = Look.button("Settings", filled: false)
	private let title = Look.label("", size: 24, weight: .bold)
	private let body = Look.label("", size: 17, color: Look.mute)

	override init(frame: CGRect) {
		super.init(frame: frame)
		backgroundColor = Look.ground
		let icon = UIImageView(image: UIImage(systemName: "desktopcomputer.trianglebadge.exclamationmark"))
		icon.tintColor = Look.mute
		icon.contentMode = .scaleAspectFit
		icon.preferredSymbolConfiguration = .init(pointSize: 48)
		let stack = UIStackView(arrangedSubviews: [icon, title, body, retry, settings])
		stack.axis = .vertical
		stack.spacing = 14
		stack.setCustomSpacing(28, after: body)
		stack.alignment = .fill
		title.textAlignment = .center
		body.textAlignment = .center
		stack.translatesAutoresizingMaskIntoConstraints = false
		addSubview(stack)
		NSLayoutConstraint.activate([
			stack.centerYAnchor.constraint(equalTo: safeAreaLayoutGuide.centerYAnchor),
			stack.leadingAnchor.constraint(equalTo: safeAreaLayoutGuide.leadingAnchor, constant: 32),
			stack.trailingAnchor.constraint(equalTo: safeAreaLayoutGuide.trailingAnchor, constant: -32),
		])
	}

	@available(*, unavailable)
	required init?(coder: NSCoder) { fatalError() }

	func say(computer: String) {
		title.text = "Can't reach \(computer)"
		body.text = "It may be asleep, or Tailscale is off on this iPhone or on it. What Kiso was doing there keeps going."
	}
}
