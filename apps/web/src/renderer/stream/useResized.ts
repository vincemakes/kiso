import { useLayoutEffect, type RefObject } from "react";

/**
 * Look at an element when it is drawn and whenever its size changes, not when it is mounted: reading a size on mounting lays out a turn
 * that is out of sight (finding #57). One observer for the page: a long Work has thousands of steps. It tells of changes after layout, so
 * a look costs no layout of its own; what a look sets is drawn by React in a later task, so it never feeds back into the same frame.
 */
const looks = new WeakMap<Element, () => void>();
const observer = new ResizeObserver((entries) => entries.forEach((e) => looks.get(e.target)?.()));

/** `look` is called with the element once it is drawn, and at each change of its size; watched afresh when `deps` change. */
export function useResized<T extends Element>(box: RefObject<T | null>, look: (el: T) => void, on: boolean, deps: readonly unknown[]): void {
	useLayoutEffect(() => {
		const el = box.current;
		if (el === null || !on) return;
		looks.set(el, () => look(el));
		observer.observe(el);
		return () => (observer.unobserve(el), void looks.delete(el));
	}, [on, ...deps]);
}
