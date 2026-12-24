import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { TreeEntry, TreeReply } from "../../shared/files.js";
import type { GitReply } from "../../shared/git.js";
import { fmt, t } from "../i18n/index.js";
import { fetchTree } from "../state/api.js";
import { fetchAtFiles } from "../state/desk.js";
import { changesOf } from "../state/panels.js";
import type { State } from "../state/model.js";
import type { Mode, What } from "../state/sides.js";
import { Chevron, I } from "../stream/Icons.js";
import { Open } from "./Open.js";

type FilesWhat = Extract<What, { kind: "files" }>;
type Mark = "A" | "M" | "D";

interface Props {
	readonly state: State;
	readonly wkey: string | null;
	readonly root: string | null;
	readonly git: GitReply | null;
	readonly what: FilesWhat;
	readonly onWhat: (what: FilesWhat) => void;
	readonly onShow: (path: string) => void;
}

/** below this width the tree and the file take turns */
const NARROW = 440;
const FOUND = 200;
/** each file's view and scroll place, for when the person comes back to it; kept for the page's life */
const kept = new Map<string, { readonly mode: Mode | null; readonly top: number }>();
const indent = (depth: number): { readonly paddingLeft: number } => ({ paddingLeft: 8 + 14 * Math.min(depth, 8) });
const why = (e: TreeEntry): string | null => (e.folded === true ? t.side.notListed : e.outside !== true ? null : e.kind === "link" ? t.side.outside : t.side.protectedFile);

/**
 * The folder's tree with one of its files beside it. A level is read when it is opened, never the whole tree; the tree and its marks are
 * read again when the run changes a file, with the folders and the scroll place kept. Marks: from git where there is a repository (A new,
 * M changed, D deleted, on its folder), else from the run; a folder with a change in it has a dot. The filter searches the list the
 * composer's @ reads, which leaves out what git ignores.
 */
export function Files({ state, wkey, root, git, what, onWhat, onShow }: Props): ReactNode {
	const box = useRef<HTMLDivElement>(null);
	const [levels, setLevels] = useState<ReadonlyMap<string, TreeReply | null>>(new Map());
	const [note, setNote] = useState<{ readonly path: string; readonly text: string } | null>(null);
	const [find, setFind] = useState("");
	const [all, setAll] = useState<{ readonly files: readonly string[]; readonly truncated: boolean } | null>(null);
	const [show, setShow] = useState<"tree" | "file">(what.path === null ? "tree" : "file");
	const open = new Set(["", ...what.open]);
	const marks = new Map<string, Mark>(git?.repo === true ? git.files.map((f) => [f.path, f.state === "new" ? "A" : f.state === "deleted" ? "D" : "M"]) : changesOf(state, root).map((c) => [c.path, c.created ? "A" : "M"]));
	const changed = [...marks.keys()];
	const sig = `${wkey} ${changed.join("\n")}`;
	const read = (dir: string): void => void fetchTree(wkey, dir).then((r) => setLevels((m) => new Map(m).set(dir, r)), () => setLevels((m) => new Map(m).set(dir, null)));
	// a level is read when it is opened; every open one again when the run changes the folder, keeping what is open and where it was
	const seen = useRef("");
	const opened = what.open.join("\n");
	useEffect(() => {
		const again = seen.current !== sig;
		seen.current = sig;
		// a shut folder is forgotten, so one changed while shut is read when it is opened again
		if (again) setLevels((m) => new Map([...m].filter(([dir]) => open.has(dir))));
		for (const dir of open) if (again || !levels.has(dir)) read(dir);
		if (again) setAll(null);
	}, [sig, opened]);
	useEffect(() => void (find !== "" && all === null && fetchAtFiles(wkey).then(setAll, () => setAll({ files: [], truncated: false }))), [find, all, wkey]);
	// the file in view has its place shown in the tree
	useEffect(() => void box.current?.querySelector(".ft .on")?.scrollIntoView({ block: "nearest" }), [what.path, levels]);
	// whenever another file comes into view (chosen here, or opened from the conversation), the last one's view and scroll place are
	// kept; back at a file: its view, and its scroll place once there is enough of it to scroll to
	const last = useRef({ path: what.path, mode: what.mode, top: 0 });
	useLayoutEffect(() => {
		const was = last.current;
		if (was.path === what.path) return void (was.mode = what.mode);
		if (was.path !== null) kept.set(`${wkey} ${was.path}`, { mode: was.mode, top: was.top });
		const back = what.path === null ? undefined : kept.get(`${wkey} ${what.path}`);
		last.current = { path: what.path, mode: what.mode ?? back?.mode ?? null, top: 0 };
		if (what.mode === null && back?.mode != null) onWhat({ ...what, mode: back.mode });
		const top = back?.top ?? 0;
		const pane = box.current?.querySelector<HTMLElement>(".fv");
		if (pane === null || pane === undefined || top === 0) return;
		let tries = 30;
		const go = (): void => void ((pane.scrollTop = top) < top && pane.scrollHeight < top + pane.clientHeight && tries-- > 0 && setTimeout(go, 50));
		go();
	}, [what.path, what.mode]);
	const narrow = (): boolean => (box.current?.clientWidth ?? NARROW) < NARROW;
	const choose = (path: string): void => {
		setShow("file");
		if (path === what.path) return;
		const { anew: _, ...rest } = what;
		onWhat({ ...rest, path, mode: kept.get(`${wkey} ${path}`)?.mode ?? null, open: [...new Set([...what.open, ...path.split("/").slice(0, -1).map((_, i, p) => p.slice(0, i + 1).join("/"))])] });
	};
	const toggle = (dir: string): void => onWhat({ ...what, open: open.has(dir) ? what.open.filter((p) => p !== dir && !p.startsWith(`${dir}/`)) : [...what.open, dir] });
	const rows: ReactNode[] = [];
	const walk = (dir: string, depth: number): void => {
		const level = levels.get(dir);
		if (level === undefined || level === null) return;
		for (const e of level.entries) {
			const path = dir === "" ? e.name : `${dir}/${e.name}`;
			const shut = why(e);
			const folder = e.kind === "dir" && shut === null;
			const mark = marks.get(path);
			const inside = folder && changed.some((c) => c.startsWith(`${path}/`));
			rows.push(
				<button key={path} type="button" className={`${path === what.path ? "on" : ""}${shut === null ? "" : " shut"}${mark !== undefined || inside ? " ch" : ""}`} style={indent(depth)} role="treeitem" aria-level={depth + 1} aria-expanded={folder ? open.has(path) : undefined} aria-selected={path === what.path} data-entry={path} data-mark={mark} title={shut ?? path} onClick={() => (shut !== null ? setNote(note?.path === path ? null : { path, text: shut }) : folder ? toggle(path) : choose(path))}>
					{e.kind === "dir" ? <span className={`cv${open.has(path) && folder ? " down" : ""}`}><Chevron /></span> : <i className="cv" />}
					<span>{e.name}</span>
					{mark !== undefined ? <i className={`mk ${mark}`} title={mark === "A" ? t.side.added : mark === "M" ? t.side.modified : t.side.deleted}>{mark}</i> : inside ? <i className="dot" title={t.side.changedIn} /> : null}
				</button>,
			);
			if (note?.path === path) rows.push(<div key={`${path} why`} className="pnote" style={indent(depth + 1)} data-kind="file-why">{note.text}</div>);
			if (folder && open.has(path)) walk(path, depth + 1);
		}
		if (level.more > 0) rows.push(<div key={`${dir} more`} className="pnote" style={indent(depth)}>{fmt(t.items, { n: level.more })}</div>);
	};
	walk("", 0);
	const word = find.trim().toLowerCase();
	const found = word === "" || all === null ? [] : all.files.filter((f) => f.toLowerCase().includes(word)).slice(0, FOUND);
	const at = what.path?.lastIndexOf("/") ?? -1;
	const treeKey = (
		<button className="sbtn" data-act="files-tree" aria-pressed={what.tree !== false} title={what.tree === false ? t.side.showTree : t.side.hideTree} aria-label={what.tree === false ? t.side.showTree : t.side.hideTree} onClick={() => (narrow() ? setShow(show === "tree" ? "file" : "tree") : onWhat({ ...what, tree: what.tree === false }))}>
			<svg className="ico" viewBox="0 0 24 24"><path d="M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01" /></svg>
		</button>
	);
	return (
		<div ref={box} data-panel-body="files" data-show={what.path === null ? "tree" : show} data-tree={what.tree === false ? "off" : "on"}>
			<div className="fv" onScroll={(e) => void (last.current.top = e.currentTarget.scrollTop)}>
				{what.path === null ? (
					<div className="fvh">
						<span className="fp" />
						{treeKey}
					</div>
				) : (
					<Open anew={what.anew} state={state} wkey={wkey} root={root} path={what.path} chosen={what.mode} onMode={(mode) => onWhat({ ...what, mode })} onShow={() => onShow(what.path!)} lead={<span className="fp" title={what.path}>{at < 0 ? null : <small>{what.path.slice(0, at)} /</small>}<b>{what.path.slice(at + 1)}</b></span>} tail={treeKey} />
				)}
				{what.path === null ? <div className="empty">{t.side.pick}</div> : null}
			</div>
			<div className="ftree">
				<label className="flt">
					<I.search />
					<input value={find} placeholder={t.side.filter} aria-label={t.side.filter} data-field="files-filter" onChange={(e) => setFind(e.target.value)} onKeyDown={(e) => e.key === "Escape" && setFind("")} />
				</label>
				<div className="ft" role={word === "" ? "tree" : undefined} aria-label={t.panelFiles}>
					{word === "" ? rows : found.map((p) => (
						<button key={p} type="button" className={p === what.path ? "on" : ""} style={indent(0)} data-found={p} title={p} onClick={() => choose(p)}>
							<span>{p}</span>
							{marks.has(p) ? <i className={`mk ${marks.get(p)}`}>{marks.get(p)}</i> : null}
						</button>
					))}
					{word !== "" && all !== null && found.length === 0 ? <div className="pnote" data-kind="files-none">{t.side.none} {t.side.ignored}</div> : null}
					{word !== "" && all?.truncated === true ? <div className="pnote">{fmt(t.side.cut, { n: all.files.length })}</div> : null}
				</div>
			</div>
		</div>
	);
}
