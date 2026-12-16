import { useEffect, useRef, useState, type ReactNode } from "react";
import type { ContextParts } from "../../shared/settings.js";
import { fmt, t, windowLabel } from "../i18n/index.js";
import { sizeOf, wholeSize } from "../state/sizes.js";
import { Menu } from "../stream/ComposerMenus.js";
import { I } from "../stream/Icons.js";

type At = "auto" | "max" | number;

type Compaction = ContextParts["compaction"];
type Pick = (at: At) => Promise<void>;

/** where Auto and Max are one number there is one choice of the two */
const chosen = (c: Compaction): At => (c.at === "max" && c.auto === c.max ? "auto" : c.at);

/** A size of one's own, in thousands: it starts with the number in force, selected; Enter sets it, Esc goes back to the menu. */
function Custom({ c, range, err, onEdit, onSet, onBack }: { readonly c: Compaction; readonly range: string; readonly err: string | null; readonly onEdit: () => void; readonly onSet: (text: string) => void; readonly onBack: () => void }): ReactNode {
	const [text, setText] = useState(String(wholeSize(c.trigger, c) / 1_000));
	const input = useRef<HTMLInputElement>(null);
	useEffect(() => input.current?.select(), []);
	return (
		<form className="r-atf" onSubmit={(e) => (e.preventDefault(), onSet(text))} onKeyDown={(e) => void (e.key === "Escape" && !e.nativeEvent.isComposing && (e.stopPropagation(), onBack()))}>
			<label>
				<input ref={input} autoFocus inputMode="decimal" autoComplete="off" aria-label={t.compactAt} value={text} onChange={(e) => (setText(e.target.value), onEdit())} data-field="compact-custom" />
				<span>k</span>
			</label>
			<button type="submit" className="r-act" data-act="compact-set">{t.compactSet}</button>
			{err === null ? <small data-field="compact-range">{range}</small> : null}
		</form>
	);
}

/** The menu: it lives as long as it is open, so it always opens on the list. */
function Choices({ c, used, onPick, close }: { readonly c: Compaction; readonly used: number; readonly onPick: Pick; readonly close: () => void }): ReactNode {
	const [custom, setCustom] = useState(false);
	const [err, setErr] = useState<string | null>(null);
	const at = chosen(c);
	const size = (n: number): string => windowLabel(wholeSize(n, c));
	const range = { min: size(c.min), max: size(c.max) };
	const pick = (next: At): void => void onPick(next).then(close, (e: unknown) => setErr(e instanceof Error ? e.message : String(e)));
	const typed = (text: string): void => {
		const n = sizeOf(text);
		if (n === null || n < c.min || n > c.max) setErr(fmt(t.compactOut, range));
		else pick(n);
	};
	const row = (id: "auto" | "max" | "custom", name: string, shown: string, checked: boolean, next: boolean, onClick: () => void): ReactNode => (
		<button type="button" className="cm-i" role="menuitemradio" aria-checked={checked} data-compact={id} onClick={onClick}>
			<span className="cm-t">
				<b>{name}</b>
				{next ? <small>{t.compactNext}</small> : null}
			</span>
			<em>{shown}</em>
			<span className="cm-nock">{checked ? <I.check /> : null}</span>
		</button>
	);
	const own = typeof at === "number";
	return (
		<>
			{row("auto", t.compactAuto, size(c.auto), at === "auto", used > c.auto, () => pick("auto"))}
			{c.auto === c.max ? null : row("max", t.compactMax, size(c.max), at === "max", used > c.max, () => pick("max"))}
			{wholeSize(c.min, c) >= wholeSize(c.max, c) ? null : custom ? (
				<Custom c={c} range={fmt(t.compactRange, range)} err={err} onEdit={() => setErr(null)} onSet={typed} onBack={() => (setErr(null), setCustom(false))} />
			) : (
				row("custom", t.compactCustom, own ? size(at) : fmt(t.compactRange, range), own, false, () => (setErr(null), setCustom(true)))
			)}
			{err === null ? null : <div className="cm-err" data-field="compact-err">{err}</div>}
			<div className="r-atn">
				<small>{t.compactCost}</small>
				<small>{t.compactAll}</small>
				{c.assumed ? <small>{fmt(t.compactAssumed, { window: windowLabel(c.window) })}</small> : null}
			</div>
		</>
	);
}

/**
 * The Context section's "Compact at" row (ADR-0055 Amendment 4): where the conversation is summarized, with the choice for all
 * conversations in its menu. The numbers are the host's, the runtime's own for this model; only the choice is made here.
 */
export function CompactAt({ c, used, onPick }: { readonly c: Compaction; readonly used: number; readonly onPick: Pick }): ReactNode {
	const at = chosen(c);
	const name = at === "auto" ? `${t.compactAuto} · ` : at === "max" ? `${t.compactMax} · ` : "";
	return (
		<div className="r-at" data-field="compact-at">
			<span>{t.compactAt}</span>
			<Menu act="compact-at" down label={<><span>{name + windowLabel(wholeSize(c.trigger, c))}</span><I.chevron /></>}>
				{(close) => <Choices c={c} used={used} onPick={onPick} close={close} />}
			</Menu>
			{typeof at === "number" && at !== c.trigger ? <small data-field="compact-moved">{fmt(at > c.trigger ? t.compactLowered : t.compactRaised, { n: windowLabel(Math.floor(at / 1_000) * 1_000) })}</small> : null}
			{used > c.trigger ? <small data-field="compact-next">{t.compactNext}</small> : null}
		</div>
	);
}
