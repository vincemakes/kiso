import { useContext, useState, type ReactNode } from "react";
import { t } from "../i18n/index.js";
import type { State } from "../state/model.js";
import { previewUrl } from "../state/panels.js";
import type { What } from "../state/sides.js";
import { atHits, ControlsContext } from "../stream/ComposerMenus.js";
import { I } from "../stream/Icons.js";
import { useOpenTab } from "./context.js";
import { Outputs } from "./Outputs.js";
import { foundUrls, here } from "./Preview.js";

const TILES: readonly { readonly what: What; readonly label: string; readonly icon: ReactNode }[] = [
	{ what: { kind: "outputs" }, label: t.railOutputs, icon: <I.file /> },
	{ what: { kind: "changes" }, label: t.panelDiff, icon: <I.code /> },
	{ what: { kind: "term", task: null }, label: t.panelTerm, icon: <I.term /> },
	{ what: { kind: "files", dir: "" }, label: t.panelFiles, icon: <I.folder /> },
];
/** what is typed reads as an address, not as a file's name */
const ADDRESS = /^([a-z][a-z0-9+.-]*:\/\/|localhost\b|127\.0\.0\.1\b|[\w.-]+:\d)/i;

/** A new tab: one field for a file's name or a local address, the addresses commands printed, the four other kinds, and what was made last. */
export function Start({ state }: { readonly state: State }): ReactNode {
	const open = useOpenTab();
	const controls = useContext(ControlsContext);
	const [text, setText] = useState("");
	const [files, setFiles] = useState<readonly string[] | null>(null);
	const [refused, setRefused] = useState(false);
	const hits = text === "" || ADDRESS.test(text) || files === null ? [] : atHits(files, text);
	const file = (path: string): void => open({ kind: "file", path, mode: null });
	const enter = (): void => {
		if (!ADDRESS.test(text)) return void (hits[0] !== undefined && file(hits[0]));
		const url = here() ? previewUrl(text, location.port) : null;
		setRefused(url === null);
		if (url !== null) open({ kind: "page", url });
	};
	const found = here() ? foundUrls(state) : [];
	return (
		<div data-panel-body="start">
			<input
				className="startfield"
				value={text}
				placeholder={here() ? t.startField : t.startFieldAway}
				aria-label={here() ? t.startField : t.startFieldAway}
				data-field="start"
				onChange={(e) => {
					setText(e.target.value);
					setRefused(false);
					if (files === null) void controls?.atFiles().then(setFiles, () => setFiles([]));
				}}
				onKeyDown={(e) => e.key === "Enter" && !e.nativeEvent.isComposing && enter()}
			/>
			{refused ? <div className="pnote warn">{here() ? t.previewRefused : t.previewAway}</div> : null}
			{text !== "" && !ADDRESS.test(text) && files !== null ? (
				<div className="tree">
					{hits.length === 0 ? <div className="pnote">{t.atNone}</div> : null}
					{hits.map((p) => (
						<button key={p} data-hit={p} onClick={() => file(p)}>
							<b>{p}</b>
						</button>
					))}
				</div>
			) : null}
			{found.length > 0 ? (
				<div className="chips">
					{found.map((f) => (
						<button key={f} data-local={f} onClick={() => open({ kind: "page", url: f })}>
							{f}
						</button>
					))}
				</div>
			) : null}
			<div className="tiles">
				{TILES.map((x) => (
					<button key={x.what.kind} data-open={x.what.kind} onClick={() => open(x.what)}>
						{x.icon}
						{x.label}
					</button>
				))}
			</div>
			<div className="mlabel">{t.madeHere}</div>
			<Outputs state={state} max={8} />
		</div>
	);
}
