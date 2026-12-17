import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { fmt, t } from "../i18n/index.js";
import { byFolder, groupWorks, type FolderGroup } from "../state/works.js";
import type { WorkRow } from "../../shared/history.js";
import { breathe } from "../stream/beat.js"; import { Chevron, Gear, I, Mark, Plus, PullRequest } from "../stream/Icons.js";
import { Dialog } from "../rail/GitDialogs.js";
import { byPerson } from "../rail/blur.js";
import { SideMenu, viewRead, VIEW, type View } from "./SideMenu.js";
import { useRowTip } from "./RowTip.js";

export type WorkAct = "pin" | "unpin" | "archive" | "unarchive" | "delete" | "delete-tree";

interface Props {
	readonly works: readonly WorkRow[];
	/** the open Work: row identity is the folder's key (null: the folder in use) and the session id */
	readonly active: { readonly key: string; readonly id: string } | null;
	/** the sidebar of Settings, while it is open: this one waits under it as it was left */
	readonly settings: ReactNode;
	readonly onOpen: (row: WorkRow) => void;
	readonly onNew: () => void;
	/** a new task in that folder (a folder row's compose button) */
	readonly onNewIn: (key: string) => void;
	readonly onSettings: () => void;
	/** a row's menu: each refusal comes back in words */
	readonly onAct: (row: WorkRow, act: WorkAct) => Promise<void>;
	readonly onRename: (row: WorkRow, name: string) => Promise<void>;
	readonly onFork: (row: WorkRow) => void;
	/** link the row's Work to a pull request (a URL or a number), or unlink it (null) */
	readonly onLinkPr: (row: WorkRow, pr: string | null) => Promise<void>;
	/** the open pull request of the row's folder branch, read when its menu opens */
	readonly prOf: (row: WorkRow) => Promise<{ readonly number: number; readonly url: string } | null>;
}

const svg = (d: ReactNode): ReactNode => (
	<svg className="ico" viewBox="0 0 24 24">
		{d}
	</svg>
);
/** The menu's items in order, each with its key (pressed while the menu is open); null draws a line. */
const KEYS = { pr: "G", link: "L", unlink: "L", pin: "P", unpin: "P", rename: "R", fork: "F", archive: "A", unarchive: "A", delete: "D" } as const;
type Pick = keyof typeof KEYS;

/** A row's ⋯ menu, laid over the window at the key (the list scrolls, the menu does not clip): a click away or Esc closes it, a
 *  letter picks. */
function WorkMenu({ row, at, onClose, onPick, prOf }: { readonly row: WorkRow; readonly at: DOMRect; readonly onClose: () => void; readonly onPick: (what: Pick, pr?: string) => void; readonly prOf: Props["prOf"] }): ReactNode {
	const box = useRef<HTMLDivElement>(null);
	const [pr, setPr] = useState<{ readonly number: number; readonly url: string } | null>(null);
	// the Work's own PR first; else its folder branch's open one, read when the menu opens
	useEffect(() => void (row.pr === undefined && prOf(row).then(setPr, () => undefined)), [row, prOf]);
	const shown = row.pr ?? pr;
	const items: (readonly [Pick, string, boolean?] | null)[] = [
		...(shown !== null ? [["pr", fmt(t.openPr, { n: shown.number })] as const] : []),
		row.pr !== undefined ? ["unlink", fmt(t.unlinkPr, { n: row.pr.number })] : ["link", t.linkPr],
		null,
		row.pinned !== undefined ? ["unpin", t.unpin] : ["pin", t.pin],
		["rename", t.rename],
		...(row.runs > 0 ? [["fork", t.fork] as const] : []),
		null,
		row.archived === true ? ["unarchive", t.unarchive] : ["archive", t.archive],
		["delete", t.deleteWork, true],
	];
	useEffect(() => {
		const away = (e: MouseEvent): void => void (box.current?.contains(e.target as Node) === false && onClose());
		const key = (e: KeyboardEvent): void => {
			if (e.key === "Escape") return onClose();
			const hit = e.metaKey || e.ctrlKey || e.altKey ? undefined : items.find((it) => it !== null && KEYS[it[0]] === e.key.toUpperCase());
			if (hit) (e.preventDefault(), onPick(hit[0], shown?.url));
		};
		addEventListener("mousedown", away);
		addEventListener("keydown", key);
		return () => (removeEventListener("mousedown", away), removeEventListener("keydown", key));
	});
	return (
		<div ref={box} className="menu smenu" data-kind="work-menu" style={{ top: Math.min(at.bottom + 2, innerHeight - 290), left: at.right - 34 }}>
			{items.map((it, i) =>
				it === null ? (
					<div key={i} className="sep" />
				) : (
					<button key={it[0]} className={it[2] === true ? "danger" : ""} data-menu-act={it[0]} onClick={() => onPick(it[0], shown?.url)}>
						{it[1]}
						<kbd>{KEYS[it[0]]}</kbd>
					</button>
				),
			)}
		</div>
	);
}

/** A Work and every session nested under it, its folder only (what "Delete all" removes; the host counts the same way). */
export const subtree = (rows: readonly WorkRow[], row: WorkRow): readonly WorkRow[] => {
	const out = [row];
	for (let i = 0; i < out.length; i++) for (const w of rows) if (w.key === row.key && w.parent === out[i]!.id && !out.includes(w)) out.push(w);
	return out;
};
/** A nested session (a fork, under the row it came from) when its parent is among these rows and it is not pinned. */
const childIn = (rows: readonly WorkRow[], row: WorkRow): boolean => row.parent !== undefined && row.pinned === undefined && rows.some((w) => w.key === row.key && w.id === row.parent);
/** A folder shows five Works (each with its nested sessions), then "Show N more"; the sidebar twelve folders, then "N more folders". */
const PER_FOLDER = 5;
const FOLDERS = 12;
const RECENT_MS = 3 * 86_400_000;

/** Which groups (and which rows' nested sessions) are folded, kept per browser (a convenience: it reads back empty when storage is
 *  not there). */
const FOLDS = "kiso.web.folds";
const KID_FOLDS = "kiso.web.kid-folds";
/** a folder row's fold, set by the person (true: open); unset, a folder is open when it holds the open Work or one from the last three days */
const FOLDER_FOLDS = "kiso.web.folder-folds";
const foldsRead = (key = FOLDS): string[] => {
	try {
		return JSON.parse(localStorage.getItem(key) ?? "[]") as string[];
	} catch {
		return [];
	}
};

/** What a row's dot says, by what the person should do: needs you (amber) > working (the ring) > finished unread (blue) > nothing. */
type Dot = "waiting" | "running" | "unread" | "idle";
const RANK: Readonly<Record<Dot, number>> = { waiting: 3, running: 2, unread: 1, idle: 0 };
const stateOf = (row: WorkRow): Dot => (row.state === "idle" && row.unread === true ? "unread" : row.state);
const dotOf = (row: WorkRow): ReactNode => {
	const state = stateOf(row);
	return state === "running" ? <span ref={breathe} className="dot run" title={t.runningNow} /> : state === "waiting" ? <span className="dot amber" title={t.waitingForYou} /> : state === "unread" ? <span className="dot blue" title={t.unreadNow} data-dot="unread" /> : null;
};

/** The history: pinned first, then Recents; a row's ⋯ menu; the Archived line; Settings at the foot. */
export function Sidebar({ works, active, settings, onOpen, onNew, onNewIn, onSettings, onAct, onRename, onFork, onLinkPr, prOf }: Props): ReactNode {
	const [menu, setMenu] = useState<{ readonly row: WorkRow; readonly at: DOMRect } | null>(null);
	const [renaming, setRenaming] = useState<WorkRow | null>(null);
	const renamingNow = useRef<WorkRow | null>(null);
	useLayoutEffect(() => void (renaming !== null && (box.current?.focus(), box.current?.select())), [renaming]);
	const [draft, setDraft] = useState("");
	const [deleting, setDeleting] = useState<WorkRow | null>(null);
	const nestedN = deleting === null ? 0 : subtree(works, deleting).length - 1;
	const [linking, setLinking] = useState<WorkRow | null>(null);
	const [prDraft, setPrDraft] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [showArchived, setShowArchived] = useState(false);
	const [folds, setFolds] = useState<readonly string[]>(foldsRead);
	const fold = (label: string): void => {
		const next = folds.includes(label) ? folds.filter((f) => f !== label) : [...folds, label];
		setFolds(next);
		try {
			localStorage.setItem(FOLDS, JSON.stringify(next));
		} catch {}
	};
	const [view, setView] = useState(viewRead);
	const [sideMenu, setSideMenu] = useState<DOMRect | null>(null);
	const rowTip = useRowTip();
	const pickView = (next: View): void => {
		setView(next);
		setSideMenu(null);
		try {
			localStorage.setItem(VIEW, JSON.stringify(next));
		} catch {}
	};
	const [folderFolds, setFolderFolds] = useState<Readonly<Record<string, boolean>>>(() => {
		try {
			return JSON.parse(localStorage.getItem(FOLDER_FOLDS) ?? "{}") as Record<string, boolean>;
		} catch {
			return {};
		}
	});
	const openOf = (g: FolderGroup): boolean => folderFolds[g.key] ?? (g.key === active?.key || g.works.some((w) => Date.now() - w.updatedAt < RECENT_MS));
	const foldFolder = (g: FolderGroup): void => {
		const next = { ...folderFolds, [g.key]: !openOf(g) };
		setFolderFolds(next);
		try {
			localStorage.setItem(FOLDER_FOLDS, JSON.stringify(next));
		} catch {}
	};
	// "Show N more" and "N more folders" hold for this page only
	const [more, setMore] = useState<readonly string[]>([]);
	const [allFolders, setAllFolders] = useState(false);
	const box = useRef<HTMLInputElement>(null);
	const same = (a: WorkRow | null, b: WorkRow): boolean => a !== null && a.key === b.key && a.id === b.id;
	const act = (row: WorkRow, what: WorkAct): void => void onAct(row, what).then(() => setError(null), (e: Error) => setError(e.message));
	const pick = (row: WorkRow, what: Pick, pr?: string): void => {
		setMenu(null);
		if (what === "rename") {
			setDraft(row.title);
			setRenaming((renamingNow.current = row));
		} else if (what === "fork") onFork(row);
		else if (what === "pr") open(pr, "_blank", "noopener");
		else if (what === "link") (setError(null), setPrDraft(""), setLinking(row));
		else if (what === "unlink") void onLinkPr(row, null).then(() => setError(null), (e: Error) => setError(e.message));
		else if (what === "delete") (setError(null), setDeleting(row));
		else act(row, what);
	};
	// Enter and a click away both save (once: the box is gone after the first); Esc leaves it as it was; a blur with nothing typed saves nothing
	const keep = (row: WorkRow, blur = false): void => {
		if (!same(renamingNow.current, row)) return;
		setRenaming((renamingNow.current = null));
		if (draft.trim() !== row.title && !(blur && draft.trim() === "")) void onRename(row, draft).catch((e: Error) => setError(e.message));
	};
	const [shutKids, setShutKids] = useState<readonly string[]>(() => foldsRead(KID_FOLDS));
	const foldKids = (row: WorkRow): void => {
		const id = `${row.key}/${row.id}`;
		const next = shutKids.includes(id) ? shutKids.filter((f) => f !== id) : [...shutKids, id];
		setShutKids(next);
		try {
			localStorage.setItem(KID_FOLDS, JSON.stringify(next));
		} catch {}
	};
	const rowOf = (row: WorkRow, className: string, nested: readonly WorkRow[] = []): ReactNode => {
		const shut = nested.length > 0 && shutKids.includes(`${row.key}/${row.id}`);
		// a folded parent shows the most urgent state of itself and what it folds
		const urgent = shut ? [row, ...nested].reduce((a, b) => (RANK[stateOf(b)] > RANK[stateOf(a)] ? b : a)) : row;
		return (
		<div key={`${row.key}/${row.id}`} className={`row${same(menu?.row ?? null, row) ? " menu-open" : ""}`} {...rowTip.row}>
			{same(renaming, row) ? (
				<div className={`item ${className}`}>
					<input
						ref={box}
						className="row-in"
						value={draft}
						maxLength={120}
						aria-label={t.renameWork}
						data-field="row-title-input"
						onChange={(e) => setDraft(e.target.value)}
						onKeyDown={(e) => {
							if (e.key === "Enter" && !e.nativeEvent.isComposing) keep(row);
							else if (e.key === "Escape") setRenaming((renamingNow.current = null));
						}}
						onBlur={() => (byPerson() ? keep(row, true) : box.current?.focus())}
					/>
				</div>
			) : (
				<button className={`item ${className}${active?.key === row.key && active.id === row.id ? " on" : ""}`} onClick={() => onOpen(row)} data-work={row.id} data-state={row.state}>
					<span className="tt">{row.unreadable !== undefined ? fmt(t.unreadable, { title: row.title }) : row.title === "" ? t.untitled : row.title}</span>
					{row.pr !== undefined ? (
						<span className="pr-ico" role="link" data-pr-state={row.pr.state?.toLowerCase() ?? "unknown"} title={`${fmt(t.prOf, { n: row.pr.number })}${row.pr.state === undefined ? "" : ` · ${t.prStates.split("|")[["OPEN", "MERGED", "CLOSED"].indexOf(row.pr.state)]}`}`} data-act="row-pr" onClick={(e) => (e.stopPropagation(), open(row.pr!.url, "_blank", "noopener"))}>
							<PullRequest />
						</span>
					) : null}
					{nested.length > 0 ? (
						<span className={`kid-fold${shut ? " shut" : ""}`} role="button" aria-label={t.foldNested} aria-expanded={!shut} data-act="fold-nested" onClick={(e) => (e.stopPropagation(), foldKids(row))}>
							<Chevron />
						</span>
					) : null}
					{dotOf(urgent)}
				</button>
			)}
			{same(renaming, row) ? null : (
				<button className="dots" aria-label={t.workMenu} data-act="work-menu" data-for={row.id} onClick={(e) => setMenu(same(menu?.row ?? null, row) ? null : { row, at: e.currentTarget.closest(".row")!.getBoundingClientRect() })}>
					{svg(<><circle cx="5.5" cy="12" r="1.2" /><circle cx="12" cy="12" r="1.2" /><circle cx="18.5" cy="12" r="1.2" /></>)}
				</button>
			)}
		</div>
		);
	};
	/** Under a folded row: how many sessions it folds, and how many of them finished unread; a click unfolds them. */
	const kidsLine = (row: WorkRow, nested: readonly WorkRow[]): ReactNode => {
		const unread = nested.filter((w) => stateOf(w) === "unread").length;
		return (
			<button key={`${row.key}/${row.id}/kids`} className="kids-line" onClick={() => foldKids(row)} data-act="unfold-nested">
				{nested.length === 1 ? t.nestedOne : fmt(t.nested, { n: nested.length })}
				{unread > 0 ? <em>{` · ${fmt(t.nUnread, { n: unread })}`}</em> : null}
			</button>
		);
	};
	const archived = works.filter((w) => w.archived === true);
	/** A group's rows: a nested session follows its top row, which folds them all. */
	const rowsOf = (rows: readonly WorkRow[]): ReactNode[] => {
		const isChild = (row: WorkRow): boolean => childIn(rows, row);
		const out: ReactNode[] = [];
		for (let i = 0; i < rows.length; i++) {
			const row = rows[i]!;
			if (isChild(row)) continue;
			let end = i + 1;
			while (end < rows.length && isChild(rows[end]!)) end++;
			const nested = rows.slice(i + 1, end);
			out.push(rowOf(row, "", nested));
			if (nested.length > 0 && shutKids.includes(`${row.key}/${row.id}`)) out.push(kidsLine(row, nested));
			else nested.forEach((kid, k) => out.push(rowOf(kid, k < nested.length - 1 ? "child more" : "child", [])));
		}
		return out;
	};
	/** Recents by folder: a folder row (it folds; on hover, a new task in it), then its Works one step in, newest first. */
	const foldersOf = (rows: readonly WorkRow[]): ReactNode[] => {
		const groups = byFolder(rows, view.sort);
		const shown = allFolders ? groups : groups.slice(0, FOLDERS);
		const out = shown.map((g) => {
			const open = openOf(g);
			const roots = g.works.filter((w) => !childIn(g.works, w));
			const cut = more.includes(g.key) || roots.length <= PER_FOLDER ? g.works : g.works.slice(0, g.works.indexOf(roots[PER_FOLDER]!));
			return (
				<div key={g.key} className="fgrp" data-folder={g.key}>
					<div className="row" {...rowTip.row}>
						<button className="frow" aria-expanded={open} data-act="fold-folder" onClick={() => foldFolder(g)}>
							{open ? <I.folderOpen /> : <I.folder />}
							<span className="tt">{g.folder}</span>
						</button>
						<button className="dots" aria-label={fmt(t.newIn, { folder: g.folder })} title={fmt(t.newIn, { folder: g.folder })} data-act="folder-new" onClick={() => onNewIn(g.key)}>
							<I.compose />
						</button>
					</div>
					{open ? (
						<div className="fin">
							{rowsOf(cut)}
							{cut.length < g.works.length ? (
								<button className="more-line" data-act="folder-more" onClick={() => setMore([...more, g.key])}>
									{fmt(t.showNMore, { n: roots.length - PER_FOLDER })}
								</button>
							) : null}
						</div>
					) : null}
				</div>
			);
		});
		return shown.length < groups.length
			? [...out, <button key="more-folders" className="more-line" data-act="more-folders" onClick={() => setAllFolders(true)}>{fmt(t.moreFolders, { n: groups.length - shown.length })}</button>]
			: out;
	};
	const listed = view.sort === "created" ? [...works].sort((a, b) => b.createdAt - a.createdAt) : works;
	return (
		<aside className="side" data-kind="sidebar">
			<div className="brand" data-kind="brand"><Mark size={24} /><span className="word">Kiso</span></div>{settings}
			<div className="side-in" inert={settings !== null}>
			<button className="newbtn" onClick={onNew} data-act="new">
				<Plus />
				{t.newTask}
			</button>
			<div className="hlist" {...rowTip.list}>
				{error !== null && deleting === null && linking === null ? <div className="side-err" data-kind="work-error">{error}</div> : null}
				{groupWorks(listed).map((group) => (
					<section key={group.label} className={folds.includes(group.label) ? "shut" : ""}>
						<div className="ghead">
							<button className="grp gh" onClick={() => fold(group.label)} aria-expanded={!folds.includes(group.label)} data-act="fold-group">
								{group.label}
								<Chevron />
							</button>
							{group.label === t.recents ? (
								<button className={`gmenu${sideMenu !== null ? " on" : ""}`} aria-label={t.sideMenu} data-act="side-menu" onClick={(e) => setSideMenu(sideMenu !== null ? null : e.currentTarget.parentElement!.getBoundingClientRect())}>
									{svg(<><circle cx="5.5" cy="12" r="1.2" /><circle cx="12" cy="12" r="1.2" /><circle cx="18.5" cy="12" r="1.2" /></>)}
								</button>
							) : null}
						</div>
						{folds.includes(group.label) ? null : group.label === t.recents && view.by === "folder" ? foldersOf(group.works) : rowsOf(group.works)}
					</section>
				))}
				{archived.length > 0 ? (
					<section>
						<button className="grp archived-h" onClick={() => setShowArchived(!showArchived)} aria-expanded={showArchived} data-act="archived">
							{fmt(t.archivedN, { n: archived.length })}
						</button>
						{showArchived ? archived.map((row) => rowOf(row, "")) : null}
					</section>
				) : null}
			</div>
			{sideMenu !== null ? <SideMenu at={sideMenu} view={view} onPick={pickView} onClose={() => setSideMenu(null)} /> : null}
			{menu !== null ? <WorkMenu row={menu.row} at={menu.at} onClose={() => setMenu(null)} onPick={(what, pr) => pick(menu.row, what, pr)} prOf={prOf} /> : null}
			{linking !== null ? (
				<Dialog
					kind="link-pr"
					title={fmt(t.linkPrTitle, { title: linking.title === "" ? t.untitled : linking.title })}
					sub={linking.folder}
					busy={busy}
					error={error}
					confirm={t.linkPrConfirm}
					onCancel={() => setLinking(null)}
					onConfirm={() => {
						setBusy(true);
						void onLinkPr(linking, prDraft).then(
							() => (setBusy(false), setLinking(null), setError(null)),
							(e: Error) => (setBusy(false), setError(e.message)),
						);
					}}
				>
					<input className="dlg-in" autoFocus value={prDraft} placeholder={t.linkPrHint} aria-label={t.linkPrHint} data-field="link-pr-input" onChange={(e) => setPrDraft(e.target.value)} />
				</Dialog>
			) : null}
			{deleting !== null ? (
				<Dialog
					kind="delete"
					title={nestedN > 0 ? t.deleteTreeTitle : fmt(t.deleteTitle, { title: deleting.title === "" ? t.untitled : deleting.title })}
					sub={deleting.folder}
					busy={busy}
					error={error}
					confirm={nestedN > 0 ? t.deleteThis : t.deleteConfirm}
					alt={nestedN > 0 ? { label: fmt(t.deleteAll, { n: nestedN + 1 }), onClick: () => (setDeleting(null), setError(null), void onAct(deleting, "delete-tree").catch((e: Error) => setError(e.message))) } : undefined}
					danger
					onCancel={() => setDeleting(null)}
					onConfirm={() => (setDeleting(null), setError(null), void onAct(deleting, "delete").catch((e: Error) => setError(e.message)))}
				>
					<p className="dlg-p" data-kind="delete-what">{nestedN > 0 ? fmt(nestedN === 1 ? t.deleteTreeWhatOne : t.deleteTreeWhat, { title: deleting.title === "" ? t.untitled : deleting.title, n: nestedN }) : fmt(t.deleteWhat, { runs: deleting.runs === 1 ? t.oneRun : fmt(t.nRuns, { n: deleting.runs }) })}</p>
				</Dialog>
			) : null}
			{/* the foot of the sidebar: Settings, one row (the Functions fold that held only it is gone, owner 2026-11-04) */}
			<div className="fn">
				<button className="fn-h" onClick={onSettings} data-act="settings">
					<Gear />
					{t.settings}
				</button>
			</div>
			</div>
			{rowTip.tip}
		</aside>
	);
}
