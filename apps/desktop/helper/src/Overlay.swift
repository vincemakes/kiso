// What Kiso Computer draws over a window it holds (plan-computer-use, sections 7 and 16): an edge round the window in the logo's colours,
// Kiso's own cursor where it acts, and under the window a bar that says who has it, with Stop and Take over, or Return control. While
// Kiso's window is beside the app and on screen here, its strip has those keys (main's `strip`), and the bar stands aside. Two panels per page,
// ordered just above that window and nowhere else, so the person's own windows still cover them. They never become key, never raise the
// app, take no click but on the bar, and are left out of every picture: a picture is of the app's window alone (Picture.swift), and
// both panels are also `sharingType = .none`. They follow the window and go when it goes, and stand aside while macOS asks for a
// password or a permission. Words on them are the app's name as macOS gives it, cut to one plain line: never markup.
// It hears of pages only through Seam.swift, set once by install(). Take over is kept here, at once: the page's next action is refused
// (Seam.blocked) and what is in flight is cancelled (Seam.cancel) before main hears of it; given back, it must be looked at first.
import AppKit
import QuartzCore

final class Overlay {
	static let shared = Overlay()
	/// false in the checks: the rules run with no panel made
	nonisolated(unsafe) static var draws = true

	/// Each closure returns at once: Calls.swift may hold its lock. The work goes to the main queue, where every panel lives.
	static func install() {
		let o = shared
		Seam.held = { o.hold(page: $0, pid: $1, windowId: $2, conversation: $3) }
		Seam.acting = { page, at in if let at { o.act(page: page, at: at) } }
		Seam.dropped = { page in o.drop { p, _ in p == page } }
		Seam.closed = { o.close(page: $0) }
		Seam.droppedAll = { c in if let c { o.settle(conversation: c) } else { o.drop { _, _ in true } } }
		Seam.overlay = { o.call($0, conversation: $0["conversation"] as? String ?? "") }
		Seam.blocked = { o.refusal(page: $0) }
		Seam.looked = { o.looked(page: $0, stopped: $1) }
		Seam.hand = { o.hand(page: $0) }
		Hand.watch()
	}

	enum Holder: String { case agent, human }
	/// One page, the helper's only word on who has it. `marked`: its edge, cursor and bar are up (the model acts only on a page
	/// marked); `idle`: no run of its conversation is going; `kept`: closed by the model, kept for the person's hold on its window;
	/// `strip`: the number of Kiso's window showing the page's strip.
	private struct State { let pid: pid_t, windowId: Int, conversation: String; var holder = Holder.agent, mustLook = false, marked = true, idle = false, kept = false, strip: Int? = nil }
	private var states: [Int: State] = [:]   // any thread, under its own lock: never the helper's
	private let lock = NSLock()
	private var held: [Int: Mark] = [:]      // the main thread only
	private var timer: Timer?
	private func with(_ page: Int, _ f: (inout State) -> Void) { lock.lock(); if var s = states[page] { f(&s); states[page] = s }; lock.unlock(); sync(page) }

	/// nil while the model may act on the page; else why not, as an error code: the person has it, or it is to be looked at first, or
	/// it has no marks to act under (no window number, or gone): no edge, no bar, no Take over
	func refusal(page: Int) -> String? {
		lock.lock(); defer { lock.unlock() }
		guard let s = states[page] else { return "NO_WINDOW" }
		return s.holder == .human ? "TAKEN_OVER" : s.mustLook || !s.marked ? "LOOK_FIRST" : nil
	}

	/// its edge, cursor and bar are up (or would be, with no panels in the checks)
	func marked(page: Int) -> Bool { lock.lock(); defer { lock.unlock() }; return states[page]?.marked == true }
	func hold(page: Int, pid: pid_t, windowId: Int?, conversation: String) {
		guard let windowId else { return }
		lock.lock()
		var s = State(pid: pid, windowId: windowId, conversation: conversation)
		// the holder is the window's: a new page of a window the person has taken is theirs too
		if states.values.contains(where: { $0.windowId == windowId && $0.holder == .human }) { s.holder = .human }
		states[page] = s; lock.unlock()
		sync(page)
	}
	/// the pages of the page's window, it among them; under the lock
	private func window(of page: Int) -> [Int] {
		guard let w = states[page]?.windowId else { return [page] }
		return states.filter { $0.value.windowId == w }.map(\.key).sorted()
	}
	/// the page whose marks a window shows, of its pages and whether each is marked: one edge and one bar
	static func face(_ marked: [Int: Bool]) -> Int? { marked.filter(\.value).keys.min() }
	/// a look of the page: a run goes on, and its marks are back before any action. A look that arrived before the conversation's
	/// stop and ends after it (`stopped`, read under this lock, which the stop's settle takes after cancelling) leaves them down.
	func looked(page: Int, stopped: () -> Bool = { false }) { with(page) { if !stopped() { $0.mustLook = false; $0.idle = false; $0.marked = true } } }

	/// a run of the conversation settled (the helper's `stop`): what the model holds loses its marks until it is looked at again;
	/// what the person holds keeps its bar and its holder
	func settle(conversation: String) {
		lock.lock(); let pages = states.filter { $0.value.conversation == conversation }.map(\.key); lock.unlock()
		for p in pages { with(p) { $0.idle = true; if $0.holder == .agent { $0.marked = false } } }
	}

	/// where the model acts now, in screen points from the main screen's top left (the element's centre, or E3's point)
	func act(page: Int, at p: CGPoint) {
		lock.lock(); let w = states[page]?.windowId; lock.unlock()
		DispatchQueue.main.async { [self] in
			guard let h = held[page] ?? held.values.first(where: { $0.windowId == w }) else { return }
			let top = NSScreen.screens.first?.frame.maxY ?? 0
			h.point(CGPoint(x: p.x - h.window.minX, y: p.y - (top - h.window.maxY)))
		}
	}

	/// main's `{call: "overlay", conversation, page}` with `show: true` (Show, from Kiso's page), `press` (a key of the strip, which goes
	/// the bar's way), or `strip`: the number of Kiso's window that shows the strip for the page, or null
	func call(_ req: [String: Any], conversation: String) -> [String: Any] {
		let press = req["press"] as? String
		guard let page = req["page"] as? Int, req["show"] as? Bool == true || req.keys.contains("strip") || ["stop", "take", "give"].contains(press) else { return ["ok": false, "error": "BAD_REQUEST"] }
		lock.lock(); let s = states[page]; lock.unlock()
		guard let s, s.conversation == conversation else { return ["ok": false, "error": "NOT_ALLOWED"] }
		if let press { pressed(page, press) } else if req.keys.contains("strip") { with(page) { $0.strip = req["strip"] as? Int } } else { DispatchQueue.main.async { NSRunningApplication(processIdentifier: s.pid)?.activate() } }
		return ["ok": true]
	}

	/// the bar shows unless Kiso's window with the strip of a page of the same window is on screen here (`list`: the windows on screen
	/// now): one bar for the window, so one strip stands for all its pages
	func barShown(page: Int, in list: [[String: Any]]) -> Bool {
		lock.lock(); let w = states[page]?.windowId; let strips = states.values.filter { $0.windowId == w }.compactMap(\.strip); lock.unlock()
		return !strips.contains { s in list.contains { $0[kCGWindowNumber as String] as? Int == s } }
	}

	/// who has the page's window, from its bar: taken, the next action of each of its pages is refused and what is in flight
	/// cancelled, before main hears of it; given back, each is looked at first, and with no run going its marks wait for that look
	func set(_ page: Int, _ h: Holder) {
		lock.lock(); let pages = window(of: page); lock.unlock()
		for p in pages {
			with(p) { s in
				if h == .agent && s.holder == .human { s.mustLook = true; if s.idle { s.marked = false } }
				s.holder = h
			}
		}
		if h == .human { DispatchQueue.global().async { pages.forEach { Seam.cancel($0) } } }
		// given back: the press on the bar is no work in the window, and a hold kept past its page ends with it
		else { pages.forEach(Hand.stamp); lock.lock(); let ended = pages.filter { states[$0]?.kept == true }; lock.unlock(); drop { p, _ in ended.contains(p) } }
	}

	/// the model closed the page: it goes, unless the person holds its window and it is the window's last page; then it stays, bar
	/// and all, so the next page of that window is the person's too, until Return control, the window going, a revoke or a sleep
	func close(page: Int) {
		lock.lock(); let keep = states[page]?.holder == .human && window(of: page) == [page]; if keep { states[page]?.kept = true }; lock.unlock()
		if keep { sync(page) } else { drop { p, _ in p == page } }
	}

	/// the person's hand on the page's window (Hand.swift): taken, as if Take over were pressed; true then
	func hand(page: Int) -> Bool {
		lock.lock(); let s = states[page]; lock.unlock()
		guard let s, s.holder == .agent, Hand.now(page, s.pid, s.windowId) else { return false }
		pressed(page, "take")
		return true
	}

	/// a press on the window's bar, told to main for each of its pages
	func pressed(_ page: Int, _ what: String) {
		if what == "take" { set(page, .human) } else if what == "give" { set(page, .agent) }
		lock.lock(); let told = window(of: page).map { ($0, states[$0]?.conversation ?? "") }; lock.unlock()
		for (p, c) in told { Seam.push(["event": "bar", "page": p, "conversation": c, "press": what]) }
	}

	func drop(_ which: (Int, String) -> Bool) {
		lock.lock(); let pages = states.filter { which($0.key, $0.value.conversation) }.map(\.key); pages.forEach { states[$0] = nil }; lock.unlock()
		pages.forEach(sync)
	}

	/// the panels of the page's window as its pages' states say, one edge and one bar: made, changed or closed on the main queue
	private func sync(_ page: Int) {
		guard Overlay.draws else { return }
		DispatchQueue.main.async { [self] in
			lock.lock(); let w = states[page]?.windowId ?? held[page]?.windowId; let mine = states.filter { $0.key == page || $0.value.windowId == w }; lock.unlock()
			let face = Overlay.face(mine.mapValues(\.marked))
			for p in Set(mine.keys).union([page]) where p != face { held[p]?.close(); held[p] = nil }
			// unmarked, a window's pages are still watched: its going is told to main whether or not it is drawn
			guard let page = face, let s = mine[page] else { if mine.isEmpty { stopIfEmpty() } else { startTimer() }; return }
			let m = held[page] ?? Mark(page: page, conversation: s.conversation, windowId: s.windowId, app: Overlay.plain(NSRunningApplication(processIdentifier: s.pid)?.localizedName ?? "this app"), press: { [weak self] in self?.pressed(page, $0) })
			held[page] = m
			m.holder = s.holder; m.idle = mine.values.allSatisfy(\.idle)
			follow(); startTimer()
		}
	}

	private func stopIfEmpty() { lock.lock(); let none = states.isEmpty; lock.unlock(); if none { timer?.invalidate(); timer = nil } }
	private func startTimer() {
		guard timer == nil else { return }
		timer = Timer.scheduledTimer(withTimeInterval: 0.1, repeats: true) { [weak self] _ in self?.follow() }
	}

	/// Each tenth of a second: each window's frame and place among the windows; gone, it goes; covered by macOS asking, it stands aside.
	/// the windows on screen, front to back; the overlay proof adds macOS asking to it, as no process but macOS can make that window
	static var onScreen: () -> [[String: Any]] = { CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? [] }
	private func follow() {
		let list = Overlay.onScreen()
		let asking = list.filter { Overlay.asks($0) }.compactMap(Overlay.bounds)
		// every watched window, drawn or not (one face for all its pages); gone, each of its pages is told to main and dropped
		lock.lock(); let watched = Dictionary(grouping: states, by: \.value.windowId).mapValues { $0.map { ($0.key, $0.value.conversation) } }; lock.unlock()
		for (id, pages) in watched {
			guard let info = (CGWindowListCopyWindowInfo([.optionIncludingWindow], CGWindowID(id)) as? [[String: Any]])?.first, let frame = Overlay.bounds(info) else {
				drop { p, _ in pages.contains { $0.0 == p } }
				for (p, c) in pages { Seam.push(["event": "gone", "page": p, "conversation": c]) }
				continue
			}
			for (k, _) in pages { held[k]?.place(frame, shown: info[kCGWindowIsOnscreen as String] as? Bool ?? false, bar: barShown(page: k, in: list), covered: { r in asking.contains { $0.intersects(r) } }) }
		}
		stopIfEmpty()
	}

	/// macOS asking for a password or a permission: its security agent, its authentication sheet, its alerts about access
	/// by bundle id, never by owner name: owner names come in the Mac's language (a Chinese Mac names System Settings in Chinese)
	private static let askers: Set<String> = ["com.apple.SecurityAgent", "com.apple.UserNotificationCenter", "com.apple.accessibility.universalAccessAuthWarn"]
	/// a process's bundle id; the overlay proof gives its made-up prompt one
	static var bundleOf: (pid_t) -> String = { NSRunningApplication(processIdentifier: $0)?.bundleIdentifier ?? "" }
	static func asks(_ w: [String: Any]) -> Bool {
		guard let pid = w[kCGWindowOwnerPID as String] as? pid_t else { return false }
		let b = bundleOf(pid)
		return askers.contains(b) || b.hasPrefix("com.apple.LocalAuthentication")
	}
	/// a window's frame in AppKit's points (from the bottom left of the first screen)
	private static func bounds(_ w: [String: Any]) -> CGRect? {
		guard let d = w[kCGWindowBounds as String] as! CFDictionary?, let r = CGRect(dictionaryRepresentation: d) else { return nil }
		let top = NSScreen.screens.first?.frame.maxY ?? 0
		return CGRect(x: r.minX, y: top - r.maxY, width: r.width, height: r.height)
	}
	static func plain(_ s: String) -> String {
		let one = String(s.unicodeScalars.filter { !CharacterSet.controlCharacters.contains($0) && $0.properties.generalCategory != .format }.map(Character.init))
		return one.count > 40 ? String(one.prefix(39)) + "…" : one
	}
}

/// A panel that is never key, never main, and lets the first click through without bringing Kiso Computer forward.
private final class Panel: NSPanel {
	override var canBecomeKey: Bool { false }
	override var canBecomeMain: Bool { false }
	init(clicks: Bool) {
		super.init(contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
		isOpaque = false; backgroundColor = .clear; hasShadow = false; hidesOnDeactivate = false; isFloatingPanel = false
		level = .normal; sharingType = .none; ignoresMouseEvents = !clicks; isReleasedWhenClosed = false
		collectionBehavior = [.ignoresCycle, .fullScreenAuxiliary, .transient]
		contentView = NSView(); contentView!.wantsLayer = true
	}
}

/// One held window's two panels: the edge with the cursor over the window, and the bar under it.
private final class Mark {
	let page: Int, conversation: String, windowId: Int
	private let edge = Panel(clicks: false), bar = Panel(clicks: true)
	/// the edge: a line in the logo's colours and a soft glow of them, never moving (so nothing pulses, reduced motion or not)
	private let cursor = CALayer(), ring = CAShapeLayer(), frameLayer = Mark.logo(), line = CAShapeLayer(), glow = Mark.logo(), halo = CAShapeLayer()
	/// room round the window for the glow
	static let pad: CGFloat = 10
	private let view: BarView
	private(set) var window: CGRect = .zero
	private var at: CGPoint?
	var holder: Overlay.Holder = .agent { didSet { view.holder = holder; edge.contentView?.isHidden = holder == .human } }
	var idle = false { didSet { view.idle = idle } }

	init(page: Int, conversation: String, windowId: Int, app: String, press: @escaping (String) -> Void) {
		self.page = page; self.conversation = conversation; self.windowId = windowId
		view = BarView(app: app, press: press)
		bar.contentView = view
		let root = edge.contentView!.layer!
		edge.contentView!.layerUsesCoreImageFilters = true
		for (l, mask, width) in [(glow, halo, 6.0), (frameLayer, line, 2.0)] {
			mask.fillColor = nil; mask.strokeColor = NSColor.black.cgColor; mask.lineWidth = width; l.mask = mask; root.addSublayer(l)
		}
		glow.opacity = 0.55; glow.filters = CIFilter(name: "CIGaussianBlur", parameters: ["inputRadius": 4]).map { [$0] }
		ring.fillColor = nil; ring.strokeColor = NSColor(srgbRed: 0.63, green: 0.55, blue: 0.88, alpha: 1).cgColor; ring.lineWidth = 2; ring.opacity = 0
		ring.path = CGPath(ellipseIn: CGRect(x: -15, y: -15, width: 30, height: 30), transform: nil)
		root.addSublayer(ring)
		cursor.bounds = CGRect(x: 0, y: 0, width: 26, height: 26)
		cursor.anchorPoint = CGPoint(x: 3.2 / 28, y: 1 - 3.2 / 28)   // the tip
		cursor.contents = Mark.arrow
		cursor.shadowOpacity = 0.35; cursor.shadowRadius = 1.5; cursor.shadowOffset = CGSize(width: 0, height: -1)
		cursor.opacity = 0
		root.addSublayer(cursor)
	}

	func place(_ frame: CGRect, shown: Bool, bar: Bool, covered: (CGRect) -> Bool) {
		let barFrame = Mark.barFrame(under: frame, width: view.fitting.width)
		let p = Mark.pad
		if !shown || covered(frame.insetBy(dx: -p, dy: -p)) || bar && covered(barFrame) { edge.orderOut(nil); self.bar.orderOut(nil); return }
		if !bar { self.bar.orderOut(nil) }
		if frame != window {
			window = frame
			edge.setFrame(frame.insetBy(dx: -p, dy: -p), display: false)
			CATransaction.begin(); CATransaction.setDisableActions(true)
			for l in [frameLayer, glow] { l.frame = CGRect(origin: .zero, size: edge.frame.size) }
			let path = CGPath(roundedRect: CGRect(x: p - 1, y: p - 1, width: frame.width + 2, height: frame.height + 2), cornerWidth: 12, cornerHeight: 12, transform: nil)
			line.path = path; halo.path = path
			CATransaction.commit()
			if let at { point(at, animated: false) }
		}
		if bar { self.bar.setFrame(barFrame, display: true) }
		// just above the app's window, and the bar just above the edge; again only when something came between them
		let above = CGWindowListCopyWindowInfo([.optionOnScreenAboveWindow], CGWindowID(windowId)) as? [[String: Any]] ?? []
		let next = above.last?[kCGWindowNumber as String] as? Int
		let second = above.dropLast().last?[kCGWindowNumber as String] as? Int
		if !edge.isVisible || next != edge.windowNumber || bar && (second != self.bar.windowNumber || !self.bar.isVisible) {
			edge.order(.above, relativeTo: windowId)
			if bar { self.bar.order(.above, relativeTo: edge.windowNumber) }
		}
	}

	/// Under the window, centred; where the screen has no room below it, over the window's bottom edge (as place.ts does for the guide).
	static func barFrame(under w: CGRect, width: CGFloat) -> CGRect {
		let size = CGSize(width: width, height: 38)
		let screen = NSScreen.screens.first { $0.frame.intersects(w) }?.visibleFrame ?? w
		let below = w.minY - 10 - size.height
		return CGRect(x: (w.midX - size.width / 2).rounded(), y: below >= screen.minY ? below : w.minY + 10, width: size.width, height: size.height)
	}

	/// The cursor to `p` (window points from the top left), gliding from where it was, with a small press and a ring.
	func point(_ p: CGPoint?, animated: Bool = true) {
		guard let p else { return }
		let to = CGPoint(x: Mark.pad + p.x, y: Mark.pad + window.height - p.y)
		CATransaction.begin()
		CATransaction.setAnimationDuration(animated && at != nil ? 0.35 : 0)
		CATransaction.setAnimationTimingFunction(CAMediaTimingFunction(name: .easeInEaseOut))
		cursor.position = to
		cursor.opacity = 1
		CATransaction.commit()
		if animated {
			let press = CAKeyframeAnimation(keyPath: "transform.scale")
			press.values = [1, 0.86, 1]; press.keyTimes = [0, 0.5, 1]; press.duration = 0.24; press.beginTime = CACurrentMediaTime() + (at != nil ? 0.35 : 0)
			cursor.add(press, forKey: "press")
			ring.position = to
			let grow = CABasicAnimation(keyPath: "transform.scale"); grow.fromValue = 0.4; grow.toValue = 1.3
			let fade = CABasicAnimation(keyPath: "opacity"); fade.fromValue = 0.7; fade.toValue = 0
			let both = CAAnimationGroup(); both.animations = [grow, fade]; both.duration = 0.45; both.beginTime = press.beginTime; both.timingFunction = CAMediaTimingFunction(name: .easeOut)
			ring.add(both, forKey: "ring")
		}
		at = p
	}

	func close() { edge.orderOut(nil); bar.orderOut(nil); edge.close(); bar.close() }

	/// a layer in the logo's colours, corner to corner (the cursor's)
	static func logo() -> CAGradientLayer {
		let g = CAGradientLayer(); g.startPoint = CGPoint(x: 0, y: 1); g.endPoint = CGPoint(x: 1, y: 0)
		g.colors = [(0.357, 0.561, 0.961), (0.627, 0.545, 0.878), (0.969, 0.576, 0.373)].map { NSColor(srgbRed: $0.0, green: $0.1, blue: $0.2, alpha: 1).cgColor }
		return g
	}
	/// Kiso's mark in the logo's colours, for the bar (the page's Logo, stream/Icons.tsx)
	static let mark: NSImage? = NSImage(data: Data(##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" width="30" height="30"><linearGradient id="k" gradientUnits="userSpaceOnUse" x1="8" y1="8" x2="92" y2="92"><stop stop-color="#5b8ff5"/><stop offset=".5" stop-color="#a08be0"/><stop offset="1" stop-color="#f7935f"/></linearGradient><path fill="url(#k)" fill-rule="evenodd" d="M50 13C57.5 13 65.5 2 79.5 2C90.5 2 98 9.5 98 20.5C98 34.5 87 42.5 87 50C87 57.5 98 65.5 98 79.5C98 90.5 90.5 98 79.5 98C65.5 98 57.5 87 50 87C42.5 87 34.5 98 20.5 98C9.5 98 2 90.5 2 79.5C2 65.5 13 57.5 13 50C13 42.5 2 34.5 2 20.5C2 9.5 9.5 2 20.5 2C34.5 2 42.5 13 50 13ZM50 19C51.2 38.5 61.5 48.8 81 50C61.5 51.2 51.2 61.5 50 81C48.8 61.5 38.5 51.2 19 50C38.5 48.8 48.8 38.5 50 19Z"/></svg>"##.utf8))

	/// Kiso's cursor, as drawn on 2026-12-25: the arrow in the colours of Kiso's icon, with a white edge, 26 points, its tip at (3.2, 3.2) of 28.
	static let arrow: NSImage? = NSImage(data: Data(##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="52" height="52"><defs><linearGradient id="k" gradientUnits="userSpaceOnUse" x1="4" y1="4" x2="17.5" y2="17.5"><stop stop-color="#5b8ff5"/><stop offset=".5" stop-color="#a08be0"/><stop offset="1" stop-color="#f7935f"/></linearGradient></defs><path d="M5.2 3.2 23.6 10.6a1.4 1.4 0 0 1-.1 2.6l-7.2 2.4a1.4 1.4 0 0 0-.9.9l-2.4 7.2a1.4 1.4 0 0 1-2.6.1L3.2 5.2a1.5 1.5 0 0 1 2-2Z" fill="url(#k)" stroke="#fff" stroke-width="1.8" stroke-linejoin="round"/></svg>"##.utf8))
}

/// The bar, as kiso's page draws its own (.kp-bar): a white pill, Kiso's mark (an amber dot when the person has it), who has the window,
/// and its keys. Dark when the Mac is dark.
private final class BarView: NSView {
	private let dot = CALayer()
	private let who = NSTextField(labelWithString: ""), note = NSTextField(labelWithString: "Kiso is waiting")
	private let stop: Key, main: Key
	private let app: String
	var holder: Overlay.Holder = .agent { didSet { lay() } }
	/// no run is going: nothing is waiting, so the note is left out
	var idle = false { didSet { lay() } }

	init(app: String, press: @escaping (String) -> Void) {
		self.app = app
		stop = Key("Stop", main: false) { press("stop") }
		main = Key("Take over", main: true) {}
		super.init(frame: .zero)
		wantsLayer = true
		layer!.cornerRadius = 19
		layer!.shadowOpacity = 0.18; layer!.shadowRadius = 12; layer!.shadowOffset = CGSize(width: 0, height: -4)
		dot.cornerRadius = 3.5
		layer!.addSublayer(dot)
		who.font = .systemFont(ofSize: 13, weight: .semibold); note.font = .systemFont(ofSize: 13)
		for v in [who, note, stop, main] as [NSView] { addSubview(v) }
		main.action = { [weak self] in press(self?.holder == .human ? "give" : "take") }
		lay()
	}
	required init?(coder: NSCoder) { nil }

	override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
	override func viewDidChangeEffectiveAppearance() { lay() }

	var fitting: CGSize { lay(); return frame.size }

	private func lay() {
		let dark = effectiveAppearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
		layer!.backgroundColor = dark ? NSColor(srgbRed: 0.165, green: 0.169, blue: 0.188, alpha: 1).cgColor : NSColor.white.cgColor
		layer!.borderWidth = 0.5
		layer!.borderColor = dark ? NSColor(white: 1, alpha: 0.14).cgColor : NSColor(srgbRed: 0.09, green: 0.1, blue: 0.15, alpha: 0.15).cgColor
		let human = holder == .human
		dot.backgroundColor = human ? NSColor(srgbRed: 0.85, green: 0.54, blue: 0.1, alpha: 1).cgColor : nil
		dot.contents = human ? nil : Mark.mark; dot.cornerRadius = human ? 3.5 : 0
		who.stringValue = human ? "You have control" : "Kiso is using \(app)"
		who.textColor = dark ? NSColor(srgbRed: 0.925, green: 0.925, blue: 0.94, alpha: 1) : NSColor(srgbRed: 0.106, green: 0.11, blue: 0.125, alpha: 1)
		note.textColor = dark ? NSColor(srgbRed: 0.635, green: 0.647, blue: 0.69, alpha: 1) : NSColor(srgbRed: 0.384, green: 0.396, blue: 0.435, alpha: 1)
		note.isHidden = !human || idle
		main.title = human ? "Return control" : "Take over"
		stop.dark = dark; main.dark = dark
		var x: CGFloat = 14
		dot.frame = human ? CGRect(x: x, y: 15.5, width: 7, height: 7) : CGRect(x: x - 2, y: 11.5, width: 15, height: 15); x += 17
		// with no run going, Stop stops nothing: a taken bar leaves it out
		stop.isHidden = human && idle
		for v in ([who] + (human && !idle ? [note] : []) + (human && idle ? [] : [stop]) + [main]) as [NSView] {
			let w = v is Key ? (v as! Key).width : ceil(v.fittingSize.width)
			v.frame = CGRect(x: x, y: v is Key ? 5 : 10, width: w, height: v is Key ? 28 : 18)
			x += w + (v is Key ? 6 : 10)
		}
		setFrameSize(CGSize(width: x - 1, height: 38))
	}
}

/// A key of the bar: a pill, the main one dark (white when the Mac is dark), the other a ring.
private final class Key: NSView {
	var action: () -> Void
	private let label = NSTextField(labelWithString: "")
	private let isMain: Bool
	var dark = false { didSet { paint() } }
	var title: String { get { label.stringValue } set { label.stringValue = newValue; paint() } }
	var width: CGFloat { ceil(label.fittingSize.width) + 24 }

	init(_ title: String, main: Bool, action: @escaping () -> Void) {
		self.action = action; isMain = main
		super.init(frame: .zero)
		wantsLayer = true; layer!.cornerRadius = 14
		label.font = .systemFont(ofSize: 13); label.stringValue = title; label.alignment = .center
		addSubview(label)
		paint()
	}
	required init?(coder: NSCoder) { nil }
	override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
	override func mouseDown(with event: NSEvent) { layer!.opacity = 0.7 }
	override func mouseUp(with event: NSEvent) {
		layer!.opacity = 1
		if bounds.contains(convert(event.locationInWindow, from: nil)) { action() }
	}
	override func layout() { label.frame = CGRect(x: 0, y: 5, width: bounds.width, height: 18) }

	private func paint() {
		let ink = NSColor(srgbRed: 0.106, green: 0.11, blue: 0.125, alpha: 1), paper = NSColor(srgbRed: 0.925, green: 0.925, blue: 0.94, alpha: 1)
		if isMain {
			layer!.backgroundColor = (dark ? NSColor.white : ink).cgColor
			label.textColor = dark ? NSColor(srgbRed: 0.09, green: 0.094, blue: 0.106, alpha: 1) : .white
			layer!.borderWidth = 0
		} else {
			layer!.backgroundColor = (dark ? NSColor(srgbRed: 0.24, green: 0.247, blue: 0.275, alpha: 1) : .white).cgColor
			label.textColor = dark ? paper : ink
			layer!.borderWidth = 0.5
			layer!.borderColor = (dark ? NSColor(white: 1, alpha: 0.14) : NSColor(srgbRed: 0.09, green: 0.1, blue: 0.15, alpha: 0.15)).cgColor
		}
		needsLayout = true
	}
}
