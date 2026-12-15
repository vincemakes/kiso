/**
 * ADR-0067 in the terminal: an open session holds its lock only while this terminal is doing something with it. Every entry that
 * writes claims the session first; when the last one is over and nothing is running or waiting, the lock is let go, so another
 * kiso process can go on with the conversation. There is no timer. The same three states as the server's SessionService, for one
 * session and one person.
 */
import { statSync } from "node:fs";
import { join } from "node:path";
import type { AgentSession, SessionStore } from "@vincemakes/kiso-runtime";
import { claimSession, holdsSession, openRunId, releaseSession, sessionQuiet, type ClaimResult } from "@vincemakes/kiso-runtime/internal";

export class Hold {
	#state: "released" | "claimed" | "releasing" = "released";
	#releasing: Promise<void> | null = null;
	#entries = 0;
	/** The log file's size when this terminal last knew all of it. */
	#size: number;
	readonly #store: SessionStore;
	readonly #session: () => AgentSession;
	readonly #busy: () => boolean;

	/** `session` is read at each use: the object is replaced when another process has written. `busy`: what the terminal itself
	 *  still has in hand (a run, waiting lines, an open question). */
	constructor(store: SessionStore, session: () => AgentSession, busy: () => boolean) {
		this.#store = store;
		this.#session = session;
		this.#busy = busy;
		this.#size = this.#fileSize();
		if (holdsSession(store, session().id)) this.#state = "claimed"; // left here earlier with a task running, and come back to
	}

	get store(): SessionStore {
		return this.#store;
	}

	get released(): boolean {
		return this.#state === "released";
	}

	/** An entry that writes. After `claimed` the session stays held until `done()`; after `held` or `behind` nothing was taken. */
	async claim(): Promise<ClaimResult> {
		while (this.#releasing !== null) await this.#releasing;
		if (this.#state === "claimed") {
			this.#entries += 1;
			return { kind: "claimed" };
		}
		const session = this.#session();
		// a session nothing was ever written to leaves nothing on the disk (DC-60), not even a lock: its first write takes it
		if (session.log.lastSeq < 0 && this.#fileSize() === 0) {
			this.#entries += 1;
			return { kind: "claimed" };
		}
		const result = await claimSession(this.#store, session.id, session.log.lastSeq + 1);
		if (result.kind === "claimed") {
			this.#state = "claimed";
			this.#entries += 1;
		}
		return result;
	}

	/** The entry is over. */
	done(): void {
		this.#entries -= 1;
		if (this.#state === "released" && holdsSession(this.#store, this.#session().id)) this.#state = "claimed"; // that first write
		this.letGoIfIdle();
	}

	/** Decided and started in one synchronous step, so no entry falls between; one that arrives now waits and claims afresh. */
	letGoIfIdle(): void {
		if (this.#state !== "claimed" || this.#entries > 0 || this.#busy()) return;
		const session = this.#session();
		if (!sessionQuiet(session) || session.pendingApprovals().length > 0 || session.uncertainExecutions().length > 0) return;
		if (openRunId(this.#store.load(session.id)) !== undefined) return;
		this.#size = this.#fileSize();
		this.#state = "releasing";
		this.#releasing = releaseSession(this.#store, session.id)
			.then(
				(r) => void (this.#state = r.kind === "released" ? "released" : "claimed"),
				() => void (this.#state = "claimed"), // not known to be let go: still this process's
			)
			.finally(() => void (this.#releasing = null));
	}

	/** Whether the log file is not the size it was when this terminal last knew all of it. One stat: no lock, no read. */
	grew(): boolean {
		return this.#fileSize() !== this.#size;
	}

	/** This terminal has now read all of the file. */
	caughtUp(): void {
		this.#size = this.#fileSize();
	}

	#fileSize(): number {
		try {
			return statSync(join(this.#store.root, `${this.#session().id}.jsonl`)).size;
		} catch {
			return 0; // nothing was ever written to it
		}
	}
}

/** What a person is told when the session is busy in another process (ADR-0067 9.1). */
export function heldLine(pid: number | null): string {
	return `This session is running in another kiso process${pid === null ? "" : ` (pid ${pid})`}. You can continue here when that process is idle.`;
}
