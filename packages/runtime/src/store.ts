/**
 * SessionStore — append-only JSONL durability, identity-safe (A group).
 *
 * One file per session: `<root>/<id>.jsonl`, lines of
 * `{"runId": string, "ts": number, "event": Event}`. The single-writer
 * lock (R-G 0.1.47, ADR-0050) is the native identity-confirmed LINK LOCK
 * on `<id>.lock` — no helper process, no python3. Possession is decided by
 * atomic filesystem operations (see lock-adapter.ts for the full protocol
 * and the residual family):
 *
 * - the final path exists ONLY by linking a fully-written and fsynced
 *   identity file (atomic create-if-absent) — a kill can never leave an
 *   empty or half-written lock; dead holders are taken over by identity
 *   confirmation (rename-away → verify → link), never by deletion;
 * - the file carries `{"pid": number, "token": string}`; the holder's
 *   possession is RE-CHECKED at every append (the file must still name its
 *   pid AND token) and a failure is a strict refusal — no retry, no wait
 *   heuristic: a displaced holder fails honestly and the session resumes
 *   from a fresh store, never two writers (ADR-0050 §residual);
 * - the identity format is the cross-version channel (round 4 formats
 *   unchanged). A dead/empty/unreadable legacy lock is residue and is
 *   taken over — the documented upgrade contract is QUARANTINE (round 5
 *   P1-4): stop every old-format process, THEN start the new version
 *   (ADR-0050 §migration);
 * - the mechanism is an injection point: `new SessionStore(root, {
 *   lockAdapter })` — the interface is the extension point, and the
 *   default adapter is `nativeLockAdapter` (ADR-0050);
 * - `close()` (a Promise, a barrier: it waits for the session's queued
 *   appends and their syncs) releases only THIS instance's handle;
 *   `closeAll()` every held handle — a foreign close can never release another writer's
 *   lock. Release leaves the EMPTY released marker; the path is never
 *   deleted;
 * - ADR-0067: `releaseSession` lets go of a session's lock and fd while
 *   it stays open for this store, and `claimSession` takes the lock back
 *   only when the log ends where the caller thinks. Both run in the
 *   session's append queue, so they are ordered with every append.
 *
 * Consistency contract (A group):
 * - every id is validated BEFORE any file side effect (append, close,
 *   load, lock paths);
 * - append runs an expected-last-seq CAS against the file's REAL last
 *   committed seq: a stale preloaded handle writing a duplicate seq is
 *   refused with StaleWriterError — and the run that fed it terminates,
 *   so the in-memory EventLog never continues past a rejected write;
 * - the torn tail is repaired before EVERY append, and committed records
 *   (newline-terminated) are never truncated;
 * - load is strict (A group round 1): a partial final line is the only
 *   tolerated damage; everything else throws StoreCorruptionError.
 */

import {
	appendFileSync,
	closeSync,
	constants,
	existsSync,
	fsync,
	fsyncSync,
	fstatSync,
	statSync,
	ftruncateSync,
	mkdirSync,
	openSync,
	readdirSync,
	readSync,
	writeSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { isKisoEvent, type Event } from "@vincemakes/kiso-core";
import { readForkOrigin, readOneOff, readSessionName, readStartedBy, type ForkOrigin } from "./profile.js";
import { forkSession } from "./fork.js";
import {
	LockedError,
	nativeLockAdapter,
	type LockAdapter,
	type LockHandle,
	foreignHolder,
} from "./lock-adapter.js";
import { isEnvironmentNote } from "./environment.js";
import { truncateTitle } from "./title.js";

/** History that does not parse as a contiguous kiso trajectory. */
export class StoreCorruptionError extends Error {
	constructor(message: string) {
		super(`session store corruption: ${message}`);
		this.name = "StoreCorruptionError";
	}
}

/** Every event type this runtime knows; the Record type makes the list exhaustive and exact against core's union. */
const KNOWN_EVENT_TYPES: Readonly<Record<Event["type"], true>> = {
	assistant_start: true, assistant_end: true, text_start: true, text_delta: true, text_end: true, tool_call_start: true, tool_call_input_delta: true,
	tool_call_end: true, tool_result: true, thinking: true, stop: true, usage: true, user_input: true, compacted: true,
	tool_execution_started: true, tool_execution_succeeded: true, tool_execution_failed: true, tool_execution_resolved: true,
	permission_requested: true, permission_decided: true, permission_expired: true, uncertain_pending: true, microcompacted: true,
	summarized: true, context_records: true, context_reprojected: true, model_output_abandoned: true, user_input_replaced: true, terminal: true,
};

/** A record-shaped line whose event carries a type this runtime does not know: that type, else null (corruption). */
function unknownEventType(v: unknown): string | null {
	if (typeof v !== "object" || v === null) return null;
	const r = v as Record<string, unknown>;
	if (typeof r.runId !== "string" || typeof r.ts !== "number" || typeof r.event !== "object" || r.event === null) return null;
	const t = (r.event as Record<string, unknown>).type;
	return typeof t === "string" && !Object.hasOwn(KNOWN_EVENT_TYPES, t) ? t : null;
}

/** A well-formed record whose event type this runtime does not know: the log was written by a newer kiso. */
export class UnsupportedLogVersionError extends Error {
	constructor(readonly eventType: string, line: number) {
		super(`session log line ${line} holds a "${eventType}" event, which this version of kiso does not know: it was written by a newer kiso; upgrade to open it`);
		this.name = "UnsupportedLogVersionError";
	}
}

/** A write that would duplicate or skip a seq — the handle is stale. */
export class StaleWriterError extends Error {
	constructor(expected: number, got: number) {
		super(`stale session handle: expected seq ${expected}, got ${got} — reload the session`);
		this.name = "StaleWriterError";
	}
}

/** A durable record: the run that produced it, and the event itself. */
export interface StoreRecord {
	readonly runId: string;
	readonly ts: number;
	readonly event: Event;
}

export interface SessionMeta {
	readonly id: string;
	readonly title: string;
	readonly events: number;
	readonly runs: number;
	readonly createdAt: number;
	readonly updatedAt: number;
	/** the session this one was forked from (SessionStore.fork), when it is a fork */
	readonly forkedFrom?: string;
	/** ADR-0062: the session that started this one (its id; start_session makes it in the starter's own folder) */
	readonly startedBy?: string;
	/** finding 64: started without a person at a terminal; saved and resumable by id, not listed */
	readonly oneOff?: true;
}

/** Session ids become file names — keep them host-safe. */
const ID_PATTERN = /^[A-Za-z0-9._-]+$/;

/** REL-0152-D6 — a session is named by its first REQUEST, not its first
 *  word.
 *
 *  This used to take `records[0]` unconditionally, so a session was
 *  titled by whatever the user opened with. Three of the owner's five
 *  sessions opened with a greeting, and the picker showed three
 *  identical rows separated only by a timestamp they had to decode.
 *  RD1B-F9 made ids unique; unique is not meaningful.
 *
 *  A greeting is skipped only when something follows it — a session that
 *  is genuinely nothing but "hello" is still titled "hello", because the
 *  alternative is naming it "(no prompt)" when a prompt plainly exists.
 *  No model call: this is a scan of the turns already on disk. */
/** A greeting is recognised by SHAPE, not by a word list: it is a
 *  handful of characters with nothing asked in them. Counting code
 *  points (never UTF-16 units) makes the rule the same in every
 *  language — a two-character greeting is two characters whatever
 *  script it is written in — and it keeps a word list out of a tree
 *  that is required to be English. The ASCII pattern catches the few
 *  openers long enough to pass the length test but still empty of a
 *  request. */
const MIN_TITLE_CHARS = 4;
const ASCII_OPENER = /^\s*(hi|hey|hello|yo|hiya|howdy|ping|test|ok|okay|thanks|thx)[\s!.,?~]*$/i;
const isOpener = (t: string): boolean => [...t].length < MIN_TITLE_CHARS || ASCII_OPENER.test(t);

/**
 * The session's title — its first substantive prompt.
 *
 * Exported on the INTERNAL entry (never the public root: this is a
 * projection helper, not an API the runtime wants to support forever —
 * and adding it to the root surface is a ritual the api-surface gate
 * rightly refused). It has two consumers and may only have one
 * definition: `list()` below, which is what `kiso sessions` prints, and
 * the CLI's session-card projection, which is what the resume PICKER
 * shows. They were allowed to differ once — the listing got the title
 * and the picker kept showing bare ids, so the fix reached the surface
 * nobody uses and missed the one everybody does.
 */
/**
 * R7 — what a `user_input` SAYS, as one string.
 *
 * A turn carrying an image is a content ARRAY, and the title only ever
 * read `typeof content === "string"` — so such a turn was filtered out
 * entirely and the session was titled "(no prompt)". Worse where a
 * greeting came first: the opener `isOpener` exists to skip became the
 * title, because the substantive turn was not in the list to be found.
 * Exactly the sessions a human recognises by what they showed it.
 *
 * Projected HERE, in the runtime, with no dependency on the TUI packages.
 * The dependency runs one way; a store that reached into the renderer to
 * name a session would invert it. Unknown block types contribute nothing
 * rather than a guess — a title is a label, and a label that invents is
 * worse than a label that is short.
 */
function contentText(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	const parts: string[] = [];
	for (const block of content) {
		if (block === null || typeof block !== "object") continue;
		const b = block as { type?: unknown; text?: unknown };
		if (b.type === "text" && typeof b.text === "string") {
			if (!isEnvironmentNote(b.text)) parts.push(b.text); // the host's line about a folder, never the person's words
		} else if (b.type === "image") parts.push("(image)");
	}
	return parts.join(" ");
}

export function sessionTitle(records: readonly StoreRecord[]): string {
	// ADR-0062 § 10b: a line the person took back (a veto, no content) never names the session
	const vetoed = new Set(records.flatMap((r) => (r.event.type === "user_input_replaced" && r.event.content === null ? [r.event.replaces] : [])));
	const asked = records
		.map((r) => r.event as { type: string; seq?: number; content?: unknown; via?: { kind?: unknown; line?: unknown } })
		// ADR-0058: a task notice is the runtime's, never the person's words
		.filter((e) => e.type === "user_input" && e.via?.kind !== "tasks" && !vetoed.has(e.seq ?? -1))
		// 0.40.0: a skill turn is named by what the person TYPED — its
		// content is a SKILL.md body the person never wrote.
		.map((e) => (typeof e.via?.line === "string" ? e.via.line : contentText(e.content)).trim())
		.filter((t) => t !== "");
	if (asked.length === 0) return "(no prompt)";
	const substantive = asked.find((t) => !isOpener(t));
	// HF-2 (0.32.1): a title is a LABEL and goes on one row — the resume
	// picker's card row, `kiso sessions`, the session card. A pasted
	// heredoc as the first turn kept its newlines here and reached the
	// compositor's one-physical-row check through the picker (the HF-1
	// family). Projected at the source, where the value is produced, so
	// the three consumers cannot differ: a break or a tab is one space,
	// runs collapse, and the cut applies to the projected line.
	// Finding #45: the cut is the shared one — a word boundary and "…" —
	// never a bare slice that halves the last word with nothing to mark it.
	return truncateTitle((substantive ?? asked[0]!).replace(/[\r\n\t ]+/g, " ").trim());
}

/**
 * One string for each id a log repeats: a run's id is on every one of its records, a call's on every fragment of its input, and
 * JSON.parse makes a new string each time. `ids` belongs to one load and goes with it. The ids only: any other field is content.
 */
function shareIds(record: StoreRecord, ids: Map<string, string>): void {
	const share = (holder: Record<string, unknown>, field: string): void => {
		const id = holder[field];
		if (typeof id !== "string") return;
		const first = ids.get(id);
		if (first === undefined) ids.set(id, id);
		else holder[field] = first;
	};
	share(record as unknown as Record<string, unknown>, "runId");
	const event = record.event as unknown as Record<string, unknown>;
	share(event, "callId");
	share(event, "executionId");
	share(event, "decisionId");
}

/**
 * The strict replay of a log's lines, fed whole lines at a time: anything that is not a contiguous kiso trajectory is refused
 * (StoreCorruptionError, UnsupportedLogVersionError). Nothing is handed over before `end`.
 */
function committedLines(): { readonly add: (lines: string) => void; readonly end: () => StoreRecord[] } {
	const records: StoreRecord[] = [];
	const ids = new Map<string, string>();
	let line = 0;
	// a line that does not parse is named before any gap, wherever the two are: a gap waits for the end
	let gap: StoreCorruptionError | null = null;
	return {
		add: (lines) => {
			for (const text of lines.split("\n")) {
				line += 1;
				if (text === "") continue;
				let parsed: unknown;
				try {
					parsed = JSON.parse(text);
				} catch {
					throw new StoreCorruptionError(`line ${line} is not JSON`);
				}
				if (!isRecord(parsed)) {
					const unknown = unknownEventType(parsed);
					if (unknown !== null) throw new UnsupportedLogVersionError(unknown, line);
					throw new StoreCorruptionError(`line ${line} is not a session record`);
				}
				if (gap === null && parsed.event.seq !== records.length) gap = new StoreCorruptionError(`seq discontinuity: expected ${records.length}, got ${parsed.event.seq}`);
				shareIds(parsed, ids);
				records.push(parsed);
			}
		},
		end: () => {
			if (gap !== null) throw gap;
			return records;
		},
	};
}

/**
 * The strict replay of a log's text: the committed records. A line WITHOUT a trailing newline is not committed, whether or not
 * it happens to parse, and is dropped. load and append must agree: append's torn-tail repair truncates exactly what load
 * refuses to return.
 */
export function parseCommitted(raw: string): StoreRecord[] {
	const log = committedLines();
	const end = raw.lastIndexOf("\n");
	if (end >= 0) log.add(raw.slice(0, end));
	return log.end();
}

/** How much of a log is read at a time: the peak memory of a load is its records and one piece, not several copies of the log. */
const PIECE_BYTES = 1024 * 1024;

/**
 * The same replay of a log's first `end` bytes, read in pieces. `read` fills a buffer from a position and says how many bytes it
 * put there. Text is decoded only between newlines, which no character contains, so no character is cut. `committed` is the byte
 * after the last newline read: `end`, unless the file was cut short meanwhile.
 */
export function readCommitted(read: (into: Buffer, at: number) => number, end: number, pieceBytes = PIECE_BYTES): { readonly records: StoreRecord[]; readonly committed: number } {
	const log = committedLines();
	const piece = Buffer.allocUnsafe(Math.min(pieceBytes, end));
	let started: Buffer[] = []; // a line begun in earlier pieces: copies, joined once when its newline comes
	let at = 0;
	let committed = 0;
	while (at < end) {
		const n = read(piece, at);
		if (n === 0) break;
		const got = piece.subarray(0, n);
		const last = got.lastIndexOf(0x0a);
		if (last >= 0) {
			let from = 0;
			if (started.length > 0) {
				const first = got.indexOf(0x0a);
				log.add(Buffer.concat([...started, got.subarray(0, first)]).toString("utf8"));
				started = [];
				from = first + 1;
			}
			if (from <= last) log.add(got.toString("utf8", from, last));
			committed = at + last + 1;
		}
		if (last + 1 < n) started.push(Buffer.from(got.subarray(last + 1)));
		at += n;
	}
	return { records: log.end(), committed };
}

/** ADR-0067 rule 1: what a claim found. `claimed`: this store holds the session's lock and the log ends where the caller said.
 *  `held`: a live process holds it (its pid, when it can be read). `behind`: the log does not end where the caller said; `seq` is
 *  the seq the next event would have. Only `claimed` leaves a lock held, and no outcome writes an event. */
export type ClaimResult =
	| { readonly kind: "claimed" }
	| { readonly kind: "held"; readonly pid: number | null }
	| { readonly kind: "behind"; readonly seq: number };

/** ADR-0067 rule 2: what a release did. `queued`: a write was queued behind it, so it let nothing go. */
export type ReleaseResult = { readonly kind: "released" } | { readonly kind: "queued" };

let claimOf: (store: SessionStore, sessionId: string, expectedSeq: number) => Promise<ClaimResult>;
let releaseOf: (store: SessionStore, sessionId: string) => Promise<ReleaseResult>;
let holdsOf: (store: SessionStore, sessionId: string) => boolean;

/**
 * First-party (`./internal`, never the root), ADR-0067 rule 1: take `sessionId`'s lock and confirm the log ends where the caller
 * thinks, `expectedSeq` being the seq of the next event it would write (its event count). Ordered with this store's appends: it
 * waits for the ones queued before it, and the ones queued after wait for it. On `held` or `behind` it lets go of whatever it took
 * (a lock it already held is kept) and nothing was written.
 */
export function claimSession(store: SessionStore, sessionId: string, expectedSeq: number): Promise<ClaimResult> {
	return claimOf(store, sessionId, expectedSeq);
}

/**
 * First-party, ADR-0067 rule 2: let go of `sessionId`'s lock and log file without closing the session for this store. Ordered with
 * the appends like a claim. Refused (`queued`) when a write was queued behind it. Unlike `close` the session is not closed: no close
 * listener hears it, and the next append or claim takes the lock again.
 */
export function releaseSession(store: SessionStore, sessionId: string): Promise<ReleaseResult> {
	return releaseOf(store, sessionId);
}

/** First-party, ADR-0067 rule 3: whether this store holds `sessionId`'s lock now (its handle, and the file still naming it). */
export function holdsSession(store: SessionStore, sessionId: string): boolean {
	return holdsOf(store, sessionId);
}

export class SessionStore {
	static {
		claimOf = (store, sessionId, expectedSeq) => store.#claim(sessionId, expectedSeq);
		releaseOf = (store, sessionId) => store.#release(sessionId);
		holdsOf = (store, sessionId) => store.#lockHandles.get(sessionId)?.verify() === true;
	}

	readonly root: string;
	readonly #fds = new Map<string, number>();
	/** sessionId → the lock handle THIS instance holds (ADR-0050). */
	readonly #lockHandles = new Map<string, LockHandle>();
	/** sessionId → what the last load read: the file it was (device, inode, size, mtime), the byte after its last committed line, and the records (load's tail read). */
	readonly #loaded = new Map<string, { dev: number; ino: number; size: number; mtimeMs: number; committed: number; records: StoreRecord[] }>();
	readonly #lockAdapter: LockAdapter;
	/** round 4 (adversarial): serialize concurrent acquireLock calls ON this instance —
	 *  two racing appends must not issue two acquisitions and fight each other. */
	readonly #lockAcquiring = new Map<string, Promise<void>>();
	/** round 5(P1-1): serialize the WHOLE append critical section per session on
	 *  this instance — lock check → CAS → write → fsync. A rejected write
	 *  propagates to every append queued behind it, so a concurrent write can
	 *  never land after a stale failure (which would fork memory and disk). */
	readonly #appendQueues = new Map<string, Promise<unknown>>();
	readonly #closed = new Set<string>();
	/** The close barrier of each session being closed or closed (coalesced: a second `close` reuses the first). */
	readonly #closing = new Map<string, Promise<void>>();

	constructor(root: string, opts?: { lockAdapter?: LockAdapter }) {
		this.root = root;
		this.#lockAdapter = opts?.lockAdapter ?? nativeLockAdapter;
		// R6: PRIVATE by default. Under the common umask 022 this came out
		// 0755 and the logs 0644 — a session's full transcript, prompts and
		// tool inputs and the contents of every file the model read, was
		// world-readable on a shared machine. `auth.json` has been 0700/0600
		// since the credential store shipped; the logs are no less sensitive
		// and were never given the same treatment.
		//
		// EXISTING FILES ARE NOT MIGRATED. Changing modes under someone's
		// feet is its own surprise, and a deliberate 0644 is a choice kiso
		// should not silently reverse. A fresh home is private; an old one
		// stays as its owner left it.
		mkdirSync(root, { recursive: true, mode: 0o700 });
		fsyncDir(root);
	}

	// ── paths and the cross-process lock ─────────────────────────────────

	private pathFor(sessionId: string): string {
		if (!ID_PATTERN.test(sessionId)) {
			throw new Error(`invalid session id: ${sessionId}`);
		}
		return join(this.root, `${sessionId}.jsonl`);
	}

	private lockPathFor(sessionId: string): string {
		return join(this.root, `${sessionId}.lock`);
	}

	/**
	 * Take the single-writer lock (R-G 0.1.47, ADR-0050): the identity-
	 * confirmed link lock (see lock-adapter.ts). The adapter decides
	 * possession by atomic filesystem operations; a dead holder is taken
	 * over by identity confirmation (rename-away → verify → link), a live
	 * foreign writer refuses. No recursion, no deletion, no window between
	 * writers. The adapter's `cancelled` callback throws the store's closed
	 * message so a close() that landed mid-acquisition aborts it
	 * immediately (round 5 P1-3).
	 */
	private async acquireLock(sessionId: string): Promise<void> {
		// round 5(P1-2): a lock is held only while THIS instance's handle is
		// held — a displaced/dead lock must never be trusted as "locked".
		if (this.lockHeld(sessionId)) return;
		const inFlight = this.#lockAcquiring.get(sessionId);
		if (inFlight !== undefined) return inFlight;
		const attempt = this.#acquireLockOnce(sessionId).finally(() => this.#lockAcquiring.delete(sessionId));
		this.#lockAcquiring.set(sessionId, attempt);
		return attempt;
	}

	/** round 5(P1-2): true only while THIS instance holds its handle. */
	private lockHeld(sessionId: string): boolean {
		return this.#lockHandles.has(sessionId);
	}

	async #acquireLockOnce(sessionId: string): Promise<void> {
		const lockPath = this.lockPathFor(sessionId);
		const handle = await this.#lockAdapter.acquire(lockPath, sessionId, () => {
			if (this.#closed.has(sessionId)) {
				throw closedError(sessionId);
			}
		});
		// round 5(P1-3): a close() that landed while we waited ends the
		// acquisition immediately — no lock outlives the instance.
		if (this.#closed.has(sessionId)) {
			handle.release();
			throw closedError(sessionId);
		}
		this.#lockHandles.set(sessionId, handle);
	}

	/**
	 * Release OUR lock only: release OUR handle (the adapter leaves the
	 * empty released marker at the path — never a deletion). A foreign
	 * close can never release another writer's lock (ADR-0050).
	 */
	private releaseLock(sessionId: string): void {
		const handle = this.#lockHandles.get(sessionId);
		if (handle === undefined) return;
		this.#lockHandles.delete(sessionId);
		handle.release();
	}

	/**
	 * The live process OTHER than this one that holds `sessionId`'s write lock, or null (finding #42): what a host asks before
	 * it calls an open run interrupted, or writes to a session another process is driving.
	 *
	 * A READ: it takes no lock and writes nothing, and the answer can be stale the moment it returns, so it never stands in for
	 * the lock (an append still takes it, and refuses with `LockedError`). It can err both ways. A dead holder's pid worn by a
	 * new process is recognised by that process having started after the lock was written; where the start time cannot be
	 * read, such a process is still reported. And the takeover rules do not use this check: a session read as free here can
	 * still refuse an append, naming the pid.
	 */
	holder(sessionId: string): { readonly pid: number } | null {
		const pid = foreignHolder(this.lockPathFor(sessionId));
		return pid === null ? null : { pid };
	}

	// ── append: lock, open, repair, CAS, write, fsync ────────────────────

	/** Write-ahead: every correctness-bearing event is durable (written +
	 *  fsynced) before returning; a streamed fragment is written, and the
	 *  next synced event makes it durable (ADR-0025 Decision 5 as amended,
	 *  ADR-0052). */
	async append(sessionId: string, runId: string, event: Event): Promise<void> {
		if (this.#closed.has(sessionId)) {
			throw closedError(sessionId);
		}
		this.pathFor(sessionId); // id validated before ANY file side effect
		// round 5(P1-1): the WHOLE critical section is serialized per session
		// on this instance — and a rejection PROPAGATES to every append
		// queued behind it: a concurrent write can never land after a
		// stale failure that poisoned the session.
		const previous = this.#appendQueues.get(sessionId) ?? Promise.resolve();
		const run = previous.then(() => this.#appendOnce(sessionId, runId, event));
		this.#appendQueues.set(sessionId, run);
		try {
			await run;
		} finally {
			if (this.#appendQueues.get(sessionId) === run) {
				this.#appendQueues.delete(sessionId);
			}
		}
	}

	async #appendOnce(sessionId: string, runId: string, event: Event): Promise<void> {
		// round 5(P1-3): close() may have returned while we waited — the
		// lifecycle barrier is re-checked after the lock acquisition.
		if (this.#closed.has(sessionId)) {
			throw closedError(sessionId);
		}
		await this.acquireLock(sessionId);
		if (this.#closed.has(sessionId)) {
			// A close() began while we waited for the lock: refuse. The close
			// barrier waits for this append to settle and then releases the
			// lock and the fd itself (one owner of the cleanup).
			throw closedError(sessionId);
		}
		// R-G 0.1.47 (ADR-0050): possession is RE-CHECKED at every append —
		// the file must still name this handle's pid AND token. A displaced
		// holder's next append SELF-REFUSES honestly (strict refusal, no
		// retry): never a lockless write, never a second writer.
		const handle = this.#lockHandles.get(sessionId);
		if (handle === undefined || !handle.verify()) {
			throw new LockedError(`session ${sessionId} is locked by another writer`);
		}
		let fd: number;
		try {
			fd = this.fd(sessionId);
		} catch (err) {
			// The lock was acquired but the JSONL could not be opened:
			// release the lock — it must not leak (A group).
			this.releaseLock(sessionId);
			throw err;
		}
		repairTornTail(fd);
		// Expected-last-seq CAS against the file's REAL last committed seq
		// (A group): a stale preloaded handle cannot write a duplicate seq.
		const last = lastCommittedSeq(fd);
		const expected = (last ?? -1) + 1;
		if (event.seq !== expected) {
			throw new StaleWriterError(expected, event.seq);
		}
		const line = `${JSON.stringify({ runId, ts: Date.now(), event })}\n`;
		// Windows: the log is open read-write (see fd()), so the append is a
		// write at the end — the lock makes this the only writer
		if (process.platform === "win32") writeSync(fd, line, fstatSync(fd).size);
		else appendFileSync(fd, line);
		// A streamed fragment is not a durability boundary: it belongs to a
		// turn that is uncommitted until its stop is durable, and the next
		// synced event (the call's end, the text's end, the stop) flushes
		// it. Syncing each one cost minutes for a long streamed argument.
		// A process kill loses nothing either way: the write is already in
		// the OS page cache.
		//
		// The sync runs on the thread pool, off the event loop (owner, 2026-11-25:
		// other Works keep running while this one syncs). The append still
		// resolves only after it, the per-session queue keeps one write and one
		// sync at a time, and the writer lock is held until it settles: a
		// close() waits for it (the lock covers the durability boundary, not
		// only the write).
		if (!STREAMED_FRAGMENTS.has(event.type)) await fsyncAsync(fd);
	}

	/** A claim or a release in the queue every append of the session goes through (round 5 P1-1): `op` runs when everything queued
	 *  before it has settled. With `always` it runs after a failure too (a release must not leak the lock); otherwise a failure ahead
	 *  of it is its own. */
	async #queued<T>(sessionId: string, op: (self: Promise<T>) => Promise<T>, always = false): Promise<T> {
		const previous = this.#appendQueues.get(sessionId) ?? Promise.resolve();
		let self!: Promise<T>;
		const go = (): Promise<T> => op(self);
		self = always ? previous.then(go, go) : previous.then(go);
		this.#appendQueues.set(sessionId, self);
		try {
			return await self;
		} finally {
			if (this.#appendQueues.get(sessionId) === self) this.#appendQueues.delete(sessionId);
		}
	}

	#claim(sessionId: string, expectedSeq: number): Promise<ClaimResult> {
		if (this.#closed.has(sessionId)) return Promise.reject(closedError(sessionId));
		this.pathFor(sessionId); // id validated before ANY file side effect
		return this.#queued(sessionId, async () => {
			if (this.#closed.has(sessionId)) throw closedError(sessionId);
			const had = this.lockHeld(sessionId);
			const held = (): ClaimResult => ({ kind: "held", pid: this.holder(sessionId)?.pid ?? null });
			try {
				await this.acquireLock(sessionId);
			} catch (err) {
				if (err instanceof LockedError) return held();
				throw err;
			}
			// a close() that began while we waited cleans up itself (the barrier waits for this claim)
			if (this.#closed.has(sessionId)) throw closedError(sessionId);
			if (!(this.#lockHandles.get(sessionId)?.verify() ?? false)) {
				this.#letGo(sessionId); // displaced: the handle is worthless, and its release leaves the rival's lock alone
				return held();
			}
			let next: number;
			try {
				const fd = this.fd(sessionId);
				repairTornTail(fd);
				next = (lastCommittedSeq(fd) ?? -1) + 1;
			} catch (err) {
				if (!had) this.#letGo(sessionId);
				throw err;
			}
			if (next !== expectedSeq) {
				if (!had) this.#letGo(sessionId);
				return { kind: "behind", seq: next };
			}
			return { kind: "claimed" };
		});
	}

	#release(sessionId: string): Promise<ReleaseResult> {
		this.pathFor(sessionId); // id validated before ANY file side effect
		// a closed session's barrier owns its cleanup
		if (this.#closed.has(sessionId)) return Promise.resolve({ kind: "released" });
		return this.#queued<ReleaseResult>(
			sessionId,
			async (self) => {
				if (this.#appendQueues.get(sessionId) !== self) return { kind: "queued" };
				this.#letGo(sessionId);
				return { kind: "released" };
			},
			true,
		);
	}

	/** Close the fd and release OUR lock, leaving the session open for this store (a release, or a claim giving back what it took). */
	#letGo(sessionId: string): void {
		const fd = this.#fds.get(sessionId);
		try {
			if (fd !== undefined) {
				this.#fds.delete(sessionId);
				closeSync(fd);
			}
		} finally {
			this.releaseLock(sessionId);
		}
	}

	/**
	 * Open (creating if needed) the session file. The torn tail is repaired
	 * here AND before every append — an in-process append failure cannot
	 * poison the next one. The parent directory is fsynced so the file's
	 * existence survives a crash.
	 */
	private fd(sessionId: string): number {
		const existing = this.#fds.get(sessionId);
		if (existing !== undefined) return existing;

		const path = this.pathFor(sessionId);
		// R6: the mode applies at CREATION only — an existing log keeps
		// whatever it has, which is the not-migrated rule above.
		// Windows: a handle opened for append can be neither flushed nor
		// truncated (FlushFileBuffers and SetEndOfFile need the write access
		// append mode drops), so the log opens read-write there
		const fd = openSync(path, process.platform === "win32" ? constants.O_RDWR | constants.O_CREAT : "a+", 0o600);
		repairTornTail(fd);
		fsyncDir(dirname(path));
		this.#fds.set(sessionId, fd);
		return fd;
	}

	// ── load: strict replay ──────────────────────────────────────────────

	/**
	 * Replay a session's log. The ONLY tolerated damage is a partial final
	 * line (a crash mid-write): it is dropped and the contiguous prefix is
	 * returned. Anything else — mid-file garbage, valid JSON that is not a
	 * kiso record, a seq that is not 0..N — throws StoreCorruptionError.
	 */
	load(sessionId: string): StoreRecord[] {
		const path = this.pathFor(sessionId);
		if (!existsSync(path)) {
			this.#loaded.delete(sessionId);
			return [];
		}
		const fresh = this.#loadTail(sessionId, path);
		if (fresh !== null) return fresh;
		const fd = openSync(path, "r");
		try {
			const st = fstatSync(fd);
			// where the log ends is fixed here, at its last newline: the bytes before it never change, while a torn tail after it can
			// be cut and written over by another process between two pieces
			const end = lastNewlineOffset(fd, st.size) + 1;
			const { records, committed } = readCommitted((into, at) => readSync(fd, into, 0, Math.min(into.length, end - at), at), end);
			this.#loaded.set(sessionId, { dev: st.dev, ino: st.ino, size: st.size, mtimeMs: st.mtimeMs, committed, records });
			return records.slice();
		} finally {
			closeSync(fd);
		}
	}

	/**
	 * The log read again only from where the last load stopped, when the file is the same file (device and inode) and has
	 * only grown past that point, which is how this store writes it: append-only, a torn tail truncated. Anything else (a
	 * shorter file, another inode, the same size with a new mtime, a last committed byte that is not a newline) is read whole
	 * by the strict path below, so a cached read never stands in for one that would have refused. Each caller gets its own
	 * array; the records themselves are shared and never mutated.
	 */
	#loadTail(sessionId: string, path: string): StoreRecord[] | null {
		const held = this.#loaded.get(sessionId);
		if (held === undefined) return null;
		let st: ReturnType<typeof statSync>;
		try {
			st = statSync(path);
		} catch {
			return null;
		}
		if (st.dev !== held.dev || st.ino !== held.ino || st.size < held.committed) return null;
		if (st.size === held.size && st.mtimeMs === held.mtimeMs) return held.records.slice();
		if (st.size === held.size) return null;
		const fd = openSync(path, "r");
		let chunk: Buffer;
		try {
			const from = held.committed - 1;
			chunk = Buffer.alloc(st.size - from);
			let got = 0;
			while (got < chunk.length) {
				const n = readSync(fd, chunk, got, chunk.length - got, from + got);
				if (n === 0) break;
				got += n;
			}
			chunk = chunk.subarray(0, got);
		} finally {
			closeSync(fd);
		}
		if (held.committed > 0 && chunk[0] !== 0x0a) return null; // the byte before the new part must end a committed line
		const body = held.committed > 0 ? chunk.subarray(1) : chunk;
		const end = body.lastIndexOf(0x0a);
		const records = held.records.slice();
		if (end >= 0) {
			for (const text of body.subarray(0, end).toString("utf8").split("\n")) {
				if (text === "") continue;
				let parsed: unknown;
				try {
					parsed = JSON.parse(text);
				} catch {
					return null; // the strict path names it
				}
				if (!isRecord(parsed) || parsed.event.seq !== records.length) return null;
				records.push(parsed);
			}
		}
		this.#loaded.set(sessionId, { dev: st.dev, ino: st.ino, size: st.size, mtimeMs: st.mtimeMs, committed: held.committed + (end >= 0 ? end + 1 : 0), records });
		return records.slice();
	}

	has(sessionId: string): boolean {
		return existsSync(this.pathFor(sessionId));
	}

	/**
	 * 0.40.0 dogfood (the owner: /resume still waited seconds): the session
	 * ids, from the directory alone — no log is opened. `list()` reads every
	 * log whole to title it (one owner session is 83 MB); a caller that
	 * needs only the ids must never pay that. An empty log is skipped, as
	 * list() skips it.
	 */
	/** Fork `parent` after the run that ended at `afterSeq` (absent: its last finished run): a new session with the
	 *  conversation up to there and nothing after (fork.ts). Throws ForkRefusedError, in words, when it cannot. */
	fork(parent: string, options?: { readonly afterSeq?: number }): { readonly id: string; readonly origin: ForkOrigin } {
		this.pathFor(parent); // the id is checked before any file is read
		return forkSession(this.root, parent, options?.afterSeq);
	}

	ids(): string[] {
		const out: string[] = [];
		for (const entry of readdirSync(this.root)) {
			if (!entry.endsWith(".jsonl")) continue;
			try {
				if (statSync(join(this.root, entry)).size === 0) continue;
			} catch {
				continue;
			}
			out.push(entry.slice(0, -".jsonl".length));
		}
		return out.sort();
	}

	list(): SessionMeta[] {
		const metas: SessionMeta[] = [];
		for (const entry of readdirSync(this.root)) {
			if (!entry.endsWith(".jsonl")) continue;
			const id = entry.slice(0, -".jsonl".length);
			const records = this.load(id);
			if (records.length === 0) continue;
			metas.push({
				id,
				// Graphite R3d: the name the person gave the session, when it has
				// one; the title derived from its first real line otherwise
				title: readSessionName(this.root, id) ?? sessionTitle(records),
				events: records.length,
				runs: new Set(records.map((r) => r.runId)).size,
				createdAt: records[0]?.ts ?? 0,
				updatedAt: records.at(-1)?.ts ?? 0,
				...((origin) => (origin === null ? {} : { forkedFrom: origin.session }))(readForkOrigin(this.root, id)),
				...((by) => (by === null ? {} : { startedBy: by.slice(by.lastIndexOf("/") + 1) }))(readStartedBy(this.root, id)),
				...(readOneOff(this.root, id) ? { oneOff: true as const } : {}),
			});
		}
		return metas.sort((a, b) => a.id.localeCompare(b.id));
	}

	// ── lifecycle ────────────────────────────────────────────────────────

	/**
	 * Close a session: a barrier (owner, 2026-11-25). It refuses every new
	 * append at once, waits for the WHOLE append chain already queued (an
	 * append still waiting for the lock included, and the admitted one's sync),
	 * then ALWAYS closes the fd and ALWAYS releases OUR lock, and only then
	 * settles; an append or sync error seen while waiting is propagated after
	 * the cleanup. After it settles nothing of this session is held. Coalesced
	 * and idempotent: a second call returns the first barrier.
	 */
	close(sessionId: string): Promise<void> {
		this.pathFor(sessionId); // id validated before ANY file side effect
		let barrier = this.#closing.get(sessionId);
		if (barrier === undefined) {
			this.#closed.add(sessionId);
			barrier = this.#closeOnce(sessionId);
			this.#closing.set(sessionId, barrier);
		}
		for (const listener of closeListeners.get(this) ?? []) {
			try {
				listener(sessionId);
			} catch {
				// a listener's failure never changes the close: the barrier is already running
			}
		}
		return barrier;
	}

	async #closeOnce(sessionId: string): Promise<void> {
		let failure: { readonly error: unknown } | null = null;
		const note = (error: unknown): void => {
			if (failure === null && !(typeof error === "object" && error !== null && closedRefusals.has(error))) failure = { error };
		};
		// the whole chain: appends queued before the close (they refuse when their turn comes) and the admitted one (its sync included)
		for (;;) {
			const chain = this.#appendQueues.get(sessionId) ?? this.#lockAcquiring.get(sessionId);
			if (chain === undefined) break;
			try {
				await chain;
			} catch (error) {
				note(error);
			}
			if (this.#appendQueues.get(sessionId) === chain) this.#appendQueues.delete(sessionId);
			if (this.#lockAcquiring.get(sessionId) === chain) this.#lockAcquiring.delete(sessionId);
		}
		const fd = this.#fds.get(sessionId);
		if (fd !== undefined) {
			this.#fds.delete(sessionId);
			try {
				closeSync(fd);
			} catch (error) {
				note(error);
			}
		}
		try {
			this.releaseLock(sessionId);
		} catch (error) {
			note(error);
		}
		if (failure !== null) throw (failure as { readonly error: unknown }).error;
	}

	/** Close every session this instance holds anything of: every close is started and awaited (none is abandoned when another fails); after
	 *  it settles the store holds no fd and no lock; it rejects with the one error, or an AggregateError of several. */
	async closeAll(): Promise<void> {
		const ids = new Set([...this.#fds.keys(), ...this.#lockHandles.keys(), ...this.#appendQueues.keys(), ...this.#lockAcquiring.keys()]);
		const settled = await Promise.allSettled([...ids].map((id) => this.close(id)));
		const errors = settled.flatMap((r) => (r.status === "rejected" ? [r.reason as unknown] : []));
		if (errors.length === 1) throw errors[0];
		if (errors.length > 1) throw new AggregateError(errors, `${errors.length} sessions did not close cleanly`);
	}
}

function isRecord(value: unknown): value is StoreRecord {
	if (typeof value !== "object" || value === null) return false;
	const v = value as Record<string, unknown>;
	return typeof v.runId === "string" && typeof v.ts === "number" && isKisoEvent(v.event);
}

/**
 * If the file does not end with a newline, truncate to the last complete
 * line (or 0) — the torn-tail repair. Runs on open AND before every append,
 * so an in-process append failure cannot poison the next one.
 */
function repairTornTail(fd: number): void {
	const size = fstatSync(fd).size;
	if (size === 0) return;
	const last = Buffer.alloc(1);
	readSync(fd, last, 0, 1, size - 1);
	if (last[0] === 0x0a) return; // ends cleanly
	const lastNewline = lastNewlineOffset(fd, size);
	ftruncateSync(fd, lastNewline + 1);
	fsyncSync(fd);
}

/** Offset of the last '\n' in the file, or -1 when none exists. */
function lastNewlineOffset(fd: number, size: number): number {
	const chunk = 64 * 1024;
	let offset = size;
	while (offset > 0) {
		const readLen = Math.min(chunk, offset);
		const buf = Buffer.alloc(readLen);
		offset -= readLen;
		readSync(fd, buf, 0, readLen, offset);
		const idx = buf.lastIndexOf(0x0a);
		if (idx !== -1) return offset + idx;
	}
	return -1;
}

/**
 * The seq of the file's last COMMITTED (newline-terminated) record —
 * the CAS anchor. Grows the tail read until the last record parses.
 */
function lastCommittedSeq(fd: number): number | undefined {
	const size = fstatSync(fd).size;
	if (size === 0) return undefined;
	let chunk = 4096;
	while (true) {
		const readLen = Math.min(chunk, size);
		const buf = Buffer.alloc(readLen);
		readSync(fd, buf, 0, readLen, size - readLen);
		const lines = buf
			.toString("utf8")
			.split("\n")
			.filter((l) => l.trim() !== "");
		if (lines.length > 0) {
			try {
				const parsed = JSON.parse(lines[lines.length - 1]!) as { event?: { seq?: unknown } };
				if (typeof parsed?.event?.seq !== "number") {
					throw new Error("not a record");
				}
				return parsed.event.seq;
			} catch {
				if (readLen >= size) {
					throw new StoreCorruptionError("cannot determine the last committed seq — the tail is not a record");
				}
				chunk *= 2;
				continue;
			}
		}
		if (readLen >= size) return undefined;
		chunk *= 2;
	}
}

/** First-party (`./internal`, never the root): who hears a session close: every `close(id)` call, as it returns its barrier. The agent uses
 *  it to drop its live-session entry (recall's live-log read); kept off the class so the public `SessionStore` does not move. */
const closeListeners = new WeakMap<SessionStore, Set<(sessionId: string) => void>>();
export function onSessionClose(store: SessionStore, listener: (sessionId: string) => void): () => void {
	let listeners = closeListeners.get(store);
	if (listeners === undefined) closeListeners.set(store, (listeners = new Set()));
	listeners.add(listener);
	return () => void listeners.delete(listener);
}
/** First-party test probe: how many close listeners a store holds. */
export function sessionCloseListenerCount(store: SessionStore): number {
	return closeListeners.get(store)?.size ?? 0;
}

/** The store's own refusal of an append because the session is being closed: not an error of the close itself. */
const closedRefusals = new WeakSet<object>();
function closedError(sessionId: string): Error {
	const error = new Error(`session store is closed for ${sessionId}`);
	closedRefusals.add(error);
	return error;
}

/** fsync on libuv's thread pool: the event loop keeps running while the disk flushes. */
function fsyncAsync(fd: number): Promise<void> {
	return new Promise((resolve, reject) => fsync(fd, (error) => (error === null ? resolve() : reject(error))));
}

/** The streamed fragments the store writes without their own sync. */
const STREAMED_FRAGMENTS: ReadonlySet<string> = new Set(["text_delta", "thinking", "tool_call_input_delta"]);

/** Durability of directory entries: fsync the directory itself. */
function fsyncDir(dir: string): void {
	let fd: number | undefined;
	try {
		fd = openSync(dir, "r");
		fsyncSync(fd);
	} catch {
		// Some platforms refuse dir fsync; the file-level fsync still holds.
	} finally {
		if (fd !== undefined) closeSync(fd);
	}
}

export type { Event };
