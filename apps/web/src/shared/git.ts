/** What `GET /desk/git` answers: the rail's and the Workbench's Changes from git (main/git.ts reads it). */

export interface GitFile {
	readonly path: string;
	/** lines added and removed against the base (null: a binary file, or an untracked one) */
	readonly added: number | null;
	readonly removed: number | null;
	/** "new" (untracked or added), "deleted", or "modified" */
	readonly state: "new" | "deleted" | "modified";
	/** not committed yet */
	readonly dirty: boolean;
}

export interface GitReply {
	readonly repo: boolean;
	readonly branch: string | null;
	/** what a pull request would go into (origin's default branch, else main or master), short name */
	readonly base: string | null;
	readonly ahead: number;
	/** from the point where the branch left its base to the disk */
	readonly files: readonly GitFile[];
	/** from the last commit to the disk */
	readonly uncommitted: readonly GitFile[];
	readonly dirty: boolean;
	/** a pull request can be opened from here: a branch other than the base, a remote, and `gh` signed in */
	readonly canPr: boolean;
	readonly pr: { readonly number: number; readonly title: string; readonly url: string; readonly state: string; readonly checks: { readonly done: number; readonly total: number; readonly failed: number } } | null;
}

/** One changed file's lines (`?diff=<path>&scope=branch|uncommitted`): git's hunks from the first `@@`, "" when no line changed; no text of a binary file or a very large diff. */
export interface DiffReply {
	readonly kind: "text" | "binary" | "large";
	readonly text: string;
}

/** What a pull request asks of the person, the most urgent first; "unknown" until `gh` has said enough. Merged and closed rank alike. */
export const PR_KINDS = ["failed", "conflict", "changes", "running", "ready", "draft", "unknown", "merged", "closed"] as const;
export type PrKind = (typeof PR_KINDS)[number];
export const prRank = (kind: PrKind): number => Math.min(PR_KINDS.indexOf(kind), PR_KINDS.indexOf("merged"));

/** One of the pull requests a Work opened or was linked to (`GET /desk/prs`); the fields after `repo` are what `gh` last said, absent until it has. */
export interface PrRow {
	readonly number: number;
	readonly url: string;
	readonly repo: string;
	readonly kind?: PrKind;
	readonly state?: "OPEN" | "MERGED" | "CLOSED";
	readonly title?: string;
	readonly additions?: number;
	readonly deletions?: number;
	readonly checks?: { readonly done: number; readonly total: number; readonly failed: number };
}
