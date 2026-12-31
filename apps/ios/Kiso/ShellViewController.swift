import UIKit
import WebKit

/// The web view around kiso web's phone page, for the computer in use. The page does everything; this signs it in, keeps it to its
/// own computer, hands downloads to the share sheet, and says so plainly when the computer cannot be reached.
final class ShellViewController: UIViewController, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler, WKDownloadDelegate {
	/// a conversation a notice asked to open before the page was there
	static var pendingSession: String?

	private var web: WKWebView!
	private let down = DownView()
	private var signedInAt: Date?
	private var cookie: HTTPCookie?
	private var retriedSignIn = false
	private var downloads: [ObjectIdentifier: URL] = [:]

	override func viewDidLoad() {
		super.viewDidLoad()
		let wash = WashView()
		Look.pin(wash, in: view)
		let config = WKWebViewConfiguration()
		// memory only: the session cookie and anything the page stores go when the app quits (ADR-0074 § 3)
		config.websiteDataStore = .nonPersistent()
		config.allowsInlineMediaPlayback = true
		config.userContentController.add(WeakHandler(self), name: "kiso")
		web = WKWebView(frame: view.bounds, configuration: config)
		web.autoresizingMask = [.flexibleWidth, .flexibleHeight]
		web.isOpaque = false
		web.backgroundColor = .clear
		// the page lays itself out under the status bar and home indicator (viewport-fit=cover, env(safe-area-inset-*))
		web.scrollView.contentInsetAdjustmentBehavior = .never
		// the edge swipe is the page's own back, which already goes one step at a time
		web.allowsBackForwardNavigationGestures = true
		web.navigationDelegate = self
		web.uiDelegate = self
		#if DEBUG
			web.isInspectable = true
		#endif
		view.addSubview(web)

		Look.pin(down, in: view)
		down.isHidden = true
		down.onRetry = { [weak self] in self?.start() }
		down.onSettings = { [weak self] in self?.openSettings() }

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
		down.stop()
		// the page names its computer as this phone paired with it, not by the address it is opened at (state/phone.ts hereName)
		let name = String(data: (try? JSONEncoder().encode(computer.name)) ?? Data(), encoding: .utf8) ?? "\"\""
		web.configuration.userContentController.removeAllUserScripts()
		web.configuration.userContentController.addUserScript(WKUserScript(source: "document.documentElement.dataset.computer = \(name)",
		                                                                   injectionTime: .atDocumentStart, forMainFrameOnly: true))
		web.configuration.userContentController.addUserScript(WKUserScript(source: Self.signedOutWatch, injectionTime: .atDocumentStart, forMainFrameOnly: true))
		Task { @MainActor in
			do {
				try await signIn(computer)
				var address = computer.origin.absoluteString
				if let id = Self.pendingSession, let escaped = id.addingPercentEncoding(withAllowedCharacters: .alphanumerics) {
					address += "#session=\(escaped)"
				}
				Self.pendingSession = nil
				web.load(URLRequest(url: URL(string: address) ?? computer.origin))
			} catch HostError.signedOut {
				signedOut(computer)
			} catch HostError.turnedAway {
				show(down: computer, why: .turnedAway)
			} catch PhoneError.locked {
				show(down: computer, why: .locked)
			} catch {
				show(down: computer, why: .unreachable)
			}
		}
	}

	private func signIn(_ computer: Computer) async throws {
		let cookie = try await Phone.shared.signIn(computer)
		await web.configuration.websiteDataStore.httpCookieStore.setCookie(cookie)
		self.cookie = cookie
		signedInAt = Date()
	}

	/// The session lasts a day; a phone left in a pocket longer gets a new one quietly when it comes back.
	private func refreshIfOld() {
		guard let at = signedInAt, Date().timeIntervalSince(at) > 12 * 3600, let computer = Phone.shared.computer else { return }
		Task { @MainActor in try? await signIn(computer) }
	}

	private func open(session id: String) {
		guard web.url != nil else {
			Self.pendingSession = id
			return
		}
		Self.pendingSession = nil
		let quoted = String(data: (try? JSONEncoder().encode(id)) ?? Data(), encoding: .utf8) ?? "\"\""
		web.evaluateJavaScript("location.hash = 'session=' + encodeURIComponent(\(quoted)); location.reload()")
	}

	private func show(down computer: Computer, why: DownView.Why) {
		down.show(computer: computer, why: why, others: Phone.shared.computers.count > 1)
	}

	#if DEBUG
		func showDownForDevelopment() {
			if let computer = Phone.shared.computer { show(down: computer, why: .unreachable) }
		}
	#endif

	func openSettings() {
		present(SettingsViewController(), animated: true)
	}

	// MARK: the page stays on its computer (Navigation.decide)

	private var origin: URL? { Phone.shared.computer?.origin }

	func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
		if action.shouldPerformDownload, Navigation.mayDownload(action.request.url, origin: origin) { return .download }
		switch Navigation.decide(action.request.url, origin: origin, mainFrame: action.targetFrame?.isMainFrame ?? false,
		                         tapped: action.navigationType == .linkActivated) {
		case .allow: return .allow
		case .outside:
			if let url = action.request.url { await UIApplication.shared.open(url) }
			return .cancel
		case .cancel: return .cancel
		}
	}

	func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse) async -> WKNavigationResponsePolicy {
		let http = response.response as? HTTPURLResponse
		if response.isForMainFrame, http?.statusCode == 401, !retriedSignIn {
			retriedSignIn = true
			start()
			return .cancel
		}
		retriedSignIn = false
		// a file the page cannot show, or one sent to be saved, is a download
		let attachment = (http?.value(forHTTPHeaderField: "content-disposition") ?? "").lowercased().hasPrefix("attachment")
		return attachment || !response.canShowMIMEType ? .download : .allow
	}

	/// `target=_blank` links: a tapped one opens here if it is the computer's own page, in Safari if not; a script's window.open
	/// without a tap goes nowhere.
	func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction,
	             windowFeatures: WKWindowFeatures) -> WKWebView? {
		switch Navigation.decide(action.request.url, origin: origin, mainFrame: true, tapped: action.navigationType == .linkActivated) {
		case .allow: webView.load(action.request)
		case .outside: if let url = action.request.url { UIApplication.shared.open(url) }
		case .cancel: break
		}
		return nil
	}

	func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
		let code = (error as NSError).code
		if code == NSURLErrorCancelled || code == 102 /* frame load interrupted: a download took over */ { return }
		if let computer = Phone.shared.computer { show(down: computer, why: .unreachable) }
	}

	func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
		webView.reload()
	}

	// MARK: downloads: saved to a temporary folder, then the share sheet

	func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) { download.delegate = self }
	func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) { download.delegate = self }

	func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String) async -> URL? {
		let folder = FileManager.default.temporaryDirectory.appendingPathComponent("downloads/\(UUID().uuidString)", isDirectory: true)
		try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
		let name = (suggestedFilename as NSString).lastPathComponent
		let url = folder.appendingPathComponent(name.isEmpty ? "download" : name)
		downloads[ObjectIdentifier(download)] = url
		return url
	}

	func downloadDidFinish(_ download: WKDownload) {
		guard let url = downloads.removeValue(forKey: ObjectIdentifier(download)) else { return }
		let share = UIActivityViewController(activityItems: [url], applicationActivities: nil)
		share.popoverPresentationController?.sourceView = view
		share.completionWithItemsHandler = { _, _, _, _ in try? FileManager.default.removeItem(at: url.deletingLastPathComponent()) }
		present(share, animated: true)
	}

	func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
		if let url = downloads.removeValue(forKey: ObjectIdentifier(download)) { try? FileManager.default.removeItem(at: url.deletingLastPathComponent()) }
		let alert = UIAlertController(title: "The download stopped", message: error.localizedDescription, preferredStyle: .alert)
		alert.addAction(UIAlertAction(title: "OK", style: .default))
		present(alert, animated: true)
	}

	// MARK: what the page may ask of the app

	/// `window.webkit.messageHandlers.kiso.postMessage(…)` from the page's main frame: `{ open: "settings" }`, `{ open: "preview", … }`,
	/// `{ link: "down" }` when the page's link to its computer has dropped, and `{ link: "signedout" }`; nothing else is read.
	func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
		guard Navigation.decide(message.frameInfo.request.url, origin: origin, mainFrame: true, tapped: false) == .allow,
		      message.frameInfo.isMainFrame, let body = message.body as? [String: Any] else { return }
		if body["open"] as? String == "settings" { openSettings() }
		if body["link"] as? String == "down" { lost() }
		if body["link"] as? String == "signedout" {
			pageSaysSignedOut = true
			lost()
		}
		if body["open"] as? String == "preview" { view(body) }
	}

	/// `{ open: "preview", key, path, modes }` (ADR-0066 § 4): the item in the app's own viewer, which asks the computer for a ticket with
	/// this phone's session and alone reads its files. Another mode chosen there presses that mode's button on the page's panel.
	private func view(_ body: [String: Any]) {
		guard let path = body["path"] as? String, !path.isEmpty, let origin, let cookie, presentedViewController == nil else { return }
		let key = body["key"] as? String
		let modes = (body["modes"] as? [[String]] ?? []).compactMap { $0.count == 2 && $0[0].allSatisfy(\.isLetter) ? ($0[0], $0[1]) : nil }
		let host = Phone.shared.host
		let ask = { () async throws -> ViewerViewController.Opened in
			let t = try await host.viewerTicket(origin: origin, cookie: cookie, key: key, path: path)
			return .init(name: t.name, kind: t.kind,
			             fetch: { rel in try await host.viewerFile(origin: origin, cookie: cookie, ticket: t.ticket, rel: rel) },
			             download: { rel, file in try await host.viewerDownload(origin: origin, cookie: cookie, ticket: t.ticket, rel: rel, to: file) })
		}
		present(ViewerViewController(name: (path as NSString).lastPathComponent, computer: Phone.shared.computer?.name ?? "the computer", modes: modes, ask: ask) { [weak self] mode in
			self?.web.evaluateJavaScript("document.querySelector('button[data-mode=\"\(mode)\"]')?.click()")
		}, animated: true)
	}

	/// The page lost its computer, or its sign-in, while the app is open: ask the computer once, and go where its answer says
	/// (`after`). A computer that does not answer gets the same screen as at launch, by name, which tries again by itself and on a tap
	/// and offers another computer; one that signed this phone out, the way to pairing again, saying so. The page alone keeps trying
	/// when the computer answers this (its own link may come back first); a page that lost only its sign-in loads again signed in.
	private func lost() {
		guard down.isHidden, let computer = Phone.shared.computer else { return }
		Task { @MainActor in
			var error: Error?
			do { try await signIn(computer) } catch let e { error = e }
			switch Self.after(error) {
			case .stay:
				// only the page's session had ended: it loads again with the new one
				if pageSaysSignedOut { web.reload() }
				pageSaysSignedOut = false
			case .pair: signedOut(computer)
			case let .down(why): show(down: computer, why: why)
			}
		}
	}

	/// the page said it is signed out (`{ link: "signedout" }`)
	private var pageSaysSignedOut = false

	enum After: Equatable { case stay, pair, down(DownView.Why) }
	/// Where the app goes after asking the computer again: a signed-out answer always goes to pairing, as at launch.
	static func after(_ error: Error?) -> After {
		switch error {
		case nil: return .stay
		case HostError.signedOut?: return .pair
		case HostError.turnedAway?: return .down(.turnedAway)
		case PhoneError.locked?: return .down(.locked)
		default: return .down(.unreachable)
		}
	}

	/// Phone.signIn has already forgotten the computer: back to pairing (or the next computer), naming the one that signed it out.
	private func signedOut(_ computer: Computer) {
		// the viewer or Settings may be open over the page: they go first, with the page; a full-screen one has taken the page's view
		// out of the window, so the window is the one it is in
		let scene = (presentedViewController?.view.window ?? view.window)?.windowScene?.delegate as? SceneDelegate
		guard presentedViewController != nil else { return scene?.showRoot(signedOutBy: computer.name) ?? () }
		dismiss(animated: false) { scene?.showRoot(signedOutBy: computer.name) }
	}

	/// kiso web's page draws its own "Not signed in" (`data-kind="signedout"`) when its requests get 401; in the app that screen must
	/// never stay: the page tells the app at once, which asks the computer itself (`lost`).
	static let signedOutWatch = """
	new MutationObserver((_, o) => { if (document.querySelector('[data-kind="signedout"]')) { o.disconnect(); window.webkit.messageHandlers.kiso.postMessage({ link: "signedout" }); } })
		.observe(document, { childList: true, subtree: true });
	"""
}

/// WKUserContentController holds its handlers strongly; this keeps the view controller free to go.
private final class WeakHandler: NSObject, WKScriptMessageHandler {
	weak var target: WKScriptMessageHandler?
	init(_ target: WKScriptMessageHandler) { self.target = target }
	func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
		target?.userContentController(controller, didReceive: message)
	}
}
