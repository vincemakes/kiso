import { useState, type ReactNode } from "react";
import type { ContextParts } from "../../shared/settings.js";
import { fmt, t, windowLabel } from "../i18n/index.js";
import { sizeOf, wholeSize } from "../state/sizes.js";
import { Menu } from "../stream/ComposerMenus.js";
import { I } from "../stream/Icons.js";

type At = "auto" | "max" | number;

/**
 * The Context section's "Compact at" row (ADR-0055 Amendment 4): where the conversation is summarized, with the choice for all
 * conversations in its menu. The numbers are the host's, the runtime's own for this model; only the choice is made here.
 */
export function CompactAt({ c, used, onPick }: { readonly c: ContextParts["compaction"]; readonly used: number; readonly onPick: (at: At) => Promise<void> }): ReactNode {
	const [custom, setCustom] = useState(false);
	const [text, setText] = useState("");
	const [err, setErr] = useState<string | null>(null);
	// where Auto and Max are one number there is one choice of the two
	const same = c.auto === c.max;
	const at: At = c.at === "max" && same ? "auto" : c.at;
	const size = (n: number): string => windowLabel(wholeSize(n, c));
	const range = { min: size(c.min), max: size(c.max) };
	const pick = (next: At, close: () => void): void =>
		void onPick(next).then(
			() => (setErr(null), setCustom(false), close()),
			(e: unknown) => setErr(e instanceof Error ? e.message : String(e)),
		);
	const typed = (close: () => void): void => {
		const n = sizeOf(text);
		if (n === null || n < c.min || n > c.max) setErr(fmt(t.compactOut, range));
		else pick(n, close);
	};
	const row = (id: "auto" | "max", name: string, n: number, close: () => void): ReactNode => (
		<button type="button" className="cm-i" role="menuitemradio" aria-checked={at === id} data-compact={id} onClick={() => pick(id, close)}>
			<span className="cm-t">
				<b>{name}</b>
				{used > n ? <small>{t.compactNext}</small> : null}
			</span>
			<em>{size(n)}</em>
			<span className="cm-nock">{at === id ? <I.check /> : null}</span>
		</button>
	);
	const name = at === "auto" ? `${t.compactAuto} · ` : at === "max" ? `${t.compactMax} · ` : "";
	return (
		<div className="r-at" data-field="compact-at">
			<span>{t.compactAt}</span>
			<Menu act="compact-at" down label={<><span>{name + size(c.trigger)}</span><I.chevron /></>}>
				{(close) => (
					<>
						{row("auto", t.compactAuto, c.auto, close)}
						{same ? null : row("max", t.compactMax, c.max, close)}
						{wholeSize(c.min, c) >= wholeSize(c.max, c) ? null : custom ? (
							<form className="r-atf" onSubmit={(e) => (e.preventDefault(), typed(close))}>
								<input autoFocus aria-label={t.compactAt} placeholder={fmt(t.compactRange, range)} value={text} onChange={(e) => (setText(e.target.value), setErr(null))} data-field="compact-custom" />
								<button type="submit" className="r-act" data-act="compact-set">{t.compactSet}</button>
							</form>
						) : (
							<button type="button" className="cm-i" role="menuitemradio" aria-checked={typeof at === "number"} data-compact="custom" onClick={() => (setText(""), setCustom(true))}>
								<span className="cm-t">
									<b>{t.compactCustom}</b>
								</span>
								{typeof at === "number" ? <em>{size(at)}</em> : null}
								<span className="cm-nock">{typeof at === "number" ? <I.check /> : null}</span>
							</button>
						)}
						{err === null ? null : <div className="cm-err" data-field="compact-err">{err}</div>}
						<div className="r-atn">
							<small>{t.compactCost}</small>
							<small>{t.compactAll}</small>
							{c.assumed ? <small>{fmt(t.compactAssumed, { window: windowLabel(c.window) })}</small> : null}
						</div>
					</>
				)}
			</Menu>
			{typeof at === "number" && at !== c.trigger ? <small data-field="compact-moved">{fmt(at > c.trigger ? t.compactLowered : t.compactRaised, { n: windowLabel(Math.floor(at / 1_000) * 1_000) })}</small> : null}
			{used > c.trigger ? <small data-field="compact-next">{t.compactNext}</small> : null}
		</div>
	);
}
