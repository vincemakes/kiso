import { useLayoutEffect, useRef, type ReactNode } from "react";

/** A count as "12.5k" from 10,000 up, as a number short of room is shown; 100,000 and more as "125k". */
const short = (n: number): string => (n >= 100_000 ? `${Math.round(n / 1000)}k` : `${(n / 1000).toFixed(1).replace(/\.0$/, "")}k`);

/** The lines added and removed, as the Changes entry says them: "+12480 −9933". */
export const linesText = (added: number, removed: number): string => [added > 0 ? `+${added}` : "", removed > 0 ? `−${removed}` : ""].filter((x) => x !== "").join(" ");

/**
 * The Changes entry's line, on one line whatever its width: whole ("128 files +12480 −9933"); then, short of room, the counts from
 * 10,000 up as "12.5k", both alike; then without the file count. A number is never cut. Which form fits is read only when the entry's
 * width changes; the whole line stays in the entry's title and name.
 */
export function Counts({ files, added, removed }: { readonly files: string; readonly added: number; readonly removed: number }): ReactNode {
	const line = useRef<HTMLSpanElement>(null);
	useLayoutEffect(() => {
		const el = line.current;
		if (el === null) return;
		const fit = (): void => {
			for (const form of ["whole", "short", "bare"]) {
				el.dataset["form"] = form;
				if (el.scrollWidth <= el.clientWidth) return;
			}
		};
		fit();
		const watch = new ResizeObserver(fit);
		watch.observe(el.closest("button") ?? el);
		return () => watch.disconnect();
	}, [files, added, removed]);
	const big = added >= 10_000 || removed >= 10_000;
	const pair = (f: (n: number) => string): ReactNode => (
		<>
			{added > 0 ? <em className="plus">+{f(added)}</em> : null}
			{added > 0 && removed > 0 ? " " : null}
			{removed > 0 ? <em className="minus">−{f(removed)}</em> : null}
		</>
	);
	return (
		<span ref={line} className="counts" data-form="whole">
			<span data-is="whole">{files} {pair(String)}</span>
			<span data-is="short">{files} {pair(big ? short : String)}</span>
			<span data-is="bare">{pair(big ? short : String)}</span>
		</span>
	);
}
