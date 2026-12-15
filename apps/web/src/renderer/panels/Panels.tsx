import { useEffect, useRef, useState, type ReactNode } from "react";
import { fmt, t } from "../i18n/index.js";
import { fetchTree } from "../state/api.js";
import type { State } from "../state/model.js";
import type { PanelKind, PanelMode } from "../state/panels.js";
import type { Inside, WebTabs } from "../state/sides.js";
import { Changes } from "./Changes.js";
import { Files } from "./Files.js";
import { Open } from "./Open.js";
import { nameOf } from "../stream/Artifacts.js";
import { FileIcon } from "../stream/links.js";
import { Preview } from "./Preview.js";
import { COMMANDS, Term } from "./Term.js";
import { isRunning, taskNameOf } from "../state/taskname.js";

import { I } from "../stream/Icons.js";

interface Props {
	readonly kind: PanelKind;
	readonly mode: PanelMode;
	readonly state: State;
	readonly wkey: string | null;
	readonly sessionId: string;
	readonly focus: string | null;
	/** which request to open this is: one the panel took before it was drawn again (another Work, then back) is not taken twice */
	readonly asked: number;
	/** what was chosen inside it the last time this Work showed it, and where to keep the choices */
	readonly inside: Inside | null;
	readonly onInside: (inside: Inside) => void;
	readonly sidebarOpen: boolean;
	readonly onFull: () => void;
	readonly onClose: () => void;
}

const NAMES: Readonly<Record<PanelKind, string>> = { term: t.panelTerm, diff: t.panelDiff, web: t.panelWeb, files: t.panelFiles, open: t.panelOpen };

/** The big panel: full height beside the rail, half the Work's width by default, full screen on request. The ⋮ menu that switches panels lives with the rail's keys. */
export function Panels({ kind, mode, state, wkey, sessionId, focus, asked, inside, onInside, sidebarOpen, onFull, onClose }: Props): ReactNode {
	const [root, setRoot] = useState<string | null>(null);
	// the folder's real path, to match the paths the run wrote against the tree
	useEffect(() => {
		void fetchTree(wkey, "").then((r) => setRoot(r.root), () => undefined);
	}, [wkey]);
	// tabs of one kind, in the panel's top bar: several pages in the browser (each its own frame, kept while another is shown), one
	// per background task in the terminal plus the run's commands
	const [web, setWeb] = useState<WebTabs>(inside?.web ?? { tabs: [{ id: 1, url: kind === "web" ? focus : null }], on: 1 });
	const [termTab, setTermTab] = useState<string>(inside?.term ?? (kind === "term" ? focus : null) ?? state.tasks.find(isRunning)?.id ?? COMMANDS);
	const [at, setAt] = useState({ dir: inside?.dir ?? "", file: inside?.file ?? null });
	const seen = useRef(inside?.seen ?? 0);
	const [finMenu, setFinMenu] = useState(false);
	// finding #10: tabs for the running tasks, Commands and the one in focus; every other task is in one Finished list, each still openable
	const finished = state.tasks.filter((x) => !isRunning(x) && x.id !== termTab);
	// the tab in focus stays in view when the strip scrolls
	useEffect(() => {
		document.querySelector(".ptabs .ptab.on")?.scrollIntoView({ inline: "nearest", block: "nearest" });
	}, [termTab, kind]);
	// the Finished menu closes on Esc and on a press outside it
	useEffect(() => {
		if (!finMenu) return;
		const key = (e: KeyboardEvent): void => {
			if (e.key === "Escape") setFinMenu(false);
		};
		const away = (e: MouseEvent): void => {
			if (!(e.target instanceof Element) || e.target.closest(".pfin") === null) setFinMenu(false);
		};
		document.addEventListener("keydown", key);
		document.addEventListener("mousedown", away);
		return () => {
			document.removeEventListener("keydown", key);
			document.removeEventListener("mousedown", away);
		};
	}, [finMenu]);
	useEffect(() => {
		if (focus === null || seen.current === asked) return;
		seen.current = asked;
		if (kind === "term") return setTermTab(focus);
		if (kind !== "web") return;
		// an address a link asked for: its tab if one shows it, the empty tab in front, else a new tab
		setWeb((w) => {
			const has = w.tabs.find((x) => x.url === focus);
			if (has !== undefined) return { ...w, on: has.id };
			const front = w.tabs.find((x) => x.id === w.on);
			if (front?.url === null) return { tabs: w.tabs.map((x) => (x.id === w.on ? { ...x, url: focus } : x)), on: w.on };
			const id = Math.max(...w.tabs.map((x) => x.id)) + 1;
			return { tabs: [...w.tabs, { id, url: focus }], on: id };
		});
	}, [kind, focus, asked]);
	// after the request is taken, so the Work keeps it as taken
	useEffect(() => onInside({ web, term: termTab, ...at, seen: seen.current }), [web, termTab, at, asked]);
	const addWeb = (): void => setWeb((w) => ({ tabs: [...w.tabs, { id: Math.max(...w.tabs.map((x) => x.id)) + 1, url: null }], on: Math.max(...w.tabs.map((x) => x.id)) + 1 }));
	const closeWeb = (id: number): void => setWeb((w) => (w.tabs.length === 1 ? w : { tabs: w.tabs.filter((x) => x.id !== id), on: w.on === id ? w.tabs.filter((x) => x.id !== id).at(-1)!.id : w.on }));
	const tabs =
		kind === "web"
			? web.tabs.map((x) => ({ id: String(x.id), label: x.url === null ? t.newTab : x.url.replace(/^https?:\/\//, ""), icon: <I.globe />, on: x.id === web.on, pick: () => setWeb((w) => ({ ...w, on: x.id })), close: web.tabs.length > 1 ? () => closeWeb(x.id) : null }))
			: kind === "term"
				? [...state.tasks.filter((x) => isRunning(x) || x.id === termTab).map((x) => ({ id: x.id, label: taskNameOf(state, x).title, icon: <I.term />, on: termTab === x.id, pick: () => setTermTab(x.id), close: null })), { id: COMMANDS, label: t.commandsTab, icon: <I.term />, on: termTab === COMMANDS, pick: () => setTermTab(COMMANDS), close: null }]
				: null;
	return (
		<aside className={`panel ${mode}${mode === "full" && !sidebarOpen ? " clear" : ""}`} data-kind="panel" data-panel={kind}>
			<div className="pv-h">
				{tabs !== null ? (
					<div className="ptabs" role="tablist">
						{tabs.map((x) => (
							<span key={x.id} className={`ptab${x.on ? " on" : ""}`} role="tab" aria-selected={x.on} data-tab={x.id} onClick={x.pick} title={x.label}>
								{x.icon}
								<span>{x.label}</span>
								{x.close !== null ? (
									<button className="ptab-x" aria-label={t.closeTab} data-act="tab-close" onClick={(e) => (e.stopPropagation(), x.close?.())}>
										<I.close />
									</button>
								) : null}
							</span>
						))}
						{kind === "web" ? (
							<button className="sbtn" aria-label={t.newTab} title={t.newTab} onClick={addWeb} data-act="tab-new">
								<I.plus />
							</button>
						) : null}
					</div>
				) : kind === "open" && focus !== null ? (
					<span className="name" title={focus}>
						{/* an image a tool returned has no file name: it is named as such */}
						<FileIcon path={focus.startsWith("log:") ? "image.png" : focus} />
						{focus.startsWith("log:") ? nameOf(focus) : focus}
					</span>
				) : (
					<span className="name">{NAMES[kind]}</span>
				)}
				{kind === "term" && finished.length > 0 ? (
					<div className="pfin">
						<button className={`ptab${finMenu ? " on" : ""}`} aria-expanded={finMenu} data-act="finished-tab" onClick={() => setFinMenu((o) => !o)}>
							{fmt(t.finishedTab, { n: finished.length })}
						</button>
						{finMenu ? (
							<div className="pmenu" role="menu" data-kind="finished-list">
								{finished.map((x) => (
									<button key={x.id} role="menuitem" data-finished={x.id} onClick={() => (setTermTab(x.id), setFinMenu(false))}>
										<span>{taskNameOf(state, x).title}</span>
										<small>{taskNameOf(state, x).status}</small>
									</button>
								))}
							</div>
						) : null}
					</div>
				) : null}
				<button className="sbtn" onClick={onFull} aria-label={t.panelFull} data-act="panel-full">
					<svg className="ico" viewBox="0 0 24 24">
						<path d="M14 4h6v6M10 20H4v-6M20 4l-7 7M4 20l7-7" />
					</svg>
				</button>
				<button className="sbtn" onClick={onClose} aria-label={t.panelClose} data-act="panel-close">
					<svg className="ico" viewBox="0 0 24 24">
						<path d="M6 6l12 12M18 6 6 18" />
					</svg>
				</button>
			</div>
			<div className={`pv-b${kind === "web" ? " flush" : ""}`}>
				{kind === "diff" ? <Changes state={state} root={root} /> : null}
				{kind === "files" ? <Files state={state} wkey={wkey} root={root} onRoot={setRoot} at={at} onAt={setAt} /> : null}
				{kind === "term" ? <Term state={state} wkey={wkey} sessionId={sessionId} tab={termTab} /> : null}
				{kind === "web"
					? web.tabs.map((x, i) => (
							<div key={x.id} className="tabpane" style={{ display: x.id === web.on ? "flex" : "none" }} data-pane={x.id}>
								<Preview state={state} focus={x.url} auto={i === 0} onNav={(url) => setWeb((w) => ({ ...w, tabs: w.tabs.map((y) => (y.id === x.id ? { ...y, url } : y)) }))} />
							</div>
						))
					: null}
				{/* another file replaces the one open, with its own modes */}
				{kind === "open" && focus !== null ? <Open key={focus} state={state} wkey={wkey} root={root} path={focus} /> : null}
			</div>
		</aside>
	);
}
