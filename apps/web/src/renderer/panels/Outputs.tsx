import type { ReactNode } from "react";
import { ago, t } from "../i18n/index.js";
import { outputsOf } from "../rail/derive.js";
import type { State } from "../state/model.js";
import { nameOf } from "../stream/Artifacts.js";
import { FileIcon } from "../stream/links.js";
import { useOpenTab } from "./context.js";

/** What the Work made, newest first; each opens in its own tab. */
export function Outputs({ state, max = Infinity }: { readonly state: State; readonly max?: number }): ReactNode {
	const open = useOpenTab();
	const all = outputsOf(state).slice(0, max);
	const now = Date.now();
	if (all.length === 0) return <div className="empty">{t.noOutputs}</div>;
	return (
		<div className="tree" data-panel-body="outputs">
			{all.map((o) => (
				<button key={o.focus} data-output={o.focus} title={o.focus.startsWith("log:") ? nameOf(o.focus) : o.focus} onClick={() => open({ kind: "file", path: o.focus, mode: null })}>
					<b>
						<FileIcon path={o.focus.startsWith("log:") ? "image.png" : o.focus} />
						{nameOf(o.focus)}
					</b>
					<span>{o.at === null ? "" : ago(o.at, now)}</span>
				</button>
			))}
		</div>
	);
}
