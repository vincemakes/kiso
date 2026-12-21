import type { GitFile, GitReply } from "../../shared/git.js";
import type { State, Step } from "./model.js";
import { editDiff, linesOf, type DiffLine } from "./diff.js";
import type { Scope } from "./sides.js";

/**
 * What the Workbench needs that is not drawing: the one
 * address the preview may load, the addresses a dev server prints, and the
 * files the latest run changed (from the edit and write calls on the log).
 */

/**
 * The preview loads only a page on this computer: http on `localhost` or
 * `127.0.0.1`, no credentials in the address, and never this app's own host
 * (its port is `ownPort`). Returns the normalized address, or null.
 */
export function previewUrl(raw: string, ownPort: string): string | null {
	const text = raw.trim();
	// `localhost:5173` is a host and a port, not a scheme
	const withScheme = /^[a-z][a-z0-9+.-]*:(?!\d)/i.test(text) ? text : `http://${text}`;
	let url: URL;
	try {
		url = new URL(withScheme);
	} catch {
		return null;
	}
	if (url.protocol !== "http:" || url.username !== "" || url.password !== "") return null;
	if (url.hostname !== "localhost" && url.hostname !== "127.0.0.1") return null;
	if ((url.port === "" ? "80" : url.port) === ownPort) return null;
	return url.href;
}

/** The first local addresses a command printed (a dev server's "Local: http://localhost:5173/"), without repeats. */
export function discoverUrls(lines: readonly string[], ownPort: string): string[] {
	const found: string[] = [];
	for (const line of lines) {
		for (const m of line.matchAll(/https?:\/\/(?:localhost|127\.0\.0\.1):\d+[^\s'"<>),]*/g)) {
			const url = previewUrl(m[0].replace(/[.;:]+$/, ""), ownPort);
			if (url !== null && !found.includes(url)) found.push(url);
		}
	}
	return found;
}

export interface Change {
	readonly path: string;
	readonly added: number;
	readonly removed: number;
	readonly lines: readonly DiffLine[];
	/** a file the run created (the write's "created" tag) */
	readonly created: boolean;
	/** false when a write replaced a file whole: its lines are the new content, not a count of what changed */
	readonly exact: boolean;
}

/** What Changes can show: the whole branch, what is in no commit yet, the latest run's own edits. On the base branch itself the first is only
 *  there with commits that are not pushed; a folder without git has the run alone. */
export const scopesOf = (git: GitReply): readonly Scope[] => (!git.repo ? ["run"] : git.base === null || (git.branch === git.base && git.ahead === 0) ? ["uncommitted", "run"] : ["branch", "uncommitted", "run"]);
/** The one asked for, else the one Changes opens on: the branch, or on the base branch what is uncommitted. */
export const scopeOf = (git: GitReply, asked?: Scope): Scope => ((all) => (asked !== undefined && all.includes(asked) ? asked : git.branch === git.base && all.length > 1 ? "uncommitted" : all[0]!))(scopesOf(git));
/** In the order of their paths: git gives the files it does not track yet last. */
export const filesIn = (git: GitReply, scope: Scope): readonly GitFile[] => [...(scope === "branch" ? git.files : scope === "uncommitted" ? git.uncommitted : [])].sort((a, b) => (a.path < b.path ? -1 : 1));
export const totalOf = (files: readonly { readonly added: number | null; readonly removed: number | null }[]): { readonly added: number; readonly removed: number } => ({ added: files.reduce((n, f) => n + (f.added ?? 0), 0), removed: files.reduce((n, f) => n + (f.removed ?? 0), 0) });

/** What a folder's changes wait for: a commit, then a pull request where one can be opened and none is. */
export type GitStep = "commit" | "pr";
export const stepOf = (git: GitReply | null): GitStep | null => (git?.repo !== true ? null : git.dirty ? "commit" : git.pr === null && git.canPr && git.ahead > 0 ? "pr" : null);

/** A changed file as the tree lists it. */
export interface TreeFile {
	readonly path: string;
	readonly added: number;
	readonly removed: number;
	/** "new" or "deleted", where a word says it */
	readonly word: string | undefined;
}
export interface TreeRow {
	/** the folder, from the Work's own and with its last slash; a file's row has `file` */
	readonly dir: string;
	readonly name: string;
	readonly depth: number;
	readonly file?: TreeFile;
	/** the files in the folder */
	readonly count: number;
}
/** The rows of the changed files' tree. `files` in the order of their paths, so a folder's stand together; a folder that holds one folder and
 *  nothing else shares its row (`src/renderer`); what lies in a folded one has no row. */
export function treeRows(files: readonly TreeFile[], folded: ReadonlySet<string>, base = "", depth = 0): TreeRow[] {
	const out: TreeRow[] = [];
	for (let i = 0; i < files.length; ) {
		const path = files[i]!.path;
		const cut = path.indexOf("/", base.length) + 1;
		if (cut === 0) {
			out.push({ dir: base, name: path.slice(base.length), depth, file: files[i++]!, count: 1 });
			continue;
		}
		let dir = path.slice(0, cut);
		let end = i;
		while (end < files.length && files[end]!.path.startsWith(dir)) end += 1;
		// in order, so what the first and the last share, all do
		for (let next = cut; next > 0 && files[end - 1]!.path.startsWith(path.slice(0, next)); next = path.indexOf("/", next) + 1) dir = path.slice(0, next);
		out.push({ dir, name: dir.slice(base.length, -1), depth, count: end - i });
		if (!folded.has(dir)) out.push(...treeRows(files.slice(i, end), folded, dir, depth + 1));
		i = end;
	}
	return out;
}

/** A picture by its name. */
export const IMAGE = /\.(png|jpe?g|gif|webp|svg)$/i;

/** The path a step wrote, as the folder sees it (`root` is the folder's real path; absolute paths inside it are made relative). */
export function relativeTo(root: string | null, path: string): string {
	return root !== null && path.startsWith(`${root}/`) ? path.slice(root.length + 1) : path.replace(/^\.\//, "");
}

/** How often the model has written `path` in this Work: a view of it is read again when this grows. */
export const writesOf = (state: State, root: string | null, path: string): number =>
	state.turns.flatMap((x) => x.items).filter((i) => i.kind === "step" && i.status === "done" && (i.name === "edit_file" || i.name === "write_file") && typeof i.input?.["path"] === "string" && relativeTo(root, i.input["path"]) === path).length;

/** The files the latest run changed, in the order it first touched them; a file edited twice shows both edits. */
export function changesOf(state: State, root: string | null): Change[] {
	const turn = state.turns.at(-1);
	if (turn === undefined) return [];
	const byPath = new Map<string, { lines: DiffLine[]; created: boolean; exact: boolean }>();
	for (const item of turn.items) {
		if (item.kind !== "step" || item.status !== "done" || (item.name !== "edit_file" && item.name !== "write_file")) continue;
		const step: Step = item;
		const raw = step.input?.["path"];
		if (typeof raw !== "string") continue;
		const path = relativeTo(root, raw);
		const entry = byPath.get(path) ?? { lines: [], created: false, exact: true };
		if (step.name === "write_file") {
			const content = typeof step.input?.["content"] === "string" ? (step.input["content"] as string) : "";
			entry.lines.push(...linesOf(content).map((text, i): DiffLine => ({ kind: "add", text, n: i + 1 })));
			if (step.output?.created === true) entry.created = true;
			else entry.exact = false;
		} else entry.lines.push(...editDiff(step.input));
		byPath.set(path, entry);
	}
	return [...byPath].map(([path, e]) => ({ path, created: e.created, exact: e.exact, lines: e.lines, added: e.lines.filter((l) => l.kind === "add").length, removed: e.lines.filter((l) => l.kind === "del").length }));
}
