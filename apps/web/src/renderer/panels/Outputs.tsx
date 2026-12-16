import type { ReactNode } from "react";
import { ago, t } from "../i18n/index.js";
import { outputsOf } from "../rail/derive.js";
import type { State } from "../state/model.js";
import { writesOf } from "../state/panels.js";
import { nameOf } from "../stream/Artifacts.js";
import { useOpenTab } from "./context.js";
import { Thumbnail } from "./Thumbnail.js";

interface Props {
	readonly state: State;
	readonly wkey: string | null;
	readonly root: string | null;
	/** how many live pages may still be drawn */
	readonly frames: number;
	readonly max?: number;
}

/** What the Work made, newest first, as cards that show it; each opens in its own tab. */
export function Outputs({ state, wkey, root, frames, max = Infinity }: Props): ReactNode {
	const open = useOpenTab();
	const all = outputsOf(state).slice(0, max);
	const now = Date.now();
	if (all.length === 0) return <div className="card empty-card">{t.noOutputs}</div>;
	let left = frames;
	return (
		<div className="cards" data-panel-body="outputs">
			{all.map((o) => {
				const name = nameOf(o.focus);
				const age = o.at === null ? "" : ago(o.at, now);
				return (
					<div key={o.focus} className="card out">
						<Thumbnail path={o.focus} wkey={wkey} writes={writesOf(state, root, o.focus)} frame={/\.html?$/i.test(o.focus) && left-- > 0} />
						<div className="cap">
							<b>{name}</b>
							<small>{age}</small>
						</div>
						<button className="hit" data-output={o.focus} aria-label={`${name} ${age}`} title={o.focus.startsWith("log:") ? name : o.focus} onClick={() => open({ kind: "file", path: o.focus, mode: null })} />
					</div>
				);
			})}
		</div>
	);
}
