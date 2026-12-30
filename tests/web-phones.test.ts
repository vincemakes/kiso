// Kiso for iPhone, the computer's side (ADR-0074): what a notice may show, the digest an answer is checked against, the seal the
// phone opens, and the QR code it scans: the standard's published values, then read back by a reader that is not ours.
import { execFileSync } from "node:child_process";
import { createDecipheriv } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { digestOf, drawable, seal, showsOf } from "../apps/web/src/main/phones.js";
import { codewords, formatBits, qr, remainder, versionBits } from "../apps/web/src/renderer/settings/qr.js";

describe("what a notice may show (§ 4.1)", () => {
	it("draws plain commands, and nothing that is not drawn as itself", () => {
		for (const ok of ["npm test -- test/frost.test.js", "git commit -m 'café'", "ls ~/Documents", "echo Ωμέγα", "x".repeat(160)]) expect(drawable(ok), ok).toBe(true);
		const refused = {
			Cc: "ls\nrm -rf ~", tab: "ls\t-la", Cf: "ls\u202Erm", zwsp: "l\u200Bs", zwj: "a\u200Db", wj: "a\u2060b", bom: "\uFEFFls", lri: "a\u2066b", tag: "a\u{E0041}b",
			Cn: "a\u0378b", Co: "a\uE000b", Cs: "a\uD800b", Zl: "a\u2028b", Zp: "a\u2029b", Zs: "a\u00A0b", ideographic: "a\u3000b", Mn: "e\u0301", vs16: "a\uFE0Fb", Me: "a\u20DDb",
			lead: " ls", trail: "ls ", double: "ls  -la", long: "x".repeat(161), empty: "",
		};
		for (const [name, text] of Object.entries(refused)) expect(drawable(text), name).toBe(false);
	});
	it("shows a shell command only when every key is shown and no secret is found", () => {
		expect(showsOf({ name: "shell", input: { command: "npm test", description: "Run the tests", foregroundMs: 5000 } }, "/w")?.shows).toBe("npm test");
		for (const extra of [{ background: true }, { readyWhen: "ready" }, { timeoutMs: 1 }, { other: 1 }]) expect(showsOf({ name: "shell", input: { command: "npm test", ...extra } }, "/w")).toBeNull();
		expect(showsOf({ name: "shell", input: { command: `curl -H 'Authorization: Bearer ${"sk-ant"}-api03-abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGHIJ'` } }, "/w")).toBeNull();
		expect(showsOf({ name: "edit", input: { path: "a.txt" } }, "/w")).toBeNull();
	});
	it("digests the act in a canonical form: keys sorted, no spaces (a fixed vector)", () => {
		const d = digestOf("shell", { description: "Run the tests", command: "npm test" }, "/Users/me/garden-planner");
		expect(d).toBe(digestOf("shell", { command: "npm test", description: "Run the tests" }, "/Users/me/garden-planner"));
		expect(d).toBe("QkIUJWzkklHPpgRhucGuS1zcsFW8k64fhJVCGWttFRM") // sha256 of the canonical text, by openssl;
		expect(digestOf("shell", { command: "npm test " }, "/w")).not.toBe(digestOf("shell", { command: "npm test" }, "/w"));
	});
});

describe("the seal (§ 4.1)", () => {
	// the vector the app's tests open (apps/ios/KisoTests/NoticeTests.swift): key 0..31, nonce "defghijklmno", key id k1
	const key = Buffer.from(Array.from({ length: 32 }, (_, i) => i)), nonce = Buffer.from("defghijklmno");
	const c = "MzmoREPYerxVCzGM-F9InDKydGX9DZ9Qi_PPJ5bT0Dzxm2L6bn_6Z9CADEqZK6XtN3n-iEwuJFrYy46xjvPB72ahq2K3JVVg-U3BYXrvSMReWmgFhemvtbqCRa0UfWxrrAKjXEdv3BvQk62szWOa0gBPsT3tW9BHwQz21fiOOfAEqKidWwpyG_l5Zimr9DPt-uXHZCMj4_5ds1Jvk3nKjeMTHX7-rIzAHz3Sg8xZju7ilL7dGNUgoAt1Pzyn82vgoFwkxopxHWYnDB9BfxiTaiNq65pX4FhG3jb5Fb_EmgH3Fzc";
	it("makes exactly what the app opens", () => {
		const bytes = Buffer.from(c, "base64url"), d = createDecipheriv("aes-256-gcm", key, nonce).setAAD(Buffer.from("kiso-notice/1/k1")).setAuthTag(bytes.subarray(-16));
		const plain = Buffer.concat([d.update(bytes.subarray(0, -16)), d.final()]).toString("utf8");
		expect(JSON.parse(plain)).toMatchObject({ v: 1, kind: "approval", shows: "npm test -- test/frost.test.js" });
		expect(seal(plain, "k1", key, nonce)).toEqual({ v: 1, d: "k1", n: "ZGVmZ2hpamtsbW5v", c });
		expect(seal(plain, "k2", key, nonce).c).not.toBe(c);
	});
});

describe("the pairing QR code (§ 2)", () => {
	it("matches the standard's published values", () => {
		// "HELLO WORLD" at 1-M (ISO/IEC 18004 annex I, as tutorials reproduce it): its data codewords and their ten EC codewords
		expect(remainder([32, 91, 11, 120, 209, 114, 220, 77, 67, 64, 236, 17, 236, 17, 236, 17], 10)).toEqual([196, 35, 39, 119, 235, 215, 231, 226, 93, 23]);
		// the format strings of level M, masks 0 to 7 (Table C.1), and the version strings of 7 to 10 (Table D.1)
		expect([0, 1, 2, 3, 4, 5, 6, 7].map((m) => formatBits(m).toString(2).padStart(15, "0"))).toEqual(["101010000010010", "101000100100101", "101111001111100", "101101101001011", "100010111111001", "100000011001110", "100111110010111", "100101010100000"]);
		expect([7, 8, 9, 10].map((v) => versionBits(v).toString(2).padStart(18, "0"))).toEqual(["000111110010010100", "001000010110111100", "001001101010011001", "001010010011010011"]);
		expect(codewords(new TextEncoder().encode("a"), 1)).toHaveLength(26);
		expect(qr("a")).toHaveLength(21);
		expect(qr("x".repeat(213))).toHaveLength(57);
		expect(() => qr("x".repeat(214))).toThrow();
	});

	// Apple's own reader (Core Image), on a Mac: the text read back from a picture of each code, versions 1 to 10
	it.skipIf(process.platform !== "darwin")("is read back by an independent reader", () => {
		const dir = mkdtempSync(join(tmpdir(), "kiso-qr-"));
		const texts = [1, 20, 60, 100, 120, 150, 213].map((n, i) => `KISO-PAIR-1 ${Buffer.from(JSON.stringify({ u: "https://mac-studio.tail4b2c.ts.net", c: "q".repeat(Math.max(0, n - 70)) + i })).toString("base64url")}`.slice(0, Math.max(n, 1)));
		expect(texts.map((t) => (qr(t).length - 17) / 4)).toEqual([1, 2, 4, 6, 7, 8, 10]); // versions, 7 and up with their version strings
		const files = texts.map((t, i) => {
			const m = qr(t), scale = 6, quiet = 4, w = (m.length + quiet * 2) * scale;
			const rows = Array.from({ length: w }, (_, y) => Buffer.from([0, ...Array.from({ length: w }, (_, x) => (m[Math.floor(y / scale) - quiet]?.[Math.floor(x / scale) - quiet] === true ? 0 : 255))]));
			const chunk = (type: string, data: Buffer): Buffer => { const b = Buffer.alloc(8 + data.length + 4); b.writeUInt32BE(data.length, 0); b.write(type, 4); data.copy(b, 8); b.writeUInt32BE(crc(Buffer.concat([Buffer.from(type), data])), 8 + data.length); return b; };
			const head = Buffer.alloc(13); head.writeUInt32BE(w, 0); head.writeUInt32BE(w, 4); head[8] = 8; head[9] = 0;
			const file = join(dir, `${i}.png`);
			writeFileSync(file, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", head), chunk("IDAT", deflateSync(Buffer.concat(rows))), chunk("IEND", Buffer.alloc(0))]));
			return file;
		});
		const reader = join(dir, "read.swift");
		writeFileSync(reader, `import CoreImage\nlet d = CIDetector(ofType: CIDetectorTypeQRCode, context: nil, options: [CIDetectorAccuracy: CIDetectorAccuracyHigh])!\nfor p in CommandLine.arguments.dropFirst() { let f = d.features(in: CIImage(contentsOf: URL(fileURLWithPath: p))!).compactMap { ($0 as? CIQRCodeFeature)?.messageString }; print(f.first ?? "<none>") }\n`);
		expect(execFileSync("swift", [reader, ...files], { encoding: "utf8", timeout: 120_000 }).trim().split("\n")).toEqual(texts);
	}, 150_000);
});

const crc = (b: Buffer): number => {
	let c = ~0;
	for (const byte of b) for (let k = 0, x = (c ^ byte) & 0xff; k < 8; k++) (x = x & 1 ? 0xedb88320 ^ (x >>> 1) : x >>> 1), k === 7 && (c = (c >>> 8) ^ x);
	return ~c >>> 0;
};
