import type { PanelKind, PanelMode } from "./panels.js";

/**
 * Each Work's right side (finding #55): the rail open or closed, the big panel and what is chosen inside it. A Work
 * never seen has the rail open and no panel (on a phone the rail is a sheet and starts closed); what one Work shows
 * never changes another. Kept for the page's life, in memory: a reload starts every Work afresh.
 */
export interface WebTabs {
	readonly tabs: readonly { readonly id: number; readonly url: string | null }[];
	readonly on: number;
}
/** What is chosen inside the open panel, kept while it stays open: the browser's pages, the terminal's tab, the folder and file in Files; `seen` is the last request the panel took. */
export interface Inside {
	readonly web: WebTabs | null;
	readonly term: string | null;
	readonly dir: string;
	readonly file: string | null;
	readonly seen: number;
}
export interface Side {
	/** `asked` counts the requests to open, so a panel drawn again does not take an old one a second time */
	readonly panel: { readonly kind: PanelKind; readonly mode: PanelMode; readonly focus: string | null; readonly asked: number } | null;
	readonly rail: boolean;
	readonly inside: Inside | null;
}
export type Sides = ReadonlyMap<string, Side>;

export const freshSide = (narrow: boolean): Side => ({ panel: null, rail: !narrow, inside: null });
export const sideOf = (sides: Sides, slot: string, narrow: boolean): Side => sides.get(slot) ?? freshSide(narrow);
export function withSide(sides: Sides, slot: string, narrow: boolean, change: (s: Side) => Side): Sides {
	const next = new Map(sides);
	next.set(slot, change(sideOf(sides, slot, narrow)));
	return next;
}
/** Deleted Works lose their entries. */
export function dropSides(sides: Sides, slots: readonly string[]): Sides {
	if (!slots.some((s) => sides.has(s))) return sides;
	const next = new Map(sides);
	for (const s of slots) next.delete(s);
	return next;
}

/** A panel asked for (from the menu, or a click in the rail at one task or page): its width and what was chosen inside it stay if one is open. */
export const openedIn = (kind: PanelKind, focus: string | null) => (s: Side): Side => ({ ...s, panel: { kind, mode: s.panel?.mode ?? "half", focus, asked: (s.panel?.asked ?? 0) + 1 } });
export const closedPanel = (s: Side): Side => ({ ...s, panel: null, inside: null });
export const widened = (s: Side): Side => (s.panel === null ? s : { ...s, panel: { ...s.panel, mode: s.panel.mode === "full" ? "half" : "full" } });
/** The overview key: with a panel open it closes the panel and gives the rail back; else it opens or closes the rail. */
export const railKey = (s: Side): Side => (s.panel !== null ? { ...closedPanel(s), rail: true } : { ...s, rail: !s.rail });
export const railShut = (s: Side): Side => (s.rail ? { ...s, rail: false } : s);
export const keptInside = (inside: Inside) => (s: Side): Side => (s.panel === null ? s : { ...s, inside });
