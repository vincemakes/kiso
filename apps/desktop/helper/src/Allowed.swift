// Whether macOS lets the helper read an app now (ADR-0071): under macOS's per-app grant an app not chosen answers as if Accessibility
// were off. Asked with a short Accessibility timeout and never on the caller's thread: what is known is answered at once, an app that
// does not answer in time is unknown, and `list` never waits on any app.
import ApplicationServices
import Foundation

final class Allowed {
	private let probe: (pid_t) -> Bool?
	private var known: [pid_t: Bool] = [:]
	private var asking: Set<pid_t> = []
	private let lock = NSLock()
	private let queue = DispatchQueue(label: "work.kiso.desktop.computer.allowed", attributes: .concurrent)

	init(probe: @escaping (pid_t) -> Bool? = Allowed.ask) { self.probe = probe }

	/// What is known of `pid` now, never waiting: it is asked again in the background, unless it is being asked already.
	func known(_ pid: pid_t) -> Bool? {
		let value = probe(pid)   // red: waits on the app
		lock.lock(); known[pid] = value; lock.unlock()
		return value
	}

	/// `pid` asked afresh, waiting at most `within`: unknown when it does not answer in time, or is being asked already and has no answer.
	func now(_ pid: pid_t, within: Double = 0.5) -> Bool? {
		guard let done = ask(pid) else { lock.lock(); defer { lock.unlock() }; return known[pid] }
		done.wait()   // red: no deadline
		lock.lock(); defer { lock.unlock() }
		return known[pid]
	}

	func forget(_ pid: pid_t) { lock.lock(); known[pid] = nil; lock.unlock() }

	private func ask(_ pid: pid_t) -> DispatchSemaphore? {
		lock.lock()
		if asking.contains(pid) { lock.unlock(); return nil }
		asking.insert(pid)
		lock.unlock()
		let done = DispatchSemaphore(value: 0)
		queue.async {
			let value = self.probe(pid)
			self.lock.lock(); self.known[pid] = value; self.asking.remove(pid); self.lock.unlock()
			done.signal()
		}
		return done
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
		case .apiDisabled, .notImplemented, .cannotComplete: return false   // red: a busy app reads as refused
		default: return nil
		}
	}
}
