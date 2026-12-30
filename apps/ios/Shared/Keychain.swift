import CryptoKit
import Foundation
import Security

/// The phone's secrets (ADR-0073 § 2.6). None syncs, none is restored onto another phone.
struct Keychain {
	enum Item {
		/// trades for a session; readable only while the phone is unlocked
		case deviceSecret
		/// opens notices; the extension must read it on a locked phone, after the first unlock since starting
		case noticeKey(keyId: String)
		/// changes this phone's row at the relay; the computer never has it
		case phoneSecret

		var account: String {
			switch self {
			case .deviceSecret: return "device-secret"
			case let .noticeKey(keyId): return "notice-key.\(keyId)"
			case .phoneSecret: return "phone-secret"
			}
		}

		var accessible: CFString {
			switch self {
			case .deviceSecret: return kSecAttrAccessibleWhenUnlockedThisDeviceOnly
			case .noticeKey, .phoneSecret: return kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
			}
		}
	}

	let service: String
	/// shared with the notification extension; nil where entitlements are not signed in (unit tests)
	let group: String?

	/// The group named in Info.plist (`KisoKeychainGroup`), used by both the app and its extension.
	static let shared = Keychain(service: "dev.kiso.phone", group: Bundle.main.object(forInfoDictionaryKey: "KisoKeychainGroup") as? String)

	private func query(_ item: Item) -> [String: Any] {
		var q: [String: Any] = [
			kSecClass as String: kSecClassGenericPassword,
			kSecAttrService as String: service,
			kSecAttrAccount as String: item.account,
			kSecUseDataProtectionKeychain as String: true,
		]
		if let group, !group.isEmpty { q[kSecAttrAccessGroup as String] = group }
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

	func get(_ item: Item) -> Data? {
		var q = query(item)
		q[kSecReturnData as String] = true
		q[kSecMatchLimit as String] = kSecMatchLimitOne
		var out: AnyObject?
		guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess else { return nil }
		return out as? Data
	}

	func remove(_ item: Item) {
		SecItemDelete(query(item) as CFDictionary)
	}

	/// Everything this app keeps under its service, for signing out.
	func removeAll() {
		var q: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
		                        kSecUseDataProtectionKeychain as String: true]
		if let group, !group.isEmpty { q[kSecAttrAccessGroup as String] = group }
		SecItemDelete(q as CFDictionary)
	}

	func noticeKey(_ keyId: String) -> SymmetricKey? {
		get(.noticeKey(keyId: keyId)).map { SymmetricKey(data: $0) }
	}
}
