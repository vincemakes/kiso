import { useEffect, useState, type ReactNode } from "react";
import type { TreeEntry, TreeReply } from "../../shared/files.js";
import { fmt, t } from "../i18n/index.js";
import { fetchTree } from "../state/api.js";
import { changesOf } from "../state/panels.js";
import type { State } from "../state/model.js";

interface Props {
	readonly state: State;
	readonly wkey: string | null;
	readonly root: string | null;
	/** the folder shown: the tab keeps it */
	readonly dir: string;
	readonly onDir: (dir: string) => void;
	readonly onFile: (path: string) => void;
}

const kb = (n: number): string => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`);

/** The folder as a tree (one level at a time); a file opens in its own tab, and files the latest run changed are marked: new, or changed. */
export function Files({ state, wkey, root, dir: path, onDir, onFile }: Props): ReactNode {
	const [tree, setTree] = useState<TreeReply | null>(null);
	const changed = new Map(changesOf(state, root).map((c) => [c.path, c.created]));
	useEffect(() => {
		let alive = true;
		void fetchTree(wkey, path).then(
			(r) => alive && setTree(r),
			() => alive && setTree({ root: root ?? "", path, entries: [], more: 0 }),
		);
		return () => {
			alive = false;
		};
	}, [wkey, path]);
	const join = (name: string): string => (path === "" ? name : `${path}/${name}`);
	const open = (e: TreeEntry): void => {
		if (e.folded === true || e.outside === true) return;
		(e.kind === "dir" ? onDir : onFile)(join(e.name));
	};
	return (
		<div data-panel-body="files">
			<div className="crumbs">
				<button onClick={() => onDir("")}>{t.panelFiles}</button>
				{path.split("/").filter((p) => p !== "").map((p, i, all) => (
					<button key={i} onClick={() => onDir(all.slice(0, i + 1).join("/"))}>
						/ {p}
					</button>
				))}
			</div>
			<div className="tree">
				{(tree?.entries ?? []).map((e) => (
					<button key={e.name} onClick={() => open(e)} data-entry={e.name} data-folded={e.folded === true} disabled={e.outside === true}>
						<b>{e.name}{e.kind === "dir" ? "/" : ""}</b>
						<span className={changed.has(join(e.name)) ? "plus" : ""}>{e.folded === true ? t.notListed : e.outside === true ? t.outside : changed.has(join(e.name)) ? (changed.get(join(e.name)) === true ? t.railNew : t.modified) : e.kind === "file" ? kb(e.size) : ""}</span>
					</button>
				))}
				{tree !== null && tree.more > 0 ? <div className="pnote">{fmt(t.items, { n: tree.more })}</div> : null}
			</div>
		</div>
	);
}
