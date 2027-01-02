// Who may talk to the helper (ADR-0071): Kiso's main process, of the Kiso.app that holds this helper, as it was built. Checked once, when
// it connects, from the socket's audit token. While Kiso is signed ad hoc a program of the person's account could sign an edited Kiso
// again, so the bundle's every file is also pinned at build time (`--pins`), in this helper's sealed Resources/peer.json.
import CryptoKit
import Darwin
import Foundation
import Security

enum Peer {
	/// Kiso.app, three folders up from this helper's bundle (Kiso.app/Contents/Helpers/Kiso Computer Use.app).
	static func kiso(of helper: String) -> String {
		URL(fileURLWithPath: helper).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().path
	}

	/// Kiso.app: the one main names (`--kiso`, for a helper copied out of it, ADR-0071), as its real path; else three folders up. A
	/// name is only where to look: the peer must still be that app's main, as built, every file pinned.
	static func kiso(of helper: String, named: String?) -> String? {
		guard let named else { return kiso(of: helper) }
		guard named.hasSuffix(".app"), let real = Code.realpath(named), real.hasSuffix(".app") else { return nil }
		return real
	}

	/// nil when `token` is Kiso's main process as built; else why not.
	static func refusal(_ token: audit_token_t, pid: pid_t, kiso app: String, team: String?, pins: [String: String]) -> String? {
		guard let code = Code.running(audit: token) else { return "no_code" }
		let requirement = "identifier \"work.kiso.desktop\"" + (team.map { " and anchor apple generic and certificate leaf[subject.OU] = \"\($0)\"" } ?? "")
		if !Code.valid(code, requirement) { return "not_kiso" }
		let info = Code.info(code)
		if !Code.hardened(info) { return "not_hardened" }
		let rights = info[kSecCodeInfoEntitlementsDict as String] as? [String: Any] ?? [:]
		if rights["com.apple.security.get-task-allow"] != nil || rights["com.apple.security.cs.allow-dyld-environment-variables"] != nil { return "debuggable" }
		if !Code.startedFrom(code, bundle: app) { return "not_this_kiso" }
		if pins.isEmpty || self.pins(of: app) != pins { return "pins" }
		guard let foreign = Code.foreign(pid: pid, bundle: app) else { return "images_unreadable" }
		if !foreign.isEmpty { return "foreign_code" }
		return nil
	}

	/// Every file of Kiso.app but this helper and the app's own seal, by SHA-256. The main program is read up to its signature, and
	/// without the fields that signing again rewrites: it is pinned before Kiso.app is signed last.
	static func pins(of app: String) -> [String: String] {
		let helperPath = "Contents/Helpers/Kiso Computer Use.app"
		var out: [String: String] = [:]
		guard let walk = FileManager.default.enumerator(atPath: app) else { return [:] }
		for case let rel as String in walk {
			if rel == helperPath || rel.hasPrefix(helperPath + "/") || rel.hasPrefix("Contents/_CodeSignature") { continue }
			let full = app + "/" + rel
			var s = stat()
			guard lstat(full, &s) == 0 else { return [:] }
			switch s.st_mode & S_IFMT {
			case S_IFLNK: out[rel] = "-> " + ((try? FileManager.default.destinationOfSymbolicLink(atPath: full)) ?? "?")
			case S_IFREG:
				guard var bytes = FileManager.default.contents(atPath: full) else { return [:] }
				if rel == "Contents/MacOS/Kiso" { guard let cut = unsigned(bytes) else { return [:] }; bytes = cut }
				out[rel] = SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
			default: continue
			}
		}
		return out
	}

	/// A thin 64-bit Mach-O up to its signature, with the signature's load command and __LINKEDIT's sizes set to zero.
	static func unsigned(_ d: Data) -> Data? {
		var b = [UInt8](d)
		func u32(_ at: Int) -> UInt32 { b[at..<at + 4].withUnsafeBytes { $0.loadUnaligned(as: UInt32.self) } }
		func zero(_ at: Int, _ n: Int) { for i in at..<at + n { b[i] = 0 } }
		guard b.count > 32, u32(0) == 0xfeedfacf else { return nil }
		let count = Int(u32(16))
		var at = 32, end = b.count
		for _ in 0..<count {
			guard at + 8 <= b.count else { return nil }
			let cmd = u32(at), size = Int(u32(at + 4))
			if cmd == 0x19, String(bytes: b[at + 8..<at + 24].prefix { $0 != 0 }, encoding: .ascii) == "__LINKEDIT" {
				zero(at + 32, 8); zero(at + 48, 8) // vmsize, filesize
			}
			if cmd == 0x1d { end = Int(u32(at + 8)); zero(at + 8, 8) } // LC_CODE_SIGNATURE: dataoff, datasize
			at += size
		}
		return Data(b[0..<min(end, b.count)])
	}
}
