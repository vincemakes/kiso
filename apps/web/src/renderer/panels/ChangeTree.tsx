import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { fmt, t } from "../i18n/index.js";
import { IMAGE, treeRows, type TreeFile } from "../state/panels.js";
import { artifactIcon, I } from "../stream/Icons.js";
import { Lines } from "../stream/Step.js";

/** the rows drawn at first and with each "Show more" */
const ROWS = 300;
/** a level's indent, up to the depth where a name would have no room left */
const indent = (depth: number): { readonly paddingLeft: number } => ({ paddingLeft: 8 + 16 * Math.min(depth, 6) });

interface Props {
	readonly files: readonly TreeFile[];
	/** the file gone to last */
	readonly at: string | undefined;
	/** over the cards, in a narrow panel: it takes the focus, and Esc or a press beside it closes it */
	readonly over: boolean;
	readonly onGo: (path: string) => void;
	readonly onClose: () => void;
}

/** The changed files as their folders, in the cards' order. A folder folds and then says how many it holds; a file goes to its card. */
export function ChangeTree({ files, at, over, onGo, onClose }: Props): ReactNode {
	const box = useRef<HTMLElement>(null);
	const [folded, setFolded] = useState<ReadonlySet<string>>(new Set());
	const [find, setFind] = useState("");
	const [max, setMax] = useState(ROWS);
	const word = find.trim().toLowerCase();
	const found = useMemo(() => (word === "" ? files : files.filter((f) => f.path.toLowerCase().includes(word))), [files, word]);
	const rows = useMemo(() => treeRows(found, word === "" ? folded : new Set()), [found, folded, word]);
	const shown = rows.slice(0, Math.max(max, rows.findIndex((r) => r.file?.path === at) + 1));
	const first = found[0]?.path;
	// the file gone to is in view here too, whatever was folded over it
	useEffect(() => {
		if (at !== undefined) setFolded((all) => new Set([...all].filter((dir) => !at.startsWith(dir))));
	}, [at]);
	useEffect(() => void box.current?.querySelector(".on")?.scrollIntoView({ block: "nearest" }), [at, folded]);
	const close = useRef(onClose);
	close.current = onClose;
	useEffect(() => {
		if (!over) return;
		box.current?.querySelector("input")?.focus();
		const beside = (e: PointerEvent): void => void ((e.target as Element).closest("[data-field=change-tree], [data-act=change-tree]") === null && close.current());
		addEventListener("pointerdown", beside);
		return () => removeEventListener("pointerdown", beside);
	}, [over]);
	const flip = (dir: string): void => setFolded((all) => new Set(all.has(dir) ? [...all].filter((d) => d !== dir) : [...all, dir]));
	return (
		<nav ref={box} className={`ctree${over ? " over" : ""}`} aria-label={t.changes.tree} data-field="change-tree" onKeyDown={(e) => e.key === "Escape" && !e.nativeEvent.isComposing && (find !== "" ? (e.stopPropagation(), setFind("")) : over && (e.stopPropagation(), onClose()))}>
			<label className="startfield">
				<I.search />
				<input value={find} placeholder={t.changes.find} aria-label={t.changes.find} onChange={(e) => setFind(e.target.value)} onKeyDown={(e) => e.key === "Enter" && !e.nativeEvent.isComposing && first !== undefined && onGo(first)} data-field="find-change" />
			</label>
			<div className="ct-h">
				<b>{t.changes.tree}</b> {word === "" ? files.length : fmt(t.changes.found, { n: found.length, all: files.length })}
			</div>
			<div className="ct-rows">
				{shown.map(({ dir, name, depth, file, count }) =>
					file === undefined ? (
						<button key={dir} style={indent(depth)} aria-expanded={!folded.has(dir) || word !== ""} disabled={word !== ""} title={dir} onClick={() => flip(dir)} data-dir={dir}>
							<I.chevron /><I.folder /><span>{name}</span>{folded.has(dir) && word === "" ? <span className="sum">{count}</span> : null}
						</button>
					) : (
						<button key={file.path} style={indent(depth)} className={file.path === at ? "on" : ""} aria-current={file.path === at || undefined} title={file.path} onClick={() => onGo(file.path)} data-go={file.path}>
							<i />{artifactIcon(IMAGE.test(file.path) ? "image" : "file", file.path)}<span>{name}</span>
							<span className="sum">{file.word === undefined ? null : `${file.word} `}<Lines added={file.added} removed={file.removed} /></span>
						</button>
					),
				)}
				{rows.length > shown.length ? <button className="more-line" onClick={() => setMax(shown.length + ROWS)} data-act="more-rows">{fmt(t.railShowMore, { n: rows.length - shown.length })}</button> : null}
				{found.length === 0 ? <div className="pnote">{t.changes.noFile}</div> : null}
			</div>
		</nav>
	);
}
