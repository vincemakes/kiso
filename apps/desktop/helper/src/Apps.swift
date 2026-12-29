// The apps on the list (ADR-0071): who an app is, and what the helper refuses whatever main grants. Decided here, from the app's own
// process and bundle; no field of a grant lifts a refusal.
import AppKit
import ApplicationServices
import Foundation
import Security
import UniformTypeIdentifiers

/// Who an app is: its bundle id and the team Apple's certificates stand behind, or, for an app signed ad hoc, its cdhash.
struct Identity: Equatable {
	let bundleId: String, team: String?, cdhash: String?
	var adhoc: Bool { team == nil }
	var signed: String { adhoc ? "ad hoc" : (team == "apple" ? "Apple" : "team \(team!)") }
}

enum Apps {
	/// The running app's identity, or why it has none the helper accepts.
	static func identity(pid: pid_t, bundleId: String) -> Result<Identity, Refusal> {
		guard let code = Code.running(pid: pid), Code.valid(code) else { return .failure(.unsigned) }
		let info = Code.info(code)
		if Code.identifier(info) == nil { return .failure(.unsigned) }
		if Code.valid(code, "anchor apple") { return .success(Identity(bundleId: bundleId, team: "apple", cdhash: nil)) }
		if let t = Code.team(code, info) { return .success(Identity(bundleId: bundleId, team: t, cdhash: nil)) }
		// a certificate of one's own is neither a team nor ad hoc
		guard Code.adhoc(info), let h = Code.cdhash(info) else { return .failure(.unsigned) }
		return .success(Identity(bundleId: bundleId, team: nil, cdhash: h))
	}

	enum Refusal: String, Error { case kiso, developerTools = "developer_tools", browser, system, secrets, unsigned, adhocNotAsked = "adhoc_not_asked" }
	enum Level: String { case look, use }

	/// What an app may be granted at most: nil (refused, and why), look, or use.
	static func ceiling(_ app: NSRunningApplication, kiso: String) -> (Level?, Refusal?) {
		let id = app.bundleIdentifier ?? ""
		let url = app.bundleURL ?? URL(fileURLWithPath: "/")
		if id.hasPrefix("work.kiso.") || url.path.hasPrefix(kiso + "/") || url.path == kiso { return (nil, .kiso) }
		let plist = Bundle(url: url)?.infoDictionary ?? [:]
		let category = plist["LSApplicationCategoryType"] as? String ?? ""
		let schemes = Set(((plist["CFBundleURLTypes"] as? [[String: Any]]) ?? []).flatMap { ($0["CFBundleURLSchemes"] as? [String]) ?? [] }.map { $0.lowercased() })
		let types = ((plist["CFBundleDocumentTypes"] as? [[String: Any]]) ?? []).flatMap { ($0["LSItemContentTypes"] as? [String]) ?? [] }.compactMap { UTType($0) }
		if has(id, apple.secrets) || has(id, secretKeepers) || category == "public.app-category.finance" { return (nil, .secrets) }
		if has(id, apple.system) { return (nil, .system) }
		if has(id, apple.tools) || category == "public.app-category.developer-tools"
			|| types.contains(where: { $0.conforms(to: .sourceCode) || $0.conforms(to: .script) || $0.conforms(to: .unixExecutable) || $0.conforms(to: .shellScript) }) {
			return (nil, .developerTools)
		}
		if !schemes.isDisjoint(with: ["http", "https"]) || has(id, apple.browsers) { return (nil, .browser) }
		if has(id, apple.lookOnly) || category == "public.app-category.social-networking" || !schemes.isDisjoint(with: ["mailto", "webcal", "facetime", "imessage", "sms"])
			|| types.contains(where: { $0.conforms(to: .vCard) || $0.conforms(to: .emailMessage) || $0.conforms(to: .calendarEvent) }) {
			return (.look, nil)
		}
		return (.use, nil)
	}

	private static func has(_ id: String, _ list: [String]) -> Bool { list.contains { id == $0 || ($0.hasSuffix(".") && id.hasPrefix($0)) } }

	/// Apple's own, by bundle id (they claim no handler that says what they are).
	static let apple = (
		tools: ["com.apple.Terminal", "com.apple.ScriptEditor2", "com.apple.Automator", "com.apple.shortcuts", "com.apple.dt.", "com.apple.ActivityMonitor",
			"com.apple.Console", "com.apple.DiskUtility"],
		system: ["com.apple.systempreferences", "com.apple.Settings", "com.apple.SecurityAgent", "com.apple.LocalAuthentication.UIAgent", "com.apple.installer",
			"com.apple.MigrateAssistant", "com.apple.DirectoryUtility", "com.apple.BluetoothFileExchange", "com.apple.UserNotificationCenter", "com.apple.loginwindow"],
		secrets: ["com.apple.keychainaccess", "com.apple.Passwords"],
		browsers: ["com.apple.Safari"],
		lookOnly: ["com.apple.mail", "com.apple.MobileSMS", "com.apple.iCal", "com.apple.AddressBook", "com.apple.AppStore", "com.apple.finder", "com.apple.FaceTime"]
	)
	/// Well-known password managers and wallets, by bundle id: no signal finds them reliably. What this misses is listed in ADR-0071.
	static let secretKeepers = ["com.1password.", "com.agilebits.", "com.bitwarden.", "com.lastpass.", "org.keepassxc.", "com.dashlane.", "in.sinew.Enpass",
		"com.keepersecurity.", "me.proton.pass", "com.nordpass.", "com.ledger.live", "io.trezor.", "org.electrum.", "com.exodus."]
}

// Helper's own small rules, kept apart so that Calls.swift holds the calls
extension Helper {
	/// Waits, at most `within`, for an app to finish launching: true once it has.
	static func launched(_ finished: () -> Bool, within: Double = 1.5) -> Bool {
		let end = Date().addingTimeInterval(within)
		while !finished() {
			if Date() >= end { return false }
			Thread.sleep(forTimeInterval: 0.05)
		}
		return true
	}

	/// An app built on Electron: its tree is empty to Accessibility until AXManualAccessibility is set.
	static func electron(_ app: NSRunningApplication) -> Bool {
		guard let url = app.bundleURL else { return false }
		return FileManager.default.fileExists(atPath: url.appendingPathComponent("Contents/Frameworks/Electron Framework.framework").path)
	}

	/// No key while an app does not answer: it may be one macOS left out. Named, so that the person can act on it.
	static func keysMessage(_ names: [String]) -> String {
		let who = names.isEmpty ? "An app" : names.joined(separator: ", ")
		return "No key was sent: \(who) \(names.count > 1 ? "do" : "does") not answer, and while an app does not answer Kiso Computer cannot tell whether macOS lets keys reach it. Wait for it, or quit it, then try again."
	}

	/// Electron's tree switched on unless it is on already (a screen reader or another tool may have turned it on): true when this
	/// helper turned it on, and so may turn it off again.
	static func switchOn(read: () -> Bool?, set: () -> Void) -> Bool {
		if read() == true { return false }
		set()
		return true
	}
}
