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

/// Why a page may not be used now: each of the page's checks names its own.
struct Refused: Error {
	let why: String, detail: String
	init(_ w: String, _ d: String = "") { why = w; detail = d }
	var answer: [String: Any] { ["ok": false, "error": "NOT_ALLOWED", "why": why, "detail": detail] }
}

enum Apps {
	/// The running app with this bundle id. AppKit's list is refreshed only when the main run loop turns, so an app opened a moment
	/// ago is missing from it on another thread (computer-compare, 2026-12-29: every first grant NOT_RUNNING); then each process
	/// is asked for its own bundle id, which does not wait on that list. A process found so must also be signed, validly, under that
	/// same identifier, so one that merely claims the id in its Info.plist is not found; `identity` then checks the signature again.
	static func running(_ bundleId: String) -> NSRunningApplication? {
		if let app = NSRunningApplication.runningApplications(withBundleIdentifier: bundleId).first { return app }
		var pids = [pid_t](repeating: 0, count: 4096)
		let n = Int(proc_listallpids(&pids, Int32(pids.count * MemoryLayout<pid_t>.size)))
		return pids.prefix(max(0, n)).lazy.filter { $0 > 0 }.compactMap { NSRunningApplication(processIdentifier: $0) }.first { app in
			app.bundleIdentifier == bundleId && !app.isTerminated && signedAs(app.processIdentifier, bundleId)
		}
	}

	/// The language the app shows: its localization macOS picks under the app's own languages (else the Mac's), in BCP 47, for main
	/// to ask before a named click in an app that shows neither English nor Chinese; none when the app has no localization of its own.
	static func language(_ app: NSRunningApplication) -> [String: Any] {
		guard let url = app.bundleURL, let b = Bundle(url: url), let id = app.bundleIdentifier else { return [:] }
		let own = CFPreferencesCopyAppValue("AppleLanguages" as CFString, id as CFString) as? [String]
		return language(localizations: b.localizations, preferences: own).map { ["language": $0] } ?? [:]
	}
	static func language(localizations: [String], preferences: [String]?) -> String? {
		let l = localizations.filter { $0 != "Base" }
		return l.isEmpty ? nil : Bundle.preferredLocalizations(from: l, forPreferences: preferences).first.map(Locale.canonicalLanguageIdentifier(from:))
	}
	/// The process runs, and its code is validly signed under this identifier: read from the code itself, never from AppKit's list.
	static func signedAs(_ pid: pid_t, _ bundleId: String) -> Bool {
		guard kill(pid, 0) == 0, let code = Code.running(pid: pid), Code.valid(code) else { return false }
		return Code.identifier(Code.info(code)) == bundleId
	}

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

	/// How the bundle on disk is signed, as identity would judge it: apple, team, adhoc (with its cdhash), or unsigned.
	static func signature(_ path: String) -> (String, String?) {
		guard let code = Code.intact(path) else { return ("unsigned", nil) }
		let info = Code.info(code)
		let meets = { (r: String) -> Bool in
			var req: SecRequirement?
			return SecRequirementCreateWithString(r as CFString, [], &req) == errSecSuccess && req != nil && SecStaticCodeCheckValidity(code, [], req) == errSecSuccess
		}
		if Code.identifier(info) == nil { return ("unsigned", nil) }
		if meets("anchor apple") { return ("apple", nil) }
		if Code.team(info, meets: meets) != nil { return ("team", nil) }
		return Code.adhoc(info) ? ("adhoc", Code.cdhash(info)) : ("unsigned", nil)
	}

	enum Refusal: String, Error { case kiso, developerTools = "developer_tools", browser, system, secrets, unsigned, adhocNotAsked = "adhoc_not_asked" }
	enum Level: String { case look, use }

	/// What an app may be granted at most: nil (refused, and why), look, or use.
	static func ceiling(_ app: NSRunningApplication, kiso: String) -> (Level?, Refusal?) {
		ceiling(id: app.bundleIdentifier ?? "", url: app.bundleURL ?? URL(fileURLWithPath: "/"), kiso: kiso)
	}

	/// The same from the bundle on disk, so that an app may be judged before it is started.
	static func ceiling(id: String, url: URL, kiso: String) -> (Level?, Refusal?) {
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
		if has(id, apple.lookOnly) || has(id, chat) || category == "public.app-category.social-networking" || !schemes.isDisjoint(with: ["mailto", "webcal", "facetime", "imessage", "sms"])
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
	/// Work chat and meeting apps, look only like mail and chat (the owner's ruling): they say business and claim no chat scheme. Each
	/// id as its vendor declares it (Apple's App Store lookup, the app itself, or the vendor's help), but the last three: Zoom, classic
	/// Teams and DingTalk's direct download come from preference domains and packagers, not the vendor (the lead, 2026-12-31: this list
	/// only protects, so a wrong id costs nothing and a missing one lets the model act in a chat app).
	static let chat = ["com.tinyspeck.slackmacgap", "com.microsoft.teams2", "com.tencent.WeWorkMac", "5ZSL2CJU2T.com.dingtalk.mac",
		"com.bytedance.macos.feishu", "com.larksuite.macos.lark", "com.tencent.meeting", "com.tencent.tencentmeeting",
		"us.zoom.xos", "com.microsoft.teams", "com.alibaba.DingTalkMac"]
}

// Helper's own small rules, kept apart so that Calls.swift holds the calls
extension Helper {
	/// Waits, at most `within`, for an app to finish launching: true once it has.
	static func launched(_ finished: () -> Bool, within: Double = 1.5) -> Bool { AX.reads(within, finished) }

	/// An app built on Electron: its tree is empty to Accessibility until AXManualAccessibility is set.
	static func electron(_ app: NSRunningApplication) -> Bool {
		guard let url = app.bundleURL else { return false }
		return FileManager.default.fileExists(atPath: url.appendingPathComponent("Contents/Frameworks/Electron Framework.framework").path)
	}

	/// No key while an app does not answer: it may be one macOS left out. Named, so that the person can act on it.
	static func keysMessage(_ names: [String]) -> String {
		let who = names.isEmpty ? "An app" : names.joined(separator: ", ")
		return "No key was sent: \(who) \(names.count > 1 ? "do" : "does") not answer, and while an app does not answer Kiso Computer Use cannot tell whether macOS lets keys reach it. Wait for it, or quit it, then try again."
	}

	/// Electron's tree switched on unless it is on already (a screen reader or another tool may have turned it on): true when this
	/// helper turned it on, and so may turn it off again.
	static func switchOn(read: () -> Bool?, set: () -> Void) -> Bool {
		if read() == true { return false }
		set()
		return true
	}

	/// An app judged before Kiso starts it, from its bundle on disk, by bundle id, path or name: what it may be granted at most, as
	/// list says it. Its signature is checked only when it is granted, since that is when its running code is known.
	static func judge(_ req: [String: Any], kiso: String) -> [String: Any] {
		let fm = FileManager.default
		var url: URL?
		if let b = req["bundle_id"] as? String { url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: b) }
		else if let p = req["path"] as? String, p.hasSuffix(".app"), fm.fileExists(atPath: p) { url = URL(fileURLWithPath: p) }
		else if let n = req["name"] as? String, !n.contains("/") {
			url = ["/Applications", "/System/Applications", "/System/Applications/Utilities", fm.homeDirectoryForCurrentUser.path + "/Applications"]
				.map { URL(fileURLWithPath: $0).appendingPathComponent(n + ".app") }.first { fm.fileExists(atPath: $0.path) }
		}
		guard let url, let bundle = Bundle(url: url), let id = bundle.bundleIdentifier else { return ["ok": false, "error": "NOT_FOUND"] }
		let (top, why) = Apps.ceiling(id: id, url: url.resolvingSymlinksInPath(), kiso: kiso)
		let name = bundle.object(forInfoDictionaryKey: "CFBundleDisplayName") as? String ?? bundle.object(forInfoDictionaryKey: "CFBundleName") as? String ?? url.deletingPathExtension().lastPathComponent
		let (signature, cdhash) = Apps.signature(url.resolvingSymlinksInPath().path)
		return ["ok": true, "name": name, "bundle_id": id, "path": url.path, "at_most": top?.rawValue ?? "no", "refused": why?.rawValue ?? NSNull(),
			"running": !NSRunningApplication.runningApplications(withBundleIdentifier: id).isEmpty, "signature": signature, "cdhash": cdhash ?? NSNull()]
	}
}
