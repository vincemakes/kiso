// One worker per target app (ADR-0072 §1): an app's Accessibility calls run on a serial queue of its own, and the caller waits no
// longer than its deadline. A call past its deadline leaves that app's worker hung: later calls for that app answer at once until it
// returns, other apps go on, and the helper's list never waits on any of them. A call's deadline counts from when it starts: one
// still queued behind another call of the same app at its deadline answers busy, saying what runs, and marks nothing hung (a long
// type is not a hung app). An app that ends takes its worker along.
import Foundation

final class Workers {
	/// `late(sent:)`: the deadline passed; `sent` when the action had already claimed its send (then the answer is uncertain).
	/// `queued(behind:)`: the call never started, since another call of the app (named) was still running; it never will.
	enum Outcome<T> { case done(T), late(sent: Bool), hung, busy, queued(behind: String) }

	private final class Worker {
		let queue: DispatchQueue
		var hung = false
		var running: String?
		init(_ pid: pid_t) { queue = DispatchQueue(label: "work.kiso.desktop.computer.app.\(pid)") }
	}

	private final class Box<T> { var value: [T] = []; var started = false, abandoned = false }

	private var workers: [pid_t: Worker] = [:]
	private let lock = NSLock()
	let maxHung: Int

	init(maxHung: Int = 4) { self.maxHung = maxHung }

	var hungCount: Int { lock.lock(); defer { lock.unlock() }; return workers.values.filter { $0.hung }.count }

	/// The app ended: a new process with its pid gets a worker of its own, not hung.
	func forget(_ pid: pid_t) { lock.lock(); workers[pid] = nil; lock.unlock() }

	/// `body` on `pid`'s worker. At the deadline the gate is cancelled, so that a body still waiting to send sends nothing.
	/// `hangs: false` (a watch's close): past its deadline it gives up, marks nothing hung and closes nothing more.
	func run<T>(_ pid: pid_t, _ kind: String = "call", within seconds: Double, gate: Gate? = nil, hangs: Bool = true, _ body: @escaping () -> T) -> Outcome<T> {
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
		let box = Box<T>(), started = DispatchSemaphore(value: 0), done = DispatchSemaphore(value: 0)
		worker.queue.async {
			self.lock.lock()
			if box.abandoned { self.lock.unlock(); return }
			box.started = true
			worker.running = kind
			self.lock.unlock()
			started.signal()
			let r = body()
			self.lock.lock(); box.value = [r]; worker.hung = false; worker.running = nil; self.lock.unlock()
			done.signal()
		}
		if started.wait(timeout: .now() + seconds) == .timedOut {
			lock.lock()
			if !box.started {
				box.abandoned = true
				let behind = worker.running ?? "call"
				lock.unlock()
				gate?.cancel()
				return .queued(behind: behind)
			}
			lock.unlock()
		}
		let timedOut = done.wait(timeout: .now() + seconds) == .timedOut
		lock.lock()
		if let r = box.value.first { lock.unlock(); return .done(r) }
		if timedOut && hangs { worker.hung = true }
		lock.unlock()
		guard hangs else { return .late(sent: false) }
		ContextMenu.cancelAll(pid)   // a deadline: no menu of ours left open on the app, whichever act opened it
		return .late(sent: gate?.cancel() ?? false)
	}
}

/// The one moment an action sends to the app, claimed in one atomic step: either the send goes ahead, or the call was cancelled
/// first and sends nothing. The deadline, revoke, close, sleep, a permission found gone and stop all cancel. After a claimed send
/// the answer is never `not_sent`.
final class Gate {
	private let lock = NSLock()
	private var claimed = false, cancelled = false
	/// the page the call acts on, set once by Flights.begin; -1 for a gate no flight knows
	fileprivate(set) var page = -1
	var pid: pid_t = 0   // its app: a watch's close parked there runs before the send (the lead, 2027-01-02)

	/// True when this send may go ahead: the call was not cancelled, and the person's hand did not just take the page's window (then it
	/// is cancelled). Once cancelled, no later send of the call goes ahead either.
	func claim() -> Bool { if pid > 0 { ContextMenu.due(pid) }; if page >= 0 && !isCancelled && Seam.hand(page) { cancel() }; lock.lock(); defer { lock.unlock() }; if cancelled { return false }; claimed = true; return true }
	/// Cancels every send not yet claimed; true when one was claimed already.
	@discardableResult func cancel() -> Bool { lock.lock(); defer { lock.unlock() }; cancelled = true; return claimed }
	var sent: Bool { lock.lock(); defer { lock.unlock() }; return claimed }
	var isCancelled: Bool { lock.lock(); defer { lock.unlock() }; return cancelled }
}

/// The calls in flight, by page, so that what ends a page ends its calls.
final class Flights {
	private struct Flight { let gate: Gate; let page: Int; let conversation: String; let bundleId: String }
	private var flights: [ObjectIdentifier: Flight] = [:]
	private let lock = NSLock()

	func begin(_ gate: Gate, page: Int, conversation: String, bundleId: String) {
		gate.page = page
		lock.lock(); flights[ObjectIdentifier(gate)] = Flight(gate: gate, page: page, conversation: conversation, bundleId: bundleId); lock.unlock()
	}
	func end(_ gate: Gate) { lock.lock(); flights[ObjectIdentifier(gate)] = nil; lock.unlock() }

	/// Cancels the calls that match; how many there were.
	@discardableResult func cancel(page: Int? = nil, conversation: String? = nil, bundleId: String? = nil) -> Int {
		lock.lock(); defer { lock.unlock() }
		let hit = flights.values.filter { f in
			(page == nil || f.page == page) && (conversation == nil || f.conversation == conversation) && (bundleId == nil || f.bundleId == bundleId)
		}
		hit.forEach { $0.gate.cancel() }
		return hit.count
	}
}
