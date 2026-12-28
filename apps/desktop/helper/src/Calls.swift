// What main may ask of the helper (ADR-0071), and every check made before a call reaches the engine. Calls are answered as they come
// (main matches answers by id): the lock guards the helper's state only, never an engine call, and each app's calls run on its own
// worker (Workers.swift), so a hung app never holds up the list. The engine's first part (PR E1) looks, clicks, sets and chooses from
// menus; type, press and scroll answer NOT_BUILT until E2. The list lives in this process's memory only: it is gone when it ends.
// Grants and pages belong to a conversation: every call but hello, status and recheck names one, and a page or a grant of one
// conversation is NOT_ALLOWED for another.
import AppKit
import ApplicationServices
import Foundation

struct Grant { let level: Apps.Level; let identity: Identity }
struct Page { let conversation: String; let bundleId: String; let pid: pid_t; let window: AXUIElement; let windowId: Int?; var snapshot: Snapshot? }

final class Helper {
	let kiso: String, own: String
	private var grants: [String: [String: Grant]] = [:]   // by conversation, then bundle id
	private var pages: [Int: Page] = [:]
	private var nextPage = 1
	private var gone: String?   // the permission found gone, until main asks again and it is back
	private var asleep = false
	private let lock = NSLock()
	private let workers = Workers()
	private let flights = Flights()
	private var manual: Set<pid_t> = []   // Electron apps whose tree this helper switched on
	let allowed: Allowed

	init(kiso: String, own: String, allowed: Allowed = Allowed()) { self.kiso = kiso; self.own = own; self.allowed = allowed }

	private func locked<T>(_ f: () -> T) -> T { lock.lock(); defer { lock.unlock() }; return f() }
	private func err(_ code: String, _ extra: [String: Any] = [:]) -> [String: Any] { var o = extra; o["ok"] = false; o["error"] = code; return o }

	func willSleep() { flights.cancel(); locked { asleep = true; pages.removeAll() }; restoreManual() }
	func didWake() { locked { asleep = false } }
	func ended(_ pid: pid_t) { allowed.forget(pid); workers.forget(pid); _ = locked { manual.remove(pid) } }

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

	/// A permission taken away is named, every page dropped, never answered with an empty window.
	private func permissionGone() -> [String: Any]? {
		let now = permissions()
		for name in ["accessibility", "screenRecording"] where now[name] != true {
			flights.cancel()
			locked { gone = name; pages.removeAll() }
			return err("PERMISSION_GONE", ["permission": name, "message": "macOS took away Kiso Computer's \(name == "accessibility" ? "Accessibility" : "Screen Recording") permission."])
		}
		return nil
	}

	/// What the engine's answer means here: AX turned off is named; a call that did not answer in time is the app's, and `uncertain`
	/// once something was sent.
	private func engine<T>(_ outcome: Workers.Outcome<T>, _ then: (T) -> [String: Any]) -> [String: Any] {
		switch outcome {
		case .done(let v):
			let out = then(v)
			if out["error"] as? String == "AX_PERMISSION" { return permissionGone() ?? err("CANNOT_READ") }
			return out
		case .late(let sent) where sent: return err("UNCERTAIN", ["result": "uncertain", "cause": "APP_NOT_RESPONDING"])
		case .late, .hung: return err("APP_NOT_RESPONDING", ["result": "not_sent", "message": "The app did not answer in time, and nothing was sent."])
		case .busy: return err("BUSY", ["message": "Too many apps are not answering."])
		}
	}

	private func running(_ bundleId: String) -> NSRunningApplication? { NSRunningApplication.runningApplications(withBundleIdentifier: bundleId).first }

	/// The page's app is still the one granted: same process, same identity.
	private func checkPage(_ id: Int, _ conversation: String, use: Bool) -> Page? {
		guard let page = locked({ pages[id] }), page.conversation == conversation, let g = locked({ grants[conversation]?[page.bundleId] }), !use || g.level == .use else { return nil }
		guard case .success(let now) = Apps.identity(pid: page.pid, bundleId: page.bundleId), now == g.identity else { return nil }
		return NSRunningApplication(processIdentifier: page.pid)?.bundleIdentifier == page.bundleId ? page : nil
	}

	func handle(_ req: [String: Any]) -> [String: Any] {
		let call = req["call"] as? String ?? ""
		let (sleeping, lost) = locked { (asleep, gone) }
		if sleeping && !["hello", "status"].contains(call) { return err("ASLEEP", ["result": "uncertain"]) }
		if let g = lost, !["hello", "status", "recheck", "list", "revoke"].contains(call) { return err("PERMISSION_GONE", ["permission": g]) }
		let conversation = req["conversation"] as? String ?? ""
		if conversation.isEmpty && !["hello", "status", "recheck"].contains(call) { return err("BAD_REQUEST", ["why": "no_conversation"]) }
		switch call {
		case "hello": return ["ok": true, "helper": "kiso-computer-1"]
		case "status":
			var s: [String: Any] = locked { ["ok": true, "grants": grants.values.reduce(0) { $0 + $1.count }, "pages": pages.count, "asleep": asleep, "gone": gone ?? NSNull()] }
			s["engine"] = "e1"
			s["apps_not_responding"] = workers.hungCount
			for (k, v) in permissions() { s[k] = v }
			return s
		case "recheck":
			let now = permissions()
			return locked {
				if now["accessibility"] == true && now["screenRecording"] == true { gone = nil }
				return ["ok": gone == nil, "permissions": now]
			}
		case "list":
			let granted = locked { grants[conversation] ?? [:] }
			return ["ok": true, "apps": NSWorkspace.shared.runningApplications.filter { $0.activationPolicy == .regular }.map { app -> [String: Any] in
				let b = app.bundleIdentifier ?? ""
				let (top, why) = Apps.ceiling(app, kiso: kiso)
				// what is known now: the list never waits on an app
				let macos = allowed.known(app.processIdentifier).map { $0 ? "yes" : "no" } ?? "unknown"
				return ["name": app.localizedName ?? "", "bundle_id": b, "granted": granted[b]?.level.rawValue ?? "no", "at_most": top?.rawValue ?? "no",
					"refused": why?.rawValue ?? NSNull(), "macos": macos, "signed": granted[b]?.identity.signed ?? NSNull()]
			}]
		case "grant": return grant(req, conversation)
		case "revoke":
			guard let b = req["bundle_id"] as? String else { return err("BAD_REQUEST") }
			locked {
				grants[conversation]?[b] = nil
				for (k, p) in pages where p.bundleId == b && p.conversation == conversation { pages[k] = nil }
			}
			flights.cancel(conversation: conversation, bundleId: b)
			restoreManual()
			return ["ok": true]
		case "stop":
			// what the conversation asked of any app and has not yet sent, is not sent
			return ["ok": true, "cancelled": flights.cancel(conversation: conversation)]
		case "open": return open(req, conversation)
		case "look":
			guard let p = req["page"] as? Int else { return err("BAD_REQUEST") }
			return look(p, conversation, picture: req["picture"] as? Bool ?? true)
		case "close":
			if let p = req["page"] as? Int, locked({ pages[p]?.conversation == conversation }) {
				flights.cancel(page: p)
				locked { pages[p] = nil }
				restoreManual()
			}
			return ["ok": true]
		case "click", "type", "press", "scroll", "menu", "set": return act(call, req, conversation)
		default: return err("UNKNOWN_CALL")
		}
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
		locked { grants[conversation, default: [:]][b] = Grant(level: level, identity: id) }
		return ["ok": true, "level": level.rawValue, "signed": id.signed, "cdhash": id.cdhash ?? NSNull()]
	}

	/// A page of the granted app's window: its focused one, else its main one, else its first, shown or not.
	private func open(_ req: [String: Any], _ conversation: String) -> [String: Any] {
		guard let b = req["bundle_id"] as? String, let g = locked({ grants[conversation]?[b] }), let app = running(b) else { return err("NOT_ALLOWED") }
		guard case .success(let now) = Apps.identity(pid: app.processIdentifier, bundleId: b), now == g.identity else { return err("NOT_ALLOWED", ["why": "not_the_app_granted"]) }
		if allowed.now(app.processIdentifier) == false { return notByMacos(app) }
		if let g = permissionGone() { return g }
		let pid = app.processIdentifier
		let electron = Helper.electron(app)
		return engine(workers.run(pid, within: 2.5) { () -> Result<(AXUIElement, Int?)?, AXFailure> in
			// an Electron app builds its tree for Accessibility only when asked to: see ADR-0072 §2
			if electron { AXUIElementSetAttributeValue(AX.app(pid), "AXManualAccessibility" as CFString, kCFBooleanTrue) }
			return AX.window(pid)
		}) { found in
			switch found {
			case .failure(let f): return err(AX.code(f.code) == "NOT_RESPONDING" ? "APP_NOT_RESPONDING" : AX.code(f.code))
			case .success(nil): return err("NO_WINDOW")
			case .success(let w?):
				let id = locked { () -> Int in
					if electron { manual.insert(pid) }
					let id = nextPage
					nextPage += 1
					pages[id] = Page(conversation: conversation, bundleId: b, pid: pid, window: w.0, windowId: w.1, snapshot: nil)
					return id
				}
				return ["ok": true, "page": id, "window_id": w.1 ?? NSNull()]
			}
		}
	}

	private func look(_ id: Int, _ conversation: String, picture: Bool) -> [String: Any] {
		guard let page = checkPage(id, conversation, use: false) else { return err("NOT_ALLOWED") }
		if allowed.now(page.pid) == false, let app = NSRunningApplication(processIdentifier: page.pid) { return notByMacos(app) }
		return engine(workers.run(page.pid, within: Look.within + 0.5) { Look.take(page.window) }) { taken in
			let (elements, truncated, e) = taken
			if let e, e != .cannotComplete || elements.isEmpty { return err(e == .cannotComplete ? "APP_NOT_RESPONDING" : AX.code(e)) }
			if elements.isEmpty { return permissionGone() ?? err("CANNOT_READ", ["message": "The window has no readable controls."]) }
			var out: [String: Any] = ["ok": true, "page": id, "elements": elements.count, "rows": Look.rows(elements), "partial": e != nil, "truncated": truncated]
			if truncated { out["truncated_why"] = "The window has more than \(Look.most) controls: those on screen were read first." }
			if picture {
				switch page.windowId.map({ Picture.of(window: $0, cover: Look.covered(elements)) }) ?? .cannot("no_window_number") {
				case .png(let data, let w, let h): out["images"] = [["type": "png", "width": w, "height": h, "data": data]]
				case .denied:
					if let g = permissionGone() { return g }
					out["picture"] = ["error": "CANNOT_CAPTURE", "why": "declined"]
				case .cannot(let why): out["picture"] = ["error": "CANNOT_CAPTURE", "why": why]
				}
			}
			let snap = Snapshot(id: "s-\(UUID().uuidString.prefix(8).lowercased())", elements: elements, picture: picture)
			let kept = locked { () -> Bool in
				guard pages[id] != nil else { return false }
				pages[id]!.snapshot = snap
				return true
			}
			if !kept { return err("NOT_ALLOWED") }
			out["snapshot"] = snap.id
			return out
		}
	}

	private let noTarget = "This names no control of the window. Look at it, then name one of its controls from the outline."

	private func act(_ call: String, _ req: [String: Any], _ conversation: String) -> [String: Any] {
		let target = req["target"] as? Int
		let point = (req["x"] as? Double).flatMap { x in (req["y"] as? Double).map { (x, $0) } }
		// every action names a control of the outline (a menu, its path); a point only for a click
		if call == "menu" ? (req["path"] as? [String] ?? []).isEmpty : target == nil && (call != "click" || point == nil) { return err("NO_TARGET", ["message": noTarget]) }
		guard let id = req["page"] as? Int, let snapId = req["snapshot"] as? String else { return err("BAD_REQUEST") }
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
		guard let snap = page.snapshot, snap.id == snapId else { return permissionGone() ?? err("STALE_SNAPSHOT", ["why": "not_the_latest_look"]) }
		guard ["click", "set", "menu"].contains(call), call != "click" || target != nil else {
			return err("NOT_BUILT", ["message": "Kiso Computer cannot \(call == "click" ? "click at a point" : call) yet."])
		}
		let gate = Gate()
		flights.begin(gate, page: id, conversation: conversation, bundleId: page.bundleId)
		defer { flights.end(gate) }
		if call == "menu" {
			let path = req["path"] as? [String] ?? []
			return engine(workers.run(page.pid, within: 2.5, gate: gate) { Act.menu(page.pid, path: path, gate: gate) }) { $0 }
		}
		guard let t = target, let held = snap.elements[t] else { return err("NO_TARGET", ["message": noTarget]) }
		if call == "set" {
			let value = req["value"] as? String ?? "", whole = req["replace_whole"] as? Bool ?? false
			return engine(workers.run(page.pid, within: 2.5, gate: gate) { Act.set(held, value: value, replaceWhole: whole, window: page.window, gate: gate) }) { $0 }
		}
		return engine(workers.run(page.pid, within: 2.5, gate: gate) { Act.click(held, window: page.window, gate: gate) }) { $0 }
	}

	/// An app built on Electron: its tree is empty to Accessibility until AXManualAccessibility is set.
	static func electron(_ app: NSRunningApplication) -> Bool {
		guard let url = app.bundleURL else { return false }
		return FileManager.default.fileExists(atPath: url.appendingPathComponent("Contents/Frameworks/Electron Framework.framework").path)
	}

	/// Each Electron app this helper switched on and no page holds any more is switched back off.
	private func restoreManual() {
		let idle = locked { () -> [pid_t] in
			let held = Set(pages.values.map { $0.pid })
			let idle = manual.subtracting(held)
			manual.subtract(idle)
			return Array(idle)
		}
		for pid in idle { _ = workers.run(pid, within: 0.5) { AXUIElementSetAttributeValue(AX.app(pid), "AXManualAccessibility" as CFString, kCFBooleanFalse) } }
	}

	private let keys: Set<String> = ["return", "tab", "escape", "delete", "space", "up", "down", "left", "right", "home", "end", "pageup", "pagedown", "forwarddelete"]
	private let combos: Set<String> = ["cmd+c", "cmd+z", "cmd+shift+z", "cmd+a", "cmd+f"]
}
