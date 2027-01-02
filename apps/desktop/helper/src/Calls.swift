// What main may ask of the helper (ADR-0071), and every check made before a call reaches the engine. Calls are answered as they come
// (main matches answers by id): the lock guards the helper's state only, never an engine call, and each app's calls run on its own
// worker (Workers.swift), so a hung app never holds up the list. The engine (ADR-0072) looks, clicks, sets, chooses from menus,
// types, presses keys and scrolls; a click at a point answers NOT_BUILT until E3. The list lives in this process's memory only: it
// is gone when it ends.
// Grants and pages belong to a conversation: every call but hello, status and recheck names one, and a page or a grant of one
// conversation is NOT_ALLOWED for another.
import AppKit
import ApplicationServices
import Foundation

struct Grant { let level: Apps.Level; let identity: Identity }
/// `focused`: the field Kiso itself last gave the focus to on this page (its click) or typed into: a type in front may go there (Hand.mine).
struct Page { let conversation: String; let bundleId: String; let pid: pid_t; let window: AXUIElement; let windowId: Int?; var snapshot: Snapshot?; var focused: (element: AXUIElement, since: Double, left: String)? = nil; var kept: [(control: AXUIElement, items: [AXUIElement])] = [] }

final class Helper {
	let kiso: String, own: String
	private var grants: [String: [String: Grant]] = [:]   // by conversation, then bundle id
	var pages: [Int: Page] = [:]   // not private: a check puts a page in, to run the hooks set below on it
	private var nextPage = 1
	private var gone: String?   // the permission found gone, until main asks again and it is back
	private var asleep = false
	private let lock = NSLock()
	private let workers = Workers()
	private let flights = Flights()
	private var manual: Set<pid_t> = []   // Electron apps whose tree this helper switched on
	let allowed: Allowed

	init(kiso: String, own: String, allowed: Allowed = Allowed()) {
		self.kiso = kiso; self.own = own; self.allowed = allowed
		ContextMenu.keep = { [weak self] p, control, items in   // one control's items replace its last, nil drops them
			self?.locked { self?.pages[p]?.keep(control, items) }   // a mutating call: its right side never reads the pages (exclusivity)
		}
		ContextMenu.onWorker = { [weak self] p, call, f in DispatchQueue.global().async { _ = self?.workers.run(p, call, within: 20, hangs: false, f) } }
		Seam.cancel = { [weak self] p in self?.flights.cancel(page: p); if let (pid, c) = self?.locked({ () -> (pid_t, String)? in self?.pages[p]?.focused = nil; return self?.pages[p].map { ($0.pid, $0.conversation) } }) { ContextMenu.cancelAll(pid, conversation: c) } }
	}

	private func locked<T>(_ f: () -> T) -> T { lock.lock(); defer { lock.unlock() }; return f() }
	private func focus(_ id: Int, _ e: AXUIElement, _ left: String, _ since: Double) { locked { pages[id]?.focused = (e, since, left) } }   // read outside the lock: an AX read may wait; since: the call's start
	private func err(_ code: String, _ extra: [String: Any] = [:]) -> [String: Any] { var o = extra; o["ok"] = false; o["error"] = code; return o }

	// the state first, then the flights: an action that arrives between the two finds the state already gone
	func willSleep(wait: Double = 0) { locked { asleep = true; pages.removeAll() }; Seam.droppedAll(nil); flights.cancel(); ContextMenu.cancelAll(wait: wait); restoreManual() }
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
			locked { gone = name; pages.removeAll() }; Seam.droppedAll(nil)
			flights.cancel(); ContextMenu.cancelAll()
			return err("PERMISSION_GONE", ["permission": name, "message": "macOS took away Kiso Computer Use's \(name == "accessibility" ? "Accessibility" : "Screen Recording") permission."])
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
		case .busy: return err("BUSY", ["why": "too_many_apps_not_answering", "message": "Too many apps are not answering."])
		case .queued(let behind): return err("BUSY", ["why": "app_busy", "running": behind, "result": "not_sent",
			"message": "The app is still busy with an earlier \(behind) call; nothing was sent. Try again when it ends."])
		}
	}

	private func running(_ bundleId: String) -> NSRunningApplication? { Apps.running(bundleId) }

	/// The page's app is still the one granted: same process, same identity.
	/// Each guard answers its own why, so a refusal says which one it was.
	private func checkPage(_ id: Int, _ conversation: String, use: Bool) -> Result<Page, Refused> {
		guard let page = locked({ pages[id] }), page.conversation == conversation else { return .failure(Refused("no_such_page")) }
		guard let g = locked({ grants[conversation]?[page.bundleId] }) else { return .failure(Refused("not_granted")) }
		if use && g.level != .use { return .failure(Refused("look_only")) }
		switch Apps.identity(pid: page.pid, bundleId: page.bundleId) {
		case .failure(let r): return .failure(Refused("identity_unread", r.rawValue))
		case .success(let now) where now != g.identity: return .failure(Refused("not_the_app_granted", "\(now.signed) \(now.cdhash ?? "")"))
		default: break
		}
		// AppKit's record of a process reads empty now and then off the main thread (computer-compare 2026-12-29: 22 of 240, all
		// "none"): an empty read is no change. Then the process must still run, signed under the page's bundle id.
		let b = NSRunningApplication(processIdentifier: page.pid)?.bundleIdentifier
		if b == page.bundleId { return .success(page) }
		if b != nil { return .failure(Refused("bundle_changed", b!)) }
		return Apps.signedAs(page.pid, page.bundleId) ? .success(page) : .failure(Refused("bundle_changed", "none"))
	}

	static let actions: Set<String> = ["click", "type", "press", "scroll", "menu", "set", "drag"]

	/// On the thread that reads the socket, in the order calls arrive, before any call is dispatched: an action's gate is registered
	/// first, and stop, close and revoke cancel what is in flight at once. So no action that arrived before a stop is sent after it.
	func arrive(_ req: [String: Any]) -> Gate? {
		let call = req["call"] as? String ?? "", conversation = req["conversation"] as? String ?? ""
		switch call {
		case "stop": flights.cancel(conversation: conversation); Seam.droppedAll(conversation); ContextMenu.cancelAll(conversation: conversation)
		// close and revoke take away the page or grant here, in the order of arrival, then cancel: an action that arrives after them
		// finds nothing to act on, and one that arrived before is cancelled
		case "close":
			if let p = req["page"] as? Int {
				locked { if pages[p]?.conversation == conversation { pages[p] = nil; Seam.closed(p) } }
				flights.cancel(page: p, conversation: conversation)
			}
		case "revoke":
			if let b = req["bundle_id"] as? String {
				locked {
					grants[conversation]?[b] = nil
					for (k, p) in pages where p.bundleId == b && p.conversation == conversation { pages[k] = nil; Seam.dropped(k) }
				}
				Seam.revoked(conversation, NSRunningApplication.runningApplications(withBundleIdentifier: b).map(\.processIdentifier))
				flights.cancel(conversation: conversation, bundleId: b)
			}
		// a look or an open has a gate too: one that arrived before a stop puts up no marks when it ends after it (Overlay.swift)
		case let c where Helper.actions.contains(c) || c == "look" || c == "open":
			let gate = Gate(), page = req["page"] as? Int ?? -1
			flights.begin(gate, page: page, conversation: conversation, bundleId: locked { pages[page]?.bundleId } ?? "")
			gate.pid = locked { pages[page]?.pid } ?? 0
			return gate
		default: break
		}
		return nil
	}

	func handle(_ req: [String: Any], gate given: Gate? = nil) -> [String: Any] {
		let call = req["call"] as? String ?? ""
		let gate = given ?? (Helper.actions.contains(call) ? arrive(req) : nil)
		defer { if let gate { flights.end(gate) } }
		let (sleeping, lost) = locked { (asleep, gone) }
		if sleeping && !["hello", "status", "settings", "guide"].contains(call) { return err("ASLEEP", ["result": "not_sent"]) }
		if let g = lost, !["hello", "status", "recheck", "list", "revoke", "settings", "guide"].contains(call) { return err("PERMISSION_GONE", ["permission": g]) }
		let conversation = req["conversation"] as? String ?? ""
		if conversation.isEmpty && !["hello", "status", "recheck", "settings", "judge", "guide"].contains(call) { return err("BAD_REQUEST", ["why": "no_conversation"]) }
		switch call {
		case "hello": return ["ok": true, "helper": "kiso-computer-1", "version": Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? ""]
		case "status":
			var s: [String: Any] = locked { ["ok": true, "grants": grants.values.reduce(0) { $0 + $1.count }, "pages": pages.count, "asleep": asleep, "gone": gone ?? NSNull()] }
			s["engine"] = "e3"
			s["apps_not_responding"] = workers.hungCount
			for (k, v) in permissions() { s[k] = v }
			return s
		case "recheck":
			let now = permissions()
			return locked {
				if now["accessibility"] == true && now["screenRecording"] == true { gone = nil }
				return ["ok": gone == nil, "permissions": now]
			}
		case "settings":
			let pid = { (b: String) in NSRunningApplication.runningApplications(withBundleIdentifier: b).first?.processIdentifier }
			return Helper.settings(in: CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? [],
				settings: pid("com.apple.systempreferences"), agent: pid("com.apple.SecurityAgent"), buttons: NSEvent.pressedMouseButtons, over: ["com.apple.settings.PrivacySecurity.extension", "com.apple.appkit.xpc.openAndSavePanelService", "com.apple.accessibility.universalAccessAuthWarn"].flatMap { b in NSRunningApplication.runningApplications(withBundleIdentifier: b).map { (b, $0.processIdentifier) } })
		case "guide": return Guide.call(req)   // the permission guide's page, macOS's question, an ask and the first picture (Guide.swift)
		case "judge": return Helper.judge(req, kiso: kiso)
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
		case "revoke":   // the grant and its pages were taken away on arrival
			guard req["bundle_id"] is String else { return err("BAD_REQUEST") }
			restoreManual()
			return ["ok": true]
		case "stop":
			// what the conversation asked of any app and has not yet sent, is not sent
			return ["ok": true]   // cancelled on arrival
		case "open": return open(req, conversation, gate)
		case "look":
			guard let p = req["page"] as? Int else { return err("BAD_REQUEST") }
			return look(p, conversation, picture: req["picture"] as? Bool ?? true, budget: Picture.Budget(req["budget"]), gate)
		case "close":   // the page was taken away on arrival; kept: the overlay keeps it for the person's hold, so main keeps it too
			restoreManual()
			return ["ok": true, "kept": Seam.blocked(req["page"] as? Int ?? -1) == "TAKEN_OVER"]
		case "click", "type", "press", "scroll", "menu", "set", "drag", "at": return act(call, req, conversation, gate ?? Gate())
		case "overlay": return Seam.overlay?(req) ?? err("UNKNOWN_CALL")
		default: return err("UNKNOWN_CALL")
		}
	}

	/// Turned away by macOS: the app is not among those chosen, or macOS is asking about it ("ask every time"), which no public call
	/// tells apart. Nothing of the no is kept, so the next call works once the person presses Allow; that allowance is for a while only.
	static func notByMacos(_ name: String) -> [String: Any] {
		["ok": false, "error": "NOT_ALLOWED_BY_MACOS", "app": Overlay.plain(name), "may_be_asking": true, "message": "macOS does not let Kiso Computer Use act on \(Overlay.plain(name)) now. If a macOS window asks whether Kiso Computer Use may use it, press Allow, then try again; otherwise choose it in System Settings."]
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
		// the person said yes to one build: another one running now is refused, so no build slips in between the yes and the grant
		if id.adhoc, let asked = req["cdhash"] as? String, asked != id.cdhash { return err("REFUSED", ["why": "build_changed", "cdhash": id.cdhash ?? ""]) }
		if allowed.now(app.processIdentifier) == false { return Helper.notByMacos(app.localizedName ?? "") }
		let level = want == .use && ceiling == .use ? Apps.Level.use : .look
		locked { grants[conversation, default: [:]][b] = Grant(level: level, identity: id) }
		return ["ok": true, "level": level.rawValue, "signed": id.signed, "cdhash": id.cdhash ?? NSNull()]
	}

	/// A page of the granted app's window: its focused one, else its main one, else its first, shown or not.
	private func open(_ req: [String: Any], _ conversation: String, _ gate: Gate? = nil) -> [String: Any] {
		guard let b = req["bundle_id"] as? String, let g = locked({ grants[conversation]?[b] }), let app = running(b) else { return err(locked({ grants[conversation]?[req["bundle_id"] as? String ?? ""] }) == nil ? "NOT_ALLOWED" : "NOT_RUNNING", ["why": "open"]) }
		guard case .success(let now) = Apps.identity(pid: app.processIdentifier, bundleId: b), now == g.identity else { return err("NOT_ALLOWED", ["why": "not_the_app_granted"]) }
		if allowed.now(app.processIdentifier) == false { return Helper.notByMacos(app.localizedName ?? "") }
		if let g = permissionGone() { return g }
		let pid = app.processIdentifier
		let electron = Helper.electron(app)
		return engine(workers.run(pid, "open", within: 4) { () -> (Bool, Result<(AXUIElement, Int?)?, AXFailure>) in
			// an app just started answers Accessibility only once it has finished launching
			_ = Helper.launched({ NSRunningApplication(processIdentifier: pid)?.isFinishedLaunching ?? true })
			// an Electron app builds its tree for Accessibility only when asked to: see ADR-0072 §2
			let a = AX.app(pid), key = "AXManualAccessibility" as CFString
			let turned = electron && Helper.switchOn(read: { AX.get(a, key as String).0 as? Bool }, set: { AXUIElementSetAttributeValue(a, key, kCFBooleanTrue) })
			return (turned, Doc.window(pid, req["document"], within: 2.0))
		}) { (turned, found) in
			switch found {
			case .failure(let f): return err(AX.code(f.code) == "NOT_RESPONDING" ? "APP_NOT_RESPONDING" : AX.code(f.code))
			case .success(nil): return err("NO_WINDOW", req["document"] == nil ? [:] : ["why": "document"])
			case .success(let w?):
				let id = locked { () -> Int in
					if turned { manual.insert(pid) }
					let id = nextPage
					nextPage += 1
					pages[id] = Page(conversation: conversation, bundleId: b, pid: pid, window: w.0, windowId: w.1, snapshot: nil)
					return id
				}
				Seam.held(id, pid, w.1, conversation)
				// held first, then asked: a stop that came meanwhile cancelled the gate before it settled the conversation's pages
				if gate?.isCancelled == true { locked { pages[id] = nil }; Seam.dropped(id); return Act.notSent }
				return ["ok": true, "page": id, "window_id": w.1 ?? NSNull(), "document": Look.document(w.0)].merging(Doc.by(w.0, req["document"], pid)) { $1 }.merging(Apps.language(app)) { $1 }
			}
		}
	}

	private func look(_ id: Int, _ conversation: String, picture: Bool, budget: Picture.Budget = Picture.Budget(), _ gate: Gate? = nil) -> [String: Any] {
		let checked = checkPage(id, conversation, use: false)
		guard case .success(let page) = checked else { if case .failure(let r) = checked { return r.answer }; return err("NOT_ALLOWED") }
		if allowed.now(page.pid) == false, let app = NSRunningApplication(processIdentifier: page.pid) { return Helper.notByMacos(app.localizedName ?? "") }
		var shot: CGImage?
		return engine(workers.run(page.pid, "look", within: Look.within + 0.5) { Look.take(page.window) }) { taken in
			let (elements, truncated, e) = taken
			if let e, e != .cannotComplete || elements.isEmpty { return err(e == .cannotComplete ? "APP_NOT_RESPONDING" : AX.code(e)) }
			if elements.isEmpty { return permissionGone() ?? err("CANNOT_READ", ["message": "The window has no readable controls."]) }
			var out: [String: Any] = ["ok": true, "page": id, "elements": elements.count, "rows": Look.rows(elements), "partial": e != nil, "truncated": truncated]
			if truncated { out["truncated_why"] = "The window has more than \(Look.most) controls: the first \(Look.most) in the window's own order were read, so some on screen may be missing." }
			if picture && e != nil { out["picture"] = ["error": "CANNOT_CAPTURE", "why": "partial_look"] }
			else if picture {
				switch pictured(page, elements, budget) {
				case .png(let data, let w, let h, let image): out["images"] = [["type": "png", "width": w, "height": h, "data": data]]; shot = image
				case .denied:
					if let g = permissionGone() { return g }
					out["picture"] = ["error": "CANNOT_CAPTURE", "why": "declined"]
				case .cannot(let why): out["picture"] = ["error": "CANNOT_CAPTURE", "why": why]
				}
			}
			out.merge(Look.facts(page.window, elements, pictured: out["images"] != nil, pid: page.pid, conversation: page.conversation)) { $1 }
			let frame = Point.frame(page.window)
			let snap = Snapshot(id: "s-\(UUID().uuidString.prefix(8).lowercased())", elements: elements, picture: picture, pictured: shot != nil, window: frame,
				image: shot, scale: shot.map { Double($0.width) / max(1, frame.width) } ?? 1)
			let kept = locked { () -> Bool in
				guard pages[id] != nil else { return false }
				pages[id]!.snapshot = snap
				return true
			}
			if !kept { return err("NOT_ALLOWED", ["why": "page_closed"]) }
			Seam.looked(id) { gate?.isCancelled == true }
			out["snapshot"] = snap.id
			return out
		}
	}

	/// The window's picture with every password field covered, its frames read again after the picture: one that moved meanwhile
	/// means a second picture; one that moved again, none.
	private func pictured(_ page: Page, _ elements: [Int: Held], _ budget: Picture.Budget) -> Picture.Outcome {
		guard let number = page.windowId else { return .cannot("no_window_number") }
		let fields = elements.values.filter { $0.fields.masked }
		var cover = fields.map { $0.frame }
		for _ in 0..<2 {
			let shot = Picture.of(window: number, cover: cover, budget: budget)
			guard case .png = shot else { return shot }
			if fields.isEmpty { return shot }
			guard case .done(let after) = workers.run(page.pid, "look", within: 1.0, { Look.frames(fields, page.window) }) else { return .cannot("fields_unread") }
			if Look.coverHolds(cover, after) { return shot }
			cover = after.map { $0 ?? .zero }
		}
		return .cannot("fields_moved")
	}

	private let noTarget = "This names no control of the window. Look at it, then name one of its controls from the outline."

	private func act(_ call: String, _ req: [String: Any], _ conversation: String, _ gate: Gate) -> [String: Any] {
		var unknownApps: [String] = []
		let target = req["target"] as? Int
		let point = (req["x"] as? Double).flatMap { x in (req["y"] as? Double).map { (x, $0) } }
		// every action names a control of the outline (a menu, its path); a point only for a click; a drag both its ends
		if call == "menu" ? (req["path"] as? [String] ?? []).isEmpty : call == "drag" ? req["from"] == nil || req["to"] == nil : target == nil && (!["click", "at"].contains(call) || point == nil) { return err("NO_TARGET", ["message": noTarget]) }
		guard let id = req["page"] as? Int, let snapId = req["snapshot"] as? String else { return err("BAD_REQUEST") }
		let checked = checkPage(id, conversation, use: true)
		guard case .success(let page) = checked else { if case .failure(let r) = checked { return r.answer }; return err("NOT_ALLOWED") }
		if let why = Seam.blocked(id) { return err(why) }
		if allowed.now(page.pid) == false, let app = NSRunningApplication(processIdentifier: page.pid) { return Helper.notByMacos(app.localizedName ?? "") }
		let key = (req["key"] as? String ?? "").lowercased(), mods = (req["modifiers"] as? [String] ?? []).map { $0.lowercased() }
		if call == "press" {
			if mods.isEmpty ? !keys.contains(key) : !combos.contains((mods + [key]).joined(separator: "+")) { return err("REFUSED", ["why": "shortcut_not_on_list"]) }
			let keys = keysCheck(NSWorkspace.shared.runningApplications.filter { $0.activationPolicy == .regular }.map { $0.processIdentifier }, target: page.pid)
			unknownApps = keys.unknown.compactMap { NSRunningApplication(processIdentifier: $0)?.localizedName.map(Overlay.plain) }
			if let why = keys.refusal { return err("REFUSED", ["why": why, "apps_unknown": unknownApps, "message": why == "keys_unprovable" ? Helper.keysMessage(unknownApps) : "macOS lets Kiso Computer Use act only on some apps, and a key could reach one it may not."]) }
		}
		guard let snap = page.snapshot, snap.id == snapId else { return permissionGone() ?? err("STALE_SNAPSHOT", ["why": "not_the_latest_look"]) }
		// checked again just before the engine: a close, revoke or stop that came meanwhile has cancelled the gate, or taken the page
		guard locked({ pages[id] != nil && grants[conversation]?[page.bundleId] != nil }) else { return err("NOT_ALLOWED", ["why": "closed_meanwhile"]) }
		if gate.isCancelled { return Act.notSent }
		// the yes was for these rows' controls (a drag's two ends too): read in the worker, under the deadline
		let stale: () -> [String: Any]? = { req["asked"] as? Bool == true && [target, req["from"] as? Int, req["to"] as? Int].contains { $0.map { Look.rowChanged(snap, $0) } ?? false } ? Act.fail("STALE_SNAPSHOT", ["why": "row_changed", "result": "not_sent"]) : nil }
		// right and double click, a point, a drag (E3): Accessibility first, else events to the app's process
		if call == "drag" || call == "at" || (call == "click" && (target == nil || req["button"] as? String == "right" || req["count"] as? Int == 2)) {
			let cover = snap.elements.values.filter { $0.fields.masked }.map { $0.frame }
			return engine(workers.run(page.pid, call, within: 6.0, gate: gate) { stale() ?? ContextMenu.around(call, (target ?? req["from"] as? Int).flatMap { snap.elements[$0] }, page: page, req: req, gate: gate) { Point.act(call, req, id: id, page: page, snap: snap, gate: gate, cover: cover) } }) { $0 }
		}
		if call == "menu" {
			let path = req["path"] as? [String] ?? [], kiso = locked { pages[id]?.focused?.element }, mine = kiso.map { Hand.mine(locked { pages[id] }, $0) } ?? false   // in front a menu acts on the person's selection too
			return engine(workers.run(page.pid, "menu", within: 2.5, gate: gate) { Act.menu(page.pid, window: page.window, path: path, gate: gate, kiso: kiso, mine: mine, conversation: page.conversation) }) { $0 }
		}
		guard let t = target, let held = snap.elements[t] else { return err("NO_TARGET", ["message": noTarget]) }
		let began = ProcessInfo.processInfo.systemUptime, mine = Hand.mine(locked { pages[id] }, held.element)   // the element is Kiso's own focus on this page, read once for click, type, set and press
		let mark = { (out: [String: Any]) -> [String: Any] in if out["effect"] as? String == "focused" || ["typed", "set"].contains(out["effect"] as? String ?? "") && (mine || out["focus"] != nil) { self.focus(id, held.element, Type.trace(held.element), began) }; return out }
		Seam.acting(id, ["press", "scroll"].contains(call) ? nil : Point.frame(page.window).origin.applying(CGAffineTransform(translationX: held.frame.midX, y: held.frame.midY)))
		switch call {
		case "set":
			let value = req["value"] as? String ?? "", whole = req["replace_whole"] as? Bool ?? false
			return mark(engine(workers.run(page.pid, "set", within: 2.5, gate: gate) { stale() ?? ContextMenu.around(call, held, page: page, req: req, gate: gate) { Act.set(held, value: value, replaceWhole: whole, window: page.window, gate: gate, mine: mine) } }) { $0 })
		case "type":
			let text = req["text"] as? String ?? ""
			return mark(engine(workers.run(page.pid, "type", within: Type.within(text), gate: gate) { stale() ?? ContextMenu.around(call, held, page: page, req: req, gate: gate) { Type.type(held, text: text, window: page.window, gate: gate, mine: mine) } }) { $0 })
		case "press":
			var pressed = engine(workers.run(page.pid, "press", within: 2.5, gate: gate) { stale() ?? ContextMenu.around(call, held, page: page, req: req, gate: gate) { (key == "return" && mods.isEmpty && req.keys.contains("default_button") ? Look.defaultMoved(page.window, snap, judged: req["default_button"]) : nil) ?? Keys.press(held, key: key, mods: mods, window: page.window, pid: page.pid, gate: gate, mine: mine) } }) { $0 }
			if !unknownApps.isEmpty { pressed["apps_unknown"] = unknownApps }   // for main to log
			return pressed
		case "scroll":
			guard let way = (req["direction"] as? String).flatMap(Scroll.Way.init) else { return err("BAD_REQUEST", ["why": "direction"]) }
			return engine(workers.run(page.pid, "scroll", within: 2.5, gate: gate) { stale() ?? ContextMenu.around(call, held, page: page, req: req, gate: gate) { Scroll.scroll(held, way: way, window: page.window, windowId: page.windowId, pid: page.pid, gate: gate) } }) { $0 }
		default: break
		}
		return mark(engine(workers.run(page.pid, "click", within: 2.5, gate: gate) { stale() ?? ContextMenu.around(call, held, page: page, req: req, gate: gate) { Act.click(held, window: page.window, gate: gate, mine: mine) } }) { $0 })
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

	/// Whether a key may go while macOS may grant per app. Every app is asked afresh at once, with one wait. A definite no from any
	/// app refuses (`keys_under_per_app_grant`): a per-app grant is in use. Every app must answer yes in that ask (`keys_unprovable`):
	/// an app left out of the grant and not answering is unknown, not no (the mini, 2026-12-29), so an unknown app may be one left out.
	/// The unknown apps are returned, so that main can log them.
	func keysCheck(_ pids: [pid_t], target: pid_t, within: Double = 0.5) -> (refusal: String?, unknown: [pid_t]) {
		let now = allowed.all(Array(Set(pids + [target])), within: within)
		let unknown = now.filter { $0.value == nil }.map { $0.key }.sorted()
		if now.values.contains(where: { $0 == false }) { return ("keys_under_per_app_grant", unknown) }
		if !unknown.isEmpty || now[target] != .some(true) { return ("keys_unprovable", unknown) }
		return (nil, unknown)
	}

	private let keys: Set<String> = ["return", "tab", "escape", "delete", "space", "up", "down", "left", "right", "home", "end", "pageup", "pagedown", "forwarddelete"]
	private let combos: Set<String> = ["cmd+c", "cmd+z", "cmd+shift+z", "cmd+a", "cmd+f"]
}
