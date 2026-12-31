@testable import Kiso
import WebKit
import XCTest

/// A computer that signs this phone out while the app is open (fault f, 2026-12-31): the page's own "Not signed in" never stays,
/// and a signed-out answer always goes to pairing, naming the computer, as it does at launch.
@MainActor
final class SignOutTests: XCTestCase {
	func testASignedOutAnswerGoesToPairingWhereverItIsHeard() {
		XCTAssertEqual(ShellViewController.after(HostError.signedOut), .pair)
		XCTAssertEqual(ShellViewController.after(nil), .stay)
		XCTAssertEqual(ShellViewController.after(HostError.unreachable), .down(.unreachable))
		XCTAssertEqual(ShellViewController.after(HostError.turnedAway(403)), .down(.turnedAway))
	}

	func testPairingSaysWhichComputerSignedThisPhoneOut() {
		let pair = PairViewController(signedOutBy: "Studio")
		pair.loadViewIfNeeded()
		func labels(_ v: UIView) -> [String] { ((v as? UILabel)?.text).map { [$0] } ?? [] + v.subviews.flatMap(labels) }
		XCTAssertTrue(labels(pair.view).contains("Studio signed this phone out. Pair it again to use Kiso here."), "\(labels(pair.view))")
	}

	final class Heard: NSObject, WKScriptMessageHandler {
		var bodies: [[String: String]] = []
		func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
			if let body = message.body as? [String: String] { bodies.append(body) }
		}
	}

	/// The page draws its signed-out screen after a 401 on its own requests, which no navigation shows the app: the watcher tells it.
	func testThePagesOwnSignedOutScreenTellsTheAppOnce() async throws {
		let heard = Heard()
		let config = WKWebViewConfiguration()
		config.websiteDataStore = .nonPersistent()
		config.userContentController.add(heard, name: "kiso")
		config.userContentController.addUserScript(WKUserScript(source: ShellViewController.signedOutWatch, injectionTime: .atDocumentStart, forMainFrameOnly: true))
		let web = WKWebView(frame: CGRect(x: 0, y: 0, width: 390, height: 800), configuration: config)
		web.loadHTMLString("<div id=root><p>the list</p></div>", baseURL: URL(string: "https://studio.example/"))
		for _ in 0 ..< 50 where web.isLoading { try await Task.sleep(for: .milliseconds(50)) }
		try await Task.sleep(for: .milliseconds(200))
		XCTAssertEqual(heard.bodies, [], "nothing while the page is signed in")
		_ = try await web.evaluateJavaScript("document.getElementById('root').innerHTML = '<div class=signedout data-kind=signedout>Not signed in.</div>'; document.getElementById('root').append(document.createElement('p')); 1")
		try await Task.sleep(for: .milliseconds(300))
		XCTAssertEqual(heard.bodies, [["link": "signedout"]])
	}
}
