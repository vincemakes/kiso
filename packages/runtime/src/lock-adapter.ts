/**
 * LockAdapter — the cross-process single-writer lock contract (R-G 0.1.47,
 * ADR-0050).
 *
 * The default adapter is the identity-confirmed link lock — a pure Node
 * mechanism. Node's stdlib has no advisory-lock primitive (the round-4
 * python3 flock helper is the dependency this round retires), so possession
 * of `<id>.lock` is decided by atomic filesystem operations, and the file
 * itself carries the holder's identity.
 *
 * The protocol (the decision path is synchronous — no awaits between the
 * read and the act):
 *
 * acquire — read the identity; if it is absent or names a dead pid (fresh
 *   path / dead holder / stale residue): rename the path away (atomic —
 *   exactly one contender wins), re-read what was moved, and if it differs
 *   from what was judged (a rival's LIVE file got moved) abort the takeover
 *   and restore-or-keep. Then write MY identity to a temp file, fsync it,
 *   and LINK it at the final path (atomic create-if-absent). The link is
 *   the only way the final path ever exists — a kill can never leave an
 *   empty or half-written lock (see the fsync note below). A live foreign
 *   identity refuses immediately; a live identity naming OUR OWN process is
 *   a same-process writer's residue (round 5) and is retried until its
 *   release or the cap.
 *
 * verify — possession is re-checked at every append: the file must still
 *   name this handle's pid AND token. Failure is a STRICT refusal — no
 *   retry, no wait heuristic (ADR-0050: the guard must be reason-able; a
 *   displaced holder fails honestly and the session resumes from a fresh
 *   store — never two writers). An ABSENT path is not a failure but an
 *   undecided state — a contender's rename-away in flight — so the check
 *   first waits, bounded, for the path to exist, then compares strictly
 *   (Amendment 3, see ABSENT_PATH_WAIT_MS).
 *
 * release — if the path no longer names me, touch nothing (ADR-0067);
 *   else rename my file away, confirm it is mine, leave the EMPTY
 *   released marker (the path is never deleted — a contender must be able
 *   to read it), remove the tombstone. A moved rival's file is
 *   restored-or-kept, never clobbered.
 *
 * The fsync-before-link order is LOAD-BEARING: the temp file is fully
 * written AND fsynced before the final name is linked, so a power loss can
 * never produce an empty or half-written file at the final path — the
 * inode's data is durable before the name exists. The final path itself
 * needs no directory fsync: if the name is lost in a crash, the holder
 * died with it, and the residue is acquirable (ADR-0050 §crash-durability).
 *
 * The identity FILE format is the cross-version channel (unchanged from
 * round 4): modern `{"pid": number, "token": string}`, legacy bare-pid
 * (string or JSON number), empty (the released marker / a legacy-format
 * writer's create window), half-written (crash residue). A legacy-format
 * writer sees a live modern identity and refuses to take over; we refuse a
 * live foreign legacy pid. Empty and half-written files are taken over as
 * residue — under the documented QUARANTINE upgrade contract (round 5
 * P1-4), no live legacy holder exists to be split (ADR-0050 §migration).
 *
 * Hard-link dependence: linkSync requires a link-capable filesystem
 * (macOS/Linux/Windows NTFS). EPERM/ENOTSUP is an honest
 * LockUnavailableError carrying the errno — never a silent degradation to
 * a weaker scheme (that would re-open the empty-file window, ADR-0050).
 *
 * Test-only affordances (KISO_LOCK_TEST_* env, default off): the race
 * gates (native-lock-race.test.ts) freeze a contender between the read and
 * the rename-away, and between the rename-away and the verify, via fixed
 * pauses plus SIGSTOP/SIGCONT, and locate the freeze points via
 * ready-marker files (ADR-0050 §test affordances). ADR-0067's kill -9 gate
 * adds one more: a release stopped after moving its lock away.
 */

import { execFileSync } from "node:child_process";
import { closeSync, existsSync, fsyncSync, linkSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";

/** A live foreign writer owns the lock — never taken over. */
export class LockedError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "LockedError";
	}
}

/** The mechanism cannot operate (fs/link failure) — never a lock conflict. */
export class LockUnavailableError extends Error {
	constructor(reason: string) {
		super(`session locking unavailable: ${reason}`);
		this.name = "LockUnavailableError";
	}
}

export interface LockHandle {
	readonly pid: number;
	readonly token: string;
	/** True iff the lock file at the path still names THIS identity. */
	verify(): boolean;
	/** Idempotent release; the path is left as the empty released marker. */
	release(): void;
}

export interface LockAdapter {
	readonly name: string;
	/**
	 * Take (or take over) the lock at lockPath. Rejects with LockedError
	 * when a live foreign writer owns it (or the same-process-residue retry
	 * cap is hit), LockUnavailableError when the mechanism cannot operate.
	 * cancelled() is invoked at each retry decision and may throw to abort
	 * the acquisition (the store's lifecycle barrier).
	 */
	acquire(lockPath: string, sessionId: string, cancelled: () => void): Promise<LockHandle>;
}

/**
 * ADR-0050 Amendment 1 (Finding R-I-1): the liveness probe is
 * state-aware. A dead holder can linger in the process table after a
 * kill — the exiting state (STAT E on macOS: the kill landing while a
 * pty syscall is blocked, the dead session's terminal left open) or an
 * un-reaped zombie (STAT Z). POSIX reports BOTH alive to kill(pid, 0)
 * (they exist until reaped), so the takeover refused a holder that can
 * never execute another session write. Both states are probed and
 * judged DEAD. A probe failure (unreadable state) maintains the
 * pre-amendment behavior — alive, the fail-safe refusal (prefer a false
 * refusal over a double-write). Live-process semantics and the PID-reuse
 * rules do not move: a live foreign writer is still refused.
 *
 * ADR-0050 Amendment 2 (Finding R-I-p-3): the state letters are matched
 * ANYWHERE in the state string, not as the first character. The
 * exit-path linger's ps output is "?E" — the first character is the
 * no-controlling-terminal marker "?", with the E sitting AFTER it — so
 * first-character matching judged the finding's own documented shape
 * alive. The ps state alphabet (macOS + Linux) has no flag letters
 * "E"/"Z": an occurrence anywhere is the process-state code, and the
 * holder is dead.
 */
function isAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
	} catch (err) {
		return (err as NodeJS.ErrnoException).code === "EPERM";
	}
	const state = processState(pid);
	// A null state (probe failure) keeps the pre-amendment behavior —
	// judged alive, the fail-safe refusal.
	return state === null || (!state.includes("E") && !state.includes("Z"));
}

/**
 * The process state via `ps -o state= -p <pid>` (macOS/Linux) — the
 * whole state string (a multi-char string like "Ss+" or "?E" is a
 * combined flag set; the E/Z process-state codes may sit after the "?"
 * no-tty marker or other flag letters, so the matching in isAlive scans
 * the whole string). An empty or unreadable state — the process
 * vanished between the kill and the probe, or ps itself failed —
 * returns null; isAlive's fail-safe branch then judges the holder alive
 * (the pre-amendment behavior).
 */
function processState(pid: number): string | null {
	try {
		const state = execFileSync("ps", ["-o", "state=", "-p", String(pid)], { encoding: "utf8" }).trim();
		return state.length > 0 ? state : null;
	} catch {
		return null;
	}
}

/** ADR-0062: whether a live process other than this one holds the lock at `lockPath`: the session is open elsewhere (the
 *  terminal, or another host). An absent, empty or unreadable lock, or a dead holder, is not held. */
export function heldElsewhere(lockPath: string): boolean {
	const pid = readLockIdentity(lockPath)?.pid;
	return pid !== undefined && pid !== process.pid && isAlive(pid);
}

/** finding #42: the pid of the live process other than this one that holds the lock at `lockPath`, or null. Beyond
 *  `heldElsewhere`'s liveness, a process that STARTED AFTER the lock was written cannot have written it (the pid was reused),
 *  so it is not reported. A read only: acquire does not apply that rule (ADR-0050 §PID reuse stands). One `ps` answers both
 *  questions, since a host asks this on every look at a held session. */
export function foreignHolder(lockPath: string): number | null {
	const pid = readLockIdentity(lockPath)?.pid;
	if (pid === undefined || pid === process.pid) return null;
	try {
		process.kill(pid, 0);
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code !== "EPERM") return null;
	}
	const seen = stateAndStart(pid);
	if (seen === null) return pid; // unreadable: judged alive, and the holder (the fail-safe side, as in isAlive)
	if (seen.state.includes("E") || seen.state.includes("Z")) return null; // exiting or unreaped: dead (ADR-0050 Amendments 1, 2)
	let written: number;
	try {
		written = statSync(lockPath).mtimeMs;
	} catch {
		return null; // the lock went away between the two reads
	}
	// `lstart` states whole seconds and the two clocks are read apart: a margin, on the side of reporting the holder
	return seen.started !== null && seen.started > written + 2_000 ? null : pid;
}

/** The process's state string and when it started (`ps -o state= -o lstart=`, an absolute local time; null when that form
 *  does not parse), or null when `ps` cannot say (none on this system, a vanished process). */
function stateAndStart(pid: number): { readonly state: string; readonly started: number | null } | null {
	try {
		const row = /^(\S+)\s*(.*)$/.exec(execFileSync("ps", ["-o", "state=", "-o", "lstart=", "-p", String(pid)], { encoding: "utf8", env: { ...process.env, LC_ALL: "C" }, stdio: ["ignore", "pipe", "ignore"] }).trim());
		if (row === null) return null;
		const started = Date.parse(row[2]!);
		return { state: row[1]!, started: Number.isFinite(started) ? started : null };
	} catch {
		return null;
	}
}

/**
 * Read a lock file's holder identity (round 4 formats, unchanged — the
 * cross-version channel). Empty, unreadable, or half-written locks have no
 * identity: they are residue, taken over (ADR-0050 §migration).
 */
function readLockIdentity(lockPath: string): { pid?: number; token?: string } | null {
	let raw: string;
	try {
		raw = readFileSync(lockPath, "utf8");
	} catch {
		return null;
	}
	const trimmed = raw.trim();
	if (trimmed === "") return null;
	let parsed: unknown;
	try {
		parsed = JSON.parse(trimmed);
	} catch {
		parsed = trimmed; // half-written JSON — try as a bare pid
	}
	if (typeof parsed === "number" && Number.isInteger(parsed)) {
		return { pid: parsed }; // JSON.parse("123") — a legacy bare pid
	}
	if (typeof parsed === "string") {
		const pid = Number.parseInt(parsed, 10);
		return Number.isFinite(pid) ? { pid } : null;
	}
	if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
		const v = parsed as Record<string, unknown>;
		return {
			...(typeof v.pid === "number" ? { pid: v.pid } : {}),
			...(typeof v.token === "string" ? { token: v.token } : {}),
		};
	}
	return null;
}

function sameIdentity(
	a: { pid?: number; token?: string } | null,
	b: { pid?: number; token?: string } | null,
): boolean {
	if (a === null && b === null) return true;
	if (a === null || b === null) return false;
	return a.pid === b.pid && (a.token ?? null) === (b.token ?? null);
}

function unavailable(err: unknown): LockUnavailableError {
	const e = err as NodeJS.ErrnoException;
	return new LockUnavailableError(`${e.code ?? "?"}: ${e.message}`);
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * The tokens of the lock handles THIS process holds, or is in the middle of
 * publishing. A lock naming our pid is a same-process writer's residue only
 * when its token is in here; any other token was left by a PREVIOUS process
 * that had the same pid — in a container node is pid 1, so a SIGKILLed
 * container's lock names the next container's pid too. Kept on globalThis so
 * a second copy of this module in the same process shares one answer.
 */
const HELD_KEY = Symbol.for("kiso.lock-adapter.held-tokens");
const held: Set<string> = ((globalThis as Record<symbol, unknown>)[HELD_KEY] ??= new Set<string>()) as Set<string>;

/**
 * ADR-0050 Amendment 3: how long a possession check waits for an ABSENT
 * lock path to name someone again. A holder's path is never deleted (a
 * release leaves the empty marker, and a released handle never checks), so
 * while a handle is held the path is absent only inside a contender's
 * rename-away: a false-dead reader moved the LIVE file and is about to
 * restore it (or a third contender links in first and the holder is
 * displaced). Both outcomes are microseconds away unless the mover is
 * descheduled; reading the gap as "lost" refused a holder whose file then
 * came back, and the mover then refused against that file: zero writers.
 * The bound only matters when the mover died inside its window.
 */
const ABSENT_PATH_WAIT_MS = 1_000;
const pause = new Int32Array(new SharedArrayBuffer(4));

/** Returns `lockPath` once it exists, or after ABSENT_PATH_WAIT_MS. Synchronous on purpose: verify() is, and the
 *  decision path stays free of awaits (a blocking 1 ms wait, not a spin). */
function waitForPath(lockPath: string): string {
	const deadline = Date.now() + ABSENT_PATH_WAIT_MS;
	while (!existsSync(lockPath) && Date.now() < deadline) Atomics.wait(pause, 0, 0, 1);
	return lockPath;
}

class NativeLockHandle implements LockHandle {
	readonly pid: number;
	readonly token: string;
	readonly #lockPath: string;
	readonly #tombstone: string;
	#released = false;

	constructor(lockPath: string, tombstone: string, identity: { pid: number; token: string }) {
		this.#lockPath = lockPath;
		this.#tombstone = tombstone;
		this.pid = identity.pid;
		this.token = identity.token;
	}

	verify(): boolean {
		if (this.#released) return false;
		const now = readLockIdentity(waitForPath(this.#lockPath));
		return now !== null && now.pid === this.pid && now.token === this.token;
	}

	release(): void {
		if (this.#released) return;
		this.#released = true;
		held.delete(this.token);
		// ADR-0067 rule 6: a handle that lost possession touches nothing. Moving a new holder's file away, even to restore it a
		// moment later, leaves the path absent in between, and a third contender could link in and displace the holder. An ABSENT
		// path names no one: it is a contender's rename-away in flight, and the file may come back naming this handle (Amendment 3).
		// So the release waits for it as verify() does; deciding at once would forget a lock that then names this live process.
		const now = readLockIdentity(waitForPath(this.#lockPath));
		if (now === null || now.pid !== this.pid || now.token !== this.token) return;
		try {
			renameSync(this.#lockPath, this.#tombstone);
			// Test-only (ADR-0067's kill -9 gate): stop between moving the lock away and leaving the released marker
			const releasePause = Number(process.env.KISO_LOCK_TEST_PAUSE_RELEASE_MS ?? 0) || 0;
			if (releasePause > 0) {
				const readyDir = process.env.KISO_LOCK_TEST_READY_DIR;
				if (readyDir !== undefined) writeFileSync(join(readyDir, `release-${this.pid}`), "");
				Atomics.wait(pause, 0, 0, releasePause);
			}
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code === "ENOENT") return; // nothing of ours at the path
			// A fs-level failure: fall back to clearing in place (advisory
			// best effort — a missing marker can only wedge same-process
			// residue, never split a writer).
			try {
				writeFileSync(this.#lockPath, "");
			} catch {
				// advisory only
			}
			return;
		}
		const moved = readLockIdentity(this.#tombstone);
		if (moved !== null && moved.pid === this.pid && moved.token === this.token) {
			// Mine. Leave the EMPTY released marker — the path is never
			// deleted (a contender must be able to read it; the
			// storage-identity suite pins it) — created ONLY-if-absent, so
			// a rival that linked in the window keeps its lock untouched.
			try {
				const fd = openSync(this.#lockPath, "wx");
				closeSync(fd);
			} catch (err) {
				// EEXIST → a rival's lock stands; anything else → advisory.
			}
			try {
				unlinkSync(this.#tombstone);
			} catch {
				// the stray tombstone is inert
			}
			return;
		}
		// A rival's file was moved (the displacement cascade, ADR-0050
		// §residual) — restore-or-keep, never clobber: link it back
		// only-if-absent; on EEXIST the path already carries a newer lock
		// and the moved file stays at its distinct name (inert residue).
		try {
			linkSync(this.#tombstone, this.#lockPath);
		} catch {
			// EEXIST or fs failure — inert
		}
	}
}

class NativeLock implements LockAdapter {
	readonly name = "link-lock";

	async acquire(lockPath: string, sessionId: string, cancelled: () => void): Promise<LockHandle> {
		// Our token is registered before any file can name it; a handle's
		// release drops it, and a failed acquire drops it here.
		const token = randomUUID();
		held.add(token);
		try {
			return await this.#take(lockPath, sessionId, cancelled, token);
		} catch (err) {
			held.delete(token);
			throw err;
		}
	}

	async #take(lockPath: string, sessionId: string, cancelled: () => void, token: string): Promise<LockHandle> {
		const pid = process.pid;
		// The staging name is PER-ATTEMPT: a later rename-away in the same
		// acquire must never atomically overwrite an earlier attempt's
		// abandoned staging (that would clobber the displacement residue,
		// ADR-0050 §residual). tmp/tombstone are unique per acquire and are
		// always cleaned or inert.
		const tmp = `${lockPath}.tmp-${pid}-${token}`;
		const tombstone = `${lockPath}.tomb-${pid}-${token}`;
		// Test-only affordances (ADR-0050 §test affordances): the cascade
		// gate freezes a contender at the two decision points.
		const readyDir = process.env.KISO_LOCK_TEST_READY_DIR;
		const readPause = Number(process.env.KISO_LOCK_TEST_PAUSE_READ_MS ?? 0) || 0;
		const takeoverPause = Number(process.env.KISO_LOCK_TEST_PAUSE_TAKEOVER_MS ?? 0) || 0;

		for (let attempt = 0; ; attempt++) {
			cancelled();
			const staging = `${lockPath}.staging-${pid}-${token}-${attempt}`;
			const seen = readLockIdentity(lockPath);
			// A lock naming OUR pid with a token this process never issued is a
			// previous process's (a killed container's node was pid 1 too): a
			// dead holder, however alive the pid looks.
			const stalePid = seen !== null && seen.pid === pid && seen.token !== undefined && !held.has(seen.token);
			if (seen === null || seen.pid === undefined || stalePid || !isAlive(seen.pid)) {
				// Fresh path, dead holder, or stale residue — take it over
				// by identity confirmation: rename-away → verify → link.
				if (readyDir !== undefined) writeFileSync(join(readyDir, `read-${pid}`), "");
				if (readPause > 0) await sleep(readPause);
				let moved = false;
				try {
					renameSync(lockPath, staging);
					moved = true;
				} catch (err) {
					if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw unavailable(err);
					// ENOENT — the path is already absent; proceed to the link.
				}
				if (moved) {
					if (readyDir !== undefined) writeFileSync(join(readyDir, `takeover-${pid}`), "");
					if (takeoverPause > 0) await sleep(takeoverPause);
					const s = readLockIdentity(staging);
					if (!sameIdentity(s, seen)) {
						// The path was replaced between my read and my rename
						// — a RIVAL'S LIVE file was moved. Abort the takeover:
						// restore-or-keep (link back only-if-absent; on EEXIST
						// the moved file is abandoned — inert residue at its
						// distinct name, ADR-0050 §residual).
						try {
							linkSync(staging, lockPath);
						} catch (err) {
							if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw unavailable(err);
						}
						continue;
					}
				}
				// Write my identity fully, fsync it, THEN link — the
				// load-bearing order (ADR-0050 §crash-durability): the final
				// path can never exist empty or half-written, even across a
				// power loss.
				try {
					const fd = openSync(tmp, "w");
					try {
						writeFileSync(fd, JSON.stringify({ pid, token }), "utf8");
						fsyncSync(fd);
					} finally {
						closeSync(fd);
					}
					linkSync(tmp, lockPath);
				} catch (err) {
					const code = (err as NodeJS.ErrnoException).code;
					if (code === "EEXIST") {
						// A rival linked first — retry from a fresh read.
						try {
							unlinkSync(tmp);
						} catch {
							// the stray is inert
						}
						continue;
					}
					throw unavailable(err);
				}
				try {
					unlinkSync(tmp);
				} catch {
					// the stray is inert
				}
				// The takeover succeeded — our identity owns the path, and the
				// verified-dead file we moved away may be cleaned up (its
				// name is distinct; unlinking it can never touch the lock
				// path). Only the EEXIST-abandoned staging of a FAILED
				// takeover lingers — the displacement fingerprint.
				if (moved) {
					try {
						unlinkSync(staging);
					} catch {
						// the stray is inert
					}
				}
				return new NativeLockHandle(lockPath, tombstone, { pid, token });
			}
			if (seen.pid === pid && seen.token !== undefined) {
				// Same-process writer (round 5): another store in THIS process
				// holds the lock (its token is in `held`) — it will release; retry until
				// it does (never a spurious self-conflict). A legacy
				// bare-pid lock naming our own process is refused like any
				// live foreign owner.
				if (attempt >= 25) throw new LockedError(`session ${sessionId} is locked by another writer`);
				await sleep(20);
				continue;
			}
			throw new LockedError(`session ${sessionId} is locked by another writer (pid ${seen.pid})`);
		}
	}
}

/** The default adapter: the identity-confirmed link lock (ADR-0050). */
export const nativeLockAdapter: LockAdapter = new NativeLock();
