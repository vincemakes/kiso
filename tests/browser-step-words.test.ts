import { describe as suite, expect, it } from "vitest";

// the renderer's modules reach for the page's window as they load
Object.assign(globalThis, { window: globalThis, ResizeObserver: class { observe(): void {} unobserve(): void {} disconnect(): void {} } });
const { describe } = await import("../apps/web/src/renderer/stream/Approval.js");
const { objectOf, doing } = await import("../apps/web/src/renderer/stream/Step.js");
type Ask = Parameters<typeof describe>[0];
type Named = NonNullable<Parameters<typeof describe>[1]>;

/** What `type` puts in a field may be a password: the question, its card and the step's row never show it unless main read the field as a plain one. */
const SECRET = "hunter2-correct-horse";
const typing = { action: "type", page: "t0123456789abcdef", snapshot: "s3", target: "e12", text: SECRET };
const card = (input: object, named?: Named) => describe({ name: "browser", callId: "c1", input } as unknown as Ask, named);

/**
 * The card says what the desktop's main judged of the call (state/kisopages.ts, from apps/desktop browser/stakes.ts): the page's site, the
 * name of what it acts on and whether it may not be undone. Never the page's id or an entry's (finding W1 of 2026-12-28): unknown, it says so.
 * The real path, main to the card during a run on a page whose outline is longer than the answer's first lines, is the desktop's proof walk.mjs.
 */
suite("the browser tool's words in the conversation", () => {
	it("a step on an outside page names its site and its control as main read them, and that it may not be undone", () => {
		const order = card({ action: "click", page: "t0123456789abcdef", snapshot: "s1", target: "e70" }, { call: "c1", site: "shop.example", name: "Delete", undo: true });
		expect(order.title).toBe("Allow Kiso to use shop.example?");
		expect(order.detail.map((d) => d.text)).toEqual(['Click "Delete"', "This may not be undone."]);
		// a local page's: its host and port; main judged nothing irreversible, so no warning
		expect(card({ action: "click", page: "t9", snapshot: "s1", target: "e5" }, { call: "c1", site: "localhost:5173", name: "Delete" }).detail.map((d) => d.text)).toEqual(['Click "Delete"']);
		expect(card({ action: "press", page: "t9", snapshot: "s1", key: "Enter", target: "e12" }, { call: "c1", site: "shop.example", name: "Search", undo: true }).detail.map((d) => d.text)).toEqual(['Press Enter in "Search"', "This may not be undone."]);
		expect(card({ action: "press", page: "t9", snapshot: "s1", key: "Tab" }, { call: "c1", site: "shop.example" }).detail[0]!.text).toBe("Press Tab");
		// a key with no target goes to what has the focus: main names it, and the card says what the key acts on
		expect(card({ action: "press", page: "t9", snapshot: "s1", key: "Enter" }, { call: "c1", site: "shop.example", name: "Delete account", undo: true }).detail[0]!.text).toBe('Press Enter in "Delete account"');
	});
	it("what is not known is said in words, never as a page id or an entry id", () => {
		const blind = card({ action: "click", page: "t0123456789abcdef", snapshot: "s1", target: "e70" });
		expect(blind.title).toBe("Allow Kiso to use a page Kiso could not name?");
		// main said nothing for this call (no desktop bridge, or the record is gone): the step may be irreversible, so the card warns
		expect(blind.detail.map((d) => d.text)).toEqual(["Click a control Kiso could not name", "This may not be undone."]);
		expect(card(typing).detail.map((d) => d.text)[1]).toBe("This may not be undone.");
		expect(card({ action: "press", page: "t9", snapshot: "s1", key: "Enter" }).detail.map((d) => d.text)).toEqual(["Press Enter", "This may not be undone."]);
		// a look at the page changes nothing: no warning even when main said nothing
		expect(card({ action: "snapshot", page: "t9" }).detail.map((d) => d.text)).not.toContain("This may not be undone.");
		expect(JSON.stringify(blind)).not.toMatch(/\bt0123456789abcdef\b|\be70\b/);
		const nameless = card({ action: "click", page: "t1", snapshot: "s1", target: "e70" }, { call: "c1", site: "shop.example", undo: true });
		expect(nameless.detail.map((d) => d.text)).toEqual(["Click a control Kiso could not name", "This may not be undone."]);
	});
	it("what is typed shows only in a field main read as a plain one, as one short line of text", () => {
		expect(JSON.stringify(card(typing))).not.toContain(SECRET);
		expect(card(typing).detail[0]!.text).toBe("Type into a control Kiso could not name (what is typed is not shown)");
		expect(JSON.stringify(card(typing, { call: "c1", site: "localhost:5173", name: "Password", field: "secret" }))).not.toContain(SECRET);
		expect(card({ ...typing, text: "red shoes" }, { call: "c1", site: "shop.example", name: "Search", field: "plain" }).detail[0]!.text).toBe('Type "red shoes" into "Search"');
		const long = card({ ...typing, text: `<b>x</b>\u202e\n${"y".repeat(300)}` }, { call: "c1", site: "shop.example", name: "Search", field: "plain" }).detail[0]!.text;
		expect(long).toMatch(/^Type "<b>x<\/b> y+…" into "Search"$/);
		expect(long.length).toBeLessThan(110);
	});
	it("a page's name is cut short and plain in the card too", () => {
		const text = card({ action: "click", page: "t1", snapshot: "s1", target: "e5" }, { call: "c1", site: "shop.example", name: `Very\u0007 long ${"words ".repeat(40)}` }).detail[0]!.text;
		expect(text).toMatch(/^Click "Very long words .*…"$/);
		expect([...text].length).toBeLessThan(100);
	});
	it("a question to open a page says what it opens", () => {
		const open = card({ action: "open", target: "localhost:5173" });
		expect(open.title).toContain("open localhost:5173");
		expect(open.detail[0]!.text).toBe("Open page localhost:5173");
	});
	it("a question to open an outside site names its exact host and that it is that host only (ADR-0069)", () => {
		const site = card({ action: "open", target: "https://www.docs.example.com/guide" });
		expect(site.title).toBe("Allow Kiso to open docs.example.com?");
		expect(site.detail.map((d) => d.text)).toEqual(["https://www.docs.example.com/guide", "docs.example.com only, in this conversation. Kiso asks again before opening any other site."]);
		expect(card({ action: "open", target: "http://127.0.0.1:5173/" }).title).toContain("open http://127.0.0.1:5173/");
	});
	it("a look is a look, a script a script", () => {
		for (const action of ["look", "scroll", "back", "close"]) expect(card({ action, page: "t1" }, { call: "c1", site: "localhost:5173" }).title, action).toBe("Allow Kiso to look at localhost:5173?");
		const script = card({ action: "eval", page: "t1", expression: "document.title" }, { call: "c1", site: "localhost:5173" });
		expect(script.title).toBe("Allow Kiso to run a script in localhost:5173?");
		expect(script.detail[0]!.text).toBe("Run in page document.title");
	});
	it("the step's row and the line of what runs now name the entry as main read it, never its id or the typed text (finding W4)", () => {
		const step = (input: object) => ({ name: "browser", status: "running", input }) as unknown as Parameters<typeof objectOf>[0];
		const click = step({ action: "click", page: "t0123456789abcdef", snapshot: "s1", target: "e70" });
		expect(doing(click, (p) => p, "Delete")).toBe("Clicking Delete");
		expect(doing(click, (p) => p)).toBe("Clicking");
		expect(objectOf(step(typing))).toBe("");
		expect(objectOf(step(typing), "Email")).toBe("Email");
		expect(doing(step({ action: "press", page: "t1", snapshot: "s1", key: "Enter", target: "e12" }), (p) => p, "Search")).toBe("Pressing Enter");
		expect(doing(step({ action: "look", page: "t0123456789abcdef" }), (p) => p)).toBe("Looking at page");
		expect(doing(step({ action: "open", target: "http://localhost:5173/" }), (p) => p)).toBe("Opening page http://localhost:5173/");
	});
});
