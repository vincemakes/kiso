import Foundation

/// What the computer's Settings › Devices draws as a QR code: `KISO-PAIR-1 <base64url of {"u": origin, "c": code}>`.
/// It is not a link and Kiso registers no URL scheme (ADR-0073 § 2.2): another app cannot claim it, and the system Camera shows
/// it only as text. It is read inside Kiso, by its camera or a paste.
struct PairCode: Equatable {
	static let prefix = "KISO-PAIR-1 "

	let origin: URL
	let code: String

	/// `allowLocal`: an http origin at 127.0.0.1 or localhost, for a host started for the Simulator.
	init?(_ text: String, allowLocal: Bool = false) {
		let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
		guard trimmed.hasPrefix(Self.prefix), let data = Base64URL.decode(String(trimmed.dropFirst(Self.prefix.count))),
		      let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
		      let u = object["u"] as? String, let c = object["c"] as? String,
		      let origin = Self.origin(u, allowLocal: allowLocal),
		      (16 ... 128).contains(c.count), Base64URL.decode(c) != nil else { return nil }
		self.origin = origin
		self.code = c
	}

	/// Only a bare origin: a scheme, a host, maybe a port; no user, path, query or fragment.
	static func origin(_ text: String, allowLocal: Bool) -> URL? {
		guard let parts = URLComponents(string: text), let scheme = parts.scheme?.lowercased(), let host = parts.host?.lowercased(),
		      !host.isEmpty, parts.user == nil, parts.password == nil, parts.path.isEmpty || parts.path == "/",
		      parts.query == nil, parts.fragment == nil else { return nil }
		let local = host == "127.0.0.1" || host == "localhost"
		guard scheme == "https" || (allowLocal && scheme == "http" && local) else { return nil }
		var clean = URLComponents()
		clean.scheme = scheme
		clean.host = host
		clean.port = parts.port
		return clean.url
	}
}
