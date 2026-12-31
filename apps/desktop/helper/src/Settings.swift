// System Settings as the permission guide needs it (ADR-0071): read from the window list, which any program reads with no permission.
import AppKit
import Foundation

extension Helper {
	/// System Settings for the permission guide, from the window list any program reads with no permission: its largest window, how
	/// many it has on screen (a sheet is one more), whether macOS's password window (SecurityAgent's) is up, and whether the mouse
	/// button is still down (a drag under way; reading it needs no permission either); and, by bundle id and layer, the windows of what
	/// Settings works through (its Privacy & Security page's sheets and menus, the chooser behind +, macOS's question).
	static func settings(in list: [[String: Any]], settings: pid_t?, agent: pid_t?, buttons: Int, over: [(String, pid_t)] = []) -> [String: Any] {
		let of = { (pid: pid_t?) in list.filter { pid != nil && ($0[kCGWindowOwnerPID as String] as? Int32) == pid } }
		let rect = { (w: [String: Any]) -> [String: Int] in
			let b = w[kCGWindowBounds as String] as? [String: Double] ?? [:]
			return ["x": Int(b["X"] ?? 0), "y": Int(b["Y"] ?? 0), "width": Int(b["Width"] ?? 0), "height": Int(b["Height"] ?? 0)]
		}
		let own = of(settings).filter { ($0[kCGWindowLayer as String] as? Int) == 0 }.map(rect).sorted { $0["width"]! * $0["height"]! > $1["width"]! * $1["height"]! }
		let drawn = over.flatMap { b, p in of(p).map { w -> [String: Any] in var r: [String: Any] = rect(w); r["layer"] = w[kCGWindowLayer as String] as? Int ?? 0; r["by"] = b; return r } }
		return ["ok": true, "window": own.first ?? NSNull(), "windows": own.count, "password": !of(agent).isEmpty, "down": buttons & 1 != 0, "over": drawn]
	}
}
