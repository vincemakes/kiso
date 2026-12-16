import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative } from "node:path";
import { isRuntimeInput, type Event } from "@vincemakes/kiso-core";
import { withDirLockSync } from "./dir-lock.js";
import type { PeerMessage } from "./inbox.js";

/**
 * ADR-0062 § 6–§ 7: the causal chain across sessions, its wake budget, and the completion notice a child owes its parent.
 * A person's line opens a chain; a run a message started carries that message's chain; a session's current chain is read
 * from its own log, never passed by a model. The budget is counted per chain in a small file per chain, so a restart never
 * refills a spent one.
 */

export const MAX_CHAIN_WAKES = 20;

/** The chain a session is on: the last admitted input that opened one (the person's) or carried one (a message). */
export function currentChain(events: readonly Event[], address: string): string {
	for (let i = events.length - 1; i >= 0; i--) {
		const e = events[i]!;
		if (e.type !== "user_input") continue;
		if (e.via?.kind === "peer") return e.via.rootId;
		if (!isRuntimeInput(e)) return `${address}#${e.seq}`;
	}
	return `${address}#0`;
}

/** Autonomous wakes per chain, durable: `take` spends one, false once `max` are spent. */
export class ChainBudget {
	readonly #dir: string;
	readonly #max: number;

	constructor(dir: string, max = MAX_CHAIN_WAKES) {
		this.#dir = dir;
		this.#max = max;
	}

	#path(rootId: string): string {
		return join(this.#dir, `${createHash("sha256").update(rootId).digest("hex").slice(0, 24)}.json`);
	}

	spent(rootId: string): number {
		try {
			const n = (JSON.parse(readFileSync(this.#path(rootId), "utf8")) as { wakes?: unknown }).wakes;
			return typeof n === "number" ? n : 0;
		} catch {
			return 0;
		}
	}

	/** Whether the chain has a wake left. Spends nothing: for a look that starts no run (`take` is the only way to spend). */
	left(rootId: string): boolean {
		return this.spent(rootId) < this.#max;
	}

	/** Read, check and write under one lock per chain, so two hosts taking at once never both spend the last wake (finding
	 *  G3). Busy for seconds (a lock that will not go): no wake, the message waits for the next run. */
	take(rootId: string): boolean {
		mkdirSync(this.#dir, { recursive: true, mode: 0o700 });
		const path = this.#path(rootId);
		try {
			return withDirLockSync(`${path}.lock`, () => {
				const wakes = this.spent(rootId);
				if (wakes >= this.#max) return false;
				writeFileSync(`${path}.${process.pid}.tmp`, JSON.stringify({ rootId, wakes: wakes + 1, at: Date.now() }), { mode: 0o600 });
				renameSync(`${path}.${process.pid}.tmp`, path);
				return true;
			}, () => new Error("the chain's budget is busy"));
		} catch {
			return false;
		}
	}
}

const RANK: Readonly<Record<string, number>> = { plan: 0, default: 1, "accept-edits": 2, "full-access": 3 };

/** A session's reach for the hold: its permission mode, its own folder (null when it cannot be read) and the folders it was
 *  added. */
export type Reach = { readonly tier: string; readonly folder: string | null; readonly added: readonly string[] };

/** ADR-0062 § 8: whether the receiver may reach further than the sender, so a message between them is held for the person: a
 *  wider permission mode, or a folder of the receiver's (its own or an added one) that none of the sender's folders holds; a
 *  mode that cannot be ranked, or a folder that cannot be read, counts as further (finding G1: the own folders were never
 *  compared). Two sessions in full access are never held (owner, 2026-11-16): nothing is wider than full access, and folders
 *  do not bound it. */
export function reachesFurther(sender: Reach, receiver: Reach): boolean {
	if (sender.tier === "full-access" && receiver.tier === "full-access") return false;
	if ((RANK[receiver.tier] ?? 9) > (RANK[sender.tier] ?? -1)) return true;
	if (sender.folder === null || receiver.folder === null) return true;
	const reached = [sender.folder, ...sender.added];
	const holds = (outer: string, inner: string) => {
		const rel = relative(outer, inner);
		return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
	};
	return [receiver.folder, ...receiver.added].some((f) => !reached.some((r) => holds(r, f)));
}

/** ADR-0062 § 7 (owner, 2026-11-17, option a): the child's last reply rides the notice up to this many characters; a longer one
 *  is cut there and says so, so the parent asks the child instead of reading its log file. */
export const EXCERPT_CHARS = 4000;
const EXCERPT_BYTES = 12_000;
const EXCERPT_CUT = "\n\n(cut; the full reply is in that session — message it to ask)";

export type CompletionState = "finished" | "failed" | "waiting on you" | "ended with tasks still running";

/** The notice a child owes its parent for the run that just ended, or null: owed for its first run, and for a run that
 *  admitted a message from the parent; never for runs the person drives alone. `events` are that run's, in order. */
export function completionNotice(input: {
	readonly run: readonly Event[];
	readonly firstRun: boolean;
	readonly parent: string;
	readonly tasksRunning: boolean;
	readonly waiting: boolean;
}): { readonly state: CompletionState; readonly excerpt: string } | null {
	const fromParent = input.run.some((e) => e.type === "user_input" && e.via?.kind === "peer" && e.via.event === "message" && e.via.from === input.parent);
	if (!input.firstRun && !fromParent) return null;
	const terminal = [...input.run].reverse().find((e) => e.type === "terminal");
	// the reply is the run's last assistant message: the text after its last boundary. The durable log carries no assistant_start
	// (adapters never emit one); a message's boundaries there are a tool's result and an admitted line. Text before a tool call is
	// that step's narration, never the reply. A run with no tool call: everything after its line. When the last stretch has no
	// text (the run failed or was stopped after a tool's result, or a line came in after the reply), the last stretch that has some.
	const stretches: string[] = [""];
	for (const e of input.run) {
		if (e.type === "tool_result" || e.type === "user_input" || e.type === "assistant_start") stretches.push("");
		else if (e.type === "text_delta") stretches[stretches.length - 1] += e.text;
	}
	const reply = [...stretches].reverse().find((t) => t !== "") ?? "";
	const state: CompletionState = input.waiting ? "waiting on you" : terminal?.type === "terminal" && terminal.outcome.kind !== "completed" ? "failed" : input.tasksRunning ? "ended with tasks still running" : "finished";
	// characters for the reader, bytes for the inbox (16 KB a message): wide characters are cut sooner, so the notice always fits
	let cut = [...reply].slice(0, EXCERPT_CHARS).join("");
	while (Buffer.byteLength(cut) > EXCERPT_BYTES) cut = [...cut].slice(0, -64).join("");
	return { state, excerpt: cut.length < reply.length ? `${cut}${EXCERPT_CUT}` : reply };
}

/** ADR-0062 § 7: the completion message a child (`from`) writes to its parent's inbox for the run `runId` that just settled,
 *  or null when none is owed. One per run: its id is the child, the run and "completion", so however many of the parent's
 *  messages the run admitted, and however often the settle is reported, the parent's inbox holds one. */
export function completionMessage(input: {
	readonly records: readonly { readonly runId: string; readonly event: Event }[];
	readonly runId: string;
	readonly from: string;
	readonly fromTitle: string;
	readonly parent: string;
	readonly tasksRunning: boolean;
	/** a fork's cut (`forkedFrom.afterSeq`): its log opens on the parent's runs up to here, so its own first run is the first after */
	readonly forkAfterSeq?: number;
}): PeerMessage | null {
	const run = input.records.filter((r) => r.runId === input.runId).map((r) => r.event);
	const own = input.records.find((r) => r.event.seq > (input.forkAfterSeq ?? -1));
	const notice = completionNotice({ run, firstRun: own?.runId === input.runId, parent: input.parent, tasksRunning: input.tasksRunning, waiting: false });
	if (notice === null) return null;
	const messageId = createHash("sha256").update(`${input.from}\n${input.runId}\ncompletion`).digest("hex").slice(0, 24);
	return { messageId, from: input.from, fromTitle: input.fromTitle, text: `${notice.state}.${notice.excerpt === "" ? "" : `\n\n${notice.excerpt}`}`, files: [], rootId: currentChain(run, input.from), at: Date.now(), event: "completion" };
}

/**
 * ADR-0062 § 9: who started the run now going, read from the log: the first input after the last terminal. The person's own
 * line, another session's message, or anything else (a task notice, a completion notice, a wake).
 */
export function runStarter(events: readonly Event[]): "person" | "message" | "other" {
	let i = events.length - 1;
	while (i >= 0 && events[i]!.type !== "terminal") i--;
	const first = events.slice(i + 1).find((e) => e.type === "user_input");
	if (first === undefined || first.type !== "user_input") return "other";
	if (first.via?.kind === "peer") return first.via.event === "message" ? "message" : "other";
	return isRuntimeInput(first) ? "other" : "person";
}

/**
 * ADR-0062 § 9 (owner, 2026-11-16): the initiation a `start_session` call stands on. `asked` and `named` stand only on a run
 * the person's own line started; any other run turns them into `proposed`; a run another session's message started is
 * refused (null).
 */
export function startInitiation(events: readonly Event[], asked: "asked" | "named" | "proposed"): "asked" | "named" | "proposed" | null {
	const starter = runStarter(events);
	return starter === "message" ? null : starter === "person" ? asked : "proposed";
}
