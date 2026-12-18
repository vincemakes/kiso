import { useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { fmt, t } from "../i18n/index.js";

/**
 * The sidebar's and the Workbench's edges, dragged (owner 2026-12-18). One narrowest width, M, for the sidebar, the Workbench and the
 * conversation; the sidebar is at most 400 px; the Workbench may take all but M of the conversation. A width chosen is the device's
 * (it is kept across restarts) and is what opening and closing move to; a double click, or Enter, gives the default back. Only where
 * the columns stand side by side (864 px and up, a mouse): elsewhere the CSS hides the edges.
 */
export const M = 240; // --m, styles/sidebar.css
const SIDE_MAX = 400;
const KEY = { side: "kiso.edge.side", bench: "kiso.edge.bench" } as const;
const PICK = { side: "--pick-s", bench: "--pick-b" } as const;
type Which = keyof typeof KEY;
const put = (which: Which, px: number | null): void =>
	void (px === null ? document.documentElement.style.removeProperty(PICK[which]) : document.documentElement.style.setProperty(PICK[which], `${px}px`));
for (const which of ["side", "bench"] as const) {
	const kept = Number(localStorage.getItem(KEY[which]));
	if (kept > 0) put(which, kept);
}
/** What an edge may reach now: the sidebar leaves M to the conversation and M to a Workbench; the Workbench leaves M to the conversation. */
function range(which: Which): { readonly now: number; readonly max: number } {
	const gap = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--gap")) || 8;
	if (which === "side") return { now: document.querySelector<HTMLElement>(".side")!.offsetWidth, max: Math.max(M, Math.min(SIDE_MAX, innerWidth - 2 * M - 4 * gap)) };
	const work = document.querySelector<HTMLElement>(".work")!, chat = document.querySelector<HTMLElement>(".work > .chat")!;
	return { now: document.querySelector<HTMLElement>(".bench")!.offsetWidth, max: Math.max(M, work.clientWidth - M - parseFloat(getComputedStyle(chat).marginLeft) - gap) };
}

export function Edge({ which }: { readonly which: Which }): ReactNode {
	const [drag, setDrag] = useState<{ readonly x: number; readonly from: number; readonly w: number; readonly max: number } | null>(null);
	const [shown, setShown] = useState<{ readonly w: number; readonly max: number } | null>(null);
	const set = (w: number, max: number, keep: boolean): number => {
		const px = Math.round(Math.min(max, Math.max(M, w)));
		put(which, px);
		if (keep) localStorage.setItem(KEY[which], String(px));
		return px;
	};
	const reset = (): void => (put(which, null), localStorage.removeItem(KEY[which]), setShown(null));
	const sign = which === "side" ? 1 : -1; // the Workbench grows to the left
	const down = (e: PointerEvent<HTMLDivElement>): void => {
		if (e.button !== 0) return;
		e.currentTarget.setPointerCapture(e.pointerId);
		const { now, max } = range(which);
		document.documentElement.dataset.drag = "1"; // no transition while the edge follows the pointer
		setDrag({ x: e.clientX, from: now, w: now, max });
	};
	const move = (e: PointerEvent<HTMLDivElement>): void => void (drag !== null && setDrag({ ...drag, w: set(drag.from + sign * (e.clientX - drag.x), drag.max, false) }));
	const up = (): void => {
		if (drag === null) return;
		set(drag.w, drag.max, true);
		delete document.documentElement.dataset.drag;
		setDrag(null);
	};
	const key = (e: KeyboardEvent<HTMLDivElement>): void => {
		const { now, max } = range(which);
		const to = { ArrowLeft: now - 16 * sign, ArrowRight: now + 16 * sign, Home: M, End: max }[e.key];
		if (e.key === "Enter") return (e.preventDefault(), reset());
		if (to === undefined) return;
		e.preventDefault();
		setShown({ w: set(to, max, true), max });
	};
	const at = drag ?? shown;
	const label = at === null ? null : at.w <= M ? fmt(t.edgeNarrowest, { n: at.w }) : at.w >= at.max ? fmt(t.edgeWidest, { n: at.w }) : String(at.w);
	return (
		<div className={`edge edge-${which}${drag !== null ? " drag" : ""}`} role="separator" aria-orientation="vertical" aria-label={which === "side" ? t.edgeSidebar : t.edgeWorkbench} aria-valuemin={M} aria-valuenow={at?.w} tabIndex={0}
			onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onDoubleClick={reset} onKeyDown={key} onBlur={() => setShown(null)} data-edge={which}>
			{label === null ? null : <span className="edge-tip" data-field="edge-width">{label}</span>}
		</div>
	);
}
