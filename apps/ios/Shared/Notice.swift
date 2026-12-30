import CryptoKit
import Foundation

/// What a computer seals for one phone (ADR-0074 § 4.1). Only this phone and that computer hold the key.
struct Notice: Codable, Equatable {
	let v: Int
	let kind: String
	let computer: String
	let folder: String
	let key: String
	let session: String
	let decision: String?
	/// when the computer sealed it, in ms since 1970
	let issued: Double
	let tool: String?
	/// what the tool wants to do, exactly as the approval card shows it; shell commands only
	let shows: String?
	/// the host's digest of the act (tool, full input, folder); the phone hands it back with an answer and never computes it
	let digest: String?
}

/// The part of a push only the phone can open: `d` names the key, `n` is the nonce, `c` the ciphertext followed by the 16-byte tag.
struct Sealed: Codable, Equatable {
	let v: Int
	let d: String
	let n: String
	let c: String

	init(v: Int, d: String, n: String, c: String) {
		self.v = v
		self.d = d
		self.n = n
		self.c = c
	}

	/// From a push's `userInfo["k"]`; nil when it is missing or not of this shape.
	init?(userInfo: [AnyHashable: Any]) {
		guard let k = userInfo["k"] as? [String: Any], let v = k["v"] as? Int, let d = k["d"] as? String,
		      let n = k["n"] as? String, let c = k["c"] as? String else { return nil }
		self.init(v: v, d: d, n: n, c: c)
	}
}

enum SealError: Error {
	case version, encoding, tooShort
}

/// AES-256-GCM, bound to the key id, so a blob made for one phone's key is refused under any other name.
enum Seal {
	static let tagLength = 16

	static func additionalData(keyId: String) -> Data {
		Data("kiso-notice/1/\(keyId)".utf8)
	}

	static func open(_ sealed: Sealed, key: SymmetricKey) throws -> Notice {
		guard sealed.v == 1 else { throw SealError.version }
		guard let nonceBytes = Base64URL.decode(sealed.n), let joined = Base64URL.decode(sealed.c) else { throw SealError.encoding }
		guard joined.count > tagLength else { throw SealError.tooShort }
		let box = try AES.GCM.SealedBox(
			nonce: AES.GCM.Nonce(data: nonceBytes),
			ciphertext: joined.prefix(joined.count - tagLength),
			tag: joined.suffix(tagLength)
		)
		let plain = try AES.GCM.open(box, using: key, authenticating: additionalData(keyId: sealed.d))
		let notice = try JSONDecoder().decode(Notice.self, from: plain)
		guard notice.v == 1 else { throw SealError.version }
		return notice
	}

	/// The computer's side, here for tests: the same shape the host's Node code makes.
	static func seal(_ notice: Notice, keyId: String, key: SymmetricKey, nonce: AES.GCM.Nonce = AES.GCM.Nonce()) throws -> Sealed {
		let plain = try JSONEncoder().encode(notice)
		let box = try AES.GCM.seal(plain, using: key, nonce: nonce, authenticating: additionalData(keyId: keyId))
		return Sealed(v: 1, d: keyId, n: Base64URL.encode(Data(nonce)), c: Base64URL.encode(box.ciphertext + box.tag))
	}
}

enum Base64URL {
	static func encode(_ data: Data) -> String {
		data.base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_")
			.replacingOccurrences(of: "=", with: "")
	}

	static func decode(_ text: String) -> Data? {
		guard text.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-" || $0 == "_") }) else { return nil }
		var b64 = text.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
		b64 += String(repeating: "=", count: (4 - b64.count % 4) % 4)
		return Data(base64Encoded: b64)
	}

	/// `count` random bytes, base64url.
	static func random(_ count: Int) -> String {
		var bytes = [UInt8](repeating: 0, count: count)
		precondition(SecRandomCopyBytes(kSecRandomDefault, count, &bytes) == errSecSuccess)
		return encode(Data(bytes))
	}
}
