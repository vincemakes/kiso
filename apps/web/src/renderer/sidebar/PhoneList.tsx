import type { ReactNode } from "react";
import { ago, fmt, t } from "../i18n/index.js";
import type { Down } from "../stream/LinkLine.js";
import { Gear, I } from "../stream/Icons.js";
import type { WorkRow } from "../../shared/history.js";

/**
 * A phone's list (apps/desktop/DESIGN.md, A phone): the sidebar as the first page. Above the rows the conversations that need the person and
 * those that run; the rest under Earlier, grouped as the sidebar groups them. At the top the computer and Settings, at the foot the box that
 * opens a new conversation. The page holds no approval of a conversation that is not open, so a row that waits says so and opens it.
 */
const now = (w: WorkRow): boolean => w.archived !== true && w.state !== "idle";
export const later = (works: readonly WorkRow[]): readonly WorkRow[] => works.filter((w) => !now(w));
export function nowSections(works: readonly WorkRow[], rows: (works: readonly WorkRow[]) => ReactNode[]): ReactNode {
	if (works.length === 0) return <p className="lnone" data-kind="list-empty">{t.listEmpty}</p>;
	return (["waiting", "running"] as const).map((state) => {
		const these = works.filter((w) => now(w) && w.state === state);
		return these.length === 0 ? null : (
			<section key={state} data-kind={`phone-${state}`}>
				<div className="grp">{state === "waiting" ? t.needsYou : t.runningNow}</div>
				{rows(these)}
			</section>
		);
	});
}
/** Under a row's title: that it waits, else its folder (not under the folder's own heading) and when it last moved. */
export const subOf = (row: WorkRow, inFolder: boolean): string => {
	const when = row.state === "waiting" ? t.waitingForYou : ago(row.updatedAt, Date.now());
	return inFolder ? when : `${row.state === "waiting" ? `${when} · ${row.folder}` : `${row.folder} · ${when}`}`;
};

/** This computer's name as the page was opened at it (a name on a network, not an address), and whether the page is connected to it. */
const named = location.hostname.split(".")[0] ?? "";
export function PhoneTop({ linked, onSettings }: { readonly linked: boolean; readonly onSettings: () => void }): ReactNode {
	return (
		<div className="ptop" data-kind="phone-top">
			<span className="glass gname" data-kind="computer">
				<i className={`dot${linked ? " on" : ""}`} role="img" aria-label={linked ? t.linkOn : t.linkOff} />
				{/^(localhost|[\d[\]:]*)$/.test(named) ? t.railHere : named}
			</span>
			<button className="glass gkey" aria-label={t.settings} title={t.settings} onClick={onSettings} data-act="phone-settings">
				<Gear />
			</button>
		</div>
	);
}
export const PhoneFoot = ({ onNew }: { readonly onNew: () => void }): ReactNode => (
	<button className="glass pfoot" onClick={onNew} data-act="phone-new">
		{t.inputPlaceholder}
	</button>
);

/** In place of the list's rows while its computer has not answered for 30 s: only what the page knows. The rows come back when it answers. */
export const PhoneDown = ({ down }: { readonly down: Down }): ReactNode => (
	<div className="pdown" data-kind="phone-down" role="status">
		<I.computer />
		<h2>{t.phoneDown}</h2>
		<p>{down.text === t.offline ? t.offline : [fmt(t.phoneDownSince, { ago: ago(down.since ?? Date.now(), Date.now()) }), ...(down.next == null ? [] : [down.next === 0 ? t.phoneDownNow : fmt(t.phoneDownNext, { s: down.next })])].join(" \u00b7 ")}</p>
		{down.retry !== null ? <button className="btn pri" onClick={down.retry} data-act="retry-now">{t.retryNow}</button> : null}
	</div>
);
