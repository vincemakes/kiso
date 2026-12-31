import CryptoKit
import UIKit
import UserNotifications

/// A computer this phone is paired with. Nothing secret: the secrets are in the Keychain, under its device id.
struct Computer: Codable, Equatable {
	let origin: URL
	let name: String
	let deviceId: String
	let keyId: String
	let relayId: String?
	/// paired with a host started for the Simulator (`KISO_WEB_PHONE_DEV=1`), or by the browser's connect code
	let local: Bool
	var version: String?
	/// the last time the computer answered this phone
	var reached: Date?
	/// which notices it sends (Settings › Notifications); the computer is told, since it is the one that leaves them out
	var noticeApproval = true
	var noticeDone = true

	init(origin: URL, name: String, deviceId: String, keyId: String, relayId: String?, local: Bool, version: String? = nil) {
		self.origin = origin
		self.name = name
		self.deviceId = deviceId
		self.keyId = keyId
		self.relayId = relayId
		self.local = local
		self.version = version
	}
}

enum PhoneError: Error, Equatable {
	/// the device secret cannot be read now (the phone is locked); the pairing is kept
	case locked
}

/// Pairing, signing in, answering and signing out, in one place, so the screens only ask and show.
@MainActor
final class Phone {
	static let shared = Phone()

	private let defaults: UserDefaults
	let secrets: SecretStore
	let host: HostClient
	let relay: RelayClient?
	private let askForToken: @MainActor () -> Void
	private var tokenWaiters: [UUID: CheckedContinuation<Data?, Never>] = [:]
	private(set) var deviceToken: Data?
	/// cookies the development door gave, by device id; never stored
	private var devCookies: [String: HTTPCookie] = [:]

	init(defaults: UserDefaults = .standard, keychain: SecretStore = Keychain.shared, host: HostClient = HostClient(),
	     relay: RelayClient? = .builtIn, askForToken: @escaping @MainActor () -> Void = { UIApplication.shared.registerForRemoteNotifications() }) {
		self.defaults = defaults
		secrets = keychain
		self.host = host
		self.relay = relay
		self.askForToken = askForToken
	}

	// MARK: the computers

	var computers: [Computer] {
		get { defaults.data(forKey: "computers").flatMap { try? JSONDecoder().decode([Computer].self, from: $0) } ?? [] }
		set { defaults.set(try? JSONEncoder().encode(newValue), forKey: "computers") }
	}

	/// The one the web view shows.
	var computer: Computer? {
		let all = computers
		return all.first { $0.deviceId == defaults.string(forKey: "current") } ?? all.first
	}

	func use(_ deviceId: String) {
		defaults.set(deviceId, forKey: "current")
	}

	/// The computer a notice came from, by the key that opened it.
	func computer(keyId: String) -> Computer? {
		computers.first { $0.keyId == keyId }
	}

	func save(_ computer: Computer) {
		var all = computers
		if let i = all.firstIndex(where: { $0.deviceId == computer.deviceId }) { all[i] = computer } else { all.append(computer) }
		computers = all
	}

	var faceIDToOpen: Bool {
		get { defaults.bool(forKey: "faceIDToOpen") }
		set { defaults.set(newValue, forKey: "faceIDToOpen") }
	}

	// MARK: pairing (ADR-0074 § 2)

	@discardableResult
	func pair(_ code: PairCode, name: String? = nil) async throws -> Computer {
		let name = name ?? UIDevice.current.name
		let noticeKey = SymmetricKey(size: .bits256)
		let keyId = Base64URL.random(16)
		let keyData = noticeKey.withUnsafeBytes { Data($0) }
		var row: RelayClient.Row?
		if let relay, let token = await token(within: 5) {
			row = try? await relay.register(token: token, sandbox: Self.sandbox)
		}
		let paired = try await host.pair(origin: code.origin, code: code.code, name: name, keyId: keyId, noticeKey: keyData,
		                                 relay: row.map { .init(id: $0.id, sendSecret: $0.sendSecret) })
		// pairing the same computer again replaces the old pairing, whose row the computer no longer has
		for old in computers where old.origin == code.origin { await forget(old) }
		try secrets.set(Data(paired.deviceSecret.utf8), for: .deviceSecret(deviceId: paired.deviceId))
		try secrets.set(keyData, for: .noticeKey(keyId: keyId))
		if let row { try secrets.set(Data(row.phoneSecret.utf8), for: .phoneSecret(deviceId: paired.deviceId)) }
		var computer = Computer(origin: code.origin, name: paired.computer, deviceId: paired.deviceId, keyId: keyId, relayId: row?.id,
		                        local: code.origin.scheme == "http", version: paired.version)
		computer.reached = Date()
		save(computer)
		use(computer.deviceId)
		return computer
	}

	/// Development only: sign the web view in with the browser's connect code, before a host has the phone doors.
	func connectForDevelopment(origin: URL, code: String) async throws {
		let cookie = try await host.connect(origin: origin, code: code)
		let computer = Computer(origin: origin, name: origin.host ?? "computer", deviceId: "dev-\(origin.host ?? "")-\(origin.port ?? 0)",
		                        keyId: "", relayId: nil, local: true)
		devCookies[computer.deviceId] = cookie
		save(computer)
		use(computer.deviceId)
	}

	// MARK: signing in (ADR-0074 § 3)

	/// the computers whose last sign-in found nobody there, so Settings never calls one Connected that does not answer
	private(set) var unanswered: Set<String> = []

	func signIn(_ computer: Computer) async throws -> HTTPCookie {
		if let cookie = devCookies[computer.deviceId] { return cookie }
		let secret: String
		switch secrets.read(.deviceSecret(deviceId: computer.deviceId)) {
		case let .found(data): secret = String(decoding: data, as: UTF8.self)
		case .notFound:
			// truly gone (a development sign-in that ended with the app, or a restore onto another phone): no pairing at all
			await forget(computer)
			throw HostError.signedOut
		case .unavailable:
			throw PhoneError.locked
		}
		do {
			let cookie = try await host.signIn(origin: computer.origin, deviceId: computer.deviceId, deviceSecret: secret)
			unanswered.remove(computer.deviceId)
			var reached = computers.first { $0.deviceId == computer.deviceId } ?? computer
			reached.reached = Date()
			save(reached)
			return cookie
		} catch HostError.unreachable {
			unanswered.insert(computer.deviceId)
			throw HostError.unreachable
		} catch HostError.signedOut {
			await forget(computer)
			throw HostError.signedOut
		}
	}

	// MARK: answers (ADR-0074 § 6)

	/// Allow or Deny from a notice, to the computer the notice came from. The decision keeps waiting there if this fails; a local
	/// notice says why.
	func answer(verdict: String, info: [AnyHashable: Any], allowOnNotice: Bool = Flags.allowOnNotice) async {
		guard let keyId = info["keyId"] as? String, let computer = computer(keyId: keyId), let key = info["key"] as? String,
		      let session = info["session"] as? String, let decision = info["decision"] as? String else { return }
		let digest = info["digest"] as? String
		// Allow is refused here too while it is off, not only left out of the notice; and it needs the digest of what was shown
		if verdict == Action.allow, !allowOnNotice || digest == nil { return }
		guard verdict == Action.allow || verdict == Action.deny else { return }
		do {
			let cookie = try await signIn(computer)
			try await host.answer(origin: computer.origin, cookie: cookie, .init(key: key, session: session, decision: decision, verdict: verdict, digest: digest))
		} catch HostError.answerRefused {
			await say("Already answered on \(computer.name).", thread: computer.name)
		} catch HostError.signedOut {
			await say("This phone was signed out of \(computer.name).", thread: computer.name)
		} catch HostError.turnedAway {
			await say("\(computer.name) turned this phone away. Open Kiso to see why.", thread: computer.name)
		} catch {
			await say(Self.failedAnswer(error, computer: computer.name), thread: computer.name)
		}
	}

	/// What the local notice says when an answer did not reach the computer.
	nonisolated static func failedAnswer(_ error: Error, computer: String) -> String {
		if case PhoneError.locked = error { return "The phone was locked, so the answer was not sent. Open Kiso to answer." }
		return "Couldn't reach \(computer). Open Kiso to answer."
	}

	/// Settings › Notifications: kept here, and told to the computer, which leaves out what is off.
	func setNotices(_ computer: Computer, approval: Bool, done: Bool) async throws {
		let cookie = try await signIn(computer)
		try await host.notices(origin: computer.origin, cookie: cookie, approval: approval, done: done)
		var changed = computers.first { $0.deviceId == computer.deviceId } ?? computer
		changed.noticeApproval = approval
		changed.noticeDone = done
		save(changed)
	}

	private func say(_ body: String, thread: String) async {
		let content = UNMutableNotificationContent()
		content.title = "Kiso"
		content.body = body
		content.threadIdentifier = thread
		content.categoryIdentifier = Category.done
		try? await UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: UUID().uuidString, content: content, trigger: nil))
	}

	// MARK: signing out (ADR-0074 § 7)

	func signOut(_ computer: Computer) async {
		if let secret = secrets.read(.deviceSecret(deviceId: computer.deviceId)).data {
			await host.revoke(origin: computer.origin, deviceId: computer.deviceId, deviceSecret: String(decoding: secret, as: UTF8.self))
		}
		await forget(computer)
	}

	/// Signed out here or on the computer: nothing of that pairing stays on the phone; the other computers are untouched.
	func forget(_ computer: Computer) async {
		if let relay, let id = computer.relayId, let secret = secrets.read(.phoneSecret(deviceId: computer.deviceId)).data {
			await relay.remove(id: id, phoneSecret: String(decoding: secret, as: UTF8.self))
		}
		secrets.remove(.deviceSecret(deviceId: computer.deviceId))
		secrets.remove(.phoneSecret(deviceId: computer.deviceId))
		if !computer.keyId.isEmpty { secrets.remove(.noticeKey(keyId: computer.keyId)) }
		devCookies[computer.deviceId] = nil
		computers = computers.filter { $0.deviceId != computer.deviceId }
	}

	// MARK: the device token

	func received(token: Data?) {
		deviceToken = token
		let waiting = tokenWaiters
		tokenWaiters = [:]
		waiting.values.forEach { $0.resume(returning: token) }
		guard let token, let relay else { return }
		for computer in computers {
			guard let id = computer.relayId, let secret = secrets.read(.phoneSecret(deviceId: computer.deviceId)).data else { continue }
			Task { try? await relay.update(id: id, phoneSecret: String(decoding: secret, as: UTF8.self), token: token) }
		}
	}

	/// The device token, or nil after `seconds`. Each call has its own waiter and its own timer, so one call's timer never ends
	/// another's wait.
	func token(within seconds: Double) async -> Data? {
		if let deviceToken { return deviceToken }
		askForToken()
		let id = UUID()
		return await withCheckedContinuation { continuation in
			tokenWaiters[id] = continuation
			Task { @MainActor in
				try? await Task.sleep(for: .seconds(seconds))
				self.tokenWaiters.removeValue(forKey: id)?.resume(returning: nil)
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
