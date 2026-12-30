@testable import Kiso
import XCTest

/// A secret store whose reads the test decides.
final class FakeSecrets: SecretStore {
	var items: [String: Data] = [:]
	var unavailable = false
	func set(_ data: Data, for item: Keychain.Item) throws { items[item.account] = data }
	func read(_ item: Keychain.Item) -> KeychainRead {
		if unavailable { return .unavailable(errSecInteractionNotAllowed) }
		return items[item.account].map { .found($0) } ?? .notFound
	}
	func remove(_ item: Keychain.Item) { items[item.account] = nil }
}

/// The review of 2026-12-30. The tests marked "red first" were run against the code before the fix and failed there
/// (a 403 read as signed out; an Allow sent while it is off); the rest test seams the fixes made.
@MainActor
final class ReviewTests: XCTestCase {
	let origin = URL(string: "https://mac-studio.tail1234.ts.net")!
	let laptop = URL(string: "https://work-laptop.tail1234.ts.net")!
	var secrets = FakeSecrets()

	override func setUp() {
		Stub.sent = []
		Stub.fail = false
		secrets = FakeSecrets()
	}

	func phone(token: @escaping () -> Void = {}) -> Phone {
		Phone(defaults: UserDefaults(suiteName: UUID().uuidString)!, keychain: secrets, host: HostClient(protocolClasses: [Stub.self]),
		      relay: nil, askForToken: token)
	}

	func paired(_ phone: Phone, _ origin: URL, id: String, key: String) -> Computer {
		let computer = Computer(origin: origin, name: origin.host!, deviceId: id, keyId: key, relayId: nil, local: false)
		phone.save(computer)
		try? secrets.set(Data("secret-\(id)".utf8), for: .deviceSecret(deviceId: id))
		try? secrets.set(Data(repeating: 1, count: 32), for: .noticeKey(keyId: key))
		return computer
	}

	/// 1a: a locked phone cannot read its "when unlocked" secret; that is not "not paired".
	func testALockedPhoneKeepsItsPairing() async {
		let phone = phone()
		let computer = paired(phone, origin, id: "d1", key: "k1")
		secrets.unavailable = true
		await XCTAssertThrowsAsync(try await phone.signIn(computer), PhoneError.locked)
		secrets.unavailable = false
		XCTAssertEqual(phone.computers.count, 1)
		XCTAssertNotNil(secrets.items["notice-key.k1"])
	}

	func testOnlyARealNotFoundForgets() async {
		let phone = phone()
		let computer = paired(phone, origin, id: "d1", key: "k1")
		secrets.items["device-secret.d1"] = nil
		await XCTAssertThrowsAsync(try await phone.signIn(computer), HostError.signedOut)
		XCTAssertTrue(phone.computers.isEmpty)
	}

	/// 1b, red first: a 403 is ADR-0066's checks (another Tailscale login, no proxy header, no --remote), not "this phone is
	/// unknown"; the pairing stays. Only `401 unknown_device` forgets.
	func testA403KeepsThePairingAndUnknownDeviceForgets() async {
		let phone = phone()
		let computer = paired(phone, origin, id: "d1", key: "k1")
		Stub.answer = (403, [:], Data())
		await XCTAssertThrowsAsync(try await phone.signIn(computer), HostError.turnedAway(403))
		Stub.answer = (401, [:], Data(#"{"error":"forbidden"}"#.utf8))
		await XCTAssertThrowsAsync(try await phone.signIn(computer), HostError.turnedAway(401))
		XCTAssertEqual(phone.computers.count, 1)
		Stub.answer = (401, [:], Data(#"{"error":"unknown_device"}"#.utf8))
		await XCTAssertThrowsAsync(try await phone.signIn(computer), HostError.signedOut)
		XCTAssertTrue(phone.computers.isEmpty)
		XCTAssertNil(secrets.items["notice-key.k1"])
	}

	/// 7, red first: while Allow on the notice is off, an Allow that reaches the app anyway is refused, not sent.
	func testAllowIsNotSentWhileItIsOff() async {
		XCTAssertFalse(Flags.allowOnNotice)
		let phone = phone()
		_ = paired(phone, origin, id: "d1", key: "k1")
		Stub.answer = (200, ["Set-Cookie": "__Host-kiso_web=abc; Path=/; Secure; HttpOnly"], Data())
		let info: [AnyHashable: Any] = ["keyId": "k1", "key": "w1", "session": "s1", "decision": "d1", "digest": "dg"]
		await phone.answer(verdict: Action.allow, info: info)
		XCTAssertFalse(Stub.sent.contains { $0.url?.path == "/desk/device-answer" })
		await phone.answer(verdict: Action.deny, info: info)
		XCTAssertTrue(Stub.sent.contains { $0.url?.path == "/desk/device-answer" })
	}

	/// 9: several computers, each with its own secrets; an answer goes to the computer the notice came from.
	func testSeveralComputersEachWithItsOwnSecrets() async {
		let phone = phone()
		let studio = paired(phone, origin, id: "d1", key: "k1")
		_ = paired(phone, laptop, id: "d2", key: "k2")
		phone.use("d1")
		XCTAssertEqual(phone.computer(keyId: "k2")?.deviceId, "d2")
		Stub.answer = (200, ["Set-Cookie": "__Host-kiso_web=abc; Path=/; Secure; HttpOnly"], Data())
		await phone.answer(verdict: Action.deny, info: ["keyId": "k2", "key": "w1", "session": "s1", "decision": "d1"])
		XCTAssertEqual(Stub.sent.last?.url?.host, laptop.host)
		XCTAssertEqual(String(data: Stub.sent.first?.httpBody ?? Data(), encoding: .utf8)?.contains("secret-d2"), true)
		await phone.forget(studio)
		XCTAssertEqual(phone.computers.map(\.deviceId), ["d2"])
		XCTAssertEqual(phone.computer?.deviceId, "d2")
		XCTAssertNotNil(secrets.items["device-secret.d2"])
		XCTAssertNil(secrets.items["device-secret.d1"])
	}

	func testPairingAddsAComputerAndPairingOneAgainReplacesIt() async throws {
		let phone = phone()
		_ = paired(phone, laptop, id: "d2", key: "k2")
		Stub.answer = (200, [:], Data(#"{"deviceId":"d1","deviceSecret":"s1","computer":"mac-studio","version":"0.63.0"}"#.utf8))
		let code = PairCode(PairCode.prefix + Base64URL.encode(try JSONSerialization.data(withJSONObject: ["u": origin.absoluteString, "c": String(repeating: "A", count: 43)])))!
		try await phone.pair(code, name: "iPhone")
		XCTAssertEqual(Set(phone.computers.map(\.deviceId)), ["d1", "d2"])
		XCTAssertEqual(phone.computer?.version, "0.63.0")
		Stub.answer = (200, [:], Data(#"{"deviceId":"d3","deviceSecret":"s3","computer":"mac-studio"}"#.utf8))
		try await phone.pair(code, name: "iPhone")
		XCTAssertEqual(Set(phone.computers.map(\.deviceId)), ["d2", "d3"])
		XCTAssertNil(secrets.items["device-secret.d1"])
	}

	/// 4: each wait for the device token has its own timer; an earlier call's timer never ends a later call's wait.
	func testOneTimerNeverEndsAnotherWait() async {
		let phone = phone()
		let first = Task { await phone.token(within: 0.2) }
		try? await Task.sleep(for: .milliseconds(50))
		let second = Task { await phone.token(within: 5) }
		try? await Task.sleep(for: .milliseconds(400))
		phone.received(token: Data([1, 2]))
		let a = await first.value, b = await second.value
		XCTAssertNil(a)
		XCTAssertEqual(b, Data([1, 2]))
	}
}

final class NavigationTests: XCTestCase {
	let origin = URL(string: "https://mac-studio.tail1234.ts.net")!

	/// 3: only a link the person tapped, in the main frame, leaves for Safari; a page cannot throw anyone out on its own.
	func testOnlyATappedMainFrameLinkLeaves() {
		let away = URL(string: "https://example.com/x")!
		XCTAssertEqual(Navigation.decide(away, origin: origin, mainFrame: true, tapped: true), .outside)
		XCTAssertEqual(Navigation.decide(away, origin: origin, mainFrame: true, tapped: false), .cancel)
		XCTAssertEqual(Navigation.decide(away, origin: origin, mainFrame: false, tapped: true), .cancel)
		XCTAssertEqual(Navigation.decide(away, origin: origin, mainFrame: false, tapped: false), .cancel)
		XCTAssertEqual(Navigation.decide(URL(string: "tel:123"), origin: origin, mainFrame: true, tapped: true), .cancel)
		XCTAssertEqual(Navigation.decide(URL(string: "https://mac-studio.tail1234.ts.net/w/x"), origin: origin, mainFrame: false, tapped: false), .allow)
		XCTAssertEqual(Navigation.decide(URL(string: "https://mac-studio.tail1234.ts.net:8443/"), origin: origin, mainFrame: true, tapped: false), .cancel)
		XCTAssertEqual(Navigation.decide(URL(string: "about:blank"), origin: origin, mainFrame: false, tapped: false), .allow)
	}
}

/// The second review of PR 721.
final class SecondReviewTests: XCTestCase {
	let origin = URL(string: "https://mac-studio.tail1234.ts.net")!

	/// 3: with the passcode removed, Face ID to open can never succeed: Kiso opens and turns the switch off, instead of a cover for good.
	func testNoPasscodeOpensInsteadOfLockingForGood() {
		XCTAssertEqual(LockRule.onAsk(canEvaluate: false, error: .passcodeNotSet), .openAndTurnOff)
		XCTAssertEqual(LockRule.onAsk(canEvaluate: true, error: nil), .ask)
		// anything else (Face ID locked out, not enrolled with a passcode set) still asks: the passcode opens it
		XCTAssertEqual(LockRule.onAsk(canEvaluate: false, error: .biometryLockout), .ask)
	}

	/// 4: an answer that failed because the phone was locked says so, not that the computer could not be reached.
	func testALockedPhoneIsNamedAsTheReason() {
		XCTAssertFalse(Phone.failedAnswer(PhoneError.locked, computer: "mac-studio").contains("reach"))
		XCTAssertTrue(Phone.failedAnswer(PhoneError.locked, computer: "mac-studio").contains("locked"))
		XCTAssertTrue(Phone.failedAnswer(HostError.unreachable, computer: "mac-studio").contains("Couldn't reach mac-studio"))
	}

	/// 5: only the computer's own files, and files the page built (blobs), download without a tap; the rest goes through decide.
	func testOnlyOwnOriginAndBlobsDownload() {
		XCTAssertTrue(Navigation.mayDownload(URL(string: "https://mac-studio.tail1234.ts.net/desk/fs/file?path=a"), origin: origin))
		XCTAssertTrue(Navigation.mayDownload(URL(string: "blob:https://mac-studio.tail1234.ts.net/1234"), origin: origin))
		XCTAssertFalse(Navigation.mayDownload(URL(string: "https://example.com/payload.zip"), origin: origin))
		XCTAssertFalse(Navigation.mayDownload(URL(string: "data:application/zip;base64,AAAA"), origin: origin))
		XCTAssertFalse(Navigation.mayDownload(URL(string: "https://mac-studio.tail1234.ts.net/x"), origin: nil))
	}
}

/// The review of the computer's side (PR 723) that reaches the phone.
final class ComputerSideReviewTests: XCTestCase {
	/// Right-to-left letters reorder a command on screen without any format character: refused, as the host refuses them.
	func testRightToLeftLettersAreRefused() {
		for text in ["echo \u{05E9}\u{05DC}\u{05D5}\u{05DD}", "rm \u{0645}\u{0631}\u{062D}\u{0628}\u{0627} -rf", "ls a\u{0661}b", "a\u{07C0}b", "a\u{FB1D}b",
		             "a\u{FB50}b", "a\u{FE70}b", "a\u{10900}b", "a\u{1E900}b"] {
			XCTAssertFalse(Drawable.command(text), text)
		}
		XCTAssertTrue(Drawable.command("echo \u{03A9}\u{03BC}\u{03AD}\u{03B3}\u{03B1} caf\u{00E9}"))
	}

	/// A question answered elsewhere replaces its notice with one that offers nothing and shows no command.
	func testAnAnsweredNoticeOffersNothing() {
		let now = Date()
		let notice = Notice(v: 1, kind: "answered", computer: "mac-studio", folder: "garden-planner", key: "w1", session: "s1", decision: "d1",
		                    issued: now.timeIntervalSince1970 * 1000, tool: nil, shows: nil, digest: nil)
		let shown = NoticeView.make(notice, keyId: "k1", allowOnNotice: true, now: now)
		XCTAssertEqual(shown?.title, "garden-planner was answered")
		XCTAssertEqual(shown?.category, Category.answered)
		XCTAssertNil(shown?.info["digest"])
	}
}
