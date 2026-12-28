// Whether macOS lets the helper read an app now (ADR-0071): under macOS's per-app grant an app not chosen answers as if Accessibility
// were off. Asked with a short Accessibility timeout and never on the caller's thread: what is known is answered at once, an app that
// does not answer in time is unknown, and `list` never waits on any app.
import ApplicationServices
import Foundation

final class Allowed {
	private let probe: (pid_t) -> Bool?
	private var known: [pid_t: Bool] = [:]
	private var asking: [pid_t: DispatchGroup] = [:]
	private let lock = NSLock()
	private let queue = DispatchQueue(label: "work.kiso.desktop.computer.allowed", attributes: .concurrent)

	init(probe: @escaping (pid_t) -> Bool? = Allowed.ask) { self.probe = probe }

	/// What is known of `pid` now, never waiting: it is asked again in the background, unless it is being asked already.
	func known(_ pid: pid_t) -> Bool? {
		lock.lock(); let value = known[pid]; lock.unlock()
		_ = ask(pid)
		return value
	}

	/// `pid` asked afresh, waiting at most `within`: unknown when it does not answer in time.
	func now(_ pid: pid_t, within: Double = 0.5) -> Bool? { all([pid], within: within)[pid] ?? nil }

	/// Every one of `pids` asked afresh at once, with one wait of at most `within` for them all: an app that has not answered by then
	/// is unknown (nil), whatever was known of it before.
	func all(_ pids: [pid_t], within: Double = 0.5) -> [pid_t: Bool?] {
		let asked = pids.map { ($0, ask($0)) }
		let end = DispatchTime.now() + within
		var out: [pid_t: Bool?] = [:]
		for (pid, group) in asked {
			if group.wait(timeout: end) == .timedOut { out[pid] = .some(nil); continue }
			lock.lock(); out[pid] = .some(known[pid]); lock.unlock()
		}
		return out
	}

	func forget(_ pid: pid_t) { lock.lock(); known[pid] = nil; lock.unlock() }

	/// The ask in flight for `pid`, or a new one.
	private func ask(_ pid: pid_t) -> DispatchGroup {
		lock.lock(); defer { lock.unlock() }
		if let g = asking[pid] { return g }
		let group = DispatchGroup()
		group.enter()
		asking[pid] = group
		queue.async {
			let value = self.probe(pid)
			self.lock.lock(); self.known[pid] = value; self.asking[pid] = nil; self.lock.unlock()
			group.leave()
		}
		return group
	}

	static func ask(_ pid: pid_t) -> Bool? {
		if !AXIsProcessTrusted() { return nil }
		let app = AXUIElementCreateApplication(pid)
		AXUIElementSetMessagingTimeout(app, 0.25)
		var windows: CFTypeRef?
		return meaning(AXUIElementCopyAttributeValue(app, kAXWindowsAttribute as CFString, &windows))
	}

	/// An app that answers is allowed; one turned away is not; one that cannot answer now (busy, hung, gone) is unknown.
	static func meaning(_ e: AXError) -> Bool? {
		switch e {
		case .success, .noValue, .attributeUnsupported: return true
		case .apiDisabled, .notImplemented: return false
		default: return nil
		}
	}
}
