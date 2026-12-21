import { useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { fmt, span, t } from "../i18n/index.js";
import { outputsOf } from "../rail/derive.js";
import type { GitReply } from "../../shared/git.js";
import type { State } from "../state/model.js";
import { changesOf, discoverUrls, filesIn, previewUrl, scopeOf, totalOf } from "../state/panels.js";
import type { What } from "../state/sides.js";
import { hasSiteView, readsAs, siteUrl } from "../state/siteview.js";
import { isRunning, taskNameOf } from "../state/taskname.js";
import { atHits, ControlsContext } from "../stream/ComposerMenus.js";
import { I, Mark } from "../stream/Icons.js";
import { Lines } from "../stream/Step.js";
import { useOpenTab } from "./context.js";
import { Outputs } from "./Outputs.js";
import { foundUrls, here } from "./Preview.js";
import { Shot } from "./Thumbnail.js";

/** what is typed reads as an address, not as a file's name */
const ADDRESS = /^([a-z][a-z0-9+.-]*:\/\/|localhost\b|127\.0\.0\.1\b|[\w.-]+:\d)/i;
const MADE = 6;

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
	const row: readonly (readonly [What, string, ReactNode, ReactNode])[] = [
		[{ kind: "changes" }, t.panelDiff, <I.code key="i" />, changes.length === 0 ? t.start.noChanges : <>{fmt(changes.length === 1 ? t.start.file : t.start.files, { n: changes.length })} <Lines {...totalOf(changes)} /></>],
		[{ kind: "term", task: null }, t.panelTerm, <I.term key="i" />, state.tasks.length + commands === 0 ? t.start.nothingRun : [running > 0 ? fmt(t.start.running, { n: running }) : "", state.tasks.length > running ? fmt(t.start.finished, { n: state.tasks.length - running }) : "", commands > 0 ? fmt(commands === 1 ? t.start.command : t.start.commands, { n: commands }) : ""].filter((x) => x !== "").join(", ")],
		[{ kind: "files", dir: "" }, t.panelFiles, <I.folder key="i" />, inFolder === null ? t.start.folder : fmt(t.start.inFolder, { n: inFolder })],
		...(sites ? [[{ kind: "page", url: "" }, t.start.browser, <I.globe key="i" />, t.start.anySite] as const] : []),
	];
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
			<div className="card trio">
				{row.map(([what, label, icon, line]) => (
					<button key={what.kind} data-open={what.kind} onClick={() => open(what)}>
						<span>{icon}{label}</span>
						<small>{line}</small>
					</button>
				))}
			</div>
		</div>
	);
}
