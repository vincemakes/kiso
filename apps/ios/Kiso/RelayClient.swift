import CryptoKit
import Foundation

/// The notice relay (ADR-0073 § 5). Its address is built in (`KisoRelayURL` in Info.plist, from `Config/Kiso.xcconfig`); empty
/// means none, and the phone pairs without one. The phone makes both secrets: the phone secret never leaves it, the send secret
/// goes to the computer.
final class RelayClient {
	let base: URL
	private let session: URLSession

	init?(base: URL?, protocolClasses: [AnyClass]? = nil) {
		guard let base, base.scheme == "https" else { return nil }
		self.base = base
		let config = URLSessionConfiguration.ephemeral
		config.httpCookieAcceptPolicy = .never
		config.urlCache = nil
		config.timeoutIntervalForRequest = 15
		if let protocolClasses { config.protocolClasses = protocolClasses }
		session = URLSession(configuration: config)
	}

	static var builtIn: RelayClient? {
		(Bundle.main.object(forInfoDictionaryKey: "KisoRelayURL") as? String).flatMap { URL(string: $0) }.flatMap { RelayClient(base: $0) }
	}

	struct Row: Equatable {
		let id: String
		let phoneSecret: String
		let sendSecret: String
	}

	static func hash(_ secret: String) -> String {
		Base64URL.encode(Data(SHA256.hash(data: Data(secret.utf8))))
	}

	func register(token: Data, sandbox: Bool) async throws -> Row {
		let phoneSecret = Base64URL.random(32), sendSecret = Base64URL.random(32)
		let body: [String: String] = ["token": token.map { String(format: "%02x", $0) }.joined(), "env": sandbox ? "sandbox" : "production",
		                              "phoneHash": Self.hash(phoneSecret), "sendHash": Self.hash(sendSecret)]
		let data = try await send("POST", "v1/phones", body, secret: nil)
		guard let id = (try? JSONSerialization.jsonObject(with: data) as? [String: Any])?["id"] as? String else { throw HostError.badAnswer }
		return Row(id: id, phoneSecret: phoneSecret, sendSecret: sendSecret)
	}

	func update(id: String, phoneSecret: String, token: Data) async throws {
		_ = try await send("PUT", "v1/phones/\(id)", ["token": token.map { String(format: "%02x", $0) }.joined()], secret: phoneSecret)
	}

	func remove(id: String, phoneSecret: String) async {
		_ = try? await send("DELETE", "v1/phones/\(id)", nil as [String: String]?, secret: phoneSecret)
	}

	private func send(_ method: String, _ path: String, _ body: [String: String]?, secret: String?) async throws -> Data {
		var request = URLRequest(url: base.appendingPathComponent(path))
		request.httpMethod = method
		if let secret { request.setValue("Bearer \(secret)", forHTTPHeaderField: "authorization") }
		if let body {
			request.setValue("application/json", forHTTPHeaderField: "content-type")
			request.httpBody = try JSONEncoder().encode(body)
		}
		let (data, response) = try await session.data(for: request)
		guard let http = response as? HTTPURLResponse, (200 ..< 300).contains(http.statusCode) else { throw HostError.badAnswer }
		return data
	}
}
