/** The permission guide's choices that need no window (ADR-0071): where its bar stands, where the logo points, the next step. */

export type Rect = { x: number; y: number; width: number; height: number };
type Reply = Record<string, unknown> & { ok?: boolean; error?: string };
export type Line = { call(req: Record<string, unknown>): Promise<Reply> } | { failed: string };
/** The guide's calls to Kiso Computer: macOS may end it at the Screen Recording grant ("Quit & Reopen"), so a call that finds it gone
 *  connects again each second, up to 30 s, and the guide goes on with the new one. `now` is the link in use. */
export function caller<L extends Line>(first: L, connect: () => Promise<L>, sleep: (ms: number) => Promise<unknown>, clock = Date.now): { call: (req: Record<string, unknown>) => Promise<Reply>; now: () => L } {
	let link = first;
	const call = async (req: Record<string, unknown>): Promise<Reply> => {
		for (const until = clock() + 30_000; ; ) {
			if (!("failed" in link)) {
				const a = await link.call(req);
				if (a.error !== "HELPER_GONE") return a;
			}
			if (clock() > until) return { ok: false, error: "HELPER_GONE" };
			await sleep(1_000);
			link = await connect();
		}
	};
	return { call, now: () => link };
}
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
const many = (n: number): string => `${n === 1 ? "one permission" : "two permissions"}\nin System Settings. Kiso shows you each step.`;
export function cardWords(mode: "first" | "updated" | "closed", n: number): [string, string] {
	if (mode === "closed") return ["System Settings was closed", "Kiso still needs your permission.\nContinue opens it where you left off."];
	return mode === "updated" ? ["Kiso was updated", `macOS asks you to allow it again: ${many(n)}`] : ["Let Kiso use your apps", `macOS asks you to allow ${many(n)}`];
}
export function barWords(step: Step | "finish", n: number): [string, string] {
	if (step === "finish") return ["Kiso can use your apps", "Back to your task"];
	if (step === "accessibility") return ["Drag Kiso Computer up into the list", "Accessibility, so it can use your apps"];
	return [n === 1 ? "Drag Kiso Computer up into the list" : "And once more", "Screen Recording, so it can see their windows"];
}

/** Kiso Computer's part (its `guide` call, Drag.swift): its drag from the bar, how one ended, Settings' window title, the first picture. */
export type GuideState = { ok?: boolean; drag?: string; ended?: string; page?: string | null; picture?: string | null };
/** Settings' page by its title, in the Mac's language: a title seen just after the guide opened a page is that page's, and any
 *  other is another page. No English word is matched: a Chinese Mac shows its titles in Chinese. null with no title. */
export const pageOf = (title: unknown, known: Partial<Record<Step, string>> = {}): Step | "other" | null =>
	typeof title !== "string" || title === "" ? null : ((Object.keys(known) as Step[]).find((k) => known[k] === title) ?? "other");
const PAGE = { accessibility: "Accessibility", screenRecording: "Screen Recording" };
/** What the bar says besides its step: the sheet macOS shows after the add, the person on another page, the first picture's question. */
export type Aside = "sheet" | "away" | "picture" | "plus" | "finder";
export function asideWords(a: Aside, step: Exclude<Step, "done">, title = ""): [string, string] {
	if (a === "plus") return ["Press + under the list", "And choose Kiso Computer in Applications"];
	if (a === "finder") return ["Press + under the list", "Or drag Kiso Computer in from the Finder window"];
	// one text in every language: macOS names the sheet's buttons in the Mac's own
	if (a === "sheet") return ["Pick what Kiso may use", "Every app, or only the ones you pick. With picked apps some clicks, drags and keys won't work."];
	// a long title is cut between words, with an ellipsis
	if (a === "away") return [`This is ${title.length <= 28 ? title : `${/\s/.test(title.slice(0, 29)) ? title.slice(0, 29).replace(/\s+\S*$/, "") : title.slice(0, 27)}…`}`, `Next: ${PAGE[step]}`];
	return ["macOS asks once more: Allow", "So Kiso can see the windows it uses"];
}
/** The bar's one key: back to the page from another, or the page opened again while it cannot be read; none else. */
export const keyOf = (a: Aside | null, step: Exclude<Step, "done">, page: Step | "other" | null): string | null => (a === "away" ? "Go back" : a === null && page === null && step === "accessibility" ? "Open it again" : null);

/** What System Settings asks on this Mac (ADR-0071): its list with a switch up to 26, "Device Control and Data Access" in 27.0 to 27.2,
 *  "System & App Protection Override" from 27.3. Only 27.3 was tried on a Mac of ours; the others are as macOS describes them. */
export type Era = "list" | "control" | "override";
export const eraOf = (version: string): Era => {
	const [major = 0, minor = 0] = version.split(".").map(Number);
	return major < 27 ? "list" : major === 27 && minor < 3 ? "control" : "override";
};
/** The helper's name as the person sees it, in one place: "Kiso Computer Use" lands with the one rename of the whole tree. */
export const NAME = "Kiso Computer";
const ME = NAME;
const SWITCH = [`Turn on ${ME} in the list`, "Use Touch ID or your password"];
export type Steps = { page: string; steps: readonly string[]; note?: string };
/** The steps, as macOS names its buttons (English only, as the owner ruled), and where a button could be missed, where it is. */
export function stepsFor(p: Exclude<Step, "done">, era: Era): Steps {
	// asked, macOS shows its own question first and keeps it until answered (27.3, measured); its button names are Apple's as shown on
	// 15 and later, not yet seen on a Mac of ours. Whether it then offers Quit & Reopen, and what that does to the helper, is not known
	if (p === "screenRecording") return { page: "Screen & System Audio Recording", steps: ["In macOS's question, click Open System Settings, not Deny", ...SWITCH] };
	// 27.3: + shows a menu with Recently Requested only shortly after the app asked (reported, not documented; on the mini, 12 minutes
	// after one ask, + went straight to the chooser), so the step holds either way. A drag into the chooser is not promised until seen
	if (era !== "override") return { page: era === "list" ? "Accessibility" : "Device Control and Data Access", steps: SWITCH };
	return {
		page: "System & App Protection Override",
		steps: ["Click + below the list", `Choose ${ME}, or find it in Applications in the window that opens`, "Click Override System Protections, the gray button on the left", "Read each warning and click its OK, then the red Allow System & App Protection Override", "Use Touch ID or your password, then Modify Settings"],
		note: "Rather pick apps one by one? Click Choose Apps instead. Some clicks, drags and keys won't work.",
	};
}
/** The guide asks once for Accessibility, before System Settings opens the page: on 27.3 that lists the app under Recently Requested
 *  with no dialog. Never earlier, where the same call shows macOS's old dialog, and never for Screen Recording. */
export const asksFirst = (step: Exclude<Step, "done">, era: Era, asked: boolean): boolean => step === "accessibility" && era === "override" && !asked;
export const paneOf = (p: Exclude<Step, "done">): string => (p === "accessibility" ? "Privacy_Accessibility" : "Privacy_ScreenCapture");

/** The step card: to the left of System Settings, level with its top; with no room there, over the window's left edge but short of its
 *  list (the right pane, from about 30% of its width); with none there either, to its right, else at the display's left edge. */
export function cardPlace(win: Rect, area: Rect, card: { width: number; height: number }): Rect {
	const y = Math.round(Math.min(Math.max(win.y, area.y + 8), area.y + area.height - card.height - 8)), left = area.x + 8;
	const list = win.x + win.width * 0.3, right = win.x + win.width + 14;
	const x = win.x - card.width - 14 >= left ? win.x - card.width - 14 : Math.max(left, list - card.width) + card.width <= list ? Math.max(left, list - card.width) : right + card.width <= area.x + area.width - 8 ? right : left;
	return { x: Math.round(x), y, ...card };
}

/** Which step is lit and how many are ticked. Until a step can be told apart for sure from what the helper sees with no permission
 *  (the window list), none is lit: a wrong one is worse than none. A permission on ticks every step. */
export const lit = (allowed: boolean, _s: Settings, era: Era): { now: number | null; done: number } => ({ now: null, done: allowed ? stepsFor("accessibility", era).steps.length : 0 });
