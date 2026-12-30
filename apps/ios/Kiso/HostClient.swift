import Foundation

enum HostError: Error, Equatable {
	/// the computer refused this phone's secret: it was signed out there, or its row aged out
	case signedOut
	/// nothing answered: the computer sleeps, Tailscale is off, or the address is wrong
	case unreachable
	/// the code was wrong, used or expired
	case codeRefused
	/// the decision no longer waits, was answered elsewhere, or is not what this phone was shown; the host names which
	case answerRefused(String)
	case http(Int)
	case badAnswer
}

/// What pairing leaves on the phone; the secret itself goes to the Keychain.
struct Paired: Equatable {
	let deviceId: String
	let deviceSecret: String
	let computer: String
}

/// The doors of kiso web a phone uses (ADR-0073 §§ 2, 3, 6). Each request is its own: no cookie jar, no cache, nothing on disk.
/// The session cookie goes only into the web view's memory.
final class HostClient {
	private let session: URLSession

	init(protocolClasses: [AnyClass]? = nil) {
		let config = URLSessionConfiguration.ephemeral
		config.httpCookieAcceptPolicy = .never
		config.httpShouldSetCookies = false
		config.urlCache = nil
		config.timeoutIntervalForRequest = 15
		if let protocolClasses { config.protocolClasses = protocolClasses }
		session = URLSession(configuration: config)
	}

	struct Relay: Encodable, Equatable {
		let id: String
		let sendSecret: String
	}

	func pair(origin: URL, code: String, name: String, keyId: String, noticeKey: Data, relay: Relay?) async throws -> Paired {
		struct Body: Encodable {
			let code: String, name: String, keyId: String, noticeKey: String
			let relay: Relay?
		}
		let body = Body(code: code, name: String(name.prefix(64)), keyId: keyId, noticeKey: Base64URL.encode(noticeKey), relay: relay)
		let (data, response) = try await post(origin, "auth/device", body)
		switch response.statusCode {
		case 200:
			guard let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
			      let deviceId = object["deviceId"] as? String, let secret = object["deviceSecret"] as? String,
			      let computer = object["computer"] as? String else { throw HostError.badAnswer }
			return Paired(deviceId: deviceId, deviceSecret: secret, computer: computer)
		case 401, 403, 404, 429: throw HostError.codeRefused
		default: throw HostError.http(response.statusCode)
		}
	}

	/// The same cookie a signed-in browser holds, for this launch only.
	func signIn(origin: URL, deviceId: String, deviceSecret: String) async throws -> HTTPCookie {
		let (_, response) = try await post(origin, "auth/device-session", ["deviceId": deviceId, "deviceSecret": deviceSecret])
		switch response.statusCode {
		case 200: return try cookie(response, origin)
		case 401, 403: throw HostError.signedOut
		default: throw HostError.http(response.statusCode)
		}
	}

	/// Development only: the browser's own one-time connect code (`/auth/connect`), before the phone doors exist on a host.
	func connect(origin: URL, code: String) async throws -> HTTPCookie {
		let (_, response) = try await post(origin, "auth/connect", ["code": code])
		guard response.statusCode == 200 else { throw HostError.codeRefused }
		return try cookie(response, origin)
	}

	struct Answer: Encodable, Equatable {
		let key: String, session: String, decision: String, verdict: String
		let digest: String?
	}

	/// One answer to one decision. The host applies it once; it never becomes a rule or a change of mode (ADR-0073 § 6.4).
	func answer(origin: URL, cookie: HTTPCookie, _ answer: Answer) async throws {
		let (data, response) = try await post(origin, "desk/device-answer", answer, cookie: cookie)
		switch response.statusCode {
		case 200, 204: return
		case 401, 403: throw HostError.signedOut
		case 409:
			let failed = (try? JSONSerialization.jsonObject(with: data) as? [String: Any])?["failed"] as? String
			throw HostError.answerRefused(failed ?? "refused")
		default: throw HostError.http(response.statusCode)
		}
	}

	/// Best effort: the phone forgets the computer whatever the answer.
	func revoke(origin: URL, deviceId: String, deviceSecret: String) async {
		_ = try? await post(origin, "auth/device-revoke", ["deviceId": deviceId, "deviceSecret": deviceSecret])
	}

	private func post(_ origin: URL, _ path: String, _ body: some Encodable, cookie: HTTPCookie? = nil) async throws -> (Data, HTTPURLResponse) {
		var request = URLRequest(url: origin.appendingPathComponent(path))
		request.httpMethod = "POST"
		request.setValue("application/json", forHTTPHeaderField: "content-type")
		// the host's doors accept a request only from its own origin, as a browser on it would send
		request.setValue(origin.absoluteString.trimmingCharacters(in: CharacterSet(charactersIn: "/")), forHTTPHeaderField: "origin")
		if let cookie { request.setValue("\(cookie.name)=\(cookie.value)", forHTTPHeaderField: "cookie") }
		request.httpBody = try JSONEncoder().encode(body)
		do {
			let (data, response) = try await session.data(for: request)
			guard let http = response as? HTTPURLResponse else { throw HostError.badAnswer }
			return (data, http)
		} catch let error as URLError {
			throw error.code == .cancelled ? error : HostError.unreachable
		}
	}

	private func cookie(_ response: HTTPURLResponse, _ origin: URL) throws -> HTTPCookie {
		let fields = response.allHeaderFields.reduce(into: [String: String]()) { out, pair in
			if let k = pair.key as? String, let v = pair.value as? String { out[k] = v }
		}
		guard let cookie = HTTPCookie.cookies(withResponseHeaderFields: fields, for: origin).first(where: { $0.name.hasPrefix("__Host-kiso_web") || $0.name.hasPrefix("kiso_web") })
		else { throw HostError.badAnswer }
		return cookie
	}
}
