import { useEffect, useRef } from "react";
import { fmt, t } from "../i18n/index.js";

/**
 * A phone's pages (styles/phone.css: a finger, under 864 px): the list, a conversation, Settings' list of pages and a page of it. Each is a
 * step in the browser's history, and so is whatever lies over one (a menu, a dialog, the overview, the Workbench), so the phone's own back
 * goes one step at a time. A reload reads where it was from the history entry it reloads. With a mouse, at any width, nothing is written.
 */
export const PHONE = "(pointer: coarse) and (max-width: 863px)";
export const isPhone = (): boolean => matchMedia(PHONE).matches;
/** The computer's own name: as Kiso for iPhone paired with it (it marks the page with it), else as the page was opened at it (a name on a
 * network, not an address); "This computer" at a loopback or bare address. */
export const hereName = (here: string = t.railHere): string =>
	document.documentElement.dataset["computer"] ?? ((n) => (/^(localhost|[\d[\]:]*)$/.test(n) ? here : n))(location.hostname.split(".")[0] ?? "");
export const downWords = (): string => fmt(t.phoneDown, { name: hereName(t.railHere.toLowerCase()) }); // "Can't reach this computer" in a sentence
export const onPhone = (cb: () => void): (() => void) => {
	const m = matchMedia(PHONE);
	m.addEventListener("change", cb);
	return () => m.removeEventListener("change", cb);
};

/** Where a phone is: "" is Settings' list of pages. */
export type Place = { readonly at: "list" } | { readonly at: "settings"; readonly page: string } | { readonly at: "work"; readonly key: string | null; readonly id: string };
interface Step {
	readonly kiso: Place;
	/** how many of this page's steps lie under it */
	readonly n: number;
	/** how many things lie over the page at this step (LAYERS) */
	readonly layer?: number;
}
const now = (): Step | null => ((history.state as Step | null)?.kiso !== undefined ? (history.state as Step) : null);
const same = (a: Place, b: Place): boolean => JSON.stringify(a) === JSON.stringify(b);
/** where the page was when it was reloaded, or null: a page opened afresh */
export const reloaded = (): Place | null => (isPhone() ? (now()?.kiso ?? null) : null);

/** The person went somewhere: a step over the one they were on. The page's first place takes the entry it opened on, with the list put under a
 *  conversation a link opened; a place that takes the place of something lying over the page takes that one's entry. */
let going = false; // the step of something that went by itself is being taken back
let wanted: Place | null = null; // a place the person went to meanwhile: its step follows that one
export function stepTo(place: Place): void {
	if (going) return void (wanted = place);
	const step = now();
	if (step !== null && same(step.kiso, place)) return;
	if (step === null) {
		history.replaceState({ kiso: place.at === "work" ? { at: "list" } : place, n: 0 }, "");
		if (place.at === "work") history.pushState({ kiso: place, n: 1 }, "");
	} else if (step.layer !== undefined) history.replaceState({ kiso: place, n: step.n }, "");
	else history.pushState({ kiso: place, n: step.n + 1 }, "");
}
/** One step back: the browser's, when the page put one under this; else `orElse`. */
export const back = (orElse: () => void): void => ((now()?.n ?? 0) > 0 ? history.back() : orElse());

/** What lies over a page, the topmost first: a menu or a sheet, a dialog, a picture opened large (the pull request card is always in the page,
 *  hidden until wanted); a panel; the sheet of what the run did. Each is a step of its own, so a panel opened from the sheet goes back to it. */
export const LAYERS = [".cmenu:not(.atp), .menu:not(.prcard), .prcard:not([style*=hidden]), .pmenu, .uppop, .dlg-veil, .fviewer, .folders, .lightbox", ".win:not([data-panel=closed])", ".win[data-rail='1']"] as const;
const on = (): readonly number[] => LAYERS.flatMap((s, i) => (document.querySelector(s) !== null ? [i] : []));
/** After each tap, key and pull: something came over the page (a step for it), or went by itself (its step is taken back). `onBack(place, shut)` is
 *  a step back: the layers in `shut` (LAYERS' places) are closed, and the page is put where the step says. */
export function watchSteps(onBack: (place: Place, shut: readonly number[]) => void): () => void {
	const look = (): void =>
		void setTimeout(() => {
			const n = on().length;
			const step = now();
			if (step === null) return;
			if (n > (step.layer ?? 0)) history.pushState({ ...step, n: step.n + 1, layer: n }, "");
			else if (n < (step.layer ?? 0) && !going) (going = true), history.back();
		});
	const pop = (): void => {
		const step = now();
		// a step taken back for something that went by itself, or forward onto one that was closed: it is passed over
		if (step !== null && on().length < (step.layer ?? 0)) return void ((going = true), history.back());
		if (going) return void ((going = false), wanted !== null && stepTo(wanted), (wanted = null));
		if (step !== null) onBack(step.kiso, on().slice(0, Math.max(0, on().length - (step.layer ?? 0))));
	};
	for (const type of ["click", "keyup", "touchend"]) addEventListener(type, look, true);
	addEventListener("popstate", pop);
	return () => {
		for (const type of ["click", "keyup", "touchend"]) removeEventListener(type, look, true);
		removeEventListener("popstate", pop);
	};
}
/** Close what lies over the page the way a key or a tap beside it would: Esc for a menu, a dialog or a picture, a tap away for a menu that
 *  listens for one. */
export function closeOver(): void {
	dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
	document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
	document.body.click();
}

/** Where the page is, from the window's state: the list (and Settings' list of pages) is the sidebar open. */
export const placeOf = (open: boolean, view: "work" | "settings", page: string, target: { readonly key: string | null; readonly sessionId: string }): Place =>
	open ? (view === "settings" ? { at: "settings", page: "" } : { at: "list" }) : view === "settings" ? { at: "settings", page } : { at: "work", key: target.key, id: target.sessionId };
/** A step for each place the page goes to, and `onBack` for each step back, while `on` (a phone, signed in). */
export function useSteps(on: boolean, place: Place, onBack: (place: Place, shut: readonly number[]) => void): void {
	const back = useRef(onBack);
	back.current = onBack;
	useEffect(() => void (on && stepTo(place)), [on, JSON.stringify(place)]);
	useEffect(() => (on ? watchSteps((to, shut) => back.current(to, shut)) : undefined), [on]);
}
/** The sheet of what the run did closes by Esc (unless something lies over it: Esc is that one's) and by a pull down from its hold, or from its
 *  content while that is at its top. A pull the system takes away puts it back. */
export function useSheet(open: boolean, shut: () => void): void {
	const close = useRef(shut);
	close.current = shut;
	useEffect(() => {
		if (!open) return;
		let y0: number | null = null;
		const sheet = (): HTMLElement | null => document.querySelector(".rail");
		const key = (e: KeyboardEvent): void => void (e.key === "Escape" && document.querySelector(LAYERS[0]) === null && close.current());
		const down = (e: TouchEvent): void => {
			const at = (e.target as Element).closest(".rail-h, .rail-b");
			y0 = at !== null && (at.classList.contains("rail-h") || at.scrollTop <= 0) ? e.touches[0]!.clientY : null;
		};
		const move = (e: TouchEvent): void => void (y0 !== null && sheet()?.style.setProperty("translate", `0 ${Math.max(0, e.touches[0]!.clientY - y0)}px`));
		const up = (e: TouchEvent): void => {
			if (y0 === null) return;
			const far = e.type === "touchend" && e.changedTouches[0]!.clientY - y0 > 80;
			y0 = null;
			sheet()?.style.removeProperty("translate");
			if (far) close.current();
		};
		const all = [["keydown", key], ["touchstart", down], ["touchmove", move], ["touchend", up], ["touchcancel", up]] as const;
		for (const [type, f] of all) addEventListener(type, f as EventListener);
		return () => all.forEach(([type, f]) => removeEventListener(type, f as EventListener));
	}, [open]);
}
