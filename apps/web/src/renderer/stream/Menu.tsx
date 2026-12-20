import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { I } from "./Icons.js";

const GAP = 6;
const EDGE = 14;

/** One highlight, the mouse's and the keyboard's: the row that has the focus. */
const light = (menu: Element, row: HTMLElement | undefined): void => {
	menu.querySelector("[data-lit]")?.removeAttribute("data-lit");
	row?.setAttribute("data-lit", "");
	row?.focus({ preventScroll: true });
};
const rowsOf = (menu: Element): HTMLElement[] => Array.from(menu.querySelectorAll<HTMLElement>(".cm-i:not(:disabled)"));

interface Props {
	readonly act: string;
	readonly label: ReactNode;
	readonly className?: string;
	readonly disabled?: boolean;
	readonly title?: string;
	/** lined up with the button's right edge, not its left */
	readonly end?: boolean;
	/** what a menu with more than one page shows now: the highlight starts again on each */
	readonly view?: string | number;
	/** `view`: what an outside opener asked for (the `kiso:open-menu` event); absent when the button was pressed */
	readonly onOpen?: (view?: string) => void;
	/** Esc inside: true when there was a page to go back to */
	readonly onBack?: () => boolean;
	readonly children: (close: () => void) => ReactNode;
}

/**
 * A button and the menu it opens, 6 px from itself: above in the composer, below everywhere else, on the other side only where it does not
 * fit and there is more room. It opens on the current choice; the arrows, Home and End move, Enter or Space picks, Esc
 * goes back to the button and Tab goes on from it.
 */
export function Menu({ act, label, className, disabled, title, end, view, onOpen, onBack, children }: Props): ReactNode {
	const [open, setOpen] = useState(false);
	const root = useRef<HTMLSpanElement>(null);
	const button = useRef<HTMLButtonElement>(null);
	const menu = useRef<HTMLDivElement>(null);
	const back = useRef(onBack);
	back.current = onBack;
	const shut = (): void => (button.current?.focus({ preventScroll: true }), setOpen(false));
	const press = (): void => (open ? shut() : (onOpen?.(), setOpen(true)));
	// another part of the page opens this menu (the stall card's "switch model"): `kiso:open-menu` with { act, view }
	useEffect(() => {
		const outside = (e: Event): void => {
			const d = (e as CustomEvent<{ act?: string; view?: string }>).detail;
			if (d?.act !== act || disabled === true) return;
			onOpen?.(d.view);
			setOpen(true);
		};
		addEventListener("kiso:open-menu", outside);
		return () => removeEventListener("kiso:open-menu", outside);
	});
	useLayoutEffect(() => {
		const el = menu.current;
		if (!open || el === null) return;
		const place = (): void => {
			const at = button.current!.getBoundingClientRect();
			const sheet = root.current!.closest(".chat")?.getBoundingClientRect() ?? { left: 0, right: innerWidth };
			const rises = root.current!.closest(".comp") !== null;
			el.style.maxHeight = "";
			const [above, below, tall, wide] = [at.top - EDGE, innerHeight - at.bottom - EDGE, el.offsetHeight + GAP, el.offsetWidth];
			const up = rises ? tall <= above || above >= below : tall > below && above > below;
			el.dataset["side"] = up ? "up" : "down";
			el.style.maxHeight = `${(up ? above : below) - GAP}px`;
			// held by the edge it lines up with: the button's words may change while it is open, and the menu stays where it is
			const own = root.current!.getBoundingClientRect();
			if (end === true) el.style.right = `${own.right - Math.max(at.right, sheet.left + 8 + wide)}px`;
			else el.style.left = `${Math.max(sheet.left + 8, Math.min(sheet.right - wide - 8, at.left)) - own.left}px`;
		};
		place();
		const watch = new ResizeObserver(place);
		watch.observe(el);
		addEventListener("resize", place);
		return () => (watch.disconnect(), removeEventListener("resize", place));
	}, [open, end]);
	useLayoutEffect(() => {
		const el = menu.current;
		if (!open || el === null) return;
		const slider = el.querySelector<HTMLElement>("[role=slider]");
		if (slider !== null) return slider.focus({ preventScroll: true, focusVisible: false } as FocusOptions);
		const rows = rowsOf(el);
		const first = rows.find((r) => r.getAttribute("aria-checked") === "true") ?? rows[0];
		light(el, first);
		first?.scrollIntoView({ block: "nearest" });
	}, [open, view]);
	useEffect(() => {
		if (!open) return;
		const away = (e: MouseEvent): void => void (root.current?.contains(e.target as Node) === false && setOpen(false));
		// heard first and kept here: a card of the stream listens for the same keys
		const key = (e: KeyboardEvent): void => {
			const [el, on] = [menu.current, document.activeElement];
			if (el === null || e.isComposing || e.metaKey || e.ctrlKey || e.altKey || (on?.closest("form") ?? null) !== null) return;
			const done = (): void => (e.preventDefault(), e.stopPropagation());
			if (e.key === "Escape") return done(), back.current?.() === true ? undefined : shut();
			if (e.key === "Tab") {
				// a page with more than rows on it (the effort card) is walked through; the last stop leads out
				const stops = Array.from(el.querySelectorAll<HTMLElement>("[data-stop]"));
				return stops[stops.indexOf(on as HTMLElement) + (e.shiftKey ? -1 : 1)] !== undefined && stops.includes(on as HTMLElement) ? undefined : shut();
			}
			const rows = rowsOf(el);
			if (rows.length === 0) return;
			const at = rows.findIndex((r) => r.hasAttribute("data-lit"));
			if (e.key === "Enter" || e.key === " ") return done(), e.repeat ? undefined : rows[at]?.click();
			const to = e.key === "ArrowDown" ? at + 1 : e.key === "ArrowUp" ? (at < 0 ? rows.length : at) - 1 : e.key === "Home" ? 0 : e.key === "End" ? rows.length - 1 : null;
			if (to === null) return;
			done();
			const row = rows[(to + rows.length) % rows.length]!;
			light(el, row);
			row.scrollIntoView({ block: "nearest" });
		};
		addEventListener("mousedown", away);
		addEventListener("keydown", key, true);
		return () => (removeEventListener("mousedown", away), removeEventListener("keydown", key, true));
	}, [open]);
	return (
		<span className="cm" ref={root}>
			<button
				ref={button}
				type="button"
				className={`cpill${className === undefined ? "" : ` ${className}`}`}
				onClick={press}
				onKeyDown={(e) => void (!open && (e.key === "ArrowDown" || e.key === "ArrowUp") && (e.preventDefault(), press()))}
				aria-haspopup="menu"
				aria-expanded={open}
				disabled={disabled}
				title={title}
				data-act={act}
			>
				{label}
			</button>
			{open ? (
				<div
					ref={menu}
					className="cmenu"
					role="menu"
					tabIndex={-1}
					data-menu={act}
					onPointerMove={(e) => {
						const row = (e.target as Element).closest<HTMLElement>(".cm-i:not(:disabled)");
						if (e.pointerType === "mouse" && row !== null && !row.hasAttribute("data-lit") && document.activeElement?.closest("form") == null) light(e.currentTarget, row);
					}}
				>
					{children(shut)}
				</div>
			) : null}
		</span>
	);
}

interface RowProps {
	readonly icon?: ReactNode;
	readonly name: string;
	/** a short note after the name, or at the row's end where the menu says so */
	readonly note?: ReactNode;
	/** a note on a line of its own, under the name */
	readonly under?: string | undefined;
	/** one of several: whether it is the one in use */
	readonly on?: boolean;
	/** it cannot be picked; its note says why */
	readonly off?: boolean;
	readonly title?: string;
	readonly onPick: () => void;
	readonly [data: `data-${string}`]: string;
}

/** The one row of every menu: an icon, a name, its note and, on the choice in use, a check. */
export function Row({ icon, name, note, under, on, off, title, onPick, ...data }: RowProps): ReactNode {
	return (
		<button type="button" tabIndex={-1} className={under === undefined ? "cm-i" : "cm-i two"} role={on === undefined ? "menuitem" : "menuitemradio"} aria-checked={on} disabled={off} title={title} onClick={onPick} {...data}>
			{icon}
			<span className="cm-t">
				<b>{name}</b>
				{under === undefined ? null : <small>{under}</small>}
			</span>
			{note === undefined ? null : <small>{note}</small>}
			{on === true ? <I.check /> : null}
		</button>
	);
}
