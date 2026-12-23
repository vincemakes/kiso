import { useLayoutEffect, useRef, type ReactNode } from "react";

/** A count as "12.5k" from 10,000 up, as a number short of room is shown; 100,000 and more as "125k". */
const short = (n: number): string => (n >= 100_000 ? `${Math.round(n / 1000)}k` : `${(n / 1000).toFixed(1).replace(/\.0$/, "")}k`);

/** The lines added and removed, as the Changes entry says them: "+12480 −9933". */
export const linesText = (added: number, removed: number): string => [added > 0 ? `+${added}` : "", removed > 0 ? `−${removed}` : ""].filter((x) => x !== "").join(" ");

/**
 * The Changes entry's lines, whole ("+12480 −9933"), or, only where the row has no room for them, the counts from 10,000 up as
 * "12.5k", both alike. A number is never cut. Which form fits is read only when the row's width changes; the entry's title and name
 * keep them whole.
 */
export function Counts({ added, removed }: { readonly added: number; readonly removed: number }): ReactNode {
	const line = useRef<HTMLElement>(null);
	const big = added >= 10_000 || removed >= 10_000;
	useLayoutEffect(() => {
		const el = line.current;
		if (el === null || !big) return;
		const fit = (): void => {
			el.dataset["form"] = "whole";
			if (el.scrollWidth > el.clientWidth) el.dataset["form"] = "short";
		};
		fit();
		const watch = new ResizeObserver(fit);
		watch.observe(el.closest("button") ?? el);
		return () => watch.disconnect();
	}, [added, removed, big]);
	const pair = (f: (n: number) => string): ReactNode => (
		<>
			{added > 0 ? <em className="plus">+{f(added)}</em> : null}
			{added > 0 && removed > 0 ? " " : null}
			{removed > 0 ? <em className="minus">−{f(removed)}</em> : null}
		</>
	);
	return (
		<small ref={line} className="counts" data-form="whole">
			<span data-is="whole">{pair(String)}</span>
			{big ? <span data-is="short">{pair(short)}</span> : null}
		</small>
	);
}
