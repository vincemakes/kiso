import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { prRank, type PrRow } from "../../shared/git.js";
import type { WorkRow } from "../../shared/history.js";
import { fmt, t } from "../i18n/index.js";
import { fetchPrs } from "../state/desk.js";
import { PrIcon } from "../stream/Icons.js";
import { Lines } from "../stream/Step.js";

const SHOWN = 5;
/** the pointer rests on the icon before the card opens, and may leave the two for a moment on its way from one to the other */
const REST_MS = 150;
const LEAVE_MS = 250;
const finger = (): boolean => matchMedia("(pointer: coarse)").matches;
const visit = (url: string): void => void open(url, "_blank", "noopener");

/** What its state says in words, in the state's colour; a draft with a failed check says that too, in red. */
function Said({ p }: { readonly p: PrRow }): ReactNode {
	const kind = p.kind ?? "unknown";
	if (kind === "unknown") return null;
	const { done, total, failed } = p.checks ?? { done: 0, total: 0, failed: 0 };
	return (
		<>
			<span className="prk" data-pr-state={kind}>{fmt(t.prSay[kind], { n: kind === "failed" ? failed : done, all: total })}</span>
			{kind === "draft" && failed > 0 ? <> · <span className="prk" data-pr-state="failed">{t.prChecksFailed}</span></> : null}
			{" · "}
		</>
	);
}

interface CardProps {
	readonly row: WorkRow;
	readonly at: HTMLElement;
	readonly onOver: (over: boolean) => void;
	/** `back`: the focus goes back to the icon */
	readonly onClose: (back: boolean) => void;
}

/** A Work's pull requests, to the right of the sidebar: the open ones by what they ask, then the merged and closed. */
function PrCard({ row, at, onOver, onClose }: CardProps): ReactNode {
	const box = useRef<HTMLDivElement>(null);
	const [prs, setPrs] = useState<readonly PrRow[]>([]);
	const [all, setAll] = useState(false);
	const [place, setPlace] = useState<{ readonly top: number; readonly left: number } | null>(null);
	// read now, again while `gh` is still answering, and now and then while a state may change on its own
	useEffect(() => {
		let timer: ReturnType<typeof setTimeout> | undefined;
		let alive = true;
		const read = (): void => void fetchPrs(row.key, row.id, true).then((r) => {
			if (!alive) return;
			setPrs([...r.prs].sort((a, b) => prRank(a.kind ?? "unknown") - prRank(b.kind ?? "unknown")));
			if (r.asking) timer = setTimeout(read, 700);
			else if (r.prs.some((p) => p.kind === "running" || p.kind === "unknown")) timer = setTimeout(read, 20_000);
		}, () => undefined);
		read();
		return () => ((alive = false), clearTimeout(timer));
	}, [row.key, row.id]);
	// beside the sidebar, at its row, and whole inside the window
	useLayoutEffect(() => {
		const { offsetWidth: w, offsetHeight: h } = box.current!;
		const side = at.closest(".side")!.getBoundingClientRect().right;
		setPlace({ top: Math.max(8, Math.min(at.closest(".row")!.getBoundingClientRect().top - 6, innerHeight - h - 8)), left: Math.max(8, Math.min(side + 8, innerWidth - w - 8)) });
	}, [at, prs, all]);
	useEffect(() => void (all && box.current!.querySelectorAll("a")[SHOWN]?.focus()), [all]);
	useEffect(() => {
		const away = (e: PointerEvent): void => void (box.current?.contains(e.target as Node) === false && !at.contains(e.target as Node) && onClose(false));
		// Esc is the seen card's alone: the pointer can open it with the focus still in the composer, whose own Esc stops the run
		const key = (e: globalThis.KeyboardEvent): void => {
			if (e.key !== "Escape" || e.isComposing || getComputedStyle(box.current!).visibility === "hidden") return;
			e.stopPropagation();
			onClose(box.current!.contains(document.activeElement));
		};
		addEventListener("pointerdown", away);
		addEventListener("keydown", key, true);
		return () => (removeEventListener("pointerdown", away), removeEventListener("keydown", key, true));
	});
	const step = (e: KeyboardEvent): void => {
		const by = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
		if (by === 0) return;
		e.preventDefault();
		const lines = Array.from(box.current!.querySelectorAll<HTMLElement>("a, button"));
		const next = lines.indexOf(document.activeElement as HTMLElement) + by;
		if (next < 0) at.focus();
		else lines[Math.min(next, lines.length - 1)]?.focus();
	};
	const left = (e: { readonly relatedTarget: EventTarget | null }): void => void (e.relatedTarget !== null && !box.current!.contains(e.relatedTarget as Node) && e.relatedTarget !== at && onClose(false));
	const many = new Set(prs.map((p) => p.repo)).size > 1;
	const shown = all ? prs : prs.slice(0, SHOWN);
	return (
		<div ref={box} className="menu smenu prcard" role="group" aria-label={t.prCard} style={{ ...place, visibility: place === null || prs.length === 0 ? "hidden" : undefined }} onPointerEnter={() => onOver(true)} onPointerLeave={() => onOver(false)} onKeyDown={step} onBlur={left} data-kind="pr-card">
			{shown.map((p) => (
				<a key={p.url} href={p.url} target="_blank" rel="noreferrer" title={p.title} data-pr={p.number} data-kind-of={p.kind}>
					<PrIcon kind={p.kind ?? "unknown"} />
					<span className="prc-t">{p.title || `${t.prCardOne} #${p.number}`}</span>
					<span className="prc-s">
						<span><Said p={p} />{many ? `${p.repo.split("/").pop()} ` : ""}#{p.number}</span>
						<span className="prc-n"><Lines added={p.additions ?? 0} removed={p.deletions ?? 0} /></span>
					</span>
				</a>
			))}
			{prs.length > shown.length ? <button onClick={() => setAll(true)} data-act="more-prs">{fmt(t.railShowMore, { n: prs.length - shown.length })}</button> : null}
		</div>
	);
}

/** A row's pull request icon and the one card it opens: by a resting pointer or the keyboard's focus; with a finger, by a tap. `onOpen`: the row's tip goes. */
export function usePrCard(onOpen: () => void) {
	const [card, setCard] = useState<{ readonly row: WorkRow; readonly at: HTMLElement } | null>(null);
	const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
	const quiet = useRef(false);
	/** the icon the pointer moved on last: a list that moves brings another one under a still pointer, and that opens nothing */
	const aimed = useRef<Element | null>(null);
	const later = (what: () => void, ms: number): void => (clearTimeout(timer.current), void (timer.current = setTimeout(what, ms)));
	useEffect(() => () => clearTimeout(timer.current), []);
	const show = (row: WorkRow, at: HTMLElement): void => (clearTimeout(timer.current), onOpen(), setCard({ row, at }));
	const hide = (): void => (clearTimeout(timer.current), setCard(null));
	const same = (row: WorkRow): boolean => card?.row.id === row.id && card.row.key === row.key;
	const over = (on: boolean): void => {
		if (on) clearTimeout(timer.current);
		else if (!finger()) later(hide, LEAVE_MS);
	};
	const icon = (row: WorkRow): ReactNode => {
		const prs = row.prs;
		if (prs === undefined) return null;
		const label = `${prs.n > 1 ? fmt(t.prsOf, { n: prs.n }) : fmt(t.prOf, { n: prs.number })}${prs.kind === "unknown" ? "" : ` · ${t.prShort[prs.kind]}`}`;
		return (
			<span className={`pr-ico prk${same(row) ? " open" : ""}`} role="link" tabIndex={0} aria-label={label} aria-expanded={same(row)} data-pr-state={prs.kind} data-act="row-pr"
				onPointerEnter={() => ((aimed.current = null), same(row) && over(true))}
				onPointerMove={(e) => {
					const at = e.currentTarget;
					if (e.pointerType !== "mouse" || aimed.current === at || (e.movementX === 0 && e.movementY === 0)) return;
					aimed.current = at;
					if (!same(row)) later(() => show(row, at), REST_MS);
				}}
				onPointerLeave={(e) => e.pointerType === "mouse" && over(false)}
				onFocus={(e) => (!quiet.current && e.currentTarget.matches(":focus-visible") && show(row, e.currentTarget), (quiet.current = false))}
				onBlur={(e) => same(row) && (e.relatedTarget as Element | null)?.closest?.(".prcard") == null && hide()}
				onKeyDown={(e) => {
					if (e.key === "ArrowDown" && same(row)) (e.preventDefault(), document.querySelector<HTMLElement>(".prcard a")?.focus());
					else if (e.key === "Enter") (e.preventDefault(), visit(prs.url));
				}}
				onClick={(e) => (e.stopPropagation(), finger() ? show(row, e.currentTarget) : visit(prs.url))}
			>
				<PrIcon kind={prs.kind} />
				{prs.n > 1 ? <b>{prs.n}</b> : null}
			</span>
		);
	};
	const close = (back: boolean): void => {
		if (back) (quiet.current = true), card?.at.focus();
		hide();
	};
	return { icon, hide, card: card === null ? null : <PrCard key={`${card.row.key}/${card.row.id}`} row={card.row} at={card.at} onOver={over} onClose={close} /> };
}
