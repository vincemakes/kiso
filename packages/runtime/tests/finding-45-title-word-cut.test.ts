/**
 * Finding #45 — the three places that derive a session's fallback title share
 * ONE cut: `sessionTitle` (the store), a fork's inherited title (`fork.ts`),
 * and the model's `cleanTitle` (`session.ts`). Each used a bare
 * `slice(0, 60)`, so the label the person saw ended mid-word with nothing
 * saying it had been cut.
 *
 * `title-truncate.test.ts` pins the helper's contract; this file pins that the
 * three consumers actually go through it — the same input gives the same
 * label from all three, cut at a word boundary and ending with "…".
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createFauxProvider } from "@vincemakes/kiso-evals";
import type { Adapter } from "@vincemakes/kiso-core";
import { createAgent, SessionStore } from "../src/index.js";
import { sessionTitle, type StoreRecord } from "../src/store.js";
import { cleanTitle } from "../src/session.js";
import { TITLE_MAX, truncateTitle } from "../src/title.js";

const ELLIPSIS = "\u2026";
const rec = (content: string): StoreRecord => ({ seq: 0, event: { type: "user_input", content } } as unknown as StoreRecord);

/** 88 characters, no quotes, no punctuation at the end: every consumer sees it unchanged up to the cut. */
const PROMPT = "Fix the login redirect so a stale token is cleared and the user lands on the dashboard";
const CUT = `Fix the login redirect so a stale token is cleared and the${ELLIPSIS}`;

const say = (text: string) => ({ events: [{ type: "text_delta", text }, { type: "stop", reason: "end_turn" }] });
const drain = async (run: AsyncIterable<unknown>): Promise<void> => {
	for await (const _ of run);
};

describe("finding #45 — every consumer cuts a title the same way", () => {
	it("the store's sessionTitle ends with the ellipsis at a word boundary", () => {
		expect(sessionTitle([rec(PROMPT)])).toBe(CUT);
		expect(sessionTitle([rec(PROMPT)])).not.toContain(` ${ELLIPSIS}`);
		expect([...sessionTitle([rec(PROMPT)])].length).toBeLessThanOrEqual(TITLE_MAX);
	});

	it("a fork inherits the parent's first line cut the same way", async () => {
		const store = new SessionStore(mkdtempSync(join(tmpdir(), "kiso-45-")));
		const faux = createFauxProvider([say("One.")] as never);
		const adapter: Adapter = { stream: (options) => faux.stream(options) };
		const agent = createAgent({ model: "m", store, systemPrompt: "you are a test", tools: [], adapter });
		const parent = await agent.session({ id: "p" });
		await drain(parent.run(PROMPT));
		const { origin } = store.fork("p");
		expect(origin.title).toBe(CUT);
	});

	it("cleanTitle cuts a long model title the same way", () => {
		expect(cleanTitle(PROMPT)).toBe(CUT);
		// the mark counts inside the budget, so a title is never over it
		expect([...cleanTitle("word ".repeat(40))].length).toBe(TITLE_MAX);
		expect(cleanTitle("word ".repeat(40)).endsWith(ELLIPSIS)).toBe(true);
	});

	it("one input, one label: the three consumers agree with the helper", () => {
		expect(sessionTitle([rec(PROMPT)])).toBe(truncateTitle(PROMPT));
		expect(cleanTitle(PROMPT)).toBe(truncateTitle(PROMPT));
	});

	it("CJK asks for no word boundary and is cut by character, never at a space that was not there", () => {
		// written as escapes: the tracked tree is CJK-free (check-cjk)
		const han = "\u4e2d\u6587\u6807\u9898".repeat(20);
		const title = sessionTitle([rec(han)]);
		expect([...title]).toHaveLength(TITLE_MAX);
		expect(title.endsWith(ELLIPSIS)).toBe(true);
		expect(title).not.toContain(" ");
	});
});
