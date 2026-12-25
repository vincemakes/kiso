import { useCallback, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Edge } from "./Edge.js";

/**
 * The Workbench's place beside the conversation, 0 wide while it is closed. Opening, closing and widening move it on the sidebar's clock
 * (--move), and what it holds stays drawn until it is shut. What it holds is laid out once on the way, not at every frame: it has the
 * width it ends at, or keeps the one it had (--from) while it gets narrower. `data-moving` is there only on the way, so a
 * window that changes size drags nothing behind it. One per Work (its key), so a switch moves nothing.
 */
export function Bench({ open, wide, sidebar, children }: { readonly open: boolean; readonly wide: boolean; readonly sidebar: boolean; readonly children: ReactNode }): ReactNode {
	// with under 640 px for the two, it takes the conversation's place as full screen does (from 864 px up the sidebar leaves room for both: Edge.tsx)
	const tight = "(max-width: 639px)";
	const isTight = useSyncExternalStore(useCallback((cb) => ((m) => (m.addEventListener("change", cb), () => m.removeEventListener("change", cb)))(matchMedia(tight)), [tight]), () => matchMedia(tight).matches);
	const full = isTight ? "tight" : wide ? "wide" : undefined;
	const box = useRef<HTMLDivElement>(null);
	const last = useRef<ReactNode>(null);
	if (open) last.current = children; // its last tab closed closes it: it leaves as it was
	const [at, put] = useState({ open, full, sidebar, moving: null as "slide" | "stretch" | null });
	if (at.open !== open || at.sidebar !== sidebar || at.full !== full) put({ open, full, sidebar, moving: !open && !at.open ? null : at.open && open ? "stretch" : "slide" });
	useLayoutEffect(() => {
		if (at.moving === null) return;
		let on = true;
		const still = (): void => void (on && put((now) => ({ ...now, moving: null })));
		// none with motion reduced: it is there at once
		const bench = box.current!;
		if (at.moving === "stretch") bench.style.setProperty("--from", `${bench.offsetWidth}px`);
		const run = [bench, document.querySelector(".side")].flatMap((el) => el?.getAnimations() ?? []).find((a) => a instanceof CSSTransition && a.transitionProperty === "width");
		if (run === undefined) still();
		else void run.finished.then(still, () => undefined);
		return () => void (on = false);
	}, [at]);
	return (
		<>
			<Edge which="bench" />
			<div ref={box} className="bench" data-open={open || undefined} data-full={full} data-moving={at.moving ?? undefined} inert={!open}>
				{open || at.moving !== null ? last.current : null}
			</div>
		</>
	);
}
