/**
 * Each Work's right side (finding #55): the rail open or closed, and the Workbench with everything open in it as tabs. A Work
 * never seen has the rail open and no tabs (on a phone the rail is a sheet and starts closed); what one Work shows never
 * changes another. Kept for the page's life, in memory: a reload starts every Work afresh.
 */
export type Mode = "rendered" | "source" | "changes" | "image" | "page" | "pdf" | "video" | "audio";

/** What Changes shows: the whole branch, what is in no commit yet, or the latest run's own edits. */
export type Scope = "branch" | "uncommitted" | "run";

/** What one tab holds. */
export type What =
	| { readonly kind: "start" }
	| { readonly kind: "outputs" }
	/** `scope`: the view chosen in it (absent: the folder's own first); `path`: the file it was opened at; `tree`: its list
	 *  of files is shut, where the panel has room for it */
	| { readonly kind: "changes"; readonly scope?: Scope; readonly path?: string; readonly tree?: false }
	/** a terminal of the desktop app (ADR-0068): `id` its view's, from main, null until main has opened it; `n` its number in the
	 *  conversation (Terminal, Terminal 2); asked for with `n` 0: the one last used, or a new one when there is none */
	| { readonly kind: "term"; readonly id: string | null; readonly n?: number; /** why its shell could not start */ readonly failed?: string }
	/** the background tasks; `task`: the one asked for, opened and in view */
	| { readonly kind: "tasks"; readonly task: string | null }
	/** the folder's tree and one file of it beside it: `path` the file (null: none yet), `mode` its view, `open` the folders opened,
	 *  `tree` false: the tree hidden; `anew` as a file's */
	| { readonly kind: "files"; readonly path: string | null; readonly mode: Mode | null; readonly open: readonly string[]; readonly tree?: boolean; readonly anew?: number }
	/** a path of the folder, or `log:<work>/<seq>/<n>`; `mode` null: the file's own first mode; `anew`: when Open on a page card asked for it,
	 *  which loads it again even in a tab that has it */
	| { readonly kind: "file"; readonly path: string; readonly mode: Mode | null; readonly anew?: number }
	/** http on localhost or 127.0.0.1 only (state/panels.ts); in the desktop app any site, or "" until an address is typed */
	| { readonly kind: "page"; readonly url: string; readonly anew?: number }
	/** a page of the model's own, live, in the desktop app (state/kisopages.ts) */
	| { readonly kind: "kiso"; readonly tab: string };

export interface Tab {
	readonly id: number;
	readonly what: What;
}
export interface Side {
	readonly tabs: readonly Tab[];
	/** the id of the tab in front; null with no tabs */
	readonly front: number | null;
	/** the Workbench is in view; closing it keeps its tabs */
	readonly open: boolean;
	readonly width: "half" | "full";
	readonly rail: boolean;
	/** the terminal tab last in front, for ⌘J */
	readonly term?: number;
}
export type Sides = ReadonlyMap<string, Side>;

export const freshSide = (narrow: boolean): Side => ({ tabs: [], front: null, open: false, width: "half", rail: !narrow });
export const sideOf = (sides: Sides, slot: string, narrow: boolean): Side => sides.get(slot) ?? freshSide(narrow);
export function withSide(sides: Sides, slot: string, narrow: boolean, change: (s: Side) => Side): Sides {
	const next = new Map(sides);
	next.set(slot, change(sideOf(sides, slot, narrow)));
	return next;
}
/** Deleted Works lose their entries. */
export function dropSides(sides: Sides, slots: readonly string[]): Sides {
	if (!slots.some((s) => sides.has(s))) return sides;
	const next = new Map(sides);
	for (const s of slots) next.delete(s);
	return next;
}

/** One tab for each file and each address; one for every other kind. */
const same = (a: What, b: What): boolean => a.kind === b.kind && (a.kind !== "file" || a.path === (b as typeof a).path) && (a.kind !== "page" || a.url === (b as typeof a).url) && (a.kind !== "kiso" || a.tab === (b as typeof a).tab) && (a.kind !== "term" || (a.id !== null && a.id === (b as typeof a).id));
/** What an open tab takes from being asked for again: the task or the changed file asked for, or that it is loaded anew. A file keeps the mode it was left in. */
const again = (was: What, now: What): What => (now.kind === "files" && was.kind === "files" ? (now.path === null ? was : files(was, now)) : (now.kind === "tasks" && now.task !== null) || ("anew" in now && now.anew !== undefined) ? now : now.kind === "changes" && now.path !== undefined ? { ...(was as typeof now), ...now } : was);
/** The Files tab asked for a file: its folders opened too; the mode it was left in when the same file is asked for; and a page's "loaded
 *  anew" only for the file it was asked for, never carried to the next one. */
function files(was: Extract<What, { kind: "files" }>, now: Extract<What, { kind: "files" }>): What {
	const { anew, ...rest } = was;
	const same = now.path === was.path;
	const fresh = now.anew ?? (same ? anew : undefined);
	return { ...rest, path: now.path, mode: same && now.mode === null ? was.mode : now.mode, open: [...new Set([...was.open, ...now.open])], ...(fresh === undefined ? {} : { anew: fresh }) };
}
const nextId = (tabs: readonly Tab[]): number => Math.max(0, ...tabs.map((x) => x.id)) + 1;

/** Open `what`: its tab comes to the front; else a start page in front turns into it; else it is a new tab. */
export const FILES: What = { kind: "files", path: null, mode: null, open: [] };
/** A file of the folder opens in the Files tab, its folders opened down to it; a tool's picture (`log:`) and a file of an added folder
 *  (an absolute path) keep a tab of their own. */
export const inFiles = (w: What): What =>
	w.kind !== "file" || w.path.startsWith("log:") || w.path.startsWith("/") ? w : { kind: "files", path: w.path, mode: w.mode, open: w.path.split("/").slice(0, -1).map((_, i, all) => all.slice(0, i + 1).join("/")), ...(w.anew === undefined ? {} : { anew: w.anew }) };
const isTerm = (x: Tab | undefined): boolean => x?.what.kind === "term";
/** a new terminal's number: one more than the conversation's highest */
const termN = (s: Side): number => Math.max(0, ...s.tabs.map((x) => (x.what.kind === "term" ? (x.what.n ?? 1) : 0))) + 1;
export const opened = (asked: What) => (s: Side): Side => {
	if (asked.kind === "term" && asked.id === null) {
		const last = asked.n === 0 ? (s.tabs.find((x) => x.id === s.term && isTerm(x)) ?? [...s.tabs].reverse().find(isTerm)) : undefined;
		if (last !== undefined) return { ...s, open: true, front: last.id, term: last.id };
		const what: What = { kind: "term", id: null, n: termN(s) };
		const start = s.tabs.find((x) => x.id === s.front && x.what.kind === "start");
		if (start !== undefined) return { ...s, open: true, term: start.id, tabs: s.tabs.map((x) => (x.id === start.id ? { ...x, what } : x)) };
		const id = nextId(s.tabs);
		return { ...s, open: true, front: id, term: id, tabs: [...s.tabs, { id, what }] };
	}
	const what = inFiles(asked);
	const has = s.tabs.find((x) => same(x.what, what));
	if (has !== undefined) return { ...s, open: true, front: has.id, tabs: s.tabs.map((x) => (x.id === has.id ? { ...x, what: again(x.what, what) } : x)) };
	const front = s.tabs.find((x) => x.id === s.front);
	if (front?.what.kind === "start") return { ...s, open: true, tabs: s.tabs.map((x) => (x.id === front.id ? { ...x, what } : x)) };
	const id = nextId(s.tabs);
	return { ...s, open: true, front: id, tabs: [...s.tabs, { id, what }] };
};
/** As `opened`, in front of the strip, but the Workbench stays as it was, open or closed. */
export const toFront = (what: What) => (s: Side): Side => ({ ...opened(what)(s), open: s.open });
/** A tab beside the others, as a page of the model's appears: it comes to the front only of a strip that has none, and opens nothing. */
export const alongside = (what: What) => (s: Side): Side => (s.tabs.some((x) => same(x.what, what)) ? s : { ...s, front: s.front ?? nextId(s.tabs), tabs: [...s.tabs, { id: nextId(s.tabs), what: what.kind === "term" ? { ...what, n: termN(s) } : what }] });
/** A tab's own choice: its mode, folder, task or address. */
export const changed = (id: number, what: What) => (s: Side): Side => ({ ...s, tabs: s.tabs.map((x) => (x.id === id ? { ...x, what } : x)) });
/** a terminal whose shell could not start: its tab stays, saying why */
export const unstarted = (at: number, why: string) => (s: Side): Side => ({ ...s, tabs: s.tabs.map((x) => (x.id === at && x.what.kind === "term" ? { ...x, what: { ...x.what, id: null, failed: why } } : x)) });
export const fronted = (id: number) => (s: Side): Side => ({ ...s, front: id, ...(isTerm(s.tabs.find((x) => x.id === id)) ? { term: id } : {}) });
/** The tab to the right comes to the front, else the one to the left; with the last tab gone the Workbench closes. */
export const closedTab = (id: number) => (s: Side): Side => {
	const at = s.tabs.findIndex((x) => x.id === id);
	if (at < 0) return s;
	const tabs = s.tabs.filter((x) => x.id !== id);
	const front = s.front !== id ? s.front : (tabs[at] ?? tabs[at - 1])?.id ?? null;
	return { ...s, tabs, front, open: s.open && tabs.length > 0 };
};
export const hidden = (s: Side): Side => ({ ...s, open: false });
/** The header's key: hides the Workbench, or shows it, with a start page when it holds nothing. */
export const toggled = (s: Side): Side => (s.open ? hidden(s) : s.tabs.length > 0 ? { ...s, open: true } : opened({ kind: "start" })(s));
export const widened = (s: Side): Side => ({ ...s, width: s.width === "full" ? "half" : "full" });
/** The overview key: with the Workbench in view it closes it and gives the rail back; else it opens or closes the rail. */
export const railKey = (s: Side): Side => (s.open ? { ...hidden(s), rail: true } : { ...s, rail: !s.rail });
export const railShut = (s: Side): Side => (s.rail ? { ...s, rail: false } : s);

/** A tab whose live frame is kept while another tab is in front: a local page, or a page or pdf of the folder. */
export const holdsFrame = (what: What): boolean => what.kind === "page" || what.kind === "kiso" || ((what.kind === "file" || what.kind === "files") && /\.(html?|pdf)$/i.test(what.path ?? "") && (what.mode === null || what.mode === "page" || what.mode === "pdf"));

/** The tabs that are drawn: the one in front and, of those with a live page, the FRAMES last used (`used`: ids, the latest last).
 *  An older one loads its page again when it comes to the front, so many tabs never pile up live pages. */
export const FRAMES = 6;
export function drawn(tabs: readonly Tab[], used: readonly number[], front: number | null): readonly Tab[] {
	const live = new Set([...used].reverse().filter((id) => tabs.some((x) => x.id === id && holdsFrame(x.what))).slice(0, FRAMES));
	return tabs.filter((x) => x.id === front || live.has(x.id));
}
