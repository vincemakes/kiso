// Where the overlay (Overlay.swift, PR 4) hears of the pages: closures that do nothing until it sets them, once, at start. Each is
// may be called with the helper's lock held, so it must return at once (hand the work to the main queue) and never call back into it.
import CoreGraphics
import Foundation

enum Seam {
	/// A page made by open: its id, the app's process, the window's number, the conversation.
	nonisolated(unsafe) static var held: (_ page: Int, _ pid: pid_t, _ windowId: Int?, _ conversation: String) -> Void = { _, _, _, _ in }
	/// Just before the engine acts: where, in screen points (an element's centre, or a point); nil for a key or a scroll.
	nonisolated(unsafe) static var acting: (_ page: Int, _ at: CGPoint?) -> Void = { _, _ in }
	/// A page the model closed: it goes, but a hold of the person's on its window stays with the window (Overlay.swift).
	nonisolated(unsafe) static var closed: (_ page: Int) -> Void = { _ in }
	/// A page revoked or taken away.
	nonisolated(unsafe) static var dropped: (_ page: Int) -> Void = { _ in }
	/// Every page of a conversation (stop), or of all but those the person holds (nil: sleep, a permission gone).
	nonisolated(unsafe) static var droppedAll: (_ conversation: String?) -> Void = { _ in }
	/// A conversation's grant of an app taken back: the holds of the person's kept for it, by the app's processes, end.
	nonisolated(unsafe) static var revoked: (_ conversation: String, _ pids: [pid_t]) -> Void = { _, _ in }
	/// Before an action, right after its page is checked: a refusal (TAKEN_OVER, LOOK_FIRST) or nil.
	nonisolated(unsafe) static var blocked: (_ page: Int) -> String? = { _ in nil }
	/// At a write's gate, on a worker thread: the person's hand on the page's window (Hand.swift); true when it took the window.
	nonisolated(unsafe) static var hand: (_ page: Int) -> Bool = { _ in false }
	/// A look of the page ended with its snapshot kept.
	nonisolated(unsafe) static var looked: (_ page: Int, _ stopped: () -> Bool) -> Void = { _, _ in }
	/// Set by the helper: cancels what is in flight for a page at once, and closes a menu a right click left open (a take over).
	nonisolated(unsafe) static var cancel: (_ page: Int) -> Void = { _ in }
	/// main's {call:"overlay"}; until set, the call is unknown.
	nonisolated(unsafe) static var overlay: ((_ req: [String: Any]) -> [String: Any])?
	/// A line to main with no id (a press on the bar), set by serve for its connection.
	nonisolated(unsafe) static var push: (_ line: [String: Any]) -> Void = { _ in }
}
