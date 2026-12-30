import CryptoKit
import UIKit
import UserNotifications

/// The one computer this phone is paired with. Nothing secret: the secrets are in the Keychain.
struct Computer: Codable, Equatable {
	let origin: URL
	let name: String
	let deviceId: String
	let keyId: String
	let relayId: String?
	/// paired with a host started for the Simulator (`KISO_WEB_PHONE_DEV=1`), or by the browser's connect code
	let local: Bool
}

/// Pairing, signing in, answering and signing out, in one place, so the screens only ask and show.
@MainActor
final class Phone {
	static let shared = Phone()

	private let defaults: UserDefaults
	let keychain: Keychain
	let host: HostClient
	let relay: RelayClient?
	private var tokenWaiter: CheckedContinuation<Data?, Never>?
	private(set) var deviceToken: Data?
	/// a cookie the development door gave; never stored
	private var devCookie: HTTPCookie?

	init(defaults: UserDefaults = .standard, keychain: Keychain = .shared, host: HostClient = HostClient(), relay: RelayClient? = .builtIn) {
		self.defaults = defaults
		self.keychain = keychain
		self.host = host
		self.relay = relay
	}

	var computer: Computer? {
		get { defaults.data(forKey: "computer").flatMap { try? JSONDecoder().decode(Computer.self, from: $0) } }
		set { defaults.set(newValue.flatMap { try? JSONEncoder().encode($0) }, forKey: "computer") }
	}

	var faceIDToOpen: Bool {
		get { defaults.bool(forKey: "faceIDToOpen") }
		set { defaults.set(newValue, forKey: "faceIDToOpen") }
	}

	// MARK: pairing (ADR-0073 § 2)

	func pair(_ code: PairCode) async throws {
		let noticeKey = SymmetricKey(size: .bits256)
		let keyId = Base64URL.random(16)
		let keyData = noticeKey.withUnsafeBytes { Data($0) }
		var row: RelayClient.Row?
		if let relay, let token = await token(within: 5) {
			row = try? await relay.register(token: token, sandbox: Self.sandbox)
		}
		let paired = try await host.pair(origin: code.origin, code: code.code, name: UIDevice.current.name, keyId: keyId, noticeKey: keyData,
		                                 relay: row.map { .init(id: $0.id, sendSecret: $0.sendSecret) })
		try keychain.set(Data(paired.deviceSecret.utf8), for: .deviceSecret)
		try keychain.set(keyData, for: .noticeKey(keyId: keyId))
		if let row { try keychain.set(Data(row.phoneSecret.utf8), for: .phoneSecret) }
		computer = Computer(origin: code.origin, name: paired.computer, deviceId: paired.deviceId, keyId: keyId, relayId: row?.id,
		                    local: code.origin.scheme == "http")
	}

	/// Development only: sign the web view in with the browser's connect code, before a host has the phone doors.
	func connectForDevelopment(origin: URL, code: String) async throws {
		devCookie = try await host.connect(origin: origin, code: code)
		computer = Computer(origin: origin, name: origin.host ?? "computer", deviceId: "", keyId: "", relayId: nil, local: true)
	}

	// MARK: signing in (ADR-0073 § 3)

	func signIn() async throws -> HTTPCookie {
		if let devCookie { return devCookie }
		guard let computer, let secret = keychain.get(.deviceSecret).flatMap({ String(data: $0, encoding: .utf8) }) else {
			// a computer with no secret (a development sign-in that ended with the app) is no pairing at all
			await forget()
			throw HostError.signedOut
		}
		do {
			return try await host.signIn(origin: computer.origin, deviceId: computer.deviceId, deviceSecret: secret)
		} catch HostError.signedOut {
			await forget()
			throw HostError.signedOut
		}
	}

	// MARK: answers (ADR-0073 § 6)

	/// Allow or Deny from a notice. The decision keeps waiting on the computer if this fails; a local notice says why.
	func answer(verdict: String, info: [AnyHashable: Any]) async {
		guard let computer, let key = info["key"] as? String, let session = info["session"] as? String,
		      let decision = info["decision"] as? String else { return }
		let digest = info["digest"] as? String
		// Allow needs the digest of the act that was shown; without one only Deny can be sent
		if verdict == Action.allow, digest == nil { return }
		do {
			let cookie = try await signIn()
			try await host.answer(origin: computer.origin, cookie: cookie, .init(key: key, session: session, decision: decision, verdict: verdict, digest: digest))
		} catch HostError.answerRefused {
			await say("Already answered on \(computer.name).", thread: computer.name)
		} catch HostError.signedOut {
			await say("This phone was signed out of \(computer.name).", thread: computer.name)
		} catch {
			await say("Couldn't reach \(computer.name). Open Kiso to answer.", thread: computer.name)
		}
	}

	private func say(_ body: String, thread: String) async {
		let content = UNMutableNotificationContent()
		content.title = "Kiso"
		content.body = body
		content.threadIdentifier = thread
		content.categoryIdentifier = Category.done
		try? await UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: UUID().uuidString, content: content, trigger: nil))
	}

	// MARK: signing out (ADR-0073 § 7)

	func signOut() async {
		if let computer, let secret = keychain.get(.deviceSecret).flatMap({ String(data: $0, encoding: .utf8) }) {
			await host.revoke(origin: computer.origin, deviceId: computer.deviceId, deviceSecret: secret)
		}
		await forget()
	}

	/// Signed out here or on the computer: nothing of it stays on the phone.
	func forget() async {
		if let relay, let id = computer?.relayId, let secret = keychain.get(.phoneSecret).flatMap({ String(data: $0, encoding: .utf8) }) {
			await relay.remove(id: id, phoneSecret: secret)
		}
		keychain.removeAll()
		computer = nil
		devCookie = nil
		UNUserNotificationCenter.current().removeAllDeliveredNotifications()
	}

	// MARK: the device token

	func received(token: Data?) {
		deviceToken = token
		tokenWaiter?.resume(returning: token)
		tokenWaiter = nil
		if let token, let relay, let id = computer?.relayId, let secret = keychain.get(.phoneSecret).flatMap({ String(data: $0, encoding: .utf8) }) {
			Task { try? await relay.update(id: id, phoneSecret: secret, token: token) }
		}
	}

	private func token(within seconds: Double) async -> Data? {
		if let deviceToken { return deviceToken }
		UIApplication.shared.registerForRemoteNotifications()
		tokenWaiter?.resume(returning: nil)
		return await withCheckedContinuation { continuation in
			tokenWaiter = continuation
			Task { @MainActor in
				try? await Task.sleep(for: .seconds(seconds))
				self.tokenWaiter?.resume(returning: nil)
				self.tokenWaiter = nil
			}
		}
	}

	private static var sandbox: Bool {
		#if DEBUG
			return true
		#else
			return false
		#endif
	}
}
