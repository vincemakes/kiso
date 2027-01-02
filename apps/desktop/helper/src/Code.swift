// What the helper asks of a piece of code: who signed it, whether it is intact, where it was started from, and what it has mapped to
// run (ADR-0071).
import Darwin
import Foundation
import Security

enum Code {
	/// The running process with this pid, or with this audit token (which, unlike a pid, cannot name a later process).
	static func running(pid: pid_t) -> SecCode? { guest([kSecGuestAttributePid: pid]) }
	static func running(audit: audit_token_t) -> SecCode? {
		var token = audit
		return guest([kSecGuestAttributeAudit: Data(bytes: &token, count: MemoryLayout<audit_token_t>.size)])
	}
	private static func guest(_ attributes: [CFString: Any]) -> SecCode? {
		var code: SecCode?
		return SecCodeCopyGuestWithAttributes(nil, attributes as CFDictionary, [], &code) == errSecSuccess ? code : nil
	}

	/// Valid as it runs, and meeting `requirement` when one is given.
	static func valid(_ code: SecCode, _ requirement: String? = nil) -> Bool {
		var req: SecRequirement?
		if let r = requirement, SecRequirementCreateWithString(r as CFString, [], &req) != errSecSuccess { return false }
		return SecCodeCheckValidity(code, [], req) == errSecSuccess
	}

	/// The signing information of running or stored code, as macOS reads it.
	static func info(_ code: SecStaticCode) -> [String: Any] {
		var info: CFDictionary?
		let flags = SecCSFlags(rawValue: kSecCSSigningInformation | kSecCSDynamicInformation | kSecCSRequirementInformation)
		SecCodeCopySigningInformation(code, flags, &info)
		return (info as? [String: Any]) ?? [:]
	}
	static func info(_ code: SecCode) -> [String: Any] { info(unsafeBitCast(code, to: SecStaticCode.self)) }
	static func cdhash(_ info: [String: Any]) -> String? { (info[kSecCodeInfoUnique as String] as? Data).map(hex) }
	static func identifier(_ info: [String: Any]) -> String? { info[kSecCodeInfoIdentifier as String] as? String }
	/// Signed by a team that Apple's certificates stand behind: its id; anything else (ad hoc, a certificate of one's own) is nil.
	static func team(_ code: SecCode, _ info: [String: Any]) -> String? { team(info) { valid(code, $0) } }
	/// The same, given how to ask whether the code meets a requirement. The App Store signs with Apple's own certificate, whose OU is not
	/// the developer's team: there the team is the one in the signature that Apple's App Store certificate stands behind.
	static func team(_ info: [String: Any], meets: (String) -> Bool) -> String? {
		guard let t = info[kSecCodeInfoTeamIdentifier as String] as? String, !t.isEmpty, t.allSatisfy({ $0.isLetter || $0.isNumber }) else { return nil }
		return meets("anchor apple generic and certificate leaf[subject.OU] = \"\(t)\"") || meets("anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.9] exists") ? t : nil
	}
	static func hardened(_ info: [String: Any]) -> Bool { ((info[kSecCodeInfoFlags as String] as? UInt32) ?? 0) & 0x10000 != 0 }
	static func adhoc(_ info: [String: Any]) -> Bool { ((info[kSecCodeInfoFlags as String] as? UInt32) ?? 0) & 0x2 != 0 }

	/// Where the running code was started from: the bundle, for an app.
	static func path(_ code: SecCode) -> String? {
		var stored: SecStaticCode?, url: CFURL?
		guard SecCodeCopyStaticCode(code, [], &stored) == errSecSuccess, let s = stored, SecCodeCopyPath(s, [], &url) == errSecSuccess, let u = url as URL? else { return nil }
		return realpath(u.path)
	}
	static func realpath(_ path: String) -> String? {
		guard let r = Darwin.realpath(path, nil) else { return nil }
		defer { free(r) }
		return String(cString: r)
	}

	/// The code stored at `path`, checked whole and strictly: every nested piece of code and every resource its seal names.
	static func intact(_ path: String) -> SecStaticCode? {
		var code: SecStaticCode?
		guard SecStaticCodeCreateWithPath(URL(fileURLWithPath: path) as CFURL, [], &code) == errSecSuccess, let c = code else { return nil }
		let flags = SecCSFlags(rawValue: kSecCSStrictValidate | kSecCSCheckNestedCode | kSecCSCheckAllArchitectures)
		return SecStaticCodeCheckValidity(c, flags, nil) == errSecSuccess ? c : nil
	}

	/// The running code is the code stored at its path, that path is `bundle`, and the stored bundle is whole: its cdhash is the running one.
	static func startedFrom(_ code: SecCode, bundle: String) -> Bool {
		guard let p = path(code), p == bundle, let stored = intact(bundle), let a = cdhash(info(code)), let b = cdhash(info(stored)) else { return false }
		return a == b
	}

	/// Each file the process has mapped to run (its executable mappings) that lies neither inside `bundle` nor in the system's own
	/// folders. nil when the mappings cannot be read.
	static func foreign(pid: pid_t, bundle: String) -> [String]? {
		var address: UInt64 = 0, read = 0
		var found = Set<String>()
		while true {
			var region = proc_regionwithpathinfo()
			let size = Int32(MemoryLayout<proc_regionwithpathinfo>.size)
			if proc_pidinfo(pid, PROC_PIDREGIONPATHINFO, address, &region, size) < size { break }
			read += 1
			let path = withUnsafeBytes(of: region.prp_vip.vip_path) { String(cString: $0.bindMemory(to: CChar.self).baseAddress!) }
			if Int32(bitPattern: region.prp_prinfo.pri_protection) & VM_PROT_EXECUTE != 0, !path.isEmpty { found.insert(path) }
			address = region.prp_prinfo.pri_address + region.prp_prinfo.pri_size
		}
		if read == 0 { return nil }
		let system = ["/System/", "/usr/lib/", "/usr/libexec/", "/Library/Apple/"]
		return found.filter { p in !(p.hasPrefix(bundle + "/") || system.contains { p.hasPrefix($0) }) }.sorted()
	}

	static func hex(_ d: Data) -> String { d.map { String(format: "%02x", $0) }.joined() }
}
