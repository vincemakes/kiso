import { useLayoutEffect, useState, type RefObject } from "react";

/**
 * A body that opens and closes by its height (0fr to 1fr, 0.2 s in CSS) and is in the page only while open or closing. "gone": not in
 * the page; "shut": in it at 0fr; "open": at 1fr. Opening, it comes in shut and turns open once its shut style has been read, so the
 * change runs from 0fr. Closing, it goes 0.25 s after it turned shut, by a timer and not by transitionend: a change that never runs (a
 * hidden tab, a body out of view, reduced motion) sends none; with reduced motion it goes at once. Closed at first, it never comes in;
 * open at first, it does not move.
 */
export function useFold(open: boolean, box: RefObject<HTMLElement | null>): "gone" | "shut" | "open" {
	const [at, setAt] = useState<"gone" | "shut" | "open">(open ? "open" : "gone");
	useLayoutEffect(() => {
		if (open && at === "gone") setAt("shut");
		else if (open && at === "shut") void (box.current?.offsetHeight, setAt("open"));
		else if (!open && at === "open") setAt("shut");
		else if (!open && at === "shut") {
			const timer = setTimeout(() => setAt("gone"), matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 250);
			return () => clearTimeout(timer);
		}
		return undefined;
	}, [open, at]);
	return at;
}
