/**
 * Finding #45 — the fallback title's cut, pinned before it is wired in.
 *
 * The three consumers (`sessionTitle`, a fork's inherited title, and
 * `cleanTitle`) each cut a title with a bare `slice(0, 60)`: a word ended
 * halved and no mark said a cut had happened. `truncateTitle` is the one
 * helper they will share; these cases pin its contract — code-point safe,
 * a word boundary when one fits, CJK by character, and a cut that always
 * ends with "…" within the budget.
 */
import { describe, expect, it } from "vitest";
import { TITLE_MAX, truncateTitle } from "../src/title.js";

const ELLIPSIS = "\u2026";

/** The CJK sample is written as escapes: the tracked tree is CJK-free (check-cjk). */
const HAN = "\u4e2d\u6587\u6807\u9898"; // four characters, no spaces

describe("finding #45 — truncateTitle", () => {
	it("returns a title at or under the budget unchanged, with no ellipsis", () => {
		expect(truncateTitle("fix the build")).toBe("fix the build");
		expect(truncateTitle("y".repeat(TITLE_MAX))).toBe("y".repeat(TITLE_MAX));
		expect(truncateTitle("y".repeat(TITLE_MAX))).not.toContain(ELLIPSIS);
	});

	it("a cut title ends with the ellipsis and never exceeds the budget", () => {
		const cases = [
			"Fix the login redirect so a stale token is cleared and the user lands on the dashboard",
			"x".repeat(100),
			HAN.repeat(20),
			"\u{1F600}".repeat(70),
			`${"a".repeat(58)} ${"b".repeat(10)}`,
		];
		for (const text of cases) {
			const cut = truncateTitle(text);
			expect(cut.endsWith(ELLIPSIS), JSON.stringify(cut)).toBe(true);
			expect(Array.from(cut).length, JSON.stringify(cut)).toBeLessThanOrEqual(TITLE_MAX);
		}
	});

	it("breaks at a word boundary instead of halving the last word", () => {
		const prompt = "Fix the login redirect so a stale token is cleared and the user lands on the dashboard";
		expect(truncateTitle(prompt)).toBe(`Fix the login redirect so a stale token is cleared and the${ELLIPSIS}`);
		// the boundary's space is dropped, never left sitting before the mark
		expect(truncateTitle(prompt)).not.toContain(` ${ELLIPSIS}`);
	});

	it("a long unbroken token has no boundary to use and is cut by character", () => {
		expect(truncateTitle("x".repeat(100))).toBe(`${"x".repeat(TITLE_MAX - 1)}${ELLIPSIS}`);
	});

	it("counts code points, so an emoji is one character and is never split", () => {
		const face = "\u{1F600}";
		const cut = truncateTitle(face.repeat(70));
		expect(cut).toBe(`${face.repeat(TITLE_MAX - 1)}${ELLIPSIS}`);
		expect(Array.from(cut)).toHaveLength(TITLE_MAX);
		// a split surrogate pair would leave a lone half behind
		expect(cut).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
		expect(cut).not.toMatch(/(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/);
	});

	it("CJK has no spaces, so it cuts by character at the same budget", () => {
		const long = HAN.repeat(20); // 80 characters
		const expected = `${HAN.repeat(14)}${HAN.slice(0, 3)}${ELLIPSIS}`; // 59 + the mark
		expect(truncateTitle(long)).toBe(expected);
		expect(Array.from(expected)).toHaveLength(TITLE_MAX);
		expect(truncateTitle(long)).not.toContain(" ");
		expect(truncateTitle(HAN)).toBe(HAN);
	});

	it("honours an explicit budget, and has a sane floor", () => {
		expect(truncateTitle("one two three four", 10)).toBe(`one two${ELLIPSIS}`);
		expect(truncateTitle("abc", 1)).toBe(ELLIPSIS);
		expect(truncateTitle("abc", 0)).toBe("");
	});
});
