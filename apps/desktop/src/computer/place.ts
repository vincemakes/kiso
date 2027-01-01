/** The permission guide's choices that need no window (ADR-0071): where its bar stands, where the logo points, the next step. */
import { readlinkSync, unlinkSync } from "node:fs";

export type Rect = { x: number; y: number; width: number; height: number };
type Reply = Record<string, unknown> & { ok?: boolean; error?: string };
export type Line = { call(req: Record<string, unknown>): Promise<Reply> } | { failed: string };
/** The guide's calls to Kiso Computer Use: macOS may end it at the Screen Recording grant ("Quit & Reopen"), so a call that finds it gone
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
/** System Settings as the helper sees it, with no permission: its window, how many it has (a sheet is one more), macOS asking, and
 *  `over`: the windows of what it works through, by bundle id and layer (no titles). */
export type Over = Rect & { by: string; layer: number };
export type Settings = { down?: boolean; ok: boolean; window?: Rect | null; windows?: number; password?: boolean; over?: Over[] };
/** Settings' Privacy & Security page (its sheets and pop-up menus), the chooser behind +, and macOS's question (27.3, read 2026-12-31). */
export const EXTENSION = "com.apple.settings.PrivacySecurity.extension", CHOOSER = "com.apple.appkit.xpc.openAndSavePanelService", ASKING = "com.apple.accessibility.universalAccessAuthWarn";
/** macOS's question on screen, where it stands; null when none. */
export const questionOf = (s: Settings): [number, number, number, number] | null => ((q) => (q ? [q.x, q.y, q.width, q.height] : null))(s.over?.find((w) => w.by === ASKING));
/** What stands over Settings' page: the chooser, a pop-up menu, and how many windows the page's extension has at the windows' layer. */
export type Seen = { chooser: boolean; menu: boolean; windows: number };
export const seenOf = (s: Settings): Seen => {
	const o = s.over ?? [];
	return { chooser: o.some((w) => w.by === CHOOSER), menu: o.some((w) => w.by === EXTENSION && w.layer > 0), windows: o.filter((w) => w.by === EXTENSION && w.layer === 0).length };
};
export type Step = "accessibility" | "screenRecording" | "done";

/** The first permission still off. */
export const stepOf = (p: Permissions): Step => (p.accessibility !== true ? "accessibility" : p.screenRecording !== true ? "screenRecording" : "done");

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

/** How many permissions are left. */
export const left = (p: Permissions): number => (p.accessibility === true ? 0 : 1) + (p.screenRecording === true ? 0 : 1);
const many = (n: number): string => `${n === 1 ? "one permission" : "two permissions"}\nin System Settings. Kiso shows you each step.`;
export function cardWords(mode: "first" | "updated" | "closed", n: number): [string, string] {
	if (mode === "closed") return ["System Settings was closed", "Kiso still needs your permission.\nContinue opens it where you left off."];
	return mode === "updated" ? ["Kiso was updated", `macOS asks you to allow it again: ${many(n)}`] : ["Let Kiso use your apps", `macOS asks you to allow ${many(n)}`];
}
/** Kiso Computer Use's part (its `guide` call, Guide.swift): Settings' main window's title, the first picture, an ask. */
export type GuideState = { ok?: boolean; page?: string | null; picture?: string | null; asked?: boolean };
/** Settings' page by its title, in the Mac's language: a title seen just after the guide opened a page is that page's, and any
 *  other is another page. No English word is matched: a Chinese Mac shows its titles in Chinese. null with no title. */
export const pageOf = (title: unknown, known: Partial<Record<Step, string>> = {}): Step | "other" | null =>
	typeof title !== "string" || title === "" ? null : ((Object.keys(known) as Step[]).find((k) => known[k] === title) ?? "other");
/** What the step card says over its steps: the person on another page, the first picture's question, the end. */
export type Aside = "away" | "picture" | "finish";
export function asideWords(a: Aside, next = "", title = ""): [string, string] {
	if (a === "finish") return ["Kiso can use your apps", "Back to your task"];
	// a title past two lines is cut between words, with an ellipsis; up to 60 characters it wraps whole (the lead, 2026-12-31)
	if (a === "away") return [`This is ${title.length <= 60 ? title : `${/\s/.test(title.slice(0, 61)) ? title.slice(0, 61).replace(/\s+\S*$/, "") : title.slice(0, 59)}…`}`, `Next: ${next}`];
	return ["macOS asks once more: Allow", "So Kiso can see the windows it uses"];
}

/** What System Settings asks on this Mac (ADR-0071): its list with a switch up to 26, "Device Control and Data Access" in 27.0 to 27.2,
 *  "System & App Protection Override" from 27.3. Only 27.3 was tried on a Mac of ours; the others are as macOS describes them. */
export type Era = "list" | "control" | "override";
export const eraOf = (version: string): Era => {
	const [major = 0, minor = 0] = version.split(".").map(Number);
	return major < 27 ? "list" : major === 27 && minor < 3 ? "control" : "override";
};
/** The helper's name as the person sees it, in one place. */
export const NAME = "Kiso Computer Use";
const ME = NAME;
const SWITCH = [`Turn on ${ME} in the list`, "Use Touch ID or your password"];
// the owner's words for 27.3 (2026-12-31): no Touch ID came for Screen Recording on the mini, macOS's Quit & Reopen did
const REOPEN = "If macOS asks, click Quit\u00a0&\u00a0Reopen";
const QUESTION = "In macOS's question, click Open System Settings, not Deny";
/** A step's drawing on the card (look A, 2026-12-31): what Settings shows there, the control to press ringed, in Settings' own words;
 *  on 27.3 every step with a control, elsewhere only where it holds there (+, the switch, the question). null: words alone. */
export type Draw = { plus: true } | { app: "choose" | "switch" } | { touch: true } | { press: string; beside?: string; red?: boolean; stack?: boolean } | null;
export type Steps = { page: string; steps: readonly string[]; draws: readonly Draw[]; note?: string; noteAt?: number };
const ASKED: Draw = { press: "Open System Settings", beside: "Deny", stack: true }, PLUS: Draw = { plus: true }, ON: Draw = { app: "switch" };
/** The steps, as macOS names its buttons (English only, as the owner ruled), and where a button could be missed, where it is. */
export function stepsFor(p: Exclude<Step, "done">, era: Era): Steps {
	// asked, macOS shows its own question first and keeps it until answered (27.3, measured), and the row is in the list even after
	// a Deny (measured). Its button names are Apple's as shown on 15 and later, not yet seen on a Mac of ours
	if (p === "screenRecording") return { page: "Screen & System Audio Recording", ...(era === "override" ? { steps: [QUESTION, SWITCH[0] as string, REOPEN], draws: [ASKED, ON, { press: "Quit\u00a0&\u00a0Reopen", beside: "" }] } : { steps: [QUESTION, ...SWITCH], draws: [ASKED, ON, null] }) };
	// up to 26 the ask is macOS's own question, which puts the row in the list (reported, not tried by us); 27.0 to 27.2 is not asked
	if (era === "list") return { page: "Accessibility", steps: [QUESTION, ...SWITCH], draws: [ASKED, ON, null] };
	if (era === "control") return { page: "Device Control and Data Access", steps: ["Click + below the list", `Find ${ME} in Applications in the window that opens`, "Use Touch ID or your password"], draws: [PLUS, null, null] };
	// 27.3: + shows a menu with Recently Requested only shortly after the app asked (reported, not documented; on the mini, 12 minutes
	// after one ask, + went straight to the chooser), so the step holds either way. A drag into the chooser is not promised until seen
	return {
		page: "System & App Protection Override",
		steps: ["Click + below the list", `Choose ${ME} in Applications, then use Touch ID or your password`, "Click Override System Protections, the gray button on the left", "Read each warning and click its OK, then the red Allow System & App Protection Override", "Use Touch ID or your password, then Modify Settings"],
		draws: [PLUS, { app: "choose" }, { press: "Override System Protections", beside: "Choose Apps" }, { press: "Allow System & App Protection Override", red: true }, { touch: true }],
		note: "Rather pick apps one by one? Click Choose Apps instead. Some clicks, drags and keys won't work.",
		noteAt: 2,
	};
}
/** What the guide's one ask of a permission does on this system (ADR-0071 §3a): macOS's own question (Screen Recording everywhere;
 *  Accessibility up to 26), none on 27.3 (it lists the app under +), and none sent in 27.0 to 27.2, where its effect is not known. */
export const asks = (step: Exclude<Step, "done">, era: Era): "question" | "quiet" | null => (step === "screenRecording" || era === "list" ? "question" : era === "override" ? "quiet" : null);
/** macOS's question, one answer a 100 ms: waited for to come (3 s at most: macOS shows it once an app, so a second guide may get
 *  none), then for as long as it is read. Answered either way, or never shown, the guide opens the page itself (if macOS opened it
 *  too, it is the same page). No window is read: System Settings may be open from the step before. */
export type Asked = { seen: boolean; ticks: number };
export function afterQuestion(w: Asked, question: boolean): ["wait" | "asked" | "none", Asked] {
	if (question) return ["wait", { seen: true, ticks: 0 }];
	if (w.seen) return ["asked", w];
	return w.ticks + 1 >= 30 ? ["none", { seen: false, ticks: w.ticks + 1 }] : ["wait", { seen: false, ticks: w.ticks + 1 }];
}
/** After the question, answered either way, its step is ticked and the list's step holds: no new words for a Deny. With no question
 *  its step is not true, so the card starts at the list's. */
export const questionDone = 1;
export const paneOf = (p: Exclude<Step, "done">): string => (p === "accessibility" ? "Privacy_Accessibility" : "Privacy_ScreenCapture");

/** The step card: to the left of System Settings, level with its top; with no room there, over the window's left edge but short of its
 *  list (the right pane, from about 30% of its width); with none there either, to its right, else at the display's left edge. */
export function cardPlace(win: Rect, area: Rect, card: { width: number; height: number }): Rect {
	const y = Math.round(Math.min(Math.max(win.y, area.y + 8), area.y + area.height - card.height - 8)), left = area.x + 8;
	const list = win.x + win.width * 0.3, right = win.x + win.width + 14;
	const x = win.x - card.width - 14 >= left ? win.x - card.width - 14 : Math.max(left, list - card.width) + card.width <= list ? Math.max(left, list - card.width) : right + card.width <= area.x + area.width - 8 ? right : left;
	return { x: Math.round(x), y, ...card };
}

/** The lit step, the last one a window has shown for sure (every step before it ticked), read every 100 ms (the owner approved it,
 *  2026-12-31: it replaces lighting none). Sheets are the page's extension's windows above the fewest seen since the page opened, so
 *  the page itself counts whether or not it is one of them. `phase` and `at`: a chooser closed (`at` when it was last seen), waiting
 *  2 s for the Touch ID that follows a choice (his visit); none, it was closed with no choice. Only 27.3's Accessibility steps were seen; elsewhere only the
 *  chooser moves it, and Screen Recording's list step holds (its question is the guide's own wait). */
export type Lit = { now: number; base: number; phase: "" | "chose" | "closed"; at: number };
export const litFrom = (now: number): Lit => ({ now, base: Infinity, phase: "", at: 0 });
export function light(p: Exclude<Step, "done">, era: Era, l: Lit, s: Seen, t: number): Lit {
	const n = { ...l, base: Math.min(l.base, s.windows) }, sheets = s.windows - n.base;
	if (p !== "accessibility" || era === "list") return n;
	if (era === "control" || n.now === 0) return n.now === 0 && (s.chooser || s.menu) ? { ...n, now: 1, phase: "", at: t } : n;
	if (n.now === 1) {
		if (s.chooser || s.menu) return { ...n, phase: "", at: t };
		if (sheets > 0) return { ...n, phase: "chose" };
		if (n.phase === "chose") return { ...n, now: 2, phase: "" };
		return t - n.at >= 2_000 ? { ...n, now: 0, phase: "" } : { ...n, phase: "closed" };
	}
	if (n.now === 2) return sheets > 0 ? { ...n, now: 3 } : n;
	if (n.now === 3) return sheets >= 2 ? { ...n, now: 4 } : sheets === 0 ? { ...n, now: 2 } : n;
	return sheets === 1 ? { ...n, now: 3 } : sheets === 0 ? { ...n, now: 2 } : n;
}
/** The card's bar, its parts Accessibility's and Screen Recording's: the card's own permission by its share of steps passed, the
 *  other full only once given. Both full only when both are given (the end, macOS's picture question). */
export const barOf = (step: Exclude<Step, "done">, part: number, p: Permissions): [number, number] => (step === "accessibility" ? [part, p.screenRecording === true ? 1 : 0] : [1, p.screenRecording === true ? 1 : part]);
/** A permission given: its steps all ticked this long before the card turns, unless macOS asks something meanwhile (`asking`). */
export const HOLD = 1_000;
/** macOS asks: its question, or a sheet over Settings' page (Touch ID, a warning, Quit & Reopen). Nothing seen yet: no sheet. */
export const asking = (s: Settings, base: number): boolean => questionOf(s) !== null || seenOf(s).windows > base;
/** Whether the page the guide opened has come: System Settings is told only an address, and a cold start may lose it and stay on
 *  General (his visit of 2027-01-01). Before Accessibility no title can be read, so the sign is the page's extension running, started
 *  since the open (or running before it while Settings ran: warm). With no sign 2.5 s after the window came, the address is opened again, twice
 *  at most; never once the page came, nor once the person pressed anything himself, as he may have gone to another page. */
export type Arrival = { came: number | null; touched: boolean; since: number | null; again: number };
export const arrival = (): Arrival => ({ came: null, touched: false, since: null, again: 0 });
export const AGAIN = 2, AGAIN_MS = 2_500;
export function arrive(a: Arrival, s: { window: boolean; down: boolean; page: boolean }, t: number): [Arrival, boolean] {
	if (a.came !== null) return [a, false];
	if (s.page) return [{ ...a, came: t }, false];
	const n = { ...a, touched: a.touched || s.down, since: s.window ? (a.since ?? t) : null };
	if (n.touched || n.since === null || n.again >= AGAIN || t - n.since < AGAIN_MS) return [n, false];
	return [{ ...n, since: t, again: n.again + 1 }, true];
}
/** The sign itself, from the extension's processes before the open and now: a new one, or one already running while System Settings
 *  itself ran before the open (warm). An extension that outlives a Settings quit is not the page of the next cold start. */
export const cameBy = (before: readonly number[], now: readonly number[], warm: boolean): boolean => now.some((p) => !before.includes(p)) || (warm && before.length > 0 && now.some((p) => before.includes(p)));
/** The title that names the guide's page in the Mac's language: one read a second after the page came, and only once it came. */
export const settledAt = (a: Arrival, t: number): boolean => a.came !== null && t - a.came > 1_200;
/** The + link in Applications removed, only when it is a link to this copy (`app`). One that cannot be removed is left: an
 *  administrator's link, for a standard user, failed with EACCES and the throw failed every `computer` call. Nothing throws. */
export function unlinkOurs(link: string, app: string): boolean {
	try {
		if (readlinkSync(link) !== app) return false;
		unlinkSync(link);
		return true;
	} catch {
		return false;
	}
}
