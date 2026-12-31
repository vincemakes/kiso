import AVKit
import PDFKit
import UIKit
import WebKit

/// The viewer for what kiso web's page cannot show itself on a phone: a page Kiso made, a PDF, a video, a sound (ADR-0066 § 4). A page is
/// untrusted, so it never runs on the computer's origin and never sees its address: it runs at `kiso-view://file/<its name>` in a web
/// view of its own, with its own empty store (no kiso cookie to send), no message handlers, no popups and no downloads, and only the
/// scheme handler below talks to the computer, with this phone's device session, through the viewer ticket the app asked for.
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

	static let sandbox = "sandbox allow-scripts allow-forms; default-src 'self' 'unsafe-inline' https: data: blob:; connect-src 'self' https:; form-action 'self'"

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
	/// the page itself could not be loaded: its ticket has ended (a restart, ten minutes unused, a sign-out)
	var failed: (() -> Void)?

	private var shown = false

	func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { shown = true }

	/// only the first load says the ticket ended: a later navigation the rule cancelled fails too
	func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
		if !shown { failed?() }
	}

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

/// The viewer's screen: Done and the file's name on top, the item, and at the foot the panel's own switch (Preview / Code / Changes)
/// when it has more than one mode. Another mode closes the viewer and goes to the page's own view of the file (`chose`). The viewer asks
/// the computer for the item itself (`ask`, with the phone's session); a ticket that has ended, or a refusal, says so in words, with
/// Open it again, which asks anew in place. A computer that does not answer is named as such, in the app's words for it. A load the
/// viewer's closing or Open it again overtook is cancelled, and a file it had already written is deleted.
final class ViewerViewController: UIViewController {
	/// what one ticket opens: the item's name and kind, and its folder's files read with that ticket
	struct Opened {
		let name: String
		let kind: String
		let fetch: ViewerFiles.Fetch
		/// a PDF's, a video's or a sound's file, written to the given place as it comes; its status
		let download: (String, URL) async throws -> Int
	}

	private let title0: String
	/// what the app says of a computer that does not answer: "Can't reach Studio"
	private let unreachable: String
	private let modes: [(String, String)]
	private let ask: () async throws -> Opened
	private let chose: (String) -> Void
	private let navigation = ViewerNavigation()
	private let body = UIView()
	private var cached: URL?
	private var loading: Task<Void, Never>?

	init(name: String, computer: String, modes: [(String, String)], ask: @escaping () async throws -> Opened, chose: @escaping (String) -> Void) {
		title0 = name
		unreachable = "Can't reach \(computer)"
		self.modes = modes
		self.ask = ask
		self.chose = chose
		super.init(nibName: nil, bundle: nil)
		modalPresentationStyle = .fullScreen
	}

	@available(*, unavailable) required init?(coder: NSCoder) { fatalError() }

	override func viewDidLoad() {
		super.viewDidLoad()
		view.backgroundColor = Look.paper
		let done = UIButton(type: .system, primaryAction: UIAction(title: "Done") { [weak self] _ in self?.dismiss(animated: true) })
		done.titleLabel?.font = .systemFont(ofSize: 17, weight: .semibold)
		// Done keeps its own width at the left edge; the spacer on the right matches it, so the name stays centred
		done.setContentHuggingPriority(.required, for: .horizontal)
		done.contentHorizontalAlignment = .leading
		let name = Look.label(title0, size: 17, weight: .semibold)
		name.textAlignment = .center
		name.lineBreakMode = .byTruncatingMiddle
		let top = UIStackView(arrangedSubviews: [done, name, UIView()])
		top.spacing = 8
		top.arrangedSubviews[2].widthAnchor.constraint(equalTo: done.widthAnchor).isActive = true
		let stack = UIStackView(arrangedSubviews: [top, body])
		stack.axis = .vertical
		stack.spacing = 8
		if modes.count > 1 {
			let switcher = UISegmentedControl(items: modes.map(\.1))
			switcher.selectedSegmentIndex = 0
			switcher.addAction(UIAction { [weak self, weak switcher] _ in
				guard let self, let at = switcher?.selectedSegmentIndex, at > 0 else { return }
				dismiss(animated: true) { self.chose(self.modes[at].0) }
			}, for: .valueChanged)
			stack.addArrangedSubview(switcher)
		}
		stack.translatesAutoresizingMaskIntoConstraints = false
		view.addSubview(stack)
		let guide = view.safeAreaLayoutGuide
		NSLayoutConstraint.activate([
			stack.topAnchor.constraint(equalTo: guide.topAnchor, constant: 8), stack.bottomAnchor.constraint(equalTo: guide.bottomAnchor, constant: -8),
			stack.leadingAnchor.constraint(equalTo: guide.leadingAnchor, constant: 12), stack.trailingAnchor.constraint(equalTo: guide.trailingAnchor, constant: -12),
		])
		load()
	}

	override func viewDidDisappear(_ animated: Bool) {
		super.viewDidDisappear(animated)
		loading?.cancel()
		drop()
	}

	private func drop() {
		if let cached { try? FileManager.default.removeItem(at: cached) }
		cached = nil
	}

	private func load() {
		body.subviews.forEach { $0.removeFromSuperview() }
		children.forEach { $0.willMove(toParent: nil); $0.removeFromParent() }
		drop()
		let wait = UIActivityIndicatorView(style: .medium)
		wait.startAnimating()
		Look.pin(wait, in: body)
		loading?.cancel()
		loading = Task { @MainActor [weak self] in
			do {
				guard let item = try await self?.ask(), !Task.isCancelled else { return }
				try await self?.show(item)
			} catch HostError.unreachable {
				if !Task.isCancelled { self?.ended(self?.unreachable) }
			} catch {
				if !Task.isCancelled { self?.ended((error as? HostClient.ViewerRefused)?.words) }
			}
		}
	}

	private func show(_ item: Opened) async throws {
		body.subviews.forEach { $0.removeFromSuperview() }
		if item.kind == "page" {
			var lost = false
			let files = ViewerFiles { rel in
				do { return try await item.fetch(rel) } catch HostError.unreachable { lost = true; throw HostError.unreachable }
			}
			navigation.failed = { [weak self] in self?.ended(lost ? self?.unreachable : nil) }
			let web = Viewer.pageView(files: files, navigation: navigation)
			web.isOpaque = false
			Look.pin(web, in: body)
			let escaped = item.name.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed.subtracting(["/"])) ?? ""
			web.load(URLRequest(url: URL(string: "\(Viewer.scheme)://file/\(escaped)")!))
			return
		}
		// a file of its own in the caches, written as it comes and deleted when the viewer closes, or at once if it closed meanwhile
		let file = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString).appendingPathExtension((item.name as NSString).pathExtension)
		let status = try await item.download(item.name, file)
		if Task.isCancelled {
			try? FileManager.default.removeItem(at: file)
			return
		}
		guard status == 200 else { return ended(nil) }
		cached = file
		if item.kind == "pdf", let pdf = PDFDocument(url: file) {
			let view = PDFView()
			view.autoScales = true
			view.document = pdf
			return Look.pin(view, in: body)
		}
		let player = AVPlayerViewController()
		player.player = AVPlayer(url: file)
		addChild(player)
		Look.pin(player.view, in: body)
		player.didMove(toParent: self)
	}

	private func ended(_ words: String?) {
		body.subviews.forEach { $0.removeFromSuperview() }
		let said = Look.label(words ?? "This preview ended.", size: 17, weight: .semibold)
		said.numberOfLines = 0
		said.textAlignment = .center
		let again = Look.button("Open it again", primary: true)
		again.addAction(UIAction { [weak self] _ in self?.load() }, for: .touchUpInside)
		let stack = UIStackView(arrangedSubviews: [said, again])
		stack.axis = .vertical
		stack.spacing = 16
		stack.alignment = .center
		stack.translatesAutoresizingMaskIntoConstraints = false
		body.addSubview(stack)
		NSLayoutConstraint.activate([
			stack.centerXAnchor.constraint(equalTo: body.centerXAnchor), stack.centerYAnchor.constraint(equalTo: body.centerYAnchor),
			stack.widthAnchor.constraint(lessThanOrEqualTo: body.widthAnchor, constant: -32),
		])
	}
}
