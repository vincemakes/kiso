import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { join } from "node:path";
import type { SessionStore, StoreRecord } from "@vincemakes/kiso-runtime";

/**
 * Reading a folder's logs without loading them. A log that cannot be read is told to the terminal kiso web runs in, once for a host's
 * life, and passed over: one damaged file is never the whole folder's.
 */

const told = new Set<string>();
export function tellUnreadable(path: string, why: string): void {
	if (told.has(path)) return;
	told.add(path);
	process.stderr.write(`kiso-web: cannot read ${path}: ${why}\n`);
}

/**
 * The run a log was left in with no terminal, or undefined: the runtime's `openRunId`, read from the log's end. The end is enough: the
 * runtime refuses a new run while one is open, so an open run is the last one. A last line without its newline is not committed and
 * does not count, as in the runtime's own read.
 */
export const openAtEnd = (path: string): string | undefined => runAtEnd(path)?.runId;

/** The same run, and whether it waits for the person: an approval it asked for that nothing has answered, or a question with no result. */
export function runAtEnd(path: string): { readonly runId: string; readonly waiting: boolean } | undefined {
	const fd = openSync(path, "r");
	try {
		const { size } = fstatSync(fd);
		for (let want = 64 * 1024; ; want *= 4) {
			const length = Math.min(want, size);
			const end = Buffer.alloc(length);
			readSync(fd, end, 0, length, size - length);
			const lines = end.toString("utf8", 0, Math.max(0, end.lastIndexOf(0x0a))).split("\n");
			if (length < size) lines.shift(); // begun before what was read
			let last: string | undefined;
			let waiting = false;
			const answered = new Set<string>();
			for (const line of lines.reverse()) {
				if (line === "") continue;
				const { runId, event } = JSON.parse(line) as Partial<StoreRecord>;
				if (typeof runId !== "string" || typeof event?.type !== "string") throw new Error("its end is not a session record");
				last ??= runId;
				if (runId !== last) return { runId: last, waiting }; // its run began here, and no terminal of it came after
				if (event.type === "terminal") return undefined;
				if (event.type === "permission_decided" || event.type === "permission_expired") answered.add(event.decisionId);
				else if (event.type === "tool_result") answered.add(event.callId);
				else if (event.type === "permission_requested") waiting ||= !answered.has(event.decisionId);
				else if (event.type === "tool_call_end" && event.name === "ask_user") waiting ||= !answered.has(event.callId);
			}
			if (length === size) return last === undefined ? undefined : { runId: last, waiting };
		}
	} finally {
		closeSync(fd);
	}
}

/** Every Work of the store's folder whose last run has no terminal, for the line a host prints when it is ready. */
export function openRunsOf(store: SessionStore): { readonly sessionId: string; readonly runId: string }[] {
	return store.ids().flatMap((sessionId) => {
		const path = join(store.root, `${sessionId}.jsonl`);
		try {
			const runId = openAtEnd(path);
			return runId === undefined ? [] : [{ sessionId, runId }];
		} catch (error) {
			tellUnreadable(path, (error as Error).message);
			return [];
		}
	});
}
