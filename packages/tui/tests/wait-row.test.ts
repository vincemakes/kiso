import { describe, expect, it } from "vitest";
import { waitWords, workingRow } from "../src/status.js";

/** The running row while the model has said nothing: how long, across every attempt, and how much it was sent. */

const plain = (s: string): string => s.replace(/\x1b\[[0-9;]*m/g, "");

describe("the wait on the running row", () => {
	it("names the wait, the context it carries and its time, counting up", () => {
		const now = 1_000_000;
		expect(waitWords({ since: now - 8_000, attempt: 1, reason: null, contextTokens: 287_000 }, now)).toBe("waiting for model · ~287k context · 8s");
		expect(waitWords({ since: now - 9_000, attempt: 1, reason: null, contextTokens: 287_000 }, now)).toBe("waiting for model · ~287k context · 9s");
		expect(waitWords({ since: now - 3_000, attempt: 1, reason: null, contextTokens: null }, now), "an unknown context is left out").toBe("waiting for model · 3s");
	});

	it("a later attempt says why the last one ended and the whole wait so far", () => {
		expect(waitWords({ since: 0, attempt: 2, reason: "no response", contextTokens: 287_000 }, 128_000)).toBe("retrying · no response · attempt 2 · 2m 8s total");
	});

	it("replaces `working`, and gives way to a retry's countdown while the backoff runs", () => {
		const wait = { since: Date.now() - 5_000, attempt: 1, reason: null, contextTokens: 120_000 };
		expect(plain(workingRow("⠋", Date.now() - 60_000, null, 120, null, false, wait))).toMatch(/^⠋ waiting for model · ~120k context · 5s/);
		const backoff = { attempt: 1, maxRetries: 10, code: "network", remainingMs: 3_000 };
		expect(plain(workingRow("⠋", Date.now(), null, 120, backoff, false, wait))).toMatch(/^↻ retrying 1\/10 · network · next try in 3s/);
		// the backoff is over and the next attempt is out: the wait speaks again
		const out = { ...backoff, remainingMs: 0 };
		expect(plain(workingRow("⠋", Date.now(), null, 120, out, false, { ...wait, attempt: 2, reason: "no response" }))).toMatch(/^⠋ retrying · no response · attempt 2 · 5s total/);
		expect(plain(workingRow("⠋", Date.now() - 4_000, null, 120))).toMatch(/^⠋ working 4s/);
	});
});
