// Kiso for iPhone, the computer's side (ADR-0074): what a notice may show, the digest an answer is checked against, the seal the
// phone opens.
import { createDecipheriv } from "node:crypto";
import { describe, expect, it } from "vitest";
import { digestOf, drawable, seal, showsOf } from "../apps/web/src/main/phones.js";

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
