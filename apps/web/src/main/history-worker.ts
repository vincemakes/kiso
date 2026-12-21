import { readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { parentPort } from "node:worker_threads";
import { type SessionMeta, SessionStore } from "@vincemakes/kiso-runtime";
import { spoken } from "./attached.js";
import { type Pr, prsOfLog } from "./prs.js";
import { readForkOrigin, readOneOff, readSessionName, readStartedBy, sessionTitle, StoreCorruptionError, type StoreRecord, UnsupportedLogVersionError } from "@vincemakes/kiso-runtime/internal";

/** A Work as the list shows it; `unreadable` says why its log could not be read, `again` that the log itself is not why (too many open
 *  files, a disk away for a moment): the row is not kept, and the log is read again at the next list. */
export type LogMeta = SessionMeta & { /** the pull requests its log made */ readonly prs?: readonly Pr[]; readonly unreadable?: string; readonly again?: true };

/**
 * Lists one session folder off the host's thread. A title and the counts come from the whole log, so each log's finished row is kept
 * and a log is read again only when it or its sidecar (its name, its parent) changed: a folder is listed every few seconds while a Work
 * of it runs. A log that cannot be read costs its own row only. Message in: `{ dir }`. Message out: `{ dir, metas }` or `{ dir, error }`.
 */
const rows = new Map<string, { readonly print: string; readonly meta: LogMeta | null }>();

/** Changes with any write, and when another file takes the path. */
const printOf = (path: string): string => ((s) => (s === undefined ? "" : `${s.ino}:${s.size}:${s.mtimeMs}:${s.ctimeMs}`))(statSync(path, { throwIfNoEntry: false }));

/** The runtime's title for a Work with no name, from what the person said and not from the paths of the files they attached. */
const titleOf = (records: readonly StoreRecord[]): string => sessionTitle(records.map((r) => (r.event.type === "user_input" ? { ...r, event: { ...r.event, content: spoken(r.event.content) } } : r)));

/** The row `SessionStore.list()` gives, for one log; null for a log with nothing in it. */
function metaOf(dir: string, id: string): LogMeta | null {
	try {
		const records = new SessionStore(dir).load(id); // a store of its own: what it read goes with it
		if (records.length === 0) return null;
		const [origin, by] = [readForkOrigin(dir, id), readStartedBy(dir, id)];
		const counts = { events: records.length, runs: new Set(records.map((r) => r.runId)).size, createdAt: records[0]!.ts, updatedAt: records.at(-1)!.ts };
		const prs = prsOfLog(records.map((r) => r.event));
		return { id, title: readSessionName(dir, id) ?? titleOf(records), ...counts, ...(prs.length === 0 ? {} : { prs }), ...(origin === null ? {} : { forkedFrom: origin.session }), ...(by === null ? {} : { startedBy: by.slice(by.lastIndexOf("/") + 1) }), ...(readOneOff(dir, id) ? { oneOff: true as const } : {}) };
	} catch (error) {
		const at = statSync(join(dir, `${id}.jsonl`), { throwIfNoEntry: false })?.mtimeMs ?? 0;
		return { id, title: readSessionName(dir, id) ?? id, events: 0, runs: 0, createdAt: at, updatedAt: at, unreadable: (error as Error).message, ...(error instanceof StoreCorruptionError || error instanceof UnsupportedLogVersionError ? {} : { again: true as const }) };
	}
}

parentPort!.on("message", ({ dir }: { readonly dir: string }) => {
	try {
		const here = new Map(readdirSync(dir).filter((name) => name.endsWith(".jsonl")).map((name) => [join(dir, name), name.slice(0, -".jsonl".length)]));
		for (const path of rows.keys()) if (dirname(path) === dir && !here.has(path)) rows.delete(path);
		for (const [path, id] of here) {
			const print = `${printOf(path)} ${printOf(join(dir, `${id}.meta.json`))}`; // taken before the read: a write during it is a change
			const kept = rows.get(path);
			if (kept?.print !== print || kept.meta?.again === true) rows.set(path, { print, meta: metaOf(dir, id) });
		}
		const metas = [...here.keys()].flatMap((path) => rows.get(path)!.meta ?? []);
		parentPort!.postMessage({ dir, metas });
	} catch (error) {
		parentPort!.postMessage({ dir, error: error instanceof Error ? error.message : String(error) });
	}
});
