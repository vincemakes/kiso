/** The permission guide's choices that need no window (ADR-0071): where its bar stands, where the logo points, the next step. */

export type Rect = { x: number; y: number; width: number; height: number };
export type Permissions = { ok?: unknown; accessibility?: unknown; screenRecording?: unknown };
/** System Settings as the helper sees it, with no permission: its window, how many it has (a sheet is one more), macOS asking. */
export type Settings = { down?: boolean; ok: boolean; window?: Rect | null; windows?: number; password?: boolean };
export type Step = "accessibility" | "screenRecording" | "done";

const BAR = { width: 420, height: 84 };
/** the bar with its one key (keyOf): longer by the key, the rest as it was */
export const WIDE = { width: 540, height: 84 };

/** Under the window when its display has room, else over the window's own bottom edge; always on that display. */
export function barPlace(win: Rect, area: Rect, bar = BAR): Rect {
	const below = win.y + win.height + 14;
	const y = below + bar.height <= area.y + area.height ? below : Math.max(area.y, win.y + win.height - bar.height - 18);
	const x = Math.min(Math.max(win.x + (win.width - bar.width) / 2, area.x + 8), area.x + area.width - bar.width - 8);
	return { x: Math.round(x), y: Math.round(y), ...bar };
}

/** The list, in the window's right pane: where the see-through logo shows the way to. */
export const listPoint = (win: Rect): { x: number; y: number } => ({ x: Math.round(win.x + win.width * 0.6), y: Math.round(win.y + Math.min(260, win.height * 0.35)) });

/** The first permission still off. */
export const stepOf = (p: Permissions): Step => (p.accessibility !== true ? "accessibility" : p.screenRecording !== true ? "screenRecording" : "done");

/** The logo passes over System Settings only while it has its one window, macOS asks for no password, and no drag is under way. */
export const logoShown = (s: Settings, dragging: boolean): boolean => !dragging && s.ok && s.window != null && s.windows === 1 && s.password !== true;

/** What the guide knows of System Settings since it opened a page: whether its window was seen, how long gone, how many failures. */
export type Watch = { seen: boolean; gone: number; failed: number };
export const fresh = (): Watch => ({ seen: false, gone: 0, failed: 0 });
/** One answer of `settings`, every 100 ms: closed only after the window was seen and went for 1.5 s, or never came in 15 s (a cold
 *  start can be slow); a helper that cannot answer is its own case, failed after five tries in a row. */
export function follow(w: Watch, s: Settings): ["here" | "wait" | "closed" | "failed", Watch] {
	if (!s.ok) return [w.failed >= 4 ? "failed" : "wait", { ...w, failed: w.failed + 1 }];
	if (s.window != null) return ["here", { seen: true, gone: 0, failed: 0 }];
	const gone = w.gone + 1;
	return [gone >= (w.seen ? 15 : 150) ? "closed" : "wait", { ...w, gone, failed: 0 }];
}

/** How many drags are left. */
export const drags = (p: Permissions): number => (p.accessibility === true ? 0 : 1) + (p.screenRecording === true ? 0 : 1);
const many = (n: number): string => (n === 1 ? "one drag" : "two drags");
export function cardWords(mode: "first" | "updated" | "closed", n: number): [string, string] {
	if (mode === "closed") return ["System Settings was closed", "Kiso still needs your permission.\nContinue opens it where you left off."];
	return mode === "updated" ? ["Kiso was updated", `macOS asks you to allow it again. It takes ${many(n)},\nand Kiso shows you where.`] : ["Let Kiso use your apps", `macOS asks you to allow it. It takes ${many(n)},\nand Kiso shows you where.`];
}
export function barWords(step: Step | "finish", n: number): [string, string] {
	if (step === "finish") return ["Kiso can use your apps", "Back to your task"];
	if (step === "accessibility") return ["Drag Kiso Computer up into the list", "Accessibility, so it can use your apps"];
	return [n === 1 ? "Drag Kiso Computer up into the list" : "And once more", "Screen Recording, so it can see their windows"];
}

/** Kiso Computer's part (its `guide` call, Drag.swift): its drag from the bar, how one ended, Settings' window title, the first picture. */
export type GuideState = { ok?: boolean; drag?: string; ended?: string; page?: string | null; picture?: string | null };
/** Settings' page by its window's title: one of the two, another one, or not known (before Accessibility it cannot be read). */
/** Settings' titles are in the Mac's language: one seen just after the guide opened its page is that page's (`known`). */
export const pageOf = (title: unknown, known: Partial<Record<Step, string>> = {}): Step | "other" | null =>
	typeof title !== "string" || title === "" ? null : ((Object.keys(known) as Step[]).find((k) => known[k] === title) ?? (/accessibility/i.test(title) ? "accessibility" : /recording/i.test(title) ? "screenRecording" : "other"));
const PAGE = { accessibility: "Accessibility", screenRecording: "Screen Recording" };
/** What the bar says besides its step: the sheet macOS shows after the add, the person on another page, the first picture's question. */
export type Aside = "sheet" | "away" | "picture" | "plus" | "finder";
/** `en`: the Mac speaks English, so macOS's own button names are the ones the person sees */
export function asideWords(a: Aside, step: Exclude<Step, "done">, title = "", en = true): [string, string] {
	if (a === "plus") return ["Press + under the list", "And choose Kiso Computer in Applications"];
	if (a === "finder") return ["Press + under the list", "Or drag Kiso Computer in from the Finder window"];
	if (a === "sheet") return ["Pick what Kiso may use", en ? "Override: every app. Choose apps: only those, and no key presses." : "One: every app. The other: only those you tick, and no key presses."];
	if (a === "away") return [`This is ${title.slice(0, 28)}`, `Next: ${PAGE[step]}`];
	return ["macOS asks once more: Allow", "So Kiso can see the windows it uses"];
}
/** The bar's one key: back to the page from another, or the page opened again while it cannot be read; none else. */
export const keyOf = (a: Aside | null, step: Exclude<Step, "done">, page: Step | "other" | null): string | null => (a === "away" ? "Go back" : a === null && page === null && step === "accessibility" ? "Open it again" : null);
