import UIKit
import WebKit

/// The viewer for what kiso web's page cannot show itself on a phone: a page Kiso made, a PDF, a video (ADR-0074 § 9). A page is
/// untrusted, so it never runs on the computer's origin and never sees its address: it runs at `kiso-view://file/<its name>` in a web
/// view of its own, with its own empty store (no kiso cookie to send), no message handlers, no popups and no downloads, and only the
/// scheme handler below talks to the computer, with this phone's device session, through the viewer ticket the page asked for.
enum Viewer {
	static let scheme = "kiso-view"

	/// A web view for one page: nothing shared with the shell's, whatever the page does.
	static func pageView(files: ViewerFiles, navigation: WKNavigationDelegate & WKUIDelegate) -> WKWebView {
		let config = WKWebViewConfiguration()
		config.websiteDataStore = .nonPersistent()
		config.userContentController = WKUserContentController()
		config.setURLSchemeHandler(files, forURLScheme: scheme)
		config.preferences.javaScriptCanOpenWindowsAutomatically = false
		config.allowsInlineMediaPlayback = true
		let web = WKWebView(frame: .zero, configuration: config)
		web.navigationDelegate = navigation
		web.uiDelegate = navigation
		return web
	}

	/// The file a viewer address names, inside the previewed folder: a relative path with no empty, `.` or `..` part, or nil.
	static func relative(_ url: URL?) -> String? {
		guard let url, url.scheme == scheme, url.host == "file", url.query == nil else { return nil }
		let parts = url.path.split(separator: "/", omittingEmptySubsequences: false).dropFirst()
		guard !parts.isEmpty, parts.allSatisfy({ !$0.isEmpty && $0 != "." && $0 != ".." }) else { return nil }
		return parts.joined(separator: "/")
	}

	/// What the viewer lets a page do: its own files; a tapped https link opens in Safari; nothing else (no kiso address, no http).
	enum Decision: Equatable { case allow, safari, cancel }
	static func decide(_ url: URL?, mainFrame: Bool, tapped: Bool) -> Decision {
		guard let url else { return .cancel }
		if url.scheme == scheme { return relative(url) == nil ? .cancel : .allow }
		if url.absoluteString == "about:blank" { return .allow }
		return mainFrame && tapped && url.scheme == "https" ? .safari : .cancel
	}
}

/// Serves `kiso-view://file/<rel>` from the computer: `fetch(rel)` asks `GET /desk/viewer/<ticket>/<rel>` with the device session.
/// The answer gets the same sandbox the desktop's preview servers give (scripts and forms run, in an opaque origin; https loads).
final class ViewerFiles: NSObject, WKURLSchemeHandler {
	typealias Fetch = (String) async throws -> (Data, Int, String)
	private let fetch: Fetch
	private let policy: String?
	private var running: Set<ObjectIdentifier> = []

	/// `policy`: nil only for the proof that the store alone keeps the cookie out (KisoTests/ViewerTests).
	init(policy: String? = ViewerFiles.sandbox, fetch: @escaping Fetch) {
		self.fetch = fetch
		self.policy = policy
	}

	static let sandbox = "sandbox allow-scripts allow-forms; default-src kiso-view: 'unsafe-inline' https: data: blob:; connect-src kiso-view: https:; form-action kiso-view:"

	func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
		let id = ObjectIdentifier(task)
		running.insert(id)
		guard let url = task.request.url, let rel = Viewer.relative(url) else {
			return task.didFailWithError(URLError(.badURL))
		}
		Task { @MainActor in
			let answer = try? await fetch(rel)
			guard running.remove(id) != nil else { return }
			guard let (data, status, type) = answer, status == 200 || status == 206 else {
				return task.didFailWithError(URLError(.fileDoesNotExist))
			}
			var headers = ["content-type": type, "content-length": String(data.count), "x-content-type-options": "nosniff", "cache-control": "no-store"]
			if let policy { headers["content-security-policy"] = policy }
			task.didReceive(HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: headers)!)
			task.didReceive(data)
			task.didFinish()
		}
	}

	func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {
		running.remove(ObjectIdentifier(task))
	}
}

/// The viewer's rules for a page's navigations, popups and downloads (Viewer.decide).
final class ViewerNavigation: NSObject, WKNavigationDelegate, WKUIDelegate {
	func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
		if action.shouldPerformDownload { return .cancel }
		switch Viewer.decide(action.request.url, mainFrame: action.targetFrame?.isMainFrame ?? true, tapped: action.navigationType == .linkActivated) {
		case .allow: return .allow
		case .safari:
			if let url = action.request.url { await UIApplication.shared.open(url) }
			return .cancel
		case .cancel: return .cancel
		}
	}

	func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse) async -> WKNavigationResponsePolicy {
		response.canShowMIMEType ? .allow : .cancel
	}

	func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction,
	             windowFeatures: WKWindowFeatures) -> WKWebView? { nil }
}
