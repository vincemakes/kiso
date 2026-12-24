import { useState, type ReactNode } from "react";
import { ago, fmt, t } from "../i18n/index.js";
import { outputsOf } from "../rail/derive.js";
import type { State } from "../state/model.js";
import { writesOf } from "../state/panels.js";
import { openOutput } from "../state/desk.js";
import { nameOf, useImageSrc } from "../stream/Artifacts.js";
import { I } from "../stream/Icons.js";
import { useOpenTab } from "./context.js";
import { download, OPENABLE, saveHref } from "./OpenIn.js";
import { here } from "./Preview.js";
import { Thumbnail } from "./Thumbnail.js";

interface Props {
	readonly state: State;
	readonly wkey: string | null;
	readonly root: string | null;
	/** how many live pages may still be drawn */
	readonly frames: number;
	readonly max?: number;
}

/**
 * A card's two doors, shown on hover or keyboard focus (none on a touch screen, styles/workbench.css): the default app, only for an
 * output kind on this computer's own page, and Save a copy, the Open panel's Open in (OpenIn.tsx) in short.
 */
function Doors({ path, wkey, onWhy }: { readonly path: string; readonly wkey: string | null; readonly onWhy: (why: string | null) => void }): ReactNode {
	const logged = useImageSrc(path.startsWith("log:") ? path : "");
	const inFolder = !path.startsWith("log:");
	const save = inFolder ? saveHref(path, wkey) : logged;
	const name = nameOf(path);
	return (
		<span className="doors">
			{inFolder && here() && OPENABLE.test(path) ? (
				<button data-door="open" title={/\.html?$/i.test(path) ? t.openIn.browser : t.openIn.app} aria-label={`${/\.html?$/i.test(path) ? t.openIn.browser : t.openIn.app}: ${name}`} onClick={() => void openOutput(wkey, path, "open").then(() => onWhy(null), (e: Error) => onWhy(e.message))}>
					<I.external />
				</button>
			) : null}
			{save !== null ? (
				<button data-door="save" title={t.openIn.save} aria-label={`${t.openIn.save}: ${name}`} onClick={() => download(save, inFolder ? name : "image")}>
					<I.download />
				</button>
			) : null}
		</span>
	);
}

/** What the Work made, newest first, as cards that show it; each opens in its own tab. */
export function Outputs({ state, wkey, root, frames, max = Infinity }: Props): ReactNode {
	const open = useOpenTab();
	const [why, setWhy] = useState<string | null>(null);
	const all = outputsOf(state).slice(0, max);
	const now = Date.now();
	if (all.length === 0) return <div className="card empty-card">{t.noOutputs}</div>;
	let left = frames;
	return (
		<>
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
							<Doors path={o.focus} wkey={wkey} onWhy={setWhy} />
						</div>
					);
				})}
			</div>
			{why !== null ? <div className="pnote warn" data-kind="open-in-refused">{fmt(t.openIn.refused, { why })}</div> : null}
		</>
	);
}
