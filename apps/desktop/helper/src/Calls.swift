// What main may ask of the helper (ADR-0071), and every check made before a call reaches the engine. The engine is the next pull
// request: until it lands, a look or an action that passes every check answers NOT_BUILT. The list lives in this process's memory
// only: it is gone when the helper ends. Grants and pages belong to a conversation: every call but hello, status and recheck names
// one, and a page or a grant of one conversation is NOT_ALLOWED for another.
import AppKit
import ApplicationServices
import Foundation

struct Grant { let level: Apps.Level; let identity: Identity }
struct Page { let conversation: String; let bundleId: String; let pid: pid_t; let windowId: Int }

final class Helper {
	let kiso: String, own: String
	private var grants: [String: [String: Grant]] = [:]   // by conversation, then bundle id
	private var pages: [Int: Page] = [:]
	private var gone: String?   // the permission found gone, until main asks again and it is back
	private var asleep = false
	private let lock = NSLock()
	let allowed: Allowed

	init(kiso: String, own: String, allowed: Allowed = Allowed()) { self.kiso = kiso; self.own = own; self.allowed = allowed }


	private func err(_ code: String, _ extra: [String: Any] = [:]) -> [String: Any] { var o = extra; o["ok"] = false; o["error"] = code; return o }

	func willSleep() { lock.lock(); asleep = true; pages.removeAll(); lock.unlock() }
	func didWake() { lock.lock(); asleep = false; lock.unlock() }
	func ended(_ pid: pid_t) { allowed.forget(pid) }

	/// A fresh process of this helper reads the two permissions: what this one reads of itself can stay true after they are taken away.
	func permissions() -> [String: Bool] {
		let p = Process()
		p.executableURL = URL(fileURLWithPath: own)
		p.arguments = ["--check"]
		p.environment = ["PATH": "/usr/bin:/bin"]
		let out = Pipe()
		p.standardOutput = out
		p.standardError = FileHandle(forWritingAtPath: "/dev/null")
		guard (try? p.run()) != nil else { return [:] }
		p.waitUntilExit()
		return ((try? JSONSerialization.jsonObject(with: out.fileHandleForReading.readDataToEndOfFile())) as? [String: Bool]) ?? [:]
	}

	/// Before the engine is asked anything: a permission taken away is named, never answered with an empty window.
	private func permissionGone() -> [String: Any]? {
		let now = permissions()
		for name in ["accessibility", "screenRecording"] where now[name] != true {
			gone = name
			pages.removeAll()
			return err("PERMISSION_GONE", ["permission": name, "message": "macOS took away Kiso Computer's \(name == "accessibility" ? "Accessibility" : "Screen Recording") permission."])
		}
		return nil
	}

	private func notBuilt() -> [String: Any] { err("NOT_BUILT", ["message": "Kiso Computer cannot look at or act on apps yet."]) }

	private func running(_ bundleId: String) -> NSRunningApplication? { NSRunningApplication.runningApplications(withBundleIdentifier: bundleId).first }

	/// The page's app is still the one granted: same process, same identity.
	private func checkPage(_ id: Int, _ conversation: String, use: Bool) -> Page? {
		guard let page = pages[id], page.conversation == conversation, let g = grants[conversation]?[page.bundleId], !use || g.level == .use else { return nil }
		guard case .success(let now) = Apps.identity(pid: page.pid, bundleId: page.bundleId), now == g.identity else { return nil }
		return NSRunningApplication(processIdentifier: page.pid)?.bundleIdentifier == page.bundleId ? page : nil
	}

	func handle(_ req: [String: Any]) -> [String: Any] {
		lock.lock(); defer { lock.unlock() }
		let call = req["call"] as? String ?? ""
		if asleep && !["hello", "status"].contains(call) { return err("ASLEEP", ["result": "uncertain"]) }
		if let g = gone, !["hello", "status", "recheck", "list", "revoke"].contains(call) { return err("PERMISSION_GONE", ["permission": g]) }
		let conversation = req["conversation"] as? String ?? ""
		if conversation.isEmpty && !["hello", "status", "recheck"].contains(call) { return err("BAD_REQUEST", ["why": "no_conversation"]) }
		let mine = grants[conversation] ?? [:]
		switch call {
		case "hello": return ["ok": true, "helper": "kiso-computer-1"]
		case "status":
			var s: [String: Any] = ["ok": true, "grants": grants.values.reduce(0) { $0 + $1.count }, "pages": pages.count, "asleep": asleep, "gone": gone ?? NSNull(), "engine": "not_built"]
			for (k, v) in permissions() { s[k] = v }
			return s
		case "recheck":
			let now = permissions()
			if now["accessibility"] == true && now["screenRecording"] == true { gone = nil }
			return ["ok": gone == nil, "permissions": now]
		case "list":
			return ["ok": true, "apps": NSWorkspace.shared.runningApplications.filter { $0.activationPolicy == .regular }.map { app -> [String: Any] in
				let b = app.bundleIdentifier ?? ""
				let (top, why) = Apps.ceiling(app, kiso: kiso)
				// what is known now: the list never waits on an app
				let macos = allowed.known(app.processIdentifier).map { $0 ? "yes" : "no" } ?? "unknown"
				return ["name": app.localizedName ?? "", "bundle_id": b, "granted": mine[b]?.level.rawValue ?? "no", "at_most": top?.rawValue ?? "no",
					"refused": why?.rawValue ?? NSNull(), "macos": macos, "signed": mine[b]?.identity.signed ?? NSNull()]
			}]
		case "grant": return grant(req, conversation)
		case "revoke":
			guard let b = req["bundle_id"] as? String else { return err("BAD_REQUEST") }
			grants[conversation]?[b] = nil
			for (k, p) in pages where p.bundleId == b && p.conversation == conversation { pages[k] = nil }
			return ["ok": true]
		case "open":
			guard let b = req["bundle_id"] as? String, let g = mine[b], let app = running(b) else { return err("NOT_ALLOWED") }
			guard case .success(let now) = Apps.identity(pid: app.processIdentifier, bundleId: b), now == g.identity else { return err("NOT_ALLOWED", ["why": "not_the_app_granted"]) }
			if allowed.now(app.processIdentifier) == false { return notByMacos(app) }
			if let g = permissionGone() { return g }
			guard let id = frontWindow(of: app.processIdentifier) else { return err("NO_WINDOW") }
			pages[id] = Page(conversation: conversation, bundleId: b, pid: app.processIdentifier, windowId: id)
			return ["ok": true, "page": id]
		case "look":
			guard let p = req["page"] as? Int else { return err("BAD_REQUEST") }
			guard let page = checkPage(p, conversation, use: false) else { return err("NOT_ALLOWED") }
			if allowed.now(page.pid) == false, let app = NSRunningApplication(processIdentifier: page.pid) { return notByMacos(app) }
			return permissionGone() ?? notBuilt()
		case "close":
			if let p = req["page"] as? Int, pages[p]?.conversation == conversation { pages[p] = nil }
			return ["ok": true]
		case "click", "type", "press", "scroll", "menu", "set": return act(call, req, conversation)
		default: return err("UNKNOWN_CALL")
		}
	}

	/// The app's front window on screen, from the window server: its number needs no permission.
	private func frontWindow(of pid: pid_t) -> Int? {
		let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
		return list.first { ($0[kCGWindowOwnerPID as String] as? Int32) == pid && ($0[kCGWindowLayer as String] as? Int) == 0 }?[kCGWindowNumber as String] as? Int
	}

	private func notByMacos(_ app: NSRunningApplication) -> [String: Any] {
		err("NOT_ALLOWED_BY_MACOS", ["app": app.localizedName ?? "", "message": "macOS lets Kiso Computer act only on the apps chosen in System Settings, and this one is not among them."])
	}

	private func grant(_ req: [String: Any], _ conversation: String) -> [String: Any] {
		guard let b = req["bundle_id"] as? String, let want = (req["level"] as? String).flatMap(Apps.Level.init) else { return err("BAD_REQUEST") }
		guard let app = running(b) else { return err("NOT_RUNNING") }
		let (top, why) = Apps.ceiling(app, kiso: kiso)
		guard let ceiling = top else { return err("REFUSED", ["why": why!.rawValue]) }
		let id: Identity
		switch Apps.identity(pid: app.processIdentifier, bundleId: b) {
		case .failure(let r): return err("REFUSED", ["why": r.rawValue])
		case .success(let i): id = i
		}
		// an app signed ad hoc is granted only when main says so, and then as this build of it only
		if id.adhoc && req["adhoc"] as? Bool != true { return err("REFUSED", ["why": Apps.Refusal.adhocNotAsked.rawValue, "cdhash": id.cdhash ?? ""]) }
		if allowed.now(app.processIdentifier) == false { return notByMacos(app) }
		let level = want == .use && ceiling == .use ? Apps.Level.use : .look
		grants[conversation, default: [:]][b] = Grant(level: level, identity: id)
		return ["ok": true, "level": level.rawValue, "signed": id.signed, "cdhash": id.cdhash ?? NSNull()]
	}

	private let noTarget = "This names no control of the window. Look at it, then name one of its controls from the outline."

	private func act(_ call: String, _ req: [String: Any], _ conversation: String) -> [String: Any] {
		let target = req["target"] as? Int
		let point = (req["x"] as? Double).flatMap { x in (req["y"] as? Double).map { (x, $0) } }
		// every action names a control of the outline (a menu, its path); a point only for a click
		if call == "menu" ? (req["path"] as? [String] ?? []).isEmpty : target == nil && (call != "click" || point == nil) { return err("NO_TARGET", ["message": noTarget]) }
		guard let id = req["page"] as? Int, req["snapshot"] is String else { return err("BAD_REQUEST") }
		guard let page = checkPage(id, conversation, use: true) else { return err("NOT_ALLOWED") }
		if allowed.now(page.pid) == false, let app = NSRunningApplication(processIdentifier: page.pid) { return notByMacos(app) }
		if call == "press" {
			let key = (req["key"] as? String ?? "").lowercased(), mods = (req["modifiers"] as? [String] ?? []).map { $0.lowercased() }
			if mods.isEmpty ? !keys.contains(key) : !combos.contains((mods + [key]).joined(separator: "+")) { return err("REFUSED", ["why": "shortcut_not_on_list"]) }
			// under macOS's per-app grant a key may reach an app not chosen: refused until the engine shows how keys behave there
			if NSWorkspace.shared.runningApplications.contains(where: { $0.activationPolicy == .regular && allowed.known($0.processIdentifier) == false }) {
				return err("REFUSED", ["why": "keys_under_per_app_grant"])
			}
		}
		return permissionGone() ?? notBuilt()
	}

	private let keys: Set<String> = ["return", "tab", "escape", "delete", "space", "up", "down", "left", "right", "home", "end", "pageup", "pagedown", "forwarddelete"]
	private let combos: Set<String> = ["cmd+c", "cmd+z", "cmd+shift+z", "cmd+a", "cmd+f"]
}
