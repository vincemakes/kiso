@testable import Kiso
import XCTest

final class PairCodeTests: XCTestCase {
	func code(_ object: [String: String]) -> String {
		PairCode.prefix + Base64URL.encode(try! JSONSerialization.data(withJSONObject: object))
	}

	let good = String(repeating: "A", count: 43)

	func testReadsTheCodeTheComputerDraws() {
		let pair = PairCode(code(["u": "https://mac-studio.tail1234.ts.net", "c": good]))
		XCTAssertEqual(pair?.origin.absoluteString, "https://mac-studio.tail1234.ts.net")
		XCTAssertEqual(pair?.code, good)
		XCTAssertNotNil(PairCode("  \(code(["u": "https://mac-studio.tail1234.ts.net:8443/", "c": good]))\n"))
	}

	func testRefusesAnythingButABareHttpsOrigin() {
		for u in ["http://mac-studio.tail1234.ts.net", "https://user@mac-studio.ts.net", "https://mac-studio.ts.net/w/x",
		          "https://mac-studio.ts.net?a=1", "https://mac-studio.ts.net#c=1", "kiso://pair", "javascript:alert(1)", ""] {
			XCTAssertNil(PairCode(code(["u": u, "c": good])), u)
		}
	}

	func testALocalHostOnlyWhenAskedFor() {
		let local = code(["u": "http://127.0.0.1:4318", "c": good])
		XCTAssertNil(PairCode(local))
		XCTAssertNotNil(PairCode(local, allowLocal: true))
		XCTAssertNil(PairCode(code(["u": "http://192.168.1.2", "c": good]), allowLocal: true))
	}

	func testNotALinkAndNotAShortCode() {
		XCTAssertNil(PairCode("kiso://pair?u=https://a.ts.net&c=\(good)"))
		XCTAssertNil(PairCode(code(["u": "https://a.ts.net", "c": "short"])))
		XCTAssertNil(PairCode(code(["u": "https://a.ts.net", "c": good + "!"])))
		XCTAssertNil(PairCode("KISO-PAIR-1 not-json"))
	}
}

/// Answers each request with what the test set, and keeps what was sent.
final class Stub: URLProtocol {
	nonisolated(unsafe) static var answer: (Int, [String: String], Data) = (200, [:], Data())
	nonisolated(unsafe) static var fail = false
	nonisolated(unsafe) static var sent: [URLRequest] = []

	override class func canInit(with request: URLRequest) -> Bool { true }
	override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
	override func startLoading() {
		var request = request
		if request.httpBody == nil, let stream = request.httpBodyStream {
			stream.open()
			var data = Data(), buffer = [UInt8](repeating: 0, count: 4096)
			while stream.hasBytesAvailable { let n = stream.read(&buffer, maxLength: buffer.count); if n <= 0 { break }; data.append(buffer, count: n) }
			request.httpBody = data
		}
		Self.sent.append(request)
		if Self.fail { return client!.urlProtocol(self, didFailWithError: URLError(.cannotConnectToHost)) }
		let (status, headers, body) = Self.answer
		client!.urlProtocol(self, didReceive: HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: headers)!,
		                    cacheStoragePolicy: .notAllowed)
		client!.urlProtocol(self, didLoad: body)
		client!.urlProtocolDidFinishLoading(self)
	}

	override func stopLoading() {}
}

final class HostClientTests: XCTestCase {
	let origin = URL(string: "https://mac-studio.tail1234.ts.net")!
	let host = HostClient(protocolClasses: [Stub.self])

	override func setUp() {
		Stub.sent = []
		Stub.fail = false
	}

	func json(_ request: URLRequest) -> [String: Any] {
		(try? JSONSerialization.jsonObject(with: request.httpBody ?? Data()) as? [String: Any]) ?? [:]
	}

	func testPairingSendsTheKeyAndTheSendSecretButNoRelayAddress() async throws {
		Stub.answer = (200, [:], Data(#"{"deviceId":"dev1","deviceSecret":"sec1","computer":"mac-studio"}"#.utf8))
		let paired = try await host.pair(origin: origin, code: "c0de", name: "iPhone", keyId: "k1", noticeKey: Data([1, 2, 3]),
		                                 relay: .init(id: "r1", sendSecret: "send1"))
		XCTAssertEqual(paired, Paired(deviceId: "dev1", deviceSecret: "sec1", computer: "mac-studio", version: nil))
		let sent = Stub.sent[0]
		XCTAssertEqual(sent.url?.path, "/auth/device")
		XCTAssertEqual(sent.value(forHTTPHeaderField: "origin"), "https://mac-studio.tail1234.ts.net")
		let body = json(sent)
		XCTAssertEqual(body["noticeKey"] as? String, "AQID")
		XCTAssertEqual(body["relay"] as? [String: String], ["id": "r1", "sendSecret": "send1"])
		XCTAssertFalse(String(data: sent.httpBody!, encoding: .utf8)!.contains("url"))
	}

	func testARefusedCodeAndANothingAnswered() async {
		Stub.answer = (401, [:], Data())
		await XCTAssertThrowsAsync(try await host.pair(origin: origin, code: "x", name: "i", keyId: "k", noticeKey: Data(), relay: nil), HostError.codeRefused)
		Stub.fail = true
		await XCTAssertThrowsAsync(try await host.signIn(origin: origin, deviceId: "d", deviceSecret: "s"), HostError.unreachable)
	}

	func testSignInGivesTheCookieAndARefusedSecretMeansSignedOut() async throws {
		Stub.answer = (200, ["Set-Cookie": "__Host-kiso_web=abc; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=86400"], Data())
		let cookie = try await host.signIn(origin: origin, deviceId: "d", deviceSecret: "s")
		XCTAssertEqual(cookie.name, "__Host-kiso_web")
		XCTAssertEqual(cookie.value, "abc")
		XCTAssertTrue(cookie.isHTTPOnly)
		Stub.answer = (401, [:], Data(#"{"error":"unknown_device"}"#.utf8))
		await XCTAssertThrowsAsync(try await host.signIn(origin: origin, deviceId: "d", deviceSecret: "s"), HostError.signedOut)
		Stub.answer = (401, [:], Data())
		await XCTAssertThrowsAsync(try await host.signIn(origin: origin, deviceId: "d", deviceSecret: "s"), HostError.turnedAway(401))
	}

	func testAnAnswerNamesTheDecisionAndTheDigestAndAStaleOneIsRefused() async throws {
		let cookie = HTTPCookie(properties: [.name: "__Host-kiso_web", .value: "abc", .domain: origin.host!, .path: "/"])!
		Stub.answer = (204, [:], Data())
		try await host.answer(origin: origin, cookie: cookie, .init(key: "w1", session: "s1", decision: "d1", verdict: "allow", digest: "dg"))
		let sent = Stub.sent[0]
		XCTAssertEqual(sent.url?.path, "/desk/device-answer")
		XCTAssertEqual(sent.value(forHTTPHeaderField: "cookie"), "__Host-kiso_web=abc")
		XCTAssertEqual(json(sent) as? [String: String], ["key": "w1", "session": "s1", "decision": "d1", "verdict": "allow", "digest": "dg"])
		Stub.answer = (409, [:], Data(#"{"failed":"answered"}"#.utf8))
		await XCTAssertThrowsAsync(try await host.answer(origin: origin, cookie: cookie, .init(key: "w1", session: "s1", decision: "d1", verdict: "deny", digest: nil)),
		                           HostError.answerRefused("answered"))
	}
}

final class RelayClientTests: XCTestCase {
	func testOnlyHttpsAndTheSecretsStayOnThePhone() async throws {
		XCTAssertNil(RelayClient(base: URL(string: "http://relay.example")))
		XCTAssertNil(RelayClient(base: nil))
		let relay = RelayClient(base: URL(string: "https://relay.example")!, protocolClasses: [Stub.self])!
		Stub.sent = []
		Stub.fail = false
		Stub.answer = (200, [:], Data(#"{"id":"r1"}"#.utf8))
		let row = try await relay.register(token: Data([0xAB, 0x01]), sandbox: true)
		let body = try JSONSerialization.jsonObject(with: Stub.sent[0].httpBody!) as! [String: String]
		XCTAssertEqual(body["token"], "ab01")
		XCTAssertEqual(body["phoneHash"], RelayClient.hash(row.phoneSecret))
		XCTAssertEqual(body["sendHash"], RelayClient.hash(row.sendSecret))
		XCTAssertNotEqual(row.phoneSecret, row.sendSecret)
		XCTAssertFalse(body.values.contains(row.phoneSecret) || body.values.contains(row.sendSecret))
	}
}

final class KeychainTests: XCTestCase {
	func testKeepsReadsAndForgetsEachItem() throws {
		let keychain = Keychain(service: "dev.kiso.phone.tests.\(UUID().uuidString)", group: nil)
		XCTAssertEqual(keychain.read(.deviceSecret(deviceId: "a")), .notFound)
		try keychain.set(Data("one".utf8), for: .deviceSecret(deviceId: "a"))
		try keychain.set(Data("two".utf8), for: .deviceSecret(deviceId: "a"))
		try keychain.set(Data("other".utf8), for: .deviceSecret(deviceId: "b"))
		try keychain.set(Data(repeating: 7, count: 32), for: .noticeKey(keyId: "k1"))
		XCTAssertEqual(keychain.read(.deviceSecret(deviceId: "a")), .found(Data("two".utf8)))
		XCTAssertNotNil(keychain.noticeKey("k1"))
		XCTAssertNil(keychain.noticeKey("k2"))
		keychain.remove(.deviceSecret(deviceId: "a"))
		XCTAssertEqual(keychain.read(.deviceSecret(deviceId: "a")), .notFound)
		XCTAssertEqual(keychain.read(.deviceSecret(deviceId: "b")), .found(Data("other".utf8)))
	}

	/// 6: the extension shares only the notice key; the secrets that sign in and change the relay row stay in the app's own group.
	func testOnlyTheNoticeKeyIsShared() {
		let keychain = Keychain(service: "s", appGroup: "TEAM.dev.kiso.phone", sharedGroup: "TEAM.dev.kiso.phone.shared")
		XCTAssertEqual(keychain.group(for: .noticeKey(keyId: "k")), "TEAM.dev.kiso.phone.shared")
		XCTAssertEqual(keychain.group(for: .deviceSecret(deviceId: "d")), "TEAM.dev.kiso.phone")
		XCTAssertEqual(keychain.group(for: .phoneSecret(deviceId: "d")), "TEAM.dev.kiso.phone")
	}
}

func XCTAssertThrowsAsync<E: Error & Equatable>(_ body: @autoclosure () async throws -> some Any, _ expected: E,
                                               file: StaticString = #filePath, line: UInt = #line) async {
	do {
		_ = try await body()
		XCTFail("did not throw", file: file, line: line)
	} catch {
		XCTAssertEqual(error as? E, expected, file: file, line: line)
	}
}

final class NoticePermissionTests: XCTestCase {
	func testEachAnswerOfIOSHasItsState() {
		XCTAssertEqual(NoticePermission(.notDetermined), .notAsked)
		XCTAssertEqual(NoticePermission(.denied), .refused)
		XCTAssertEqual(NoticePermission(.authorized), .allowed)
		XCTAssertEqual(NoticePermission(.provisional), .allowed)
		XCTAssertEqual(NoticePermission(.ephemeral), .allowed)
	}
}
