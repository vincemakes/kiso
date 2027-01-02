import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { newsOf, Sidebar, subtree } from "./sidebar/Sidebar.js";
import { I, Overview, Sidebar as SidebarIcon } from "./stream/Icons.js";
import { Rail } from "./rail/Rail.js";
import { keyed, OpenContext } from "./panels/context.js";
import { Bench } from "./panels/Bench.js";
import { Edge } from "./panels/Edge.js";
import { endTermsOf, runningIn, Workbench } from "./panels/Workbench.js";
import { dropSides, hidden, opened as openedTab, railKey, railShut, sideOf, toggled, widened, withSide, type Side, type Sides, type What } from "./state/sides.js";
import { isLive } from "./state/live.js";
import { RootContext } from "./stream/root.js";
import { ForkContext, KeyContext, WorkContext } from "./stream/links.js";
import { Loading, WorkView } from "./stream/WorkView.js";
import { Lightbox, LightboxContext } from "./stream/Lightbox.js";
import { Settings } from "./settings/Settings.js";
import { SettingsNav, type SettingsPage } from "./settings/Nav.js";
import { ModelSheet, useSheetRequests } from "./home/ModelSheet.js";
import { Where } from "./home/Where.js";
import { UpdatePill } from "./home/UpdatePill.js";
import { VersionLine } from "./home/VersionLine.js";
import { Folders } from "./home/Folders.js";
import { actOnWork, forkWork, renameWork, chooseFolder, fetchAtFiles, fetchContext, fetchGit, fetchPrDraft, fetchSettings, postCommit, linkPr, postPr, saveSettings, sendPresence, stopTask, type OpenWork } from "./state/desk.js";
import { CommitDialog, PrDialog } from "./rail/GitDialogs.js";
import { Header } from "./rail/Header.js";
import type { GitReply } from "../shared/git.js";
import { usePrRows } from "./state/prs.js";
import { ControlsContext, type Controls } from "./stream/ComposerMenus.js";
import { signIn } from "./state/auth.js";
import { signingIn, useKisoPages } from "./state/kisopages.js";
import { watchNotices } from "./state/notify.js";
import { launchParams, openSession, type Session } from "./state/store.js";
import { slotOf, workCache } from "./state/workcache.js";
import { askFolder, useBrowser, workFolders } from "./state/folders.js";
import { useRenames } from "./state/renames.js";
import { answerCard, answerHeld, fetchEnv, fetchHistory, newWorkId, refTitle, sessionsUrl, type Target } from "./state/works.js";
import { Lead } from "./stream/Lead.js";
import { Unreadable } from "./stream/Unreadable.js";
import { CardsContext, type CardsHost } from "./stream/SessionCard.js";
import { isAsking } from "./stream/AskCard.js";
import { ago, t } from "./i18n/index.js";
import { back as stepBack, closeOver, isPhone, onPhone, placeOf, reloaded, useSheet, useSteps } from "./state/phone.js";
import { isNarrow, onNarrow, sideSave, sideSaved } from "./state/width.js";
import type { HistoryReply, WorkRow } from "../shared/history.js";
import type { ContextParts, EnvReply, SettingsReply } from "../shared/settings.js";

// read once, when the page loads: the address fragment can be read only once
const launch = launchParams();
const was = reloaded(); // a phone's page reloaded: where it was
const POLL_MS = 3_000;
const NO_SUBSCRIPTION = (): (() => void) => () => undefined;
const NO_VERSION = (): number => 0;

/**
 * The window: the sidebar (open at first, closed in a narrow window; opening pushes the Work to the
 * right), the Work in view or Settings. A Work is opened as a session on its
 * folder's routes; opening another closes the stream of the one before.
 */
export function App(): ReactNode {
	// null while the page trades its connect code; false: no session (the page shows one line, "run kiso web")
	const [signedIn, setSignedIn] = useState<boolean | null>(null);
	useEffect(() => void signIn(launch.code).then(setSignedIn), []);
	// open at first unless the person closed it; a narrow window starts closed; a phone starts on its list, unless a link or a reload says otherwise
	const [open, setOpen] = useState(() => (isPhone() ? (was === null ? launch.sessionId === null : was.at === "list" || (was.at === "settings" && was.page === "")) : !isNarrow() && sideSaved()));
	const narrow = useSyncExternalStore(onNarrow, isNarrow);
	const phone = useSyncExternalStore(onPhone, isPhone);
	const [browsing, browse] = useBrowser();
	const [view, setView] = useState<"work" | "settings">(was?.at === "settings" ? "settings" : "work");
	const [page, setPage] = useState<SettingsPage>(was?.at === "settings" && was.page !== "" ? (was.page as SettingsPage) : "general");
	const [target, setTarget] = useState<Target>(() => (was?.at === "work" ? { key: was.key, sessionId: was.id } : { key: null, sessionId: launch.sessionId ?? newWorkId() }));
	const [opened, setOpened] = useState<{ readonly target: Target; readonly session: Session } | null>(null);
	const session = opened !== null && opened.target === target ? opened.session : null;
	const [history, setHistory] = useState<HistoryReply | null>(null);
	const [env, setEnv] = useState<EnvReply | null>(null);
	// each Work's own right side (finding #55, see state/sides.ts): its Workbench and its rail; no window width closes the rail
	const slot = slotOf(target.key, target.sessionId);
	const [sides, setSides] = useState<Sides>(new Map());
	const side = sideOf(sides, slot, narrow);
	const setSide = useCallback((change: (s: Side) => Side) => setSides((m) => withSide(m, slot, isNarrow(), change)), [slot]);
	const [settings, setSettings] = useState<SettingsReply | null>(null);
	const [settingsBump, setSettingsBump] = useState(0);
	// an approval a system notification pointed at: its card is scrolled to and focused once the Work shows it
	const [focusDecision, setFocusDecision] = useState<string | null>(null);
	// narrow: both float closed when the window gets narrow and when another Work is opened; a tap on the veil closes the one open
	const seen = useRef(isPhone() ? target : null); // a page that opens on a phone keeps its list; one that becomes a phone shows its Work
	useEffect(() => void (narrow && !(phone && seen.current === target) && ((seen.current = target), setOpen(false), setSide(railShut))), [narrow, target]);

	useEffect(() => {
		if (signedIn !== true) return;
		// the Work's state is kept when it is left (a few Works, see workcache.ts); only the Work shown holds a stream
		const next = workCache.acquire(slot, () => openSession({ baseUrl: sessionsUrl(location.origin, target.key), sessionId: target.sessionId, key: target.key, onRefused: () => setSignedIn(false) }));
		next.attach();
		(window as unknown as { __kiso?: Session; __works?: typeof workCache }).__kiso = next; // read by the proof scripts through the debugging port
		(window as unknown as { __works?: typeof workCache }).__works = workCache;
		setOpened({ target, session: next });
		return () => (next.detach(), workCache.release(slot));
	}, [target, signedIn]);

	const refresh = useCallback(
		(fresh?: string) => {
			void fetchHistory(fresh).then(setHistory, () => undefined);
		},
		[],
	);
	// the history is read while the sidebar is open and, as its key says what is new in it, while it is shut, but less often; a phone shut has no such key
	useEffect(() => {
		if (signedIn !== true || (phone && !open && history?.scanning === false)) return;
		const timer = setInterval(() => refresh(), open || history?.scanning !== false ? POLL_MS : 3 * POLL_MS);
		if (history === null || open) refresh();
		return () => clearInterval(timer);
	}, [open, phone, history === null || history.scanning, refresh, signedIn]);
	// a Work that is not in the history yet (its first request just went out) is read fresh once it has an answer
	const version = useSyncExternalStore(session?.subscribe ?? NO_SUBSCRIPTION, session?.version ?? NO_VERSION);
	const shown = history?.works.some((w) => w.id === target.sessionId) ?? false;
	const started = (session?.state.turns.length ?? 0) > 0;
	// the rail's Changes from git and the Context parts: read when the Work or its settings change and when a run ends; a pull
	// request whose checks are still running is read again every 20 s
	// kept with the folder it was read in, so one folder's changes are never shown, or opened, as another's
	const [gitRead, setGitRead] = useState<{ readonly key: string | null; readonly git: GitReply | null } | null>(null);
	const git = gitRead?.key === target.key ? gitRead.git : null;
	const folder = useRef(target.key); folder.current = target.key;
	const prs = usePrRows(target.key, target.sessionId, git);
	const [parts, setParts] = useState<ContextParts | null>(null);
	const [dialog, setDialog] = useState<"commit" | "pr" | null>(null);
	const [sheet, setSheet] = useSheetRequests(); // the "Add a model" sheet, opened from the home line, a card or Settings
	const refreshGit = useCallback(() => fetchGit(target.key).catch(() => null).then((git) => void (folder.current === target.key && setGitRead({ key: target.key, git }))), [target.key]);
	const lastPhase = session?.state.turns.at(-1)?.phase ?? null;
	const turns = session?.state.turns.length ?? 0;
	useEffect(() => {
		if (signedIn !== true || view !== "work") return;
		void refreshGit();
		void fetchContext(target.key, target.sessionId).then(setParts, () => setParts(null));
	}, [target, view, signedIn, settingsBump, settings, lastPhase, turns, refreshGit]);
	const pending = git?.pr != null && git.pr.state === "OPEN" && git.pr.checks.done < git.pr.checks.total;
	useEffect(() => {
		if (!pending) return;
		const timer = setInterval(() => void refreshGit(), 20_000);
		return () => clearInterval(timer);
	}, [pending, refreshGit]);
	const prOfRow = useCallback((row: WorkRow) => fetchGit(row.key === history?.current.key ? null : row.key).then((g) => (g.pr !== null && g.pr.state === "OPEN" ? { number: g.pr.number, url: g.pr.url } : null)), [history?.current.key]);
	const prDraft = useCallback(() => fetchPrDraft(target.key), [target.key]);
	useEffect(() => {
		if (started && !shown && history !== null) refresh(target.key ?? history.current.key);
	}, [started, shown, version, target, history === null, refresh]);
	useEffect(() => {
		if (view === "work" && signedIn === true) void fetchEnv(target.key, target.sessionId).then(setEnv, () => undefined);
	}, [target, view, settingsBump, signedIn, lastPhase]);
	const railOn = started && view === "work";
	// an open Workbench takes the rail's place; closing it gives the rail back
	const railOpen = railOn && side.rail && (phone || !side.open); // a phone's sheet stays under the panel it opened, and back gives it again
	const [lightbox, setLightbox] = useState<string | null>(null);
	const closeLightbox = useCallback(() => setLightbox(null), []);
	// a phone: each page is a step in the browser's history, and so is what lies over one, so back goes one step (state/phone.ts)
	useSteps(phone && signedIn === true, placeOf(open, view, page, target), (to, shut) => {
		if (shut.includes(0)) (closeOver(), setSheet(null), setLightbox(null), setDialog(null), browsing?.done(null));
		if (shut.includes(1)) setSide(hidden);
		if (shut.includes(2)) setSide(railShut);
		setView(to.at === "settings" ? "settings" : "work");
		setOpen(to.at === "list" || (to.at === "settings" && to.page === ""));
		if (to.at === "settings" && to.page !== "") setPage(to.page as SettingsPage);
		if (to.at === "work") setTarget((at) => (at.key === to.key && at.sessionId === to.id ? at : (seen.current = { key: to.key, sessionId: to.id })));
	});
	useSheet(phone && railOpen && !side.open, () => setSide(railShut));
	const up = (): void => stepBack(() => (open ? setView("work") : setOpen(true))); // a phone's back key: the step under this one
	// the composer's pills: this Work's tier, model and effort, changed for this Work only (its folder's key, so its own space rebuilds it)
	const controls = useMemo<Controls>(
		() => ({
			settings,
			setTier: (mode) => saveSettings({ mode, session: target.sessionId }, target.key).then((r) => (setSettings(r), setSettingsBump((n) => n + 1))),
			setModel: (patch) => saveSettings({ ...patch, session: target.sessionId }, target.key).then((r) => setSettings(r)),
			atFiles: () => fetchAtFiles(target.key, target.sessionId).then((r) => r.files),
			envVersion: settingsBump,
			folders: workFolders(target.key, target.sessionId, () => setSettingsBump((n) => n + 1)),
			reread: () => setSettingsBump((n) => n + 1),
		}),
		[settings, target, settingsBump],
	);
	const openTab = useCallback((what: What): void => setSide(openedTab(what)), [setSide]);
	useEffect(() => {
		if (view === "work" && signedIn === true) void fetchSettings(target.sessionId).then(setSettings, () => undefined);
	}, [target, view, settingsBump, signedIn]);
	const currentKey = history?.current.key ?? null;
	/** Open a Work (a fresh one, or an existing one) in whichever folder it belongs to. */
	const goTo = useCallback(
		(key: string, sessionId: string): void => {
			setView("work");
			setTarget({ key: key === currentKey ? null : key, sessionId });
		},
		[currentKey],
	);
	const openFolder = useCallback(
		(path: string): void => {
			void chooseFolder(path).then((r) => goTo(r.key, newWorkId()), () => undefined);
		},
		[goTo],
	);
	const pick = useCallback((): void => void (document.documentElement.dataset["lights"] === undefined ? browse(false) : askFolder(false)).then((path) => path !== null && openFolder(path)), [browse, openFolder]);
	// ⌘K: another folder; in the desktop app, the Workbench's keys (panels/context.ts)
	useEffect(() => {
		const onKey = (e: KeyboardEvent): void => {
			const what = view === "work" ? keyed(e) : null;
			if (what !== null) (e.preventDefault(), openTab(what));
			if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
				e.preventDefault();
				pick();
			}
		};
		addEventListener("keydown", onKey);
		return () => removeEventListener("keydown", onKey);
	}, [pick, view, openTab]);
	// a click on a browser notification: that Work, at that approval
	useEffect(() => {
		if (signedIn !== true) return;
		const open = (w: OpenWork): void => {
			goTo(w.key, w.sessionId);
			setFocusDecision(w.decisionId ?? null);
		};
		(window as unknown as { __kisoOpenWork?: (w: OpenWork) => void }).__kisoOpenWork = open; // the same entry, for the proof scripts
		return watchNotices(open, () => setSignedIn(false));
	}, [goTo, signedIn]);
	// where the person is, so the host can tell an approval that waits in front of them from one that waits out of sight
	useEffect(() => {
		if (signedIn !== true) return;
		const report = (open = false): void => void sendPresence(target.key, target.sessionId, document.hasFocus() && document.visibilityState === "visible", open).then((r) => r.read === true && refresh(), () => undefined);
		// opening a Work in sight reads it, though the window may not have the focus (a click on a row that did not take it)
		report(document.visibilityState === "visible");
		const again = (): void => report();
		const timer = setInterval(again, 5_000);
		for (const type of ["focus", "blur", "visibilitychange"]) addEventListener(type, again);
		return () => {
			clearInterval(timer);
			for (const type of ["focus", "blur", "visibilitychange"]) removeEventListener(type, again);
		};
	}, [target, signedIn]);
	const [activeKey, ownPages] = [target.key ?? history?.current.key ?? "", useKisoPages(target.sessionId)]; // ownPages: one it waits on for a sign-in waits
	// the Work on the page knows its own state first (once it has read it and its log: before that a live run looks idle): its row follows the run's end at once, the host's list catches up on the next read
	const liveNow = session !== null && isLive(session.state);
	const ownState = !liveNow ? "idle" : signingIn(ownPages) || (session.state.snapshot?.pendingApprovals.length ?? 0) > 0 || isAsking(session.state.turns) || (session.state.turns.at(-1)?.items ?? []).some((i) => i.kind === "ask" && i.decision === "open") || session.state.turns.at(-1)?.wait?.held != null ? "waiting" : "running"; // an approval drawn in the stream waits on the person even before the snapshot is read again
	useEffect(() => {
		if (signedIn === true && (!liveNow || !(history?.works ?? []).some((w) => w.id === target.sessionId))) refresh(liveNow ? activeKey : undefined); // a new Work's first run: its row now, not at the next poll
	}, [liveNow, signedIn, refresh]);
	const [gone, setGone] = useState<ReadonlySet<string>>(new Set());
	const markGone = (row: WorkRow, on: boolean): void => setGone((s) => new Set(on ? [...s, `${row.key}\n${row.id}`] : [...s].filter((g) => g !== `${row.key}\n${row.id}`)));
	const [named, rename] = useRenames(history?.works ?? []);
	const rows: readonly WorkRow[] = (history?.works ?? []).filter((w) => !gone.has(`${w.key}\n${w.id}`)).map((w): WorkRow => (named[w.id] === undefined ? w : { ...w, title: named[w.id]! })).map((w) => (w.id === target.sessionId && w.key === activeKey && session?.current() === true ? (({ unread: _, ...rest }) => ({ ...rest, state: ownState === "idle" && w.state === "waiting" ? "waiting" : ownState }))(w) : w));
	// the header: the Work's name (a rename shows at once, the listing catches up), else its first request (the folder and branch are in the overview)
	const row = rows.find((w) => w.id === target.sessionId && w.key === activeKey);
	const title = named[target.sessionId] ?? row?.title ?? session?.state.turns[0]?.user.split("\n")[0] ?? "";
	// a name shows at once; a cleared one waits for the listing, which reads names live, to give back the first-request title
	// a row's folder key as the routes take it (null: the folder in use), and the listing read again for that folder
	const keyOf = (row: WorkRow): string | null => (row.key === history?.current.key ? null : row.key);
	const reread = (key: string | undefined): Promise<void> => fetchHistory(key).then(setHistory, () => undefined);
	const renameRow = (key: string | null, id: string, name: string): Promise<void> => rename(id, name, () => renameWork(key, id, name)).then(() => reread(key ?? history?.current.key));
	const onRename = (name: string): Promise<void> => renameRow(target.key, target.sessionId, name);
	const header =
		railOn && session !== null ? (
			<Header work={target.sessionId} title={title} onRename={onRename} sub={phone ? [env?.folder, git?.branch ?? env?.branch].filter(Boolean).join(" · ") : undefined}>
				<button className={`railtoggle${railOpen ? " on" : ""}`} onClick={() => (narrow && setOpen(false), setSide(railKey))} aria-label={t.overview} aria-pressed={railOpen} data-act="rail">
					<Overview />
				</button>
				<button className={`morebtn${(phone ? railOpen : side.open) ? " on" : ""}`} onClick={() => setSide(phone ? railKey : toggled)} aria-label={t.workbench} title={t.workbench} aria-pressed={phone ? railOpen : side.open} data-act="workbench">
					{phone ? <I.grid /> : <SidebarIcon />}
				</button>
			</Header>
		) : null;
	// fork: the new Work opens at once; a refusal is said in the Work it was asked in
	const [forkError, setForkError] = useState<string | null>(null);
	useEffect(() => setForkError(null), [target]);
	const onFork = useCallback(
		(atSeq: number) =>
			void forkWork(target.key, target.sessionId, atSeq).then(
				(r) => {
					setTarget({ key: target.key, sessionId: r.id });
					void fetchHistory(target.key ?? history?.current.key).then(setHistory, () => undefined);
				},
				(e: Error) => setForkError(e.message),
			),
		[target, history?.current.key],
	);
	const lead = <Lead env={env} rows={rows} activeKey={activeKey} forkError={forkError} open={(id) => setTarget({ key: target.key, sessionId: id })} />;
	// ADR-0062: the cards this Work's start_session calls drew, and their answers
	const cardsHost: CardsHost = {
		cards: env?.cards ?? {},
		titleOf: (id) => rows.find((w) => w.id === id && w.key === activeKey)?.title, nameOf: (to) => refTitle(rows, to),
		open: (id, key) => setTarget({ key: key === undefined ? target.key : key === history?.current.key ? null : key, sessionId: id }),
		refresh: () => void fetchEnv(target.key, target.sessionId).then(setEnv, () => undefined),
		inbox: env?.inbox ?? [], release: async (messageId, action) => (await answerHeld(target.key, target.sessionId, messageId, action), void fetchEnv(target.key, target.sessionId).then(setEnv, () => undefined)),
		answer: async (callId, action) => {
			const id = await answerCard(target.key, target.sessionId, callId, action);
			void fetchEnv(target.key, target.sessionId).then(setEnv, () => undefined);
			void fetchHistory(target.key ?? history?.current.key).then(setHistory, () => undefined);
			if (id !== undefined) setTarget({ key: target.key, sessionId: id });
		},
	};
	const openWork = (row: WorkRow): void => {
		setView("work");
		setTarget({ key: row.key === history?.current.key ? null : row.key, sessionId: row.id });
	};
	if (signedIn === false) return <div className="signedout" data-kind="signedout">{/^(127\.0\.0\.1|localhost)$/.test(location.hostname) ? t.signedOut : t.signedOutAway}</div>;
	return (
		<OpenContext.Provider value={openTab}>
		<LightboxContext.Provider value={setLightbox}>
		<ControlsContext.Provider value={controls}>
		<div className="win" onClick={(e) => { if (narrow && e.target === e.currentTarget) (setOpen(false), setSide(railShut)); }} data-side={open ? "1" : "0"} data-rail={railOpen ? "1" : "0"} data-panel={railOn && side.open ? side.width : "closed"}>
			{browsing !== null ? <Folders add={browsing.add} onChoose={browsing.done} onClose={() => browsing.done(null)} /> : null}
			<button className="sidetoggle" onClick={() => (phone ? up() : (narrow && !open && setSide(railShut), narrow || sideSave(!open), setOpen(!open)))} aria-label={phone ? t.back : open ? t.closeSidebar : t.openSidebar} data-act="sidebar">
				{phone ? <I.back /> : <><SidebarIcon />{open ? null : newsOf(rows.filter((w) => w !== row))}</>}
			</button>
			<Edge which="side" />
			<Sidebar
				works={rows}
				active={{ key: activeKey, id: target.sessionId }}
				settings={view === "settings" ? <SettingsNav page={page} onPage={(p) => (setPage(p), narrow && setOpen(false))} onBack={() => (phone ? up() : (setView("work"), narrow || setOpen(sideSaved())))} shown={open ? 1 : 0} /> : null}
				onOpen={openWork} terms={(row) => runningIn(slotOf(keyOf(row), row.id))}
				onAct={(row, act) => {
					const gone = act === "delete-tree" ? subtree(rows, row) : act === "delete" ? [row] : []; gone.forEach((w) => markGone(w, true));
					return actOnWork(keyOf(row), row.id, act).then(() => (gone.forEach((w) => workCache.drop(slotOf(keyOf(w), w.id))), (gone.forEach((w) => endTermsOf(slotOf(keyOf(w), w.id))), setSides((m) => dropSides(m, gone.map((w) => slotOf(keyOf(w), w.id))))), gone.some((w) => w.id === target.sessionId) && setTarget({ key: null, sessionId: newWorkId() }), reread(row.key)), (e: Error) => (gone.forEach((w) => markGone(w, false)), Promise.reject(e)));
				}}
				onRename={(row, name) => renameRow(keyOf(row), row.id, name)}
				onLinkPr={(row, pr) => linkPr(keyOf(row), row.id, pr).then(() => reread(row.key))}
				onFork={(row) =>
					void forkWork(keyOf(row), row.id).then(
						(r) => {
							setView("work");
							setTarget({ key: keyOf(row), sessionId: r.id });
							void reread(row.key);
						},
						(e: Error) => setForkError(e.message),
					)
				}
				prOf={prOfRow}
				phone={phone ? { session } : undefined}
				onNew={() => {
					setView("work");
					setTarget({ key: null, sessionId: newWorkId() });
				}}
				onNewIn={(key) => goTo(key, newWorkId())}
				onSettings={() => (view !== "settings" && setPage("general"), setView("settings"), setOpen(true))} // its three pages are in the sidebar; the choice to keep it closed comes back with Back
			/>
			<main className="main">{signedIn === true ? <VersionLine /> : null}
				{view === "settings" ? (
					<Settings page={page} bump={settingsBump} />
				) : (
					<div className="work">
						<div className="chat">{header}{row?.unreadable !== undefined ? <Unreadable log={row.unreadable} /> : session === null ? <div className="scroll"><div className="col"><Loading /></div></div> : <RootContext.Provider value={env?.root ?? ""}><KeyContext.Provider value={target.key}><WorkContext.Provider value={target.sessionId}><ForkContext.Provider value={onFork}><CardsContext.Provider value={cardsHost}><WorkView
								key={`${target.key ?? ""}/${target.sessionId}`}
								session={session}
								auto={launch.auto}
								home={{
									tray: <Where env={env} onOpen={openFolder} />,
									where: <Where env={env} at={{ key: target.key, session: target.sessionId }} />,
									update: <UpdatePill />,
									used: (row?.runs ?? 0) > 0,
								}}
								focusDecision={focusDecision}
								onFocused={() => setFocusDecision(null)}
								lead={lead}
							/></CardsContext.Provider></ForkContext.Provider></WorkContext.Provider></KeyContext.Provider></RootContext.Provider>}</div>
						{railOn && session !== null ? <Bench key={slot} open={side.open} wide={side.width === "full"} sidebar={open}>
							<Workbench
								side={side}
								state={session.state}
								wkey={target.key}
								sessionId={target.sessionId}
								sidebarOpen={open}
								git={git} onDialog={setDialog}
								onGit={refreshGit}
								onSide={setSide}
								onShown={() => (narrow ? setSide(hidden) : side.width === "full" && setSide(widened))}
								onFull={() => setSide(widened)}
								onClose={() => setSide(hidden)} onStop={() => void session.abort()} onStopTask={(id) => stopTask(target.key, target.sessionId, id)}
							/>
						</Bench> : null}
					</div>
				)}
			</main>
			{railOn && session !== null ? <Rail state={session.state} env={env} session={target.sessionId} where={target.key} onEnvChanged={() => setSettingsBump((n) => n + 1)} git={git} prs={prs} parts={parts} onCompactAt={(compactAt) => saveSettings({ compactAt, session: target.sessionId }, target.key).then(setSettings)} onDialog={setDialog} onStopTask={(id) => stopTask(target.key, target.sessionId, id)} /> : null}
			{sheet !== null ? <ModelSheet settings={settings} name={sheet.name} onSaved={(s) => (setSettings(s), setSettingsBump((n) => n + 1))} onClose={() => setSheet(null)} /> : null}
			{dialog === "commit" && git?.branch != null ? (
				<CommitDialog
					branch={git.branch}
					files={git.uncommitted.filter((f) => f.dirty)}
					draft={(session?.state.turns.at(-1)?.user ?? "").split("\n")[0]!.slice(0, 72)}
					onCommit={(message, paths) => postCommit(target.key, message, paths).then(() => (setDialog(null), refreshGit()))}
					onCancel={() => setDialog(null)}
				/>
			) : null}
			{dialog === "pr" && git?.branch != null && git.base !== null ? (
				<PrDialog branch={git.branch} base={git.base} ahead={git.ahead} draft={prDraft} onCreate={(title, body) => postPr(target.key, title, body, target.sessionId).then(() => (setDialog(null), refreshGit()))} onCancel={() => setDialog(null)} />
			) : null}
			{lightbox !== null ? (
				<KeyContext.Provider value={target.key}>
					<Lightbox focus={lightbox} onClose={closeLightbox} />
				</KeyContext.Provider>
			) : null}
		</div>
		</ControlsContext.Provider>
		</LightboxContext.Provider>
		</OpenContext.Provider>
	);
}
