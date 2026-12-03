import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent } from "react";

const BESIDE = 160; // with less room than this beside the sidebar (a phone's drawer), the tooltip goes under its row
const cuts = (tt: Element): boolean => tt.scrollWidth > tt.clientWidth;
/** A row's title the box cuts now: only that one fades at its end. */
const mark = (list: Element | null): void => list?.querySelectorAll(".row .tt").forEach((tt) => tt.toggleAttribute("data-cut", cuts(tt)));

/** Finding #44: a row's title keeps its width on hover (the ⋯ lies over its end); the whole title shows beside the sidebar only
 *  while something of it is hidden: the box cuts it, or its end runs under the ⋯. */
export function useRowTip() {
	const [at, setAt] = useState<{ readonly text: string; readonly top: number; readonly left: number; readonly maxWidth: number; readonly translate?: string } | null>(null);
	const ref = useRef<HTMLDivElement>(null);
	const off = (): void => setAt(null);
	useLayoutEffect(() => mark(ref.current));
	useEffect(() => {
		const watch = new ResizeObserver(() => (mark(ref.current), off()));
		watch.observe(ref.current!);
		return () => watch.disconnect();
	}, []);
	const on = (e: MouseEvent<HTMLElement>): void => {
		const row = e.currentTarget;
		// measured a frame later, with the row's ⋯ drawn
		requestAnimationFrame(() => {
			const tt = row.querySelector<HTMLElement>(".tt");
			if (tt === null || !row.matches(":hover")) return;
			const box = tt.getBoundingClientRect();
			const dots = row.querySelector(".dots")?.getBoundingClientRect();
			const under = dots === undefined ? 0 : Math.max(0, box.right - dots.left);
			const words = document.createRange();
			words.selectNodeContents(tt);
			const covered = under > 0 && words.getBoundingClientRect().right > box.right - under + 0.5;
			tt.style.setProperty("--under", `${under}px`);
			tt.toggleAttribute("data-covered", covered);
			if (!covered && !cuts(tt)) return off();
			const r = row.getBoundingClientRect();
			const side = row.closest(".side")!.getBoundingClientRect().right + 6;
			const beside = innerWidth - side - 8;
			const text = tt.textContent ?? "";
			if (beside >= BESIDE) setAt({ text, top: Math.min(Math.max((r.top + r.bottom) / 2, 40), innerHeight - 40), left: side, maxWidth: Math.min(320, beside), translate: "0 -50%" });
			else setAt({ text, top: r.bottom + 4, left: r.left + 10, maxWidth: Math.min(320, innerWidth - r.left - 18) });
		});
	};
	const tip = at === null ? null : <div className="row-tip" role="tooltip" data-kind="row-tip" style={{ top: at.top, left: at.left, maxWidth: at.maxWidth, translate: at.translate }}>{at.text}</div>;
	return { list: { ref, onScroll: off }, row: { onMouseEnter: on, onMouseLeave: off, onClickCapture: off }, tip };
}
