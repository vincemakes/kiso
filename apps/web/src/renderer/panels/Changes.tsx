import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type Ref } from "react";
import type { DiffReply, GitFile, GitReply } from "../../shared/git.js";
import { fmt, t } from "../i18n/index.js";
import { GitKey } from "../rail/GitDialogs.js";
import { fetchFile } from "../state/api.js";
import { fetchDiff } from "../state/desk.js";
import { gapped, patchLines, type DiffLine } from "../state/diff.js";
import type { State } from "../state/model.js";
import { changesOf, filesIn, IMAGE, scopeOf, scopesOf, stepOf, totalOf, type Change, type GitStep, type TreeFile } from "../state/panels.js";
import type { Scope, What } from "../state/sides.js";
import { I, Sidebar } from "../stream/Icons.js";
import { Menu, Row } from "../stream/Menu.js";
import { Lines } from "../stream/Step.js";
import { ChangeTree } from "./ChangeTree.js";
import { useOpenTab } from "./context.js";
import { colouredLine } from "./tokens.js";

/** the files listed at first and with each "Show more": a branch with thousands stays light */
const LISTED = 300;
/** a file with more changed lines than this starts folded */
const LONG = 1000;
const LINE_PX = 21;
/** a panel this wide has room for the list of files beside the cards; a narrower one opens it over them */
const BESIDE = 640;

interface Props {
	readonly state: State;
	readonly root: string | null;
	readonly wkey: string | null;
	readonly git: GitReply | null;
	/** the view chosen in the tab, and the file it was opened at */
	readonly what: What & { readonly kind: "changes" };
	readonly onWhat: (what: What) => void;
	readonly onRead: () => Promise<void>;
	readonly onDialog: (dialog: GitStep) => void;
}

/**
 * What changed, a card for each file: on the whole branch or since the last commit (from git, each file's lines read when its card comes into
 * view), or in the latest run (from the edit and write calls on the log, the only view of a folder without git).
 */
export function Changes({ state, root, wkey, git, what, onWhat, onRead, onDialog }: Props): ReactNode {
	const openTab = useOpenTab();
	const box = useRef<HTMLDivElement>(null);
	const list = useRef<HTMLDivElement>(null);
	const [beside, setBeside] = useState(true);
	const [over, setOver] = useState(false);
	const reads = git !== null;
	useLayoutEffect(() => {
		const panel = box.current?.closest(".panel");
		if (panel == null) return;
		const fit = (): void => setBeside(panel.clientWidth >= BESIDE);
		const sized = new ResizeObserver(fit);
		sized.observe(panel), fit();
		return () => sized.disconnect();
	}, [reads]);
	// what the person folded or opened, by path
	const [folds, setFolds] = useState<Readonly<Record<string, boolean>>>({});
	const [max, setMax] = useState(LISTED);
	const [reading, setReading] = useState(false);
	const read = (): void => (setReading(true), void onRead().finally(() => setReading(false)));
	// its tab came to the front: only the one in front is drawn
	useEffect(read, []);
	const at = what.path;
	const last = useRef(what);
	// the file gone to stays where it was put while the cards around it take their lines, until the person moves the list
	const held = useRef<string | null>(null);
	const land = useCallback(() => void (held.current !== null && cardIn(list.current, held.current)?.scrollIntoView({ block: "start" })), []);
	const free = (): void => void (held.current = null);
	useEffect(() => {
		const same = last.current !== what && last.current.path === at && last.current.tree !== what.tree;
		last.current = what;
		if (!reads || at === undefined || same) return; // `same`: only the list of files was opened or shut
		setFolds((f) => ({ ...f, [at]: false }));
		held.current = at;
		land();
	}, [what, reads]);
	if (git === null) return <div className="empty">{t.changes.reading}</div>;
	const run = changesOf(state, root);
	const scope = scopeOf(git, what.scope);
	const files = filesIn(git, scope);
	const shown = files.slice(0, Math.max(max, files.findIndex((f) => f.path === at) + 1));
	const count = (s: Scope): number => (s === "run" ? run : filesIn(git, s)).length;
	const note = (s: Scope): string => `${fmt(s === "branch" && git.branch === git.base ? t.changes.note.ahead : t.changes.note[s], { base: git.base ?? "" })} · ${count(s) === 1 ? t.nFile : fmt(t.nFiles, { n: count(s) })}`;
	const name = <><span>{t.changes.name[scope]}</span><span className="sum"><Lines {...totalOf(scope === "run" ? run : files)} /></span></>;
	const fold = (path: string, long: boolean) => ({ folded: folds[path] ?? long, onFold: () => setFolds((f) => ({ ...f, [path]: !(f[path] ?? long) })) });
	// a page or a document opens drawn; other text as itself, not as its changes again
	const onFile = (path: string) => () => openTab({ kind: "file", path, mode: /\.(md|markdown|html?)$/i.test(path) ? null : "source" });
	const step = stepOf(git);
	const way = scope === "branch" && git.branch !== null && git.branch !== git.base ? `${git.branch} → ${git.base}` : "";
	const listed: readonly TreeFile[] = scope === "run" ? run.map((c) => ({ path: c.path, added: c.added, removed: c.removed, word: c.created ? t.created : undefined })).sort((a, b) => (a.path < b.path ? -1 : 1)) : files.map((f) => ({ path: f.path, added: f.added ?? 0, removed: f.removed ?? 0, word: wordOf(f) }));
	const { tree: _, ...open } = what;
	const treed = listed.length > 1 && (beside ? what.tree !== false : over);
	const flip = (): void => (beside ? onWhat(treed ? { ...what, tree: false } : open) : setOver(!over));
	const go = (path: string): void => (setOver(false), onWhat({ ...what, scope, path }));
	return (
		<div ref={box} data-panel-body="diff" data-scope={scope}>
			<div className="chg-h">
				{git.repo ? (
					<Menu act="changes-scope" label={<>{name}<I.chevron /></>}>
						{(close) => scopesOf(git).map((s) => <Row key={s} name={t.changes.name[s]} under={note(s)} on={s === scope} data-scope-row={s} onPick={() => (onWhat({ kind: "changes", scope: s, ...(what.tree === false ? { tree: false } : {}) }), close())} />)}
					</Menu>
				) : (
					<b>{name}</b>
				)}
				<span className="way" title={way}>{way}</span>
				{git.repo ? (
					<button className="sbtn" aria-label={t.changes.refresh} title={t.changes.refresh} onClick={read} disabled={reading} data-act="changes-refresh">
						<I.refresh />
					</button>
				) : null}
				{step === null ? null : <GitKey step={step} className="chg-act" onDialog={onDialog} />}
				{listed.length < 2 ? null : <button className="sbtn flip" aria-label={t.changes.tree} title={t.changes.tree} aria-expanded={treed} onClick={flip} data-act="change-tree"><Sidebar /></button>}
			</div>
			<div className="chg-b">
				<div className="chg-list" ref={list} onWheel={free} onTouchMove={free} onPointerDown={free} onKeyDown={free}>
					{count(scope) === 0 ? <div className="empty">{scope === "run" ? t.noChanges : t.changes.none[scope]}</div> : null}
					{scope === "run"
						? run.map((c) => <ChangeView key={c.path} c={c} onFile={onFile(c.path)} {...fold(c.path, c.lines.length > LONG)} />)
						: shown.map((f) => <GitCard key={`${scope}/${f.path}`} f={f} git={git} scope={scope} wkey={wkey} onDrawn={land} onFile={onFile(f.path)} {...fold(f.path, (f.added ?? 0) + (f.removed ?? 0) > LONG)} />)}
					{files.length > shown.length ? <button className="more-line" onClick={() => setMax(shown.length + LISTED)} data-act="more-cards">{fmt(t.railShowMore, { n: files.length - shown.length })}</button> : null}
					{scope === "run" && run.length > 0 ? <div className="pnote">{t.changesNote}</div> : null}
				</div>
				{treed ? <ChangeTree files={listed} at={at} over={!beside} onGo={go} onClose={() => setOver(false)} /> : null}
			</div>
		</div>
	);
}

/** "new" or "deleted"; a changed file needs no word. */
const wordOf = (f: GitFile): string | undefined => (f.state === "modified" ? undefined : f.state === "new" ? t.created : t.gitState.deleted);
const cardIn = (list: Element | null, path: string): Element | undefined => Array.from(list?.children ?? []).find((e) => (e as HTMLElement).dataset["change"] === path);

interface CardProps {
	readonly box?: Ref<HTMLDivElement>;
	/** what came back for it, once read */
	readonly read?: string | undefined;
	readonly path: string;
	/** "new", "deleted" or "modified", where a word says it */
	readonly word?: string | undefined;
	readonly added?: number;
	readonly removed?: number;
	readonly folded?: boolean;
	readonly onFold?: () => void;
	readonly onFile?: (() => void) | undefined;
	readonly children: ReactNode;
}

/** One file: its header, which folds it and stays in view while its lines scroll, and under it what changed. */
function Card({ box, read, path, word, added = 0, removed = 0, folded = false, onFold, onFile, children }: CardProps): ReactNode {
	const cut = path.lastIndexOf("/") + 1;
	const name = <span className="fpath" title={path}><span>{path.slice(0, cut)}</span><b>{path.slice(cut)}</b></span>;
	return (
		<div ref={box} className="diff" data-change={path} data-read={read} data-folded={folded || undefined}>
			<div className="h">
				{onFold === undefined ? name : <button className="fold" onClick={onFold} aria-expanded={!folded} data-act="fold-file"><I.chevron />{name}</button>}
				<span className="sum">{word === undefined ? null : `${word} `}<Lines added={added} removed={removed} /></span>
				{onFile === undefined ? null : <button className="sbtn" aria-label={t.changes.openFile} title={t.changes.openFile} onClick={onFile} data-act="open-file"><I.external /></button>}
			</div>
			{folded ? null : children}
		</div>
	);
}

/** A file's lines: the number, the sign and the text in its code colours. Drawn again only when a line differs: a live run draws its panel often. */
const Body = memo(
	({ path, lines, stuck, onGap }: { readonly path: string; readonly lines: readonly DiffLine[]; /** why no gap of it opens */ readonly stuck?: string | null; readonly onGap?: (line: number) => void }): ReactNode =>
		lines.map((l, i) =>
			l.kind === "gap" ? (
				<button key={i} className="gap" title={t.changes.showGap} disabled={stuck != null} onClick={() => onGap?.(l.n!)} data-gap={l.n}>
					{l.text === "1" ? t.changes.gapOne : fmt(t.changes.gap, { n: l.text })}{stuck == null ? "" : `. ${stuck}`}
				</button>
			) : (
				<div key={i} className={`l${l.kind === "add" ? " a" : l.kind === "del" ? " d" : ""}`}>
					<i>{l.n}</i>
					<i>{l.kind === "add" ? "+ " : l.kind === "del" ? "- " : "  "}</i>
					<span>{colouredLine(path, l.text)}</span>
				</div>
			),
		),
	(a, b) => a.path === b.path && a.stuck === b.stuck && a.onGap === b.onGap && a.lines.length === b.lines.length && a.lines.every((l, i) => l === b.lines[i] || (l.text === b.lines[i]!.text && l.kind === b.lines[i]!.kind && l.n === b.lines[i]!.n)),
);

/** One file the run changed: its path, whether the run created it, and the lines added and removed. */
export function ChangeView({ c, ...card }: { readonly c: Change } & Pick<CardProps, "folded" | "onFold" | "onFile">): ReactNode {
	return (
		<Card path={c.path} word={c.created ? t.created : c.exact ? undefined : t.deltaModified} {...(c.exact ? { added: c.added, removed: c.removed } : {})} {...card}>
			<Body path={c.path} lines={c.lines} />
		</Card>
	);
}

/** One file from git: read when its card comes into view, and again there when the changes were read again. What it showed stays until then. */
function GitCard({ f, git, scope, wkey, onDrawn, folded, onFold, onFile }: { readonly f: GitFile; readonly git: GitReply; readonly scope: Scope; readonly wkey: string | null; readonly onDrawn: () => void; readonly folded: boolean; readonly onFold: () => void; readonly onFile: () => void }): ReactNode {
	const box = useRef<HTMLDivElement>(null);
	const [near, setNear] = useState(false);
	const [got, setGot] = useState<{ readonly of: GitReply; readonly reply: DiffReply | null; readonly why: string; readonly whole: boolean } | null>(null);
	// the unchanged lines opened, by the first one's number: with any open the whole file is read, so all its lines are of one moment
	const [gaps, setGaps] = useState<ReadonlySet<number>>(new Set());
	const [stuck, setStuck] = useState<{ readonly of: GitReply; readonly why: string } | null>(null);
	const onGap = useCallback((line: number) => setGaps((all) => new Set([...all, line])), []);
	// until it is read, the room it was first given: room that changed with each reading of the branch would move what is in view
	const [room] = useState(() => LINE_PX * Math.min(LONG, (f.added ?? 0) + (f.removed ?? 0) + 6));
	const whole = gaps.size > 0;
	// read again while its top is above the view and a card under it is in view: what it showed stays until its top is back in view, or its new
	// size would push what is read under it (one that runs past the view's bottom has nothing under it to push, and takes it at once)
	type Got = NonNullable<typeof got>;
	const [later, setLater] = useState<Got | null>(null);
	const held = (): boolean => ((r, l) => r.top < l.top - 1 && r.bottom <= l.bottom)(box.current!.getBoundingClientRect(), box.current!.closest(".chg-list")!.getBoundingClientRect());
	const take = (next: Got): void => (setGot(next), setStuck((s) => (s?.of === next.of ? s : null)));
	useEffect(() => {
		const list = box.current!.closest(".chg-list")!;
		const on = (): void => void (later !== null && !held() && (take(later), setLater(null)));
		on(), list.addEventListener("scroll", on, { passive: true });
		return () => list.removeEventListener("scroll", on);
	}, [later]);
	useEffect(() => {
		// a little ahead on the way down only: a card that grows above the view would push it
		const seen = new IntersectionObserver((all) => setNear(all.at(-1)!.isIntersecting), { root: box.current!.closest(".chg-list"), rootMargin: "0px 0px 300px" });
		seen.observe(box.current!);
		return () => seen.disconnect();
	}, []);
	useEffect(() => {
		if (!near || folded || (got?.of === git && (got.whole || !whole))) return;
		let alive = true;
		const put = (reply: DiffReply | null, why = ""): void => {
			if (!alive) return;
			// the whole file is too much, or did not come: its parts stay as they are
			if (whole && reply?.kind !== "text") return void (setGaps(new Set()), setStuck({ of: git, why: reply === null ? fmt(t.changes.failed, { why }) : t.changes.large }));
			// read anew: what did not open before may open now; what did not open of this same reading stays said
			const next = { of: git, reply, why, whole };
			if (got !== null && got.of !== git && got.whole === whole && held()) return void setLater(next); // the lines the person opened show at once
			setLater(null), take(next);
		};
		// a card that only flies past is not read
		const timer = setTimeout(() => void fetchDiff(wkey, f.path, scope, whole).then(put, (e: Error) => put(null, e.message)), 60);
		return () => ((alive = false), clearTimeout(timer));
	}, [near, folded, git, got, whole]);
	const first = got !== null;
	useEffect(() => void (first && onDrawn()), [first]);
	const all = useMemo(() => patchLines(got?.reply?.text ?? ""), [got?.reply?.text]);
	const lines = useMemo(() => (got?.whole === true ? gapped(all, gaps) : all), [all, got?.whole, gaps]);
	const r = got?.reply ?? null;
	const said = got === null ? null : r === null ? fmt(t.changes.failed, { why: got.why }) : r.kind !== "text" ? t.changes[r.kind] : lines.length === 0 ? t.changes.same : null;
	return (
		<Card box={box} read={got === null ? undefined : (r?.kind ?? "failed")} path={f.path} word={wordOf(f)} added={f.added ?? 0} removed={f.removed ?? 0} folded={folded} onFold={onFold} onFile={f.state === "deleted" ? undefined : onFile}>
			{got !== null && f.state !== "deleted" && IMAGE.test(f.path) ? <Picture path={f.path} wkey={wkey} git={got.of} onDrawn={onDrawn} /> : null}
			{got === null ? <div style={{ height: room }} /> : said !== null ? r?.kind === "binary" && f.state !== "deleted" && IMAGE.test(f.path) ? null : <div className="pnote">{said}</div> : <Body path={f.path} lines={lines} stuck={stuck?.why ?? null} onGap={onGap} />}
		</Card>
	);
}

/** A changed picture as it is on the disk now, read as its own tab reads it (state/api.ts); one that no door gives is a binary file. */
function Picture({ path, wkey, git, onDrawn }: { readonly path: string; readonly wkey: string | null; readonly git: GitReply; readonly onDrawn: () => void }): ReactNode {
	const [src, setSrc] = useState<string | null | undefined>(undefined);
	useEffect(() => {
		let alive = true;
		void fetchFile(wkey, path).then((r) => alive && setSrc(r.dataUrl ?? null), () => alive && setSrc(null));
		return () => void (alive = false);
	}, [path, wkey, git]);
	return src === undefined ? <div className="pic" /> : src === null ? /\.svg$/i.test(path) ? null : <div className="pnote">{t.changes.binary}</div> : <div className="pic"><img className="imgprev" src={src} alt={path} onLoad={onDrawn} /></div>;
}
