import { useEffect, useRef } from "react";

/**
 * A phone's pages (styles/phone.css: a finger, under 864 px): the list, a conversation, Settings' list of pages and a page of it. Each is a
 * step in the browser's history, and so is whatever lies over one (a menu, a dialog, the overview, the Workbench), so the phone's own back
 * goes one step at a time. A reload reads where it was from the history entry it reloads. With a mouse, at any width, nothing is written.
 */
export const PHONE = "(pointer: coarse) and (max-width: 863px)";
export const isPhone = (): boolean => matchMedia(PHONE).matches;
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
	readonly layer?: true;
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
	} else if (step.layer === true) history.replaceState({ kiso: place, n: step.n }, "");
	else history.pushState({ kiso: place, n: step.n + 1 }, "");
}
/** One step back: the browser's, when the page put one under this; else `orElse`. */
export const back = (orElse: () => void): void => ((now()?.n ?? 0) > 0 ? history.back() : orElse());

/** What lies over a page: a menu or a sheet, a dialog, a picture opened large, the overview, the Workbench (the pull request card is always in
 *  the page, hidden until wanted). */
const OVER = ".cmenu:not(.atp), .menu:not(.prcard), .prcard:not([style*=hidden]), .pmenu, .uppop, .dlg-veil, .fviewer, .folders, .lightbox, .win[data-rail='1'], .win:not([data-panel=closed])";
/** After each tap and key: something came over the page (a step for it), or went by itself (its step is taken back). `onBack(place)` is a
 *  step back: what lay over the page is closed, and the page is put where the step says. */
export function watchSteps(onBack: (place: Place, over: boolean) => void): () => void {
	const look = (): void =>
		void setTimeout(() => {
			const over = document.querySelector(OVER) !== null;
			const step = now();
			if (step === null) return;
			if (over && step.layer !== true) history.pushState({ ...step, n: step.n + 1, layer: true }, "");
			else if (!over && step.layer === true && !going) (going = true), history.back();
		});
	const pop = (): void => {
		const step = now();
		if (going) return void ((going = false), wanted !== null && stepTo(wanted), (wanted = null));
		// forward onto a sheet that was closed: it is not opened again, so the step is passed over
		if (step?.layer === true && document.querySelector(OVER) === null) return void ((going = true), history.back());
		if (step !== null) onBack(step.kiso, step.layer !== true && document.querySelector(OVER) !== null);
	};
	for (const type of ["click", "keyup"]) addEventListener(type, look, true);
	addEventListener("popstate", pop);
	return () => {
		for (const type of ["click", "keyup"]) removeEventListener(type, look, true);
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
export function useSteps(on: boolean, place: Place, onBack: (place: Place, over: boolean) => void): void {
	const back = useRef(onBack);
	back.current = onBack;
	useEffect(() => void (on && stepTo(place)), [on, JSON.stringify(place)]);
	useEffect(() => (on ? watchSteps((to, over) => back.current(to, over)) : undefined), [on]);
}
