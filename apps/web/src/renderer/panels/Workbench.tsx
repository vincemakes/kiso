import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { t } from "../i18n/index.js";
import { fetchFile, fetchTree } from "../state/api.js";
import type { GitReply } from "../../shared/git.js";
import type { State } from "../state/model.js";
import { discoverUrls, writesOf, type GitStep } from "../state/panels.js";
import { isRunning } from "../state/taskname.js";
import { handedOver, useKisoPages } from "../state/kisopages.js";
import { askingIn, closeTerm, hasSiteView, hearTerm, isLiving, livingTerms, useLiving } from "../state/siteview.js";
/** a deleted conversation's terminals end with it (App) */
export { endTermsOf, runningIn } from "../state/siteview.js";
import { slotOf } from "../state/workcache.js";
import { alongside, changed, closedTab, toFront, unstarted, drawn, FRAMES, fronted, holdsFrame, opened, type Side, type Tab, type What } from "../state/sides.js";
import { nameOf, titleIn } from "../stream/Artifacts.js";
import { I } from "../stream/Icons.js";
import { FileIcon } from "../stream/links.js";
import { Changes } from "./Changes.js";
import { Files } from "./Files.js";
import { KisoPage } from "./KisoPage.js";
import { Open } from "./Open.js";
import { Outputs } from "./Outputs.js";
import { Preview } from "./Preview.js";
import { NotesWork, workOf } from "./Annotate.js";
import { showModel } from "./show.js";
import { PlusMenu } from "./PlusMenu.js";
import { Start } from "./Start.js";
import { Tasks } from "./Tasks.js";
import { Term } from "./Term.js";

interface Props {
	readonly side: Side;
	readonly state: State;
	readonly wkey: string | null;
	readonly sessionId: string;
	readonly sidebarOpen: boolean;
	/** the folder's changes from git (null: not read yet), and reading them again */
	readonly git: GitReply | null;
	readonly onGit: () => Promise<void>;
	/** the commit dialog, or the pull request's */
	readonly onDialog: (dialog: GitStep) => void;
	readonly onSide: (change: (s: Side) => Side) => void;
	/** the composer is about to take something: make room for it */
	readonly onShown: () => void;
	readonly onFull: () => void;
	readonly onClose: () => void;
	/** stops the conversation's run (a page of the model's has a Stop) */
	readonly onStop: () => void;
	/** stops one background task */
	readonly onStopTask: (id: string) => Promise<{ readonly stopped: boolean }>;
}

/** A tab's name and mark. */
function labelOf(what: What, titles: Readonly<Record<string, string>>): readonly [string, ReactNode] {
	switch (what.kind) {
		case "start":
			return [t.workbench, <I.grid key="i" />];
		case "outputs":
			return [t.railOutputs, <I.file key="i" />];
		case "changes":
			return [t.panelDiff, <I.code key="i" />];
		case "term":
			return [`${(what.n ?? 1) > 1 ? `${t.panelTerm} ${what.n}` : t.panelTerm}${titles[`term:${what.id}`] ? ` · ${titles[`term:${what.id}`]}` : ""}`, <I.term key="i" />];
		case "tasks":
			return [t.railTasks, <I.refresh key="i" />];
		case "files":
			return [t.panelFiles, <I.folder key="i" />];
		case "file":
			return [titles[what.path] || nameOf(what.path), <FileIcon key="i" path={what.path.startsWith("log:") ? "image.png" : what.path} />];
		case "page":
			return [what.url.replace(/^https?:\/\//, "") || t.start.browser, <I.globe key="i" />];
		case "kiso":
			return [titles[`kiso:${what.tab}`] || t.kiso.page, <I.globe key="i" />];
	}
}

/**
 * The right side: one strip of tabs holding everything the Work has open, of any kind. It keeps no tabs of its own: they are
 * the Work's `Side` (state/sides.ts). The tab in front is drawn; one with a live frame stays drawn behind the others, so its
 * page keeps where it was.
 */
export function Workbench({ side, state, wkey, sessionId, sidebarOpen, git, onGit, onDialog, onSide, onShown, onFull, onClose, onStop, onStopTask }: Props): ReactNode {
	const { tabs, front, width } = side;
	// each page of the model's in this conversation has a tab, added beside the others: none comes to the front by itself, nor takes the focus,
	// but one main gave to the person (a sign-in), once each time: on screen the right side opens with it in front (stream/WorkView.tsx); one
	// given while the conversation was not on screen is the tab in front once the person comes to it, and nothing opens (the owner's ruling of 2026-12-28)
	const kiso = useKisoPages(sessionId);
	const mine = kiso.map((p) => p.tab).join();
	const shown = useRef(false);
	useEffect(() => {
		for (const p of kiso) onSide(alongside({ kind: "kiso", tab: p.tab }));
		for (const x of tabs) if (x.what.kind === "kiso" && !kiso.some((p) => p.tab === (x.what as { tab: string }).tab)) onSide(closedTab(x.id));
	}, [mine]);
	useEffect(() => {
		for (const p of handedOver(kiso)) onSide(shown.current ? opened({ kind: "kiso", tab: p.tab }) : toFront({ kind: "kiso", tab: p.tab }));
		shown.current = true;
	}, [kiso.map((p) => `${p.tab}:${p.handed ?? 0}`).join()]);
	// the conversation's terminals: what runs in each names its tab; one that ended loses its tab; a link in one opens in the Browser tab
	const work = slotOf(wkey, sessionId);
	const [running, setRunning] = useState<Readonly<Record<string, string>>>({});
	const terms = tabs.flatMap((x) => (x.what.kind === "term" && x.what.id !== null ? [[x.id, x.what.id] as const] : []));
	// what main has and the tabs say are held together: a shell main kept over a reload gets its tab again; one whose tab went before
	// main answered is closed; a tab whose shell ended while another conversation was in front goes
	const alive = useLiving();
	useEffect(() => {
		if (!hasSiteView()) return;
		for (const x of livingTerms(work))
			// named by a tab, or its tab is still being handed the id (rendered before the side has it)
			if (terms.some(([, id]) => id === x.tab) || tabs.some((y) => y.id === x.at && y.what.kind === "term" && y.what.id === null && y.what.failed === undefined)) continue;
			else if (x.restored === true) (delete x.restored, onSide(alongside({ kind: "term", id: x.tab })));
			else if (!askingIn(work)) void closeTerm(x.tab);
		for (const [at, id] of terms) if (!isLiving(id)) onSide(closedTab(at));
	}, [work, alive, terms.join()]);
	useEffect(() => {
		const off = terms.map(([at, id]) =>
			hearTerm(id, (e) => (e.type === "closed" ? onSide(e.reason?.startsWith("failed: ") ? unstarted(at, e.reason.slice(8)) : closedTab(at)) : e.type === "term" ? setRunning((r) => ({ ...r, [`term:${id}`]: e.running })) : onSide(opened({ kind: "page", url: e.url })))),
		);
		return () => off.forEach((f) => f());
	}, [terms.map(([, id]) => id).join()]);
	const [root, setRoot] = useState<string | null>(null);
	const [inFolder, setInFolder] = useState<number | null>(null);
	// the folder's real path, to match the paths the run wrote against the tree
	useEffect(() => {
		void fetchTree(wkey, "").then((r) => (setRoot(r.root), setInFolder(r.entries.length + r.more)), () => undefined);
	}, [wkey]);
	// a page of the folder is named by its <title>, read from its text
	const [read, setTitles] = useState<Readonly<Record<string, string>>>({});
	const titles = { ...read, ...running, ...Object.fromEntries(kiso.map((p) => [`kiso:${p.tab}`, p.title || p.url.replace(/^https?:\/\//, "")])) };
	const pages = tabs.flatMap((x) => (x.what.kind === "file" && /\.html?$/i.test(x.what.path) ? [x.what.path] : []));
	const written = pages.map((p) => `${p}:${writesOf(state, root, p)}`).join();
	useEffect(() => {
		for (const path of pages) void fetchFile(wkey, path).then((r) => setTitles((all) => ({ ...all, [path]: titleIn(r.text) })), () => undefined);
	}, [wkey, written]);
	// the tab in front stays in view when the strip scrolls, also when a start page turns into a longer name
	const inFront = tabs.find((x) => x.id === front)?.what;
	useEffect(() => {
		document.querySelector(".ptabs .ptab.on")?.scrollIntoView({ inline: "nearest", block: "nearest" });
	}, [front, inFront, tabs.length, width, Object.values(titles).join()]);
	// a page tab with no address yet asks for one, unless its tab was reached by the keys or the pointer: then it keeps the focus
	const blank = inFront?.kind === "page" && inFront.url === "";
	useEffect(() => {
		if (blank && document.activeElement?.closest(".ptabs") == null) document.querySelector<HTMLElement>(`[data-pane="${front}"] [data-field=url]`)?.focus();
	}, [front, blank]);
	// a tab the strip's edge cuts hides its close key: it would close something whose name cannot be read
	const ids = tabs.map((x) => x.id).join();
	useEffect(() => {
		const strip = document.querySelector(".ptabs");
		const seen = new IntersectionObserver((all) => all.forEach((e) => e.target.toggleAttribute("data-cut", e.intersectionRatio < 0.99)), { root: strip, threshold: 0.99 });
		Array.from(strip?.children ?? [], (tab) => seen.observe(tab));
		return () => seen.disconnect();
	}, [ids]);
	// the order the tabs were last in front, the latest last: it says which frames are kept
	const used = useRef<readonly number[]>([]);
	if (front !== null) used.current = [...used.current.filter((id) => id !== front), front];
	const kind = tabs.find((x) => x.id === front)?.what.kind ?? "start";
	const live = drawn(tabs, used.current, front);
	const frames = FRAMES - live.filter((x) => holdsFrame(x.what)).length;
	const served = state.tasks.filter(isRunning).flatMap((x) => discoverUrls(x.tail, location.port));
	const show = (what: { readonly path: string } | { readonly url: string }): void => {
		onShown();
		void showModel(what, wkey);
	};
	const key = (e: KeyboardEvent, id: number): void => {
		if (e.target !== e.currentTarget) return;
		const at = tabs.findIndex((x) => x.id === id);
		const next = e.key === "ArrowRight" ? tabs[(at + 1) % tabs.length] : e.key === "ArrowLeft" ? tabs[(at + tabs.length - 1) % tabs.length] : e.key === "Enter" || e.key === " " ? tabs[at] : undefined;
		if (e.key === "Delete") return onSide(closedTab(id));
		if (next === undefined) return;
		e.preventDefault();
		onSide(fronted(next.id));
		document.querySelector<HTMLElement>(`.ptabs [data-tab="${next.id}"]`)?.focus();
	};
	const body = (x: Tab): ReactNode => {
		const what = x.what;
		const set = (w: What) => onSide(changed(x.id, w));
		switch (what.kind) {
			case "start":
				return <Start state={state} wkey={wkey} root={root} frames={frames} inFolder={inFolder} git={git} />;
			case "outputs":
				return <Outputs state={state} wkey={wkey} root={root} frames={frames} />;
			case "changes":
				return <Changes state={state} root={root} wkey={wkey} git={git} what={what} onWhat={set} onRead={onGit} onDialog={onDialog} />;
			case "term":
				return <Term id={what.id} failed={what.failed} at={x.id} cwd={root} work={work} onId={(id) => set({ ...what, id })} />;
			case "tasks":
				return <Tasks state={state} wkey={wkey} sessionId={sessionId} chosen={what.task} onStop={onStopTask} />;
			case "files":
				return <Files state={state} wkey={wkey} root={root} git={git} what={what} onWhat={set} onShow={(path) => show({ path })} />;
			case "file":
				return <Open anew={what.anew} state={state} wkey={wkey} root={root} path={what.path} chosen={what.mode} onMode={(mode) => set({ ...what, mode })} onShow={() => show({ path: what.path })} />;
			case "kiso":
				return <KisoPage tab={what.tab} onStop={onStop} />;
			case "page":
				return <Preview anew={what.anew} url={what.url} running={served.includes(what.url)} onNav={(url) => set({ kind: "page", url })} onShow={() => show({ url: what.url })} />;
		}
	};
	return (
		<aside className={`panel ${width}${width === "full" && !sidebarOpen ? " clear" : ""}`} data-kind="panel" data-panel={kind}>
			<div className="pv-h">
				<div className="ptabs" role="tablist">
					{tabs.map((x) => {
						const [label, icon] = labelOf(x.what, titles);
						return (
							<span key={x.id} className={`ptab${x.id === front ? " on" : ""}`} role="tab" tabIndex={x.id === front ? 0 : -1} aria-selected={x.id === front} data-tab={x.id} data-what={x.what.kind} title={x.what.kind === "file" && !x.what.path.startsWith("log:") ? x.what.path : label} onClick={() => onSide(fronted(x.id))} onKeyDown={(e) => key(e, x.id)}>
								{icon}
								<span>{label}</span>
								<button className="ptab-x" aria-label={t.closeTab} title={t.closeTab} data-act="tab-close" onClick={(e) => (e.stopPropagation(), x.what.kind === "term" && x.what.id !== null ? void closeTerm(x.what.id).then((closed) => closed && onSide(closedTab(x.id))) : onSide(closedTab(x.id)))}>
									<I.close />
								</button>
							</span>
						);
					})}
				</div>
				<PlusMenu state={state} root={root} git={git} onOpen={(what) => onSide(opened(what))} />
				<button className="sbtn" onClick={onFull} aria-label={t.panelFull} title={t.panelFull} data-act="panel-full">
					<svg className="ico" viewBox="0 0 24 24">
						<path d="M14 4h6v6M10 20H4v-6M20 4l-7 7M4 20l7-7" />
					</svg>
				</button>
				<button className="sbtn" onClick={onClose} aria-label={t.panelClose} title={t.panelClose} data-act="panel-close">
					<svg className="ico" viewBox="0 0 24 24">
						<path d="M6 6l12 12M18 6 6 18" />
					</svg>
				</button>
			</div>
			<div className="pv-b">
				<NotesWork.Provider value={workOf(wkey, sessionId)}>
				{live.map((x) => (
						// keyed by kind too: a tab that turns into something else (a start page into its Outputs) starts at its top
						<div key={`${x.id} ${x.what.kind}`} className={`tabpane ${x.what.kind}`} style={{ display: x.id === front ? "flex" : "none" }} data-pane={x.id}>
							{body(x)}
						</div>
				))}
				</NotesWork.Provider>
			</div>
		</aside>
	);
}
