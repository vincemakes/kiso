/**
 * The web app's own frames — what the host adds beside the wire events on
 * the same stream (`event: <name>` without an `id:`). None of them is
 * durable: a reconnecting client is replayed the wire events and gets the
 * frames of the events it missed again, and `tasks` afresh.
 */

/** One call's usage as the log states it, canonical (fresh-only input). */
export interface UsageNumbers {
	readonly fresh: number | null;
	readonly output: number | null;
	readonly cacheRead: number | null;
	/** USD at the runtime's versioned pricing table; null when a call has no rate or is unmeasured */
	readonly costUsd: number | null;
	readonly known: boolean;
}

/** `event: usage` — beside each durable `usage` event. `turn` is the run so
 *  far: settled calls plus the latest report of the call in flight. */
export interface UsageFrame {
	readonly seq: number;
	/** the context window the model's profile states, or null when nobody does (the ring then reads `?`) */
	readonly window: number | null;
	readonly call: UsageNumbers;
	readonly turn: UsageNumbers & { readonly cacheRate: number | null; readonly calls: number };
}

/** `event: tool_output` — beside each durable `tool_result`: the part of the
 *  result a card draws. The wire's `tool_result` carries no content. */
export interface ToolOutputFrame {
	readonly seq: number;
	readonly callId: string;
	readonly isError: boolean;
	readonly head: readonly string[];
	readonly lines: number;
	readonly bytes: number;
	readonly truncated: boolean;
	/** a write that created its file (the result's "created" tag): only then is its line count exact */
	readonly created?: true;
	/** what the call made that can be shown: image blocks of its result, artifact files it wrote, or that a command named and changed */
	readonly artifacts?: readonly ArtifactRef[];
	readonly look?: PageLook;
}

/** What one look of the model's browser found. The three lists hold what is new since its last look at that page. */
export interface PageLook {
	readonly url: string;
	readonly title: string;
	readonly file?: string; // the folder's, when it was opened from one
	readonly errors: readonly string[];
	readonly failed: readonly string[];
	readonly refused: readonly string[];
}

/** Something a tool call made that the page can show, tied to that call (a later search can find where it came from); apps/web's own,
 *  not a wire type. `uri`: `log:<seq>/<n>`, the n-th block of a result in the log; `file:<path>`, a file of the folder, relative to it. */
export interface ArtifactRef {
	readonly id: string;
	readonly workId: string;
	readonly callId: string;
	readonly kind: "image" | "page" | "doc" | "media" | "file";
	readonly uri: string;
	readonly mediaType?: string;
	/** what to call it: a kept picture's file name, or the tool and the result for an image block (a file is named by its path) */
	readonly name?: string;
	/** a file the call brought into being, not one it changed (artifacts.ts says how that is known) */
	readonly born?: true;
}

/** `event: at` — beside every wire event except the two delta types: when
 *  it happened (ms since the epoch). The wire carries no timestamps. */
export interface AtFrame {
	readonly seq: number;
	readonly ts: number;
}

/** `event: run_fail` — beside a run's `terminal` when it failed on the model's account: what kind of refusal it was (the host's one
 *  classifier, the same as "Test and save"), so the page draws a card to act on in place of the provider's words. */
export interface RunFailFrame {
	readonly seq: number;
	readonly kind: "key-refused" | "no-credit" | "model-not-found";
}

/** One background task as a card or the rail draws it. */
export interface TaskRow {
	readonly id: string;
	readonly label: string;
	readonly command: string;
	readonly startedAt: number;
	readonly endedAt: number | null;
	readonly elapsedMs: number;
	/** the last lines of its output, for the rail's hover */
	readonly tail: readonly string[];
	/** it ended and Kiso has not been told: the notice goes with the person's next message */
	readonly waiting?: true;
}

/** `event: tasks` — pushed when the set or a state changes (not durable). */
export interface TasksFrame {
	readonly at: number;
	readonly tasks: readonly TaskRow[];
	/** a command still runs in the background, in whichever process has the Work */
	readonly busy: boolean;
}

/** `event: compaction` — an in-run compaction that kept nothing (not durable): it did not shrink the context (estimated sizes before, after, and of
 *  what it wrote), or it failed; one the person stopped is not told. Or, from the log: old output cleared before a run's first request (0055 Amendment 6). */
export type CompactionFrame = { readonly outcome: "discarded"; readonly pre: number; readonly post: number; readonly wrote: number } | { readonly outcome: "failed" } | { readonly outcome: "cleared"; readonly seq: number; readonly thinking: boolean; readonly idleMs: number; readonly pre: number; readonly post: number };

/** cache / (fresh + cache), as a percentage; null when unmeasured. */
export function cacheRate(fresh: number | null, cache: number | null): number | null {
	if (fresh === null || cache === null) return null;
	const total = fresh + cache;
	return total > 0 ? (cache / total) * 100 : null;
}
