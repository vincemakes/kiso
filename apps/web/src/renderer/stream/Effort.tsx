import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { t } from "../i18n/index.js";
import { Chevron } from "./Icons.js";

interface Props {
	/** the model's name and its channel, which open the list of models */
	readonly model: string;
	readonly levels: readonly string[];
	/** null: none was chosen and the route states no default */
	readonly at: string | null;
	readonly preset: string | null;
	/** the level under the hand while it is being chosen; null puts the saved one back */
	readonly onMove: (level: string | null) => void;
	/** the level it came to rest on: once for a whole drag, or for a key held down */
	readonly onSave: (level: string) => void;
	readonly onModels: () => void;
	readonly close: () => void;
}

/** The thumb's middle goes from 14 px inside one end of the track to 14 px inside the other. */
const INSET = 14;

/** The effort: its name, the model's, and a slider with one stop for each level the model's route takes. */
export function Effort({ model, levels, at, preset, onMove, onSave, onModels, close }: Props): ReactNode {
	const last = levels.length - 1;
	const now = at === null ? -1 : Math.max(0, levels.indexOf(at));
	const [drag, setDrag] = useState<number | null>(null);
	const from = useRef<number | null>(null);
	const held = useRef<number | null>(null);
	const undo = useRef(onMove);
	undo.current = onMove;
	// closed with a choice still in hand: nothing is saved, and the saved level is shown again
	useEffect(() => () => void (held.current !== null && undo.current(null)), []);
	const to = (n: number): void => ((held.current = n), onMove(levels[n]!));
	const rest = (): void => {
		const n = held.current;
		held.current = null;
		from.current = null;
		setDrag(null);
		if (n !== null) onSave(levels[n]!);
	};
	const where = (e: PointerEvent): number => {
		const r = e.currentTarget.getBoundingClientRect();
		return Math.max(0, Math.min(1, (e.clientX - r.left - INSET) / (r.width - 2 * INSET)));
	};
	const key = (e: KeyboardEvent): void => {
		const n = held.current ?? now;
		const next = e.key === "ArrowRight" || e.key === "ArrowUp" ? n + 1 : e.key === "ArrowLeft" || e.key === "ArrowDown" ? n - 1 : e.key === "Home" ? 0 : e.key === "End" ? last : null;
		if (next === null && e.key !== "Enter") return;
		e.preventDefault();
		e.stopPropagation();
		if (next === null) rest(), close();
		else if (next >= 0 || n >= 0) to(Math.max(0, Math.min(last, next)));
	};
	const said = t.effort[at ?? "default"] ?? at ?? "";
	const name = said.charAt(0).toUpperCase() + said.slice(1);
	const f = drag ?? (now < 0 ? null : now / last);
	return (
		<div className="eff" data-kind="effort">
			<div className="eff-n">
				<b data-field="effort-name">{name}</b>
				{at !== null && at === preset ? <span>{t.settingsDefault}</span> : null}
			</div>
			<button type="button" className="eff-m" onClick={onModels} data-act="models" data-stop="">
				<span>{model}</span>
				<Chevron />
			</button>
			<div
				className={drag === null ? "sl" : "sl drag"}
				role="slider"
				tabIndex={0}
				data-stop=""
				aria-label={t.settingsEffort}
				aria-valuemin={0}
				aria-valuemax={last}
				{...(now < 0 ? {} : { "aria-valuenow": now })}
				aria-valuetext={name}
				style={{ "--f": f ?? 0 } as CSSProperties}
				onKeyDown={key}
				onKeyUp={(e) => void (e.key !== "Enter" && held.current !== null && rest())}
				onPointerDown={(e) => {
					if (e.button !== 0) return;
					e.currentTarget.setPointerCapture(e.pointerId);
					from.current = e.clientX;
					to(Math.round(where(e) * last));
				}}
				onPointerMove={(e) => {
					if (from.current === null || (drag === null && Math.abs(e.clientX - from.current) < 3)) return;
					setDrag(where(e));
					to(Math.round(where(e) * last));
				}}
				onPointerUp={() => void (from.current !== null && rest())}
				onPointerCancel={() => ((held.current = from.current = null), setDrag(null), onMove(null))}
			>
				{f === null ? null : <i />}
				{levels.map((l, n) => <u key={l} className={f !== null && n / last < f ? "in" : ""} style={{ "--n": n / last } as CSSProperties} data-level={l} />)}
				{f === null ? null : <s />}
			</div>
		</div>
	);
}
