// One worker per target app (ADR-0071, the engine's §1): an app's Accessibility calls run on a serial queue of its own, and the caller
// waits no longer than its deadline. A call past its deadline leaves that app's worker hung: later calls for that app answer at once
// until it returns, other apps go on, and the helper's list never waits on any of them.
import Foundation

final class Workers {
	enum Outcome<T> { case done(T), late, hung, busy }

	private final class Worker {
		let queue: DispatchQueue
		var hung = false
		init(_ pid: pid_t) { queue = DispatchQueue(label: "work.kiso.desktop.computer.app.\(pid)") }
	}

	private final class Box<T> { var value: [T] = [] }

	private var workers: [pid_t: Worker] = [:]
	private let lock = NSLock()
	let maxHung: Int

	init(maxHung: Int = 4) { self.maxHung = maxHung }

	var hungCount: Int { lock.lock(); defer { lock.unlock() }; return workers.values.filter { $0.hung }.count }

	/// `body` on `pid`'s worker; `.late` when it did not end within `seconds` (it goes on, and the worker is hung until it ends).
	func run<T>(_ pid: pid_t, within seconds: Double, _ body: @escaping () -> T) -> Outcome<T> {
		lock.lock()
		let worker: Worker
		if let have = workers[pid] {
			worker = have
		} else {
			if workers.values.filter({ $0.hung }).count >= maxHung { lock.unlock(); return .busy }
			worker = Worker(pid)
			workers[pid] = worker
		}
		if worker.hung { lock.unlock(); return .hung }
		lock.unlock()
		let box = Box<T>(), done = DispatchSemaphore(value: 0)
		worker.queue.async {
			let r = body()
			self.lock.lock(); box.value = [r]; worker.hung = false; self.lock.unlock()
			done.signal()
		}
		let timedOut = done.wait(timeout: .now() + seconds) == .timedOut
		lock.lock(); defer { lock.unlock() }
		if let r = box.value.first { return .done(r) }
		if timedOut { worker.hung = true }
		return .late
	}
}

/// Set by an action just before it sends anything to the app: a call that ends late after this is `uncertain`, never sent again.
final class Sent {
	private let lock = NSLock()
	private var value = false
	var yes: Bool { lock.lock(); defer { lock.unlock() }; return value }
	func mark() { lock.lock(); value = true; lock.unlock() }
}
