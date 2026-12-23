import { useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { fmt, span, t } from "../i18n/index.js";
import { outputsOf } from "../rail/derive.js";
import type { GitReply } from "../../shared/git.js";
import type { State } from "../state/model.js";
import { changesOf, discoverUrls, filesIn, previewUrl, scopeOf, totalOf } from "../state/panels.js";
import type { What } from "../state/sides.js";
import { inApp } from "../state/in-app.js";
import { hasSiteView, readsAs, siteUrl } from "../state/siteview.js";
import { isRunning, taskNameOf } from "../state/taskname.js";
import { atHits, ControlsContext } from "../stream/ComposerMenus.js";
import { I, Mark } from "../stream/Icons.js";
import { Counts, linesText } from "./Counts.js";
import { KEYS, useOpenTab } from "./context.js";
import { Outputs } from "./Outputs.js";
import { foundUrls, here } from "./Preview.js";
import { Shot } from "./Thumbnail.js";

/** what is typed reads as an address, not as a file's name */
const ADDRESS = /^([a-z][a-z0-9+.-]*:\/\/|localhost\b|127\.0\.0\.1\b|[\w.-]+:\d)/i;
const MADE = 6;
/** the keys as a screen reader names them */
const ARIA: Readonly<Record<string, string>> = { "⇧⌘D": "Shift+Meta+D", "⇧⌘B": "Shift+Meta+B", "⇧⌘F": "Shift+Meta+F", "⌘J": "Meta+J" };

interface Props {
	readonly state: State;
	readonly wkey: string | null;
	readonly root: string | null;
	readonly frames: number;
	/** how many entries the folder's top holds, when already known */
	readonly inFolder: number | null;
	readonly git: GitReply | null;
}

/** A new tab: one field, the page a running task serves, what was made here, and the way to Changes, Terminal and Files. */
export function Start({ state, wkey, root, frames, inFolder, git }: Props): ReactNode {
	const open = useOpenTab();
	const controls = useContext(ControlsContext);
	const [text, setText] = useState("");
	const [files, setFiles] = useState<readonly string[] | null>(null);
	const [refused, setRefused] = useState(false);
	// in the desktop app an address is any site (siteview.ts says what reads as one); elsewhere a page on this computer
	const sites = hasSiteView();
	const reads = sites ? readsAs(text.trim()) : ADDRESS.test(text) ? "address" : null;
	const query = sites ? text.trim() : text;
	const hits = query === "" || reads === "address" || files === null ? [] : atHits(files, query);
	const site = reads === "site" || reads === "either" ? siteUrl(query) : null;
	const file = (path: string): void => open({ kind: "file", path, mode: null });
	// what stands in the field; null once its tab has gone
	const typed = useRef<string | null>("");
	useEffect(() => ((typed.current = text), () => void (typed.current = null)), []);
	const enter = async (): Promise<void> => {
		if (reads !== "address") {
			// before the files are known, a name that may be a site's is not guessed at
			const found = files === null && site !== null ? atHits((await controls?.atFiles().catch(() => [])) ?? [], query) : hits;
			if (site !== null && typed.current !== text) return;
			if (found[0] !== undefined) file(found[0]);
			else if (reads === "site" && site !== null) open({ kind: "page", url: site });
			return;
		}
		const url = sites ? siteUrl(query) : here() ? previewUrl(text, location.port) : null;
		setRefused(url === null);
		if (url !== null) open({ kind: "page", url });
	};
	// only an address a still running task printed is loaded without a click
	const served = state.tasks.filter(isRunning).flatMap((task) => discoverUrls(task.tail, location.port).slice(0, 1).map((url) => ({ task, url })))[0];
	// a server that refuses framing would show the browser's broken frame: the host asks it first
	const [framed, setFramed] = useState<string | null>(null);
	useEffect(() => {
		if (served === undefined || !here()) return;
		void fetch("/desk/preview", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ served: served.url }) })
			.then(async (r) => (await r.json()) as { framable?: boolean })
			.then((r) => r.framable === true && setFramed(served.url), () => {});
	}, [served?.url]);
	const found = here() ? foundUrls(state).filter((url) => url !== served?.url) : [];
	const made = outputsOf(state).length;
	// what Changes opens on
	const changes = git?.repo === true ? filesIn(git, scopeOf(git)) : changesOf(state, root);
	const running = state.tasks.filter(isRunning).length;
	// what the Terminal shows: the background tasks, and the latest run's commands
	const commands = (state.turns.at(-1)?.items ?? []).filter((i) => i.kind === "step" && i.name === "shell").length;
	// the background tasks have an entry of their own once there are any, on the running one (else the latest) in the Terminal
	const task = state.tasks.find(isRunning) ?? state.tasks.at(-1);
	const total = totalOf(changes);
	const filesLine = fmt(changes.length === 1 ? t.start.file : t.start.files, { n: changes.length });
	const termLine = commands > 0 ? fmt(commands === 1 ? t.start.command : t.start.commands, { n: commands }) : task === undefined ? t.start.nothingRun : t.start.noCommands;
	const tasksLine = running > 0 ? fmt(t.start.running, { n: running }) : fmt(t.start.finished, { n: state.tasks.length });
	const folderLine = inFolder === null ? t.start.folder : fmt(t.start.inFolder, { n: inFolder });
	// each entry: what it opens, its label, its whole name where the label is short, its mark, its line and that line as words
	const row: readonly (readonly [What, string, string, ReactNode, ReactNode, string])[] = [
		changes.length === 0
			? [{ kind: "changes" }, t.panelDiff, t.panelDiff, <I.code key="i" />, t.start.noChanges, t.start.noChanges]
			: [{ kind: "changes" }, t.panelDiff, t.panelDiff, <I.code key="i" />, <Counts files={filesLine} {...total} />, `${filesLine} ${linesText(total.added, total.removed)}`.trim()],
		[{ kind: "term", task: null }, t.panelTerm, t.panelTerm, <I.term key="i" />, termLine, termLine],
		...(task === undefined ? [] : [[{ kind: "term", task: task.id }, t.start.tasks, t.railTasks, <I.refresh key="i" />, tasksLine, tasksLine] as const]),
		[{ kind: "files", dir: "" }, t.panelFiles, t.panelFiles, <I.folder key="i" />, folderLine, folderLine],
		...(sites ? [[{ kind: "page", url: "" }, t.start.browser, t.start.browser, <I.globe key="i" />, t.start.anySite, t.start.anySite] as const] : []),
	];
	const keys = inApp();
	const hint = sites ? t.startFieldSite : here() ? t.startField : t.startFieldAway;
	return (
		<div data-panel-body="start">
			<label className="startfield">
				<I.search />
				<input
					value={text}
					placeholder={hint}
					aria-label={hint}
					data-field="start"
					onChange={(e) => {
						setText((typed.current = e.target.value));
						setRefused(false);
						if (files === null) void controls?.atFiles().then(setFiles, () => setFiles([]));
					}}
					onKeyDown={(e) => e.key === "Enter" && !e.nativeEvent.isComposing && void enter()}
				/>
			</label>
			{refused ? <div className="pnote warn">{sites ? t.siteRefused : here() ? t.previewRefused : t.previewAway}</div> : null}
			{query !== "" && reads !== "address" && files !== null ? (
				<div className="card tree">
					{hits.length === 0 && site === null ? <div className="pnote">{t.atNone}</div> : null}
					{hits.map((p) => (
						<button key={p} data-hit={p} onClick={() => file(p)}>
							<b>{p}</b>
						</button>
					))}
					{site !== null ? <button data-site={site} onClick={() => open({ kind: "page", url: site })}><b>{fmt(t.start.openSite, { url: site })}</b></button> : null}
				</div>
			) : null}
			{served !== undefined ? (
				<div className="card live">
					{here() && frames > 0 ? (
						<div className="thumb" aria-hidden="true" inert>
							<I.globe />
							{framed === served.url ? <Shot key={served.url} url={served.url} sandbox="allow-scripts allow-same-origin allow-forms" /> : null}
						</div>
					) : null}
					<div className="info">
						<small><i className="dot" />{fmt(t.start.runningFor, { time: span(served.task.elapsedMs) })}</small>
						<b>{taskNameOf(state, served.task).title}</b>
						<code>{served.url.replace(/^https?:\/\/|\/$/g, "")}</code>
						<div>
							{here() ? <button className="pill" data-local={served.url} onClick={() => open({ kind: "page", url: served.url })}>{t.start.openPage}</button> : null}
							<button className="pill plain" data-task-output={served.task.id} onClick={() => open({ kind: "term", task: served.task.id })}>{t.start.output}</button>
						</div>
					</div>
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
			{made > 0 ? (
				<section>
					<div className="mhead">
						<b>{t.madeHere}</b>
						<button data-open="outputs" onClick={() => open({ kind: "outputs" })}>{fmt(t.start.all, { n: made })}</button>
					</div>
					<Outputs state={state} wkey={wkey} root={root} frames={frames - (served !== undefined && here() ? 1 : 0)} max={MADE} />
				</section>
			) : served === undefined ? (
				<div className="card nothing">
					<div aria-hidden="true">
						<span className="ghost bars"><i /><i /><i /><i /></span>
						<span className="ghost front"><Mark size={30} /></span>
						<span className="ghost lines"><i /><i /><i /><i /></span>
					</div>
					<b>{t.start.emptyTitle}</b>
					<p>{t.start.emptyLine}</p>
				</div>
			) : null}
			<div className="card trio" data-n={row.length}>
				{row.map(([what, label, name, icon, line, words]) => {
					// a key is in the entry's name too, for where the card is too narrow to show it (styles/workbench.css)
					const key = keys && !(what.kind === "term" && what.task !== null) ? KEYS[what.kind] : undefined;
					return (
						<button key={label} data-open={what.kind === "term" && what.task !== null ? "tasks" : what.kind} onClick={() => open(what)} title={`${name}${key === undefined ? "" : ` ${key}`}\n${words}`} aria-label={`${name}, ${words}`} aria-keyshortcuts={key === undefined ? undefined : ARIA[key]}>
							<span>{icon}{label}{key === undefined ? null : <kbd data-key={key}>{key}</kbd>}</span>
							<small>{line}</small>
						</button>
					);
				})}
			</div>
		</div>
	);
}
