import CryptoKit
@testable import Kiso
import XCTest

final class DrawableTests: XCTestCase {
	func testPlainCommandsAreDrawn() {
		XCTAssertTrue(Drawable.command("npm test -- test/frost.test.js"))
		XCTAssertTrue(Drawable.command("git commit -m \"caf\u{E9}\""))
		XCTAssertTrue(Drawable.command("echo \u{4E2D}\u{6587}"))
		XCTAssertTrue(Drawable.command(String(repeating: "a", count: 160)))
	}

	func testLengthIsCountedInScalarsAndNeverCut() {
		XCTAssertFalse(Drawable.command(String(repeating: "a", count: 161)))
		XCTAssertFalse(Drawable.command(""))
	}

	func testSpacesThatCanHideTheRest() {
		XCTAssertFalse(Drawable.command(" ls"))
		XCTAssertFalse(Drawable.command("ls "))
		XCTAssertFalse(Drawable.command("ls  ; rm -rf ~"))
	}

	/// ADR-0074 § 4.1 [R1]: one case per excluded category, and each code point the review named.
	func testEveryCharacterNotDrawnAsItselfRefusesTheWholeCommand() {
		let refused: [(String, UInt32)] = [
			("newline", 0x0A), ("carriage return", 0x0D), ("tab", 0x09), ("escape", 0x1B), ("delete", 0x7F), ("next line", 0x85),
			("LRE", 0x202A), ("RLE", 0x202B), ("PDF", 0x202C), ("LRO", 0x202D), ("RLO", 0x202E),
			("LRI", 0x2066), ("RLI", 0x2067), ("FSI", 0x2068), ("PDI", 0x2069), ("LRM", 0x200E), ("RLM", 0x200F), ("ALM", 0x061C),
			("ZWSP", 0x200B), ("ZWNJ", 0x200C), ("ZWJ", 0x200D), ("word joiner", 0x2060), ("BOM", 0xFEFF), ("soft hyphen", 0xAD),
			("tag A", 0xE0041), ("variation selector 16", 0xFE0F), ("combining acute", 0x0301), ("enclosing circle", 0x20DD),
			("no-break space", 0xA0), ("ideographic space", 0x3000), ("thin space", 0x2009), ("line separator", 0x2028),
			("paragraph separator", 0x2029), ("private use", 0xE000), ("unassigned", 0x0378),
		]
		for (name, value) in refused {
			let scalar = Unicode.Scalar(value)!
			XCTAssertFalse(Drawable.command("echo a\(Character(scalar))b"), name)
		}
	}
}

final class SealTests: XCTestCase {
	let key = SymmetricKey(data: Data(0 ..< 32))
	let notice = Notice(v: 1, kind: "approval", computer: "mac-studio", folder: "garden-planner", key: "w1", session: "s1", decision: "d1",
	                    issued: 1_767_052_800_000, tool: "shell", shows: "npm test -- test/frost.test.js", digest: "abc")

	/// Made by Node's crypto (aes-256-gcm, setAAD, the tag after the ciphertext): what the host's sender will make.
	func testOpensWhatNodeSealed() throws {
		let sealed = Sealed(v: 1, d: "k1", n: "ZGVmZ2hpamtsbW5v", c: "MzmoREPYerxVCzGM-F9InDKydGX9DZ9Qi_PPJ5bT0Dzxm2L6bn_6Z9CADEqZK6XtN3n-iEwuJFrYy46xjvPB72ahq2K3JVVg-U3BYXrvSMReWmgFhemvtbqCRa0UfWxrrAKjXEdv3BvQk62szWOa0gBPsT3tW9BHwQz21fiOOfAEqKidWwpyG_l5Zimr9DPt-uXHZCMj4_5ds1Jvk3nKjeMTHX7-rIzAHz3Sg8xZju7ilL7dGNUgoAt1Pzyn82vgoFwkxopxHWYnDB9BfxiTaiNq65pX4FhG3jb5Fb_EmgH3Fzc")
		XCTAssertEqual(try Seal.open(sealed, key: key), notice)
	}

	func testRoundTrip() throws {
		let sealed = try Seal.seal(notice, keyId: "k1", key: key)
		XCTAssertEqual(try Seal.open(sealed, key: key), notice)
	}

	func testAnotherKeyAnotherNameOrAChangedByteIsRefused() throws {
		let sealed = try Seal.seal(notice, keyId: "k1", key: key)
		XCTAssertThrowsError(try Seal.open(sealed, key: SymmetricKey(size: .bits256)))
		XCTAssertThrowsError(try Seal.open(Sealed(v: 1, d: "k2", n: sealed.n, c: sealed.c), key: key))
		var bytes = Base64URL.decode(sealed.c)!
		bytes[3] ^= 1
		XCTAssertThrowsError(try Seal.open(Sealed(v: 1, d: "k1", n: sealed.n, c: Base64URL.encode(bytes)), key: key))
		XCTAssertThrowsError(try Seal.open(Sealed(v: 2, d: "k1", n: sealed.n, c: sealed.c), key: key))
		XCTAssertThrowsError(try Seal.open(Sealed(v: 1, d: "k1", n: sealed.n, c: "not base64!"), key: key))
	}
}

final class NoticeViewTests: XCTestCase {
	let now = Date(timeIntervalSince1970: 1_767_052_860)

	func approval(tool: String? = "shell", shows: String? = "npm test", digest: String? = "dg", issuedAgo: TimeInterval = 60) -> Notice {
		Notice(v: 1, kind: "approval", computer: "mac-studio", folder: "garden-planner", key: "w1", session: "s1", decision: "d1",
		       issued: (now.timeIntervalSince1970 - issuedAgo) * 1000, tool: tool, shows: shows, digest: digest)
	}

	func testAllowIsOffInCodeUntilARealIPhoneHasAnswered() {
		XCTAssertFalse(Flags.allowOnNotice)
		XCTAssertEqual(NoticeView.make(approval(), keyId: "k1", allowOnNotice: Flags.allowOnNotice, now: now)?.category, Category.approvalOpen)
	}

	func testAllowOnlyForAFreshDrawableShellCommandWithItsDigest() {
		let shown = NoticeView.make(approval(), keyId: "k1", allowOnNotice: true, now: now)
		XCTAssertEqual(shown?.category, Category.approval)
		XCTAssertEqual(shown?.title, "garden-planner is waiting for you")
		XCTAssertEqual(shown?.body, "Allow running npm test?")
		XCTAssertEqual(shown?.info["digest"], "dg")
		XCTAssertEqual(shown?.info["decision"], "d1")
	}

	func testAnythingElseOffersOnlyDenyAndOpen() {
		let cases: [(String, Notice)] = [
			("an edit", approval(tool: "edit")), ("an MCP tool", approval(tool: "mcp__files__write")), ("computer", approval(tool: "computer")),
			("no command", approval(shows: nil)), ("no digest", approval(digest: nil)), ("a newline", approval(shows: "ls\nrm -rf ~")),
			("stale", approval(issuedAgo: 601)), ("from the future", approval(issuedAgo: -120)),
		]
		for (name, notice) in cases {
			let shown = NoticeView.make(notice, keyId: "k1", allowOnNotice: true, now: now)
			XCTAssertEqual(shown?.category, Category.approvalOpen, name)
			XCTAssertNil(shown?.info["digest"], name)
			XCTAssertFalse(shown?.body.contains("rm -rf") ?? true, name)
		}
	}

	func testTheCommandNeverGoesToTheApp() {
		for allow in [true, false] {
			let info = NoticeView.make(approval(shows: "echo secret-ish"), keyId: "k1", allowOnNotice: allow, now: now)!.info
			XCTAssertFalse(info.values.contains { $0.contains("echo") })
		}
	}

	func testDone() {
		let done = Notice(v: 1, kind: "done", computer: "mac-studio", folder: "garden-planner", key: "w1", session: "s1", decision: nil,
		                  issued: now.timeIntervalSince1970 * 1000, tool: nil, shows: nil, digest: nil)
		let shown = NoticeView.make(done, keyId: "k1", allowOnNotice: true, now: now)
		XCTAssertEqual(shown?.category, Category.done)
		XCTAssertEqual(shown?.title, "garden-planner is done")
		XCTAssertEqual(shown?.thread, "mac-studio")
	}

	func testUnsealLeavesThePushAsItCameWhenItCannotOpen() throws {
		let key = SymmetricKey(size: .bits256)
		let sealed = try Seal.seal(approval(), keyId: "k1", key: key)
		let info: [AnyHashable: Any] = ["k": ["v": 1, "d": sealed.d, "n": sealed.n, "c": sealed.c]]
		XCTAssertEqual(NoticeView.unseal(userInfo: info, key: { $0 == "k1" ? key : nil }, allowOnNotice: true, now: now)?.info["keyId"], "k1")
		XCTAssertNil(NoticeView.unseal(userInfo: info, key: { _ in nil }, now: now))
		XCTAssertNil(NoticeView.unseal(userInfo: info, key: { _ in SymmetricKey(size: .bits256) }, now: now))
		XCTAssertNil(NoticeView.unseal(userInfo: [:], key: { _ in key }, now: now))
	}
}
