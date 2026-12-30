import CryptoKit
import Foundation
import Security

/// What a read found. "Not found" is the only answer that means the item is gone: a locked phone answers
/// `errSecInteractionNotAllowed` for an item kept "when unlocked", and that must never be read as "not paired".
enum KeychainRead: Equatable {
	case found(Data)
	case notFound
	case unavailable(OSStatus)

	var data: Data? {
		if case let .found(data) = self { return data }
		return nil
	}
}

/// Where a computer's secrets live, so tests can stand in for the Keychain.
protocol SecretStore {
	func set(_ data: Data, for item: Keychain.Item) throws
	func read(_ item: Keychain.Item) -> KeychainRead
	func remove(_ item: Keychain.Item)
}

/// The phone's secrets (ADR-0074 § 2.6). None syncs, none is restored onto another phone.
struct Keychain: SecretStore {
	enum Item: Equatable {
		/// trades for a session; readable only while the phone is unlocked; one per paired computer
		case deviceSecret(deviceId: String)
		/// changes a computer's row at the relay; the computer never has it
		case phoneSecret(deviceId: String)
		/// opens notices; the extension must read it on a locked phone, after the first unlock since starting
		case noticeKey(keyId: String)

		var account: String {
			switch self {
			case let .deviceSecret(id): return "device-secret.\(id)"
			case let .phoneSecret(id): return "phone-secret.\(id)"
			case let .noticeKey(keyId): return "notice-key.\(keyId)"
			}
		}

		var accessible: CFString {
			switch self {
			case .deviceSecret: return kSecAttrAccessibleWhenUnlockedThisDeviceOnly
			case .noticeKey, .phoneSecret: return kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
			}
		}

		/// Only the notice key is in the group the extension shares; the extension has no use for anything else.
		var shared: Bool {
			if case .noticeKey = self { return true }
			return false
		}
	}

	let service: String
	/// the app's own group (its App ID) and the group it shares with the extension; nil where entitlements are not signed in
	let appGroup: String?
	let sharedGroup: String?

	static let shared = Keychain(service: "dev.kiso.phone", appGroup: info("KisoKeychainAppGroup"), sharedGroup: info("KisoKeychainGroup"))

	init(service: String, appGroup: String?, sharedGroup: String?) {
		self.service = service
		self.appGroup = appGroup
		self.sharedGroup = sharedGroup
	}

	/// Tests: one keychain service, no groups.
	init(service: String, group: String?) {
		self.init(service: service, appGroup: group, sharedGroup: group)
	}

	private static func info(_ key: String) -> String? {
		(Bundle.main.object(forInfoDictionaryKey: key) as? String).flatMap { $0.isEmpty ? nil : $0 }
	}

	func group(for item: Item) -> String? {
		item.shared ? sharedGroup : appGroup
	}

	private func query(_ item: Item) -> [String: Any] {
		var q: [String: Any] = [
			kSecClass as String: kSecClassGenericPassword,
			kSecAttrService as String: service,
			kSecAttrAccount as String: item.account,
			kSecUseDataProtectionKeychain as String: true,
		]
		if let group = group(for: item) { q[kSecAttrAccessGroup as String] = group }
		return q
	}

	func set(_ data: Data, for item: Item) throws {
		SecItemDelete(query(item) as CFDictionary)
		var add = query(item)
		add[kSecValueData as String] = data
		add[kSecAttrAccessible as String] = item.accessible
		add[kSecAttrSynchronizable as String] = false
		let status = SecItemAdd(add as CFDictionary, nil)
		guard status == errSecSuccess else { throw NSError(domain: NSOSStatusErrorDomain, code: Int(status)) }
	}

	func read(_ item: Item) -> KeychainRead {
		var q = query(item)
		q[kSecReturnData as String] = true
		q[kSecMatchLimit as String] = kSecMatchLimitOne
		var out: AnyObject?
		let status = SecItemCopyMatching(q as CFDictionary, &out)
		switch status {
		case errSecSuccess: return (out as? Data).map { .found($0) } ?? .unavailable(status)
		case errSecItemNotFound: return .notFound
		default: return .unavailable(status)
		}
	}

	func remove(_ item: Item) {
		SecItemDelete(query(item) as CFDictionary)
	}

	func noticeKey(_ keyId: String) -> SymmetricKey? {
		read(.noticeKey(keyId: keyId)).data.map { SymmetricKey(data: $0) }
	}
}
