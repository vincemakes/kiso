import type { ReactNode } from "react";
import { fmt, t } from "../i18n/index.js";
import { outputsOf } from "../rail/derive.js";
import type { GitReply } from "../../shared/git.js";
import type { State } from "../state/model.js";
import { changesOf, filesIn, scopeOf, totalOf } from "../state/panels.js";
import { FILES, type What } from "../state/sides.js";
import { inApp } from "../state/in-app.js";
import { hasSiteView } from "../state/siteview.js";
import { isRunning } from "../state/taskname.js";
import { I } from "../stream/Icons.js";
import { Counts, linesText } from "./Counts.js";
import { KEYS } from "./context.js";

/** the keys as a screen reader names them */
const ARIA: Readonly<Record<string, string>> = { "⇧⌘D": "Shift+Meta+D", "⇧⌘B": "Shift+Meta+B", "⇧⌘F": "Shift+Meta+F", "⌘J": "Meta+J" };

/** The background tasks' fact: a dot while one runs, the number, and its word ("1 running"), which a narrow row leaves out on purpose
 *  (styles/workbench.css) rather than cut; the row's name keeps it. */
const Tally = ({ running, all }: { readonly running: number; readonly all: number }): ReactNode => (
	<>
		{running > 0 ? <i className="dot" /> : null}
		{running > 0 ? running : all}
		<span className="word"> {(running > 0 ? t.start.running : t.start.finished).replace("{n}", "").trim()}</span>
	</>
);

export interface Entry {
	readonly what: What;
	/** its `data-open` */
	readonly act: string;
	readonly name: string;
	readonly icon: ReactNode;
	/** a short fact after the name; null where it would say nothing */
	readonly fact: ReactNode;
	/** its words for a screen reader and the hover title, which keep what the row leaves out */
	readonly words: string;
	/** its key, in the desktop app only, and as a screen reader names it */
	readonly key?: string | undefined;
	readonly aria?: string | undefined;
	/** after the line: what the run left, not a place to go to */
	readonly after?: true;
}

interface Of {
	readonly state: State;
	readonly root: string | null;
	readonly git: GitReply | null;
	/** how many entries the folder's top holds, when known */
	readonly inFolder?: number | null;
	/** the address a running task serves, the Browser's fact */
	readonly address?: string | undefined;
}

/** The ways the right side opens, the same on its start page and in its "+" menu: Changes, the Browser (where there is one), Files and
 *  the Terminal; then the background tasks and the outputs, once there are any. */
export function entriesOf({ state, root, git, inFolder = null, address }: Of): readonly Entry[] {
	const changes = git?.repo === true ? filesIn(git, scopeOf(git)) : changesOf(state, root);
	const total = totalOf(changes);
	const running = state.tasks.filter(isRunning).length;
	const commands = (state.turns.at(-1)?.items ?? []).filter((i) => i.kind === "step" && i.name === "shell").length;
	const made = outputsOf(state).length;
	const filesLine = fmt(changes.length === 1 ? t.start.file : t.start.files, { n: changes.length });
	const keyed = (kind: What["kind"]): Pick<Entry, "key" | "aria"> => (inApp() && KEYS[kind] !== undefined ? { key: KEYS[kind], aria: ARIA[KEYS[kind]!] } : {});
	return [
		{ what: { kind: "changes" }, act: "changes", name: t.panelDiff, icon: <I.code />, fact: changes.length === 0 ? null : <Counts {...total} />, words: changes.length === 0 ? t.start.noChanges : `${filesLine} ${linesText(total.added, total.removed)}`.trim(), ...keyed("changes") },
		...(hasSiteView() ? [{ what: { kind: "page", url: "" }, act: "page", name: t.start.browser, icon: <I.globe />, fact: address ?? null, words: address ?? t.start.anySite, ...keyed("page") } as const] : []),
		{ what: FILES, act: "files", name: t.panelFiles, icon: <I.folder />, fact: null, words: inFolder === null ? t.start.folder : fmt(t.start.inFolder, { n: inFolder }), ...keyed("files") },
		{ what: { kind: "term" }, act: "term", name: t.panelTerm, icon: <I.term />, fact: null, words: commands > 0 ? fmt(commands === 1 ? t.start.command : t.start.commands, { n: commands }) : state.tasks.length === 0 ? t.start.nothingRun : t.start.noCommands, ...keyed("term") },
		...(state.tasks.length === 0 ? [] : [{ what: { kind: "tasks", task: null }, act: "tasks", name: t.railTasks, icon: <I.refresh />, fact: <Tally running={running} all={state.tasks.length} />, words: running > 0 ? fmt(t.start.running, { n: running }) : fmt(t.start.finished, { n: state.tasks.length }), after: true } as const]),
		...(made === 0 ? [] : [{ what: { kind: "outputs" }, act: "outputs", name: t.railOutputs, icon: <I.file />, fact: made, words: fmt(t.start.all, { n: made }), after: true } as const]),
	];
}

/** One entry as a row: its mark, its name, its fact and its key. */
export function EntryRow({ e, className, onPick }: { readonly e: Entry; readonly className?: string; readonly onPick: () => void }): ReactNode {
	return (
		<button type="button" className={className} tabIndex={className === "cm-i" ? -1 : undefined} role={className === "cm-i" ? "menuitem" : undefined} data-open={e.act} onClick={onPick} title={`${e.name}${e.key === undefined ? "" : ` ${e.key}`}\n${e.words}`} aria-label={`${e.name}, ${e.words}`} aria-keyshortcuts={e.aria}>
			{e.icon}
			<b>{e.name}</b>
			{e.fact === null ? null : e.act === "changes" ? e.fact : <small>{e.fact}</small>}
			{e.key === undefined ? null : <kbd data-key={e.key}>{e.key}</kbd>}
		</button>
	);
}
