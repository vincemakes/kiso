import Foundation

enum HostError: Error, Equatable {
	/// the computer said, in so many words, that it does not know this phone (`401 {"error":"unknown_device"}`): signed out there,
	/// or its row aged out. The only answer that makes the phone forget a computer.
	case signedOut
	/// the computer's address turned this request away before looking at the phone (ADR-0066's checks: another Tailscale login,
	/// a missing proxy header, a host started without --remote). The pairing is kept.
	case turnedAway(Int)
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
	/// kiso's version on that computer, when it says
	let version: String?
}

/// The doors of kiso web a phone uses (ADR-0074 §§ 2, 3, 6). Each request is its own: no cookie jar, no cache, nothing on disk.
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
			return Paired(deviceId: deviceId, deviceSecret: secret, computer: computer, version: object["version"] as? String)
		case 401, 403, 404, 429: throw HostError.codeRefused
		default: throw HostError.http(response.statusCode)
		}
	}

	/// The same cookie a signed-in browser holds, for this launch only.
	func signIn(origin: URL, deviceId: String, deviceSecret: String) async throws -> HTTPCookie {
		let (data, response) = try await post(origin, "auth/device-session", ["deviceId": deviceId, "deviceSecret": deviceSecret])
		if response.statusCode == 200 { return try cookie(response, origin) }
		throw Self.refusal(response.statusCode, data)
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

	/// One answer to one decision. The host applies it once; it never becomes a rule or a change of mode (ADR-0074 § 6.4).
	func answer(origin: URL, cookie: HTTPCookie, _ answer: Answer) async throws {
		let (data, response) = try await post(origin, "desk/device-answer", answer, cookie: cookie)
		switch response.statusCode {
		case 200, 204: return
		case 409:
			let failed = (try? JSONSerialization.jsonObject(with: data) as? [String: Any])?["failed"] as? String
			throw HostError.answerRefused(failed ?? "refused")
		default: throw Self.refusal(response.statusCode, data)
		}
	}

	/// Which notices this computer sends this phone (Settings › Notifications). A push cannot be dropped on the phone without an
	/// entitlement Apple grants rarely, so the computer leaves out what the person turned off.
	func notices(origin: URL, cookie: HTTPCookie, approval: Bool, done: Bool) async throws {
		let (data, response) = try await post(origin, "desk/device-notices", ["approval": approval, "done": done], cookie: cookie)
		guard (200 ..< 300).contains(response.statusCode) else { throw Self.refusal(response.statusCode, data) }
	}

	/// 401 with `unknown_device` is the host forgetting this phone; any other 401 or 403 is the address turning it away.
	static func refusal(_ status: Int, _ data: Data) -> HostError {
		let error = (try? JSONSerialization.jsonObject(with: data) as? [String: Any])?["error"] as? String
		if status == 401, error == "unknown_device" { return .signedOut }
		if status == 401 || status == 403 { return .turnedAway(status) }
		return .http(status)
	}

	/// Best effort: the phone forgets the computer whatever the answer.
	/// One file of a viewer ticket's folder (`GET /desk/viewer/<ticket>/<rel>`, ADR-0074 § 9): its bytes, status and type.
	func viewerFile(origin: URL, cookie: HTTPCookie, ticket: String, rel: String) async throws -> (Data, Int, String) {
		let request = try viewerRequest(origin: origin, cookie: cookie, ticket: ticket, rel: rel)
		do {
			let (data, response) = try await session.data(for: request)
			guard let http = response as? HTTPURLResponse else { throw HostError.badAnswer }
			return (data, http.statusCode, http.value(forHTTPHeaderField: "content-type") ?? "application/octet-stream")
		} catch let error as URLError {
			throw error.code == .cancelled ? error : HostError.unreachable
		}
	}

	struct ViewerTicket: Decodable { let ticket: String; let name: String; let kind: String }
	/// The host's refusal of a viewer ticket, in its words (not a page, a PDF, a video or a sound; outside the folder; gone).
	struct ViewerRefused: Error { let words: String }

	/// `POST /desk/device-viewer {key, path}` (ADR-0066 § 4): a ticket for `path`'s folder, for this phone's session alone.
	func viewerTicket(origin: URL, cookie: HTTPCookie, key: String?, path: String) async throws -> ViewerTicket {
		struct Ask: Encodable { let key: String?; let path: String }
		let (data, response) = try await post(origin, "desk/device-viewer", Ask(key: key, path: path), cookie: cookie)
		guard response.statusCode == 200 else {
			throw ViewerRefused(words: ((try? JSONSerialization.jsonObject(with: data)) as? [String: Any])?["error"] as? String ?? "This preview ended.")
		}
		return try JSONDecoder().decode(ViewerTicket.self, from: data)
	}

	/// The same, written to `file` as it comes (a long video never sits in memory); the status. Only a 200 leaves the file.
	func viewerDownload(origin: URL, cookie: HTTPCookie, ticket: String, rel: String, to file: URL) async throws -> Int {
		let request = try viewerRequest(origin: origin, cookie: cookie, ticket: ticket, rel: rel)
		do {
			let (temporary, response) = try await session.download(for: request)
			guard let http = response as? HTTPURLResponse else { throw HostError.badAnswer }
			if http.statusCode == 200 { try FileManager.default.moveItem(at: temporary, to: file) } else { try? FileManager.default.removeItem(at: temporary) }
			return http.statusCode
		} catch let error as URLError {
			throw error.code == .cancelled ? error : HostError.unreachable
		}
	}

	private func viewerRequest(origin: URL, cookie: HTTPCookie, ticket: String, rel: String) throws -> URLRequest {
		let escaped = rel.split(separator: "/").map { $0.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed.subtracting(["/"])) ?? "" }
		let base = origin.absoluteString.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
		guard let url = URL(string: "\(base)/desk/viewer/\(ticket)/\(escaped.joined(separator: "/"))") else { throw HostError.badAnswer }
		var request = URLRequest(url: url)
		request.setValue("\(cookie.name)=\(cookie.value)", forHTTPHeaderField: "cookie")
		return request
	}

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
