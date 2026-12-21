import { readdirSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { Worker } from "node:worker_threads";
import { sessionFolders } from "@vincemakes/kiso-code/config";
import type { HistoryReply, WorkRow } from "../shared/history.js";
import type { LogMeta } from "./history-worker.js";
import { tellUnreadable } from "./logs.js";
import type { Pr } from "./prs.js";

/**
 * The history: every Work of every project folder under the kiso home, the
 * terminal's own layout (`projects/<enc>/`). Reading a folder's titles is
 * slow (see history-worker.ts), so it happens in a worker, one folder at a
 * time, the folder in use first, and a folder is listed again only when its
 * files changed (count, bytes, newest change) and not more often than
 * `MIN_AGE_MS`. A request answers from what is read so far and says it is
 * still `scanning`.
 */

const MIN_AGE_MS = 3_000;
const MAX_ROWS = 400;

interface Read {
	readonly print: string;
	readonly metas: readonly LogMeta[];
	readonly at: number;
}

/** What a Work is doing now: a run live, here or in another process, or waiting for an answer. */
export type LiveState = (key: string, sessionId: string) => Promise<Pick<WorkRow, "state" | "elsewhere">>;

/** What the host keeps of a Work beyond its log, given the pull requests its log made. */
export type Marks = (id: string, made: readonly Pr[]) => Pick<WorkRow, "parent" | "pinned" | "archived" | "unread" | "pr" | "prs">;

/** The folder's files as one string: it changes when a log is added or written, or a Work's name file (`<id>.meta.json`, the
 *  runtime's titles read it) is written by a rename. */
function printOf(dir: string): string {
	let count = 0;
	let bytes = 0;
	let newest = 0;
	for (const name of readdirSync(dir)) {
		const meta = name.endsWith(".meta.json");
		if (!name.endsWith(".jsonl") && !meta) continue;
		try {
			const s = statSync(join(dir, name));
			if (meta) {
				newest = Math.max(newest, s.ctimeMs);
				continue;
			}
			if (s.size === 0) continue;
			count += 1;
			bytes += s.size;
			newest = Math.max(newest, s.ctimeMs);
		} catch {
			// gone between the listing and the stat
		}
	}
	return `${count}:${bytes}:${newest}`;
}

export class History {
	readonly #home: string;
	readonly #live: LiveState;
	readonly #marksOf: Marks;
	readonly #reads = new Map<string, Read>();
	readonly #queue: string[] = [];
	#worker: Worker | null = null;
	#inflight: string | null = null;

	constructor(home: string, live: LiveState, marksOf: Marks = () => ({})) {
		this.#home = home;
		this.#live = live;
		this.#marksOf = marksOf;
	}

	/** `fresh` names a folder whose listing is read again now, whatever its age. */
	async snapshot(current: { readonly key: string; readonly dir: string }, fresh?: string): Promise<HistoryReply> {
		const rows: WorkRow[] = [];
		const now = Date.now();
		for (const folder of sessionFolders(this.#home)) {
			if (folder.kind !== "project" || folder.workspace === null) continue;
			let print: string;
			try {
				print = printOf(folder.dir);
			} catch {
				continue;
			}
			const read = this.#reads.get(folder.dir);
			const due = read === undefined || (read.print !== print && (now - read.at >= MIN_AGE_MS || fresh === basename(folder.dir)));
			if (due) this.#enqueue(folder.dir, folder.dir === current.dir);
			if (read === undefined) continue;
			const key = basename(folder.dir);
			// finding 64: a session made without a person at a terminal is in no row; a person's line in it lists it
			for (const meta of read.metas.filter((m) => m.oneOff !== true)) {
				rows.push({
					// a fork's parent: the store's own record (any app made it), else the host's (forks it made before)
					...(meta.forkedFrom !== undefined ? { parent: meta.forkedFrom } : meta.startedBy !== undefined ? { parent: meta.startedBy } : {}),
					...this.#marksOf(meta.id, meta.prs ?? []),
					id: meta.id,
					key,
					folder: basename(folder.workspace),
					title: meta.title,
					createdAt: meta.createdAt,
					updatedAt: meta.updatedAt,
					events: meta.events,
					runs: meta.runs,
					state: "idle",
					...(meta.unreadable !== undefined ? { unreadable: { why: meta.unreadable, path: join(folder.dir, `${meta.id}.jsonl`) } } : {}),
				});
			}
		}
		rows.sort((a, b) => b.updatedAt - a.updatedAt);
		const works = await Promise.all(rows.slice(0, MAX_ROWS).map(async (row) => ({ ...row, ...(await this.#live(row.key, row.id)) })));
		return { current: { key: current.key, folder: basename(current.dir) }, works, scanning: this.#inflight !== null || this.#queue.length > 0 };
	}

	#enqueue(dir: string, first: boolean): void {
		if (this.#inflight === dir || this.#queue.includes(dir)) return;
		if (first) this.#queue.unshift(dir);
		else this.#queue.push(dir);
		this.#pump();
	}

	#pump(): void {
		if (this.#inflight !== null) return;
		const dir = this.#queue.shift();
		if (dir === undefined) return;
		this.#inflight = dir;
		const print = printOf(dir);
		const worker = (this.#worker ??= new Worker(new URL("./history-worker.js", import.meta.url)));
		// both listeners go when either answers: one read, one pair (the worker lives across reads, so a kept listener piles up)
		const done = (message: { readonly dir: string; readonly metas?: readonly LogMeta[]; readonly error?: string }): void => {
			worker.off("message", done);
			worker.off("error", failed);
			for (const m of message.metas ?? []) if (m.unreadable !== undefined) tellUnreadable(join(dir, `${m.id}.jsonl`), m.unreadable);
			// what failed for a reason that passes (the folder, or a log of it) is asked again at the next look, though no file changes
			const again = message.error !== undefined || (message.metas ?? []).some((m) => m.again === true);
			this.#reads.set(dir, { print: again ? "" : print, metas: message.metas ?? this.#reads.get(dir)?.metas ?? [], at: Date.now() });
			this.#inflight = null;
			this.#pump();
		};
		const failed = (error: Error): void => {
			this.#worker = null;
			done({ dir, error: error.message });
		};
		worker.on("message", done);
		worker.on("error", failed);
		worker.postMessage({ dir });
	}

	close(): void {
		void this.#worker?.terminate();
		this.#worker = null;
	}
}
