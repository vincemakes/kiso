/** What `/desk/memory` answers: the notes of the repository the Work's folder belongs to (ADR-0065 Amendment 2). */
export interface MemoryReply {
	/** the repository's `.git`, or the folder itself, and how that was established */
	readonly identity: string;
	readonly proof: "git-dir" | "worktree" | "workspace";
	/** where the notes are on this computer */
	readonly folder: string;
	/** how many notes a session loads; the ones past it, by file name, are listed and not loaded */
	readonly max: number;
	/** `text` is the whole file, what an edit starts from; `body` the note without its header */
	readonly notes: readonly { readonly file: string; readonly type: string; readonly body: string; readonly text: string; readonly modified: number }[];
	readonly skipped: readonly { readonly file: string; readonly reason: string }[];
}
