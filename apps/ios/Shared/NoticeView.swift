import CryptoKit
import Foundation

enum Category {
	/// Allow, Deny, Open. Never named by a push: only the extension, having opened one, may choose it.
	static let approval = "approval"
	/// Deny, Open. What every approval push says, so that a notice the extension did not open can never offer Allow.
	static let approvalOpen = "approval-open"
	static let done = "done"
	/// no actions: a question answered elsewhere, replacing the notice that asked it (same collapse id)
	static let answered = "answered"
}

enum Action {
	static let allow = "allow"
	static let deny = "deny"
	static let open = "open"
}

enum Flags {
	/// ADR-0074 § 1: Allow on the notice is built but off until a real iPhone has shown that the extension's category decides
	/// the actions, what a locked phone shows, and that an answer reaches the computer from the background (§ 8, items 1, 2, 4).
	static let allowOnNotice = false
}

/// What a notice shows once opened, and what the app is told when it is answered.
struct Shown: Equatable {
	let title: String
	let body: String
	let category: String
	let thread: String
	/// never the command: `keyId` (which computer), `key`, `session`, `decision`, `digest`, `issued`, `computer`
	let info: [String: String]
}

enum NoticeView {
	/// How long a sealed command may wait before it no longer counts as what is being asked.
	static let freshFor: TimeInterval = 10 * 60

	/// nil: leave the push as it came ("Kiso is waiting for you", no Allow).
	static func make(_ notice: Notice, keyId: String, allowOnNotice: Bool, now: Date) -> Shown? {
		var info = ["keyId": keyId, "key": notice.key, "session": notice.session, "computer": notice.computer, "issued": String(Int64(notice.issued))]
		switch notice.kind {
		case "done":
			return Shown(title: "\(notice.folder) is done", body: "on \(notice.computer)", category: Category.done, thread: notice.computer, info: info)
		case "answered":
			guard let decision = notice.decision else { return nil }
			info["decision"] = decision
			return Shown(title: "\(notice.folder) was answered", body: "on \(notice.computer)", category: Category.answered, thread: notice.computer, info: info)
		case "approval":
			guard let decision = notice.decision else { return nil }
			info["decision"] = decision
			let title = "\(notice.folder) is waiting for you"
			let age = now.timeIntervalSince1970 - notice.issued / 1000
			if allowOnNotice, notice.tool == "shell", let shows = notice.shows, let digest = notice.digest, Drawable.command(shows),
			   age < freshFor, age > -60 {
				info["digest"] = digest
				return Shown(title: title, body: "Allow running \(shows)?", category: Category.approval, thread: notice.computer, info: info)
			}
			return Shown(title: title, body: "\(wants(notice.tool)) Open Kiso to see it.", category: Category.approvalOpen, thread: notice.computer, info: info)
		default:
			return nil
		}
	}

	private static func wants(_ tool: String?) -> String {
		switch tool {
		case "shell": return "It wants to run a command."
		case "edit", "write": return "It wants to change a file."
		default: return "It wants your answer."
		}
	}

	/// The extension's whole job: open `userInfo["k"]` with the key its id names, then decide. Anything that fails leaves nil.
	static func unseal(userInfo: [AnyHashable: Any], key: (String) -> SymmetricKey?, allowOnNotice: Bool = Flags.allowOnNotice,
	                   now: Date = Date()) -> Shown? {
		guard let sealed = Sealed(userInfo: userInfo), let noticeKey = key(sealed.d),
		      let notice = try? Seal.open(sealed, key: noticeKey) else { return nil }
		return make(notice, keyId: sealed.d, allowOnNotice: allowOnNotice, now: now)
	}
}
