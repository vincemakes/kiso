import { describe, expect, it } from "vitest";
import { current, heard, pagesOf, type KisoPage } from "../apps/web/src/renderer/state/kisopages.js";
import { alongside, closedTab, freshSide, opened, type Side } from "../apps/web/src/renderer/state/sides.js";

// the panel's module reaches for the page's window as it loads
Object.assign(globalThis, { window: globalThis, ResizeObserver: class { observe(): void {} unobserve(): void {} disconnect(): void {} } });
const { takes } = await import("../apps/web/src/renderer/panels/KisoPage.js");

/** What main says of a model's page (the desktop app's browser/live.ts), for a conversation of a folder. */
const page = (tab: string, work: string, more: Partial<KisoPage> = {}): KisoPage & { type: string } => ({ type: "model", tab, work, url: "http://127.0.0.1:5000/", title: "Form", holder: "agent", step: 0, width: 1280, pointer: null, ...more });

describe("the model's pages in the Workbench", () => {
	it("two conversations' pages never cross: each sees its own, by its own session", () => {
		const all = new Map([page("ta", "folder/s-1"), page("tb", "folder/s-2"), page("tc", "other/s-1"), page("td", "folder/s-10")].map((p) => [p.tab, p]));
		expect(pagesOf(all, "s-1").map((p) => p.tab)).toEqual(["ta", "tc"]);
		expect(pagesOf(all, "s-2").map((p) => p.tab)).toEqual(["tb"]);
		expect(pagesOf(all, "s-3")).toEqual([]);
	});
	it("its latest state is kept, and a closed page is gone; what is not of a model's page changes nothing", () => {
		heard(page("t1", "f/w", { step: 1 }));
		heard(page("t1", "f/w", { step: 2, holder: "human" }));
		expect(pagesOf(current(), "w")).toEqual([{ ...page("t1", "f/w", { step: 2, holder: "human" }), type: undefined }].map(({ type: _, ...p }) => p));
		const before = current();
		heard({ type: "navigated", tab: "t1" });
		heard({ type: "closed", tab: "t9" });
		expect(current()).toBe(before);
		heard({ type: "closed", tab: "t1" });
		expect(pagesOf(current(), "w")).toEqual([]);
	});
	it("a page of the model's comes in beside the other tabs: it takes neither the front nor opens the Workbench", () => {
		const reading: Side = opened({ kind: "changes" })(freshSide(false));
		const closed: Side = { ...reading, open: false };
		for (const side of [reading, closed]) {
			const next = alongside({ kind: "kiso", tab: "t1" })(side);
			expect(next.front).toBe(side.front);
			expect(next.open).toBe(side.open);
			expect(next.tabs.map((x) => x.what.kind)).toEqual(["changes", "kiso"]);
			expect(alongside({ kind: "kiso", tab: "t1" })(next)).toBe(next);
		}
		// a strip with nothing in front has it in front, and is still not opened
		const empty = alongside({ kind: "kiso", tab: "t1" })(freshSide(false));
		expect([empty.front, empty.open]).toEqual([1, false]);
		expect(closedTab(1)(empty).tabs).toEqual([]);
	});
	it("on the veil a key takes the page, but not a shortcut of the app's, Escape, or a key that only moves the focus", () => {
		const key = (k: string, mods: Partial<Record<"metaKey" | "ctrlKey" | "altKey", boolean>> = {}) => takes({ key: k, metaKey: false, ctrlKey: false, altKey: false, ...mods });
		for (const k of ["a", "Enter", " ", "Backspace", "ArrowDown"]) expect(key(k), k).toBe(true);
		for (const [k, mods] of [["j", { metaKey: true }], ["k", { ctrlKey: true }], ["x", { altKey: true }], ["Escape", {}], ["Tab", {}], ["Shift", {}], ["Meta", {}]] as const) expect(key(k, mods), k).toBe(false);
	});
});
