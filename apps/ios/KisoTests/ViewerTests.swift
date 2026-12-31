@testable import Kiso
import Network
import WebKit
import XCTest

/// The viewer's isolation, proven in this app's own WKWebView (ADR-0074 § 9): a page in the viewer that tries a fetch with credentials,
/// an image, a form and a self-navigation to the computer's address reaches it with no kiso cookie, or not at all. The computer is a
/// listener on 127.0.0.1 that records every request and whether it carried a cookie; the shell's store holds a cookie set as the host
/// sets its session cookie (HttpOnly, SameSite=Strict, Path=/). A red is any request with the cookie, or any cookie in the viewer's store.
@MainActor
final class ViewerTests: XCTestCase {
	/// One request the computer saw: its path and whether it carried the cookie.
	struct Seen: Equatable { let path: String; let cookie: Bool }

	final class Computer: @unchecked Sendable {
		let listener: NWListener
		private(set) var seen: [Seen] = []
		private let lock = NSLock()
		var port: UInt16 { listener.port?.rawValue ?? 0 }

		init() throws {
			listener = try NWListener(using: .tcp, on: .any)
			listener.newConnectionHandler = { [weak self] c in self?.serve(c) }
		}

		func start() async {
			await withCheckedContinuation { (done: CheckedContinuation<Void, Never>) in
				var resumed = false
				listener.stateUpdateHandler = { state in
					if case .ready = state, !resumed { resumed = true; done.resume() }
				}
				listener.start(queue: .global())
			}
		}

		func all() -> [Seen] { lock.withLock { seen } }

		private func serve(_ c: NWConnection) {
			c.start(queue: .global())
			c.receive(minimumIncompleteLength: 1, maximumLength: 65536) { [weak self] data, _, _, _ in
				guard let self, let data, let text = String(data: data, encoding: .utf8) else { return c.cancel() }
				let lines = text.components(separatedBy: "\r\n")
				let path = lines.first?.split(separator: " ").dropFirst().first.map(String.init) ?? ""
				let cookie = lines.contains { $0.lowercased().hasPrefix("cookie:") && $0.contains("kiso_test=") }
				if path != "/favicon.ico" { self.lock.withLock { self.seen.append(Seen(path: path, cookie: cookie)) } }
				let body = path == "/fixture" ? ViewerTests.fixture(origin: "http://127.0.0.1:\(self.port)") : ""
				let head = "HTTP/1.1 \(body.isEmpty ? "204 No Content" : "200 OK")\r\ncontent-type: text/html\r\ncontent-length: \(body.utf8.count)\r\nconnection: close\r\n\r\n"
				c.send(content: Data((head + body).utf8), completion: .contentProcessed { _ in c.cancel() })
			}
		}
	}

	/// The page that tries everything at the computer's address: a fetch with credentials, an image, a form, then a self-navigation.
	static func fixture(origin: String) -> String {
		"""
		<!doctype html><body><script>
		const O = \("\"\(origin)\"");
		fetch(O + "/f-fetch", { credentials: "include", mode: "no-cors" }).catch(() => {});
		new Image().src = O + "/f-img";
		setTimeout(() => { const f = document.createElement("form"); f.method = "POST"; f.action = O + "/f-form"; document.body.appendChild(f); f.submit(); }, 300);
		setTimeout(() => { location.href = O + "/f-nav"; }, 900);
		</script></body>
		"""
	}

	/// The shell's store, holding the stand-in for the host's session cookie at the computer's address.
	func shellStore(port: UInt16) async -> WKWebsiteDataStore {
		let store = WKWebsiteDataStore.nonPersistent()
		let cookie = HTTPCookie(properties: [.name: "kiso_test", .value: "1", .domain: "127.0.0.1", .path: "/", .sameSitePolicy: HTTPCookieStringPolicy.sameSiteStrict, HTTPCookiePropertyKey("HttpOnly"): "TRUE"])!
		await store.httpCookieStore.setCookie(cookie)
		return store
	}

	func settle(_ web: WKWebView) async throws {
		try await Task.sleep(for: .seconds(3))
		_ = web
	}

	/// The viewer as the app makes it: the page arrives at the computer with no cookie, or not at all, and the viewer's store is empty.
	func testAPageInTheViewerReachesTheComputerWithNoCookie() async throws {
		for policy in [ViewerFiles.sandbox, nil] as [String?] {
			let computer = try Computer()
			await computer.start()
			_ = await shellStore(port: computer.port)
			let origin = "http://127.0.0.1:\(computer.port)"
			let files = ViewerFiles(policy: policy) { _ in (Data(Self.fixture(origin: origin).utf8), 200, "text/html; charset=utf-8") }
			let navigation = ViewerNavigation()
			let web = Viewer.pageView(files: files, navigation: navigation)
			web.load(URLRequest(url: URL(string: "kiso-view://file/index.html")!))
			try await settle(web)
			let seen = computer.all()
			XCTAssertFalse(seen.contains { $0.cookie }, "policy \(policy == nil ? "none" : "sandbox"): \(seen)")
			XCTAssertFalse(seen.contains { $0.path == "/f-form" || $0.path == "/f-nav" }, "the viewer let a page navigate to the computer: \(seen)")
			if policy == nil { XCTAssertTrue(seen.contains { $0.path == "/f-img" }, "with no policy the image must reach the computer, so the test sees it: \(seen)") }
			let cookies = await web.configuration.websiteDataStore.httpCookieStore.allCookies()
			XCTAssertEqual(cookies, [], "the viewer's store holds a cookie")
			computer.listener.cancel()
		}
	}

	/// What a red looks like: the same page on the computer's own origin, in the shell's store, sends the cookie (as Safari did, step 0).
	func testTheProofSeesTheCookieWhereItWouldBeSent() async throws {
		let computer = try Computer()
		await computer.start()
		let config = WKWebViewConfiguration()
		config.websiteDataStore = await shellStore(port: computer.port)
		let web = WKWebView(frame: .zero, configuration: config)
		web.load(URLRequest(url: URL(string: "http://127.0.0.1:\(computer.port)/fixture")!))
		try await settle(web)
		let seen = computer.all()
		XCTAssertTrue(seen.contains { $0.path == "/f-img" && $0.cookie }, "the red did not show: \(seen)")
		computer.listener.cancel()
	}

	/// What a red looks like for the navigation rule: a viewer that lets a page go anywhere, and its form and self-navigation reach the
	/// computer. (A shared store is no red here: WebKit sends no cookie from this scheme to the computer's address even then, being
	/// another site, so the separate store is a third guard, checked above by the viewer's store being empty.)
	func testWithoutItsRuleAPageWouldReachTheComputer() async throws {
		final class AllowAll: NSObject, WKNavigationDelegate, WKUIDelegate {}
		let computer = try Computer()
		await computer.start()
		let origin = "http://127.0.0.1:\(computer.port)"
		let open = AllowAll()
		let web = Viewer.pageView(files: ViewerFiles(policy: nil) { _ in (Data(Self.fixture(origin: origin).utf8), 200, "text/html") }, navigation: open)
		web.load(URLRequest(url: URL(string: "kiso-view://file/index.html")!))
		try await settle(web)
		XCTAssertTrue(computer.all().contains { $0.path == "/f-form" || $0.path == "/f-nav" }, "the red did not show: \(computer.all())")
		computer.listener.cancel()
	}

	func testTheViewerAddressNamesOnlyAFileInsideTheFolder() {
		XCTAssertEqual(Viewer.relative(URL(string: "kiso-view://file/index.html")), "index.html")
		XCTAssertEqual(Viewer.relative(URL(string: "kiso-view://file/css/site.css")), "css/site.css")
		for bad in ["kiso-view://file/", "kiso-view://file/../x", "kiso-view://file/a/./b", "kiso-view://file//etc/passwd", "kiso-view://other/a",
		            "kiso-view://file/a?b=1", "http://127.0.0.1/index.html"] {
			XCTAssertNil(Viewer.relative(URL(string: bad)), bad)
		}
	}

	/// The policy is the desktop preview's own, word for word, and under it a page still loads its own files: a style, a picture, a
	/// script and a fetch.
	func testUnderTheDesktopPreviewsPolicyAPageLoadsItsOwnFiles() async throws {
		XCTAssertEqual(ViewerFiles.sandbox, "sandbox allow-scripts allow-forms; default-src 'self' 'unsafe-inline' https: data: blob:; connect-src 'self' https:; form-action 'self'")
		let asked = Locked()
		let page = "<link rel=stylesheet href='css/a.css'><img src='b.png'><script src='c.js'></script><script>fetch('d.json')</script>"
		let files = ViewerFiles { rel in
			asked.add(rel)
			return rel == "index.html" ? (Data(page.utf8), 200, "text/html") : (Data(), 200, rel.hasSuffix(".css") ? "text/css" : rel.hasSuffix(".js") ? "text/javascript" : "application/octet-stream")
		}
		let navigation = ViewerNavigation()
		let web = Viewer.pageView(files: files, navigation: navigation)
		web.load(URLRequest(url: URL(string: "kiso-view://file/index.html")!))
		try await settle(web)
		XCTAssertEqual(Set(asked.all), ["index.html", "css/a.css", "b.png", "c.js", "d.json"])
	}

	final class Locked: @unchecked Sendable {
		private let lock = NSLock()
		private var items: [String] = []
		func add(_ s: String) { lock.withLock { items.append(s) } }
		var all: [String] { lock.withLock { items } }
	}

	func testTheViewerKeepsAPageToItsOwnFiles() {
		XCTAssertEqual(Viewer.decide(URL(string: "kiso-view://file/b.html"), mainFrame: true, tapped: true), .allow)
		XCTAssertEqual(Viewer.decide(URL(string: "https://example.com/"), mainFrame: true, tapped: true), .safari)
		XCTAssertEqual(Viewer.decide(URL(string: "https://example.com/"), mainFrame: true, tapped: false), .cancel)
		XCTAssertEqual(Viewer.decide(URL(string: "https://example.com/"), mainFrame: false, tapped: true), .cancel)
		XCTAssertEqual(Viewer.decide(URL(string: "http://127.0.0.1:4323/desk/history"), mainFrame: true, tapped: true), .cancel)
		XCTAssertEqual(Viewer.decide(URL(string: "kiso-view://file/../x"), mainFrame: true, tapped: true), .cancel)
		XCTAssertEqual(Viewer.decide(URL(string: "mailto:a@b.c"), mainFrame: true, tapped: true), .cancel)
	}

	/// A download that ends after the viewer closed (or Open it again overtook it) leaves no file behind and builds no player; a computer
	/// that does not answer is named as such, not as an ended preview. The wait ignores cancellation, as a download that already ended does.
	func testALoadTheViewerOutlivedLeavesNoFileAndAComputerThatDoesNotAnswerIsSaidSo() async throws {
		let written = Locked()
		let late = ViewerViewController.Opened(name: "a.pdf", kind: "pdf", fetch: { _ in (Data(), 404, "") }) { _, file in
			await withCheckedContinuation { c in DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { c.resume() } }
			try Data("%PDF-1.4".utf8).write(to: file)
			written.add(file.path)
			return 200
		}
		let viewer = ViewerViewController(name: "a.pdf", computer: "Studio", modes: [], ask: { late }) { _ in }
		viewer.loadViewIfNeeded()
		try await Task.sleep(for: .milliseconds(50))
		viewer.viewDidDisappear(false)
		try await Task.sleep(for: .milliseconds(600))
		XCTAssertEqual(written.all.count, 1)
		XCTAssertFalse(FileManager.default.fileExists(atPath: written.all.first ?? "/"), "the file written after the viewer closed is deleted")
		XCTAssertTrue(viewer.children.isEmpty, "no player is built on a closed viewer")

		let lost = ViewerViewController(name: "a.pdf", computer: "Studio", modes: [], ask: { throw HostError.unreachable }) { _ in }
		lost.loadViewIfNeeded()
		try await Task.sleep(for: .milliseconds(200))
		func labels(_ v: UIView) -> [String] { ((v as? UILabel)?.text).map { [$0] } ?? [] + v.subviews.flatMap(labels) }
		XCTAssertTrue(labels(lost.view).contains("Can't reach Studio"), "\(labels(lost.view))")
		XCTAssertFalse(labels(lost.view).contains("This preview ended."))
	}
}
