import { describe as suite, expect, it } from "vitest";

// the renderer's modules reach for the page's window as they load
Object.assign(globalThis, { window: globalThis, ResizeObserver: class { observe(): void {} unobserve(): void {} disconnect(): void {} } });
const { describe } = await import("../apps/web/src/renderer/stream/Approval.js");
const { objectOf } = await import("../apps/web/src/renderer/stream/Step.js");

/** What `type` puts in a field may be a password: the question, its card and the step's row never show it. */
const SECRET = "hunter2-correct-horse";
const typing = { action: "type", page: "t0123456789abcdef", snapshot: "s3", target: "e12", text: SECRET };

suite("the browser tool's words in the conversation", () => {
	it("a question to use a page says so, and shows no typed text", () => {
		const card = describe({ name: "browser", input: typing } as unknown as Parameters<typeof describe>[0]);
		expect(card.title).toContain("use the page t0123456789abcdef");
		expect(JSON.stringify(card)).not.toContain(SECRET);
		expect(card.detail[0]!.text).toBe("Type e12");
	});
	it("a question to open a page says what it opens", () => {
		const card = describe({ name: "browser", input: { action: "open", target: "localhost:5173" } } as unknown as Parameters<typeof describe>[0]);
		expect(card.title).toContain("open localhost:5173");
	});
	it("the step's row names the entry, not the text", () => {
		const row = objectOf({ name: "browser", input: typing } as unknown as Parameters<typeof objectOf>[0]);
		expect(row).toBe("e12");
	});
});
