// Kiso Computer Use: the one program that holds Accessibility and Screen Recording for Kiso (ADR-0071). Kiso's main starts it through
// LaunchServices with a folder of its own making; it listens there on a Unix socket, takes one connection, from Kiso's main as built,
// and ends with it. One instance at a time. Its arguments are `--dir <folder> [--kiso <Kiso.app>]` (the app, when this is the copy
// main keeps outside it), `--check` (the two permissions, read afresh, never
// asked for) and `--pins <Kiso.app>` (what peer.json holds, for the build); its environment is not read.
import AppKit
import Darwin
import Foundation

func say(_ o: Any) {
	if let d = try? JSONSerialization.data(withJSONObject: o, options: [.sortedKeys]) { FileHandle.standardOutput.write(d + Data([0x0a])) }
}
let args = CommandLine.arguments
if args.count == 2, args[1] == "--check" {
	say(["accessibility": AXIsProcessTrusted(), "screenRecording": CGPreflightScreenCaptureAccess()])
	exit(0)
}
if args.count == 3, args[1] == "--pins" { say(Peer.pins(of: args[2])); exit(0) }
guard args.count == 3 || (args.count == 5 && args[3] == "--kiso"), args[1] == "--dir" else { exit(64) }

// this program's own bundle, whole as signed: its seal holds peer.json
guard let own = Bundle.main.executablePath.flatMap(Code.realpath), let bundle = Code.realpath(Bundle.main.bundlePath), Code.intact(bundle) != nil else { exit(70) }
var mine: SecCode?
SecCodeCopySelf([], &mine)
let team = mine.flatMap { Code.team($0, Code.info($0)) }
let pins = (FileManager.default.contents(atPath: bundle + "/Contents/Resources/peer.json")).flatMap { try? JSONSerialization.jsonObject(with: $0) } as? [String: String] ?? [:]

// one instance: a second start ends here, whatever its environment
var tmp = [CChar](repeating: 0, count: 1024)
confstr(_CS_DARWIN_USER_TEMP_DIR, &tmp, tmp.count)
let lockFd = open(String(cString: tmp) + "work.kiso.desktop.computer.lock", O_CREAT | O_RDWR | O_CLOEXEC, 0o600)
if lockFd < 0 || flock(lockFd, LOCK_EX | LOCK_NB) != 0 { exit(75) }

// the folder main made: a real folder of this user's, open to no one else, empty
let dir = args[2]
var st = stat()
guard lstat(dir, &st) == 0, (st.st_mode & S_IFMT) == S_IFDIR, st.st_uid == getuid(), st.st_mode & 0o077 == 0,
	(try? FileManager.default.contentsOfDirectory(atPath: dir))?.isEmpty == true else { exit(73) }

guard let kiso = Peer.kiso(of: bundle, named: args.count == 5 ? args[4] : nil) else { exit(64) }
let helper = Helper(kiso: kiso, own: own)

let socketPath = dir + "/h.sock"
let server = socket(AF_UNIX, SOCK_STREAM, 0)
var address = sockaddr_un()
address.sun_family = sa_family_t(AF_UNIX)
guard socketPath.utf8.count < MemoryLayout.size(ofValue: address.sun_path) else { exit(73) }
withUnsafeMutableBytes(of: &address.sun_path) { raw in socketPath.utf8.enumerated().forEach { raw[$0.offset] = $0.element } }
let bound = withUnsafePointer(to: &address) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { bind(server, $0, socklen_t(MemoryLayout<sockaddr_un>.size)) } }
guard bound == 0, chmod(socketPath, 0o600) == 0, listen(server, 4) == 0 else { exit(73) }

func finish(_ code: Int32) -> Never {
	helper.willSleep(wait: 1)   // as a sleep does (should 7), and waits a second at most for the menus it closes: the flights cancelled, so a drag's button comes up, a menu is closed, a borrowed focus given back
	Thread.sleep(forTimeInterval: 0.1)   // and a moment for their last events to land
	unlink(socketPath)
	exit(code)
}

func writeLine(_ fd: Int32, _ o: [String: Any]) {
	guard var d = try? JSONSerialization.data(withJSONObject: o, options: [.sortedKeys]) else { return }
	d.append(0x0a)
	_ = Wire.all(d) { write(fd, $0, $1) }
}

/// The peer's audit token and pid, from the socket itself.
func peer(_ fd: Int32) -> (audit_token_t, pid_t)? {
	var token = audit_token_t(), pid: pid_t = 0
	var n = socklen_t(MemoryLayout<audit_token_t>.size), m = socklen_t(MemoryLayout<pid_t>.size)
	guard getsockopt(fd, 0 /* SOL_LOCAL */, 0x006 /* LOCAL_PEERTOKEN */, &token, &n) == 0,
		getsockopt(fd, 0, 0x002 /* LOCAL_PEERPID */, &pid, &m) == 0 else { return nil }
	return (token, pid)
}

let writing = NSLock()
func answer(_ fd: Int32, _ o: [String: Any]) { writing.lock(); writeLine(fd, o); writing.unlock() }

func serve(_ fd: Int32) -> Never {
	Seam.push = { answer(fd, $0) }
	var buffer = Data(), chunk = [UInt8](repeating: 0, count: 65536)
	while true {
		let n = read(fd, &chunk, chunk.count)
		if n <= 0 { finish(0) }
		buffer.append(contentsOf: chunk[0..<n])
		while let nl = buffer.firstIndex(of: 0x0a) {
			let line = buffer.subdata(in: buffer.startIndex..<nl)
			buffer.removeSubrange(buffer.startIndex...nl)
			guard let req = (try? JSONSerialization.jsonObject(with: line)) as? [String: Any] else { answer(fd, ["ok": false, "error": "BAD_REQUEST"]); continue }
			// each call is answered as it ends, so that a call on an app that does not answer holds up no other; its gate is registered
			// here first, in the order calls arrive, so that a stop cancels every action that came before it
			let gate = helper.arrive(req)
			DispatchQueue.global().async {
				var out = helper.handle(req, gate: gate)
				out["id"] = req["id"] ?? NSNull()
				answer(fd, out)
			}
		}
	}
}

/// A refusal at accept closes only the writing side, so main's hello still lands and the refusal is read; kept until main lets go, 5 s in all
func refuse(_ fd: Int32, _ o: [String: Any]) {
	writeLine(fd, o); shutdown(fd, SHUT_WR); let end = Date() + 5
	Thread.detachNewThread { var p = pollfd(fd: fd, events: Int16(POLLIN), revents: 0), b = [UInt8](repeating: 0, count: 512)
		while Date() < end, poll(&p, 1, Int32(max(0, end.timeIntervalSinceNow * 1000))) > 0, read(fd, &b, b.count) > 0 {}; close(fd) }
}
var accepted = false
Thread.detachNewThread {
	while true {
		let fd = accept(server, nil, nil)
		if fd < 0 { continue }
		if accepted { refuse(fd, ["ok": false, "error": "ONE_CONNECTION"]); continue }
		let why = peer(fd).map { Peer.refusal($0.0, pid: $0.1, kiso: kiso, team: team, pins: pins) } ?? "no_peer"
		if let w = why { refuse(fd, ["ok": false, "error": "PEER_REFUSED", "why": w]); continue }
		accepted = true
		Thread.detachNewThread { serve(fd) }
	}
}

// nobody came for it: it ends
DispatchQueue.main.asyncAfter(deadline: .now() + 30) { if !accepted { finish(0) } }
let center = NSWorkspace.shared.notificationCenter
center.addObserver(forName: NSWorkspace.willSleepNotification, object: nil, queue: nil) { _ in helper.willSleep() }
center.addObserver(forName: NSWorkspace.didWakeNotification, object: nil, queue: nil) { _ in helper.didWake() }
// an app that ended takes what is known of it along, so that a process with its pid again inherits nothing
center.addObserver(forName: NSWorkspace.didTerminateApplicationNotification, object: nil, queue: nil) { note in
	if let app = note.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication { helper.ended(app.processIdentifier) }
}
for s in [SIGTERM, SIGINT, SIGHUP] { signal(s, SIG_IGN); let src = DispatchSource.makeSignalSource(signal: s, queue: .global()); src.setEventHandler { finish(0) }; src.resume(); _ = Unmanaged.passRetained(src) }
Overlay.install()
NSApplication.shared.run()   // not RunLoop.main: the overlay's bar needs an application to take its clicks (LSUIElement: no Dock icon, never active)
