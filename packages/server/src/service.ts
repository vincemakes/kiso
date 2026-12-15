import type { ContentBlock, Event, MessageSource, UserInputVia } from "@vincemakes/kiso-core";
import { executionLedger, type Agent, type ApprovalRequest, type Run, type Session, type SessionStore } from "@vincemakes/kiso-runtime";
import { claimSession, LockedError, onSessionChanged, openRunId, releaseSession, sessionQuiet, StaleWriterError } from "@vincemakes/kiso-runtime/internal";
import { DrainingError, HeldElsewhereError, InFlightError, NotRunningError, OpenRunError, StoreMismatchError } from "./errors.js";
import { executionDelta } from "./execution.js";
import { Followers } from "./follow.js";
import { type Listener, tail } from "./tail.js";

/**
 * The hosted-session service — many durable sessions in one long-lived
 * process, each with observers, one run at a time.
 *
 * What it is: the layer two products wrote independently on top of the
 * runtime (a session registry, the one-run rule, a pump that fans a run's
 * events out to listeners and counts executing tools, replay-from-seq for
 * reconnecting observers, approve / abort / resume routed to the right
 * run, drain before exit). It names no product noun: the product hands
 * in an agent FACTORY (control inversion) and the service never learns
 * what the agent is for.
 *
 * What it is not: a transport. HTTP, SSE, sockets and their status codes
 * live above it. It is also not a second Agent — every session here is
 * `runtime.createAgent(...).session({ id })`, and every run is that
 * session's `run()` / `resume()`; the service adds bookkeeping, never a
 * loop of its own.
 */

export interface SessionServiceOptions {
	/** The store every session in this process lives on — the SAME one the
	 *  factory's agents write to. The service reads it for boot recovery
	 *  (`openRuns()`) and for cold reads of sessions it has not opened;
	 *  everything about an open session is read from that session's own
	 *  log, so the run that writes and the replay that reads share one
	 *  object by construction. The remaining way to get two stores — a
	 *  factory that binds its agents to another store — is DETECTED: the
	 *  first run to settle on such a session ends with StoreMismatchError
	 *  and the session is refused from then on.
	 *
	 *  Ownership: the host owns the store. `close()` aborts runs and
	 *  forgets sessions; it never closes the store — the host calls
	 *  `await store.closeAll()` when its process ends. */
	readonly store: SessionStore;
	/** The product's agent factory, called once per session id (and again by
	 *  `reopen`). Everything product-specific — prompt, tools, extensions,
	 *  permission policy — is decided in here. */
	readonly open: (sessionId: string) => Promise<Agent>;
	/** How often a watched session that is not running here is checked for lines another process appended, in ms.
	 *  Default 500. No watcher, no timer. */
	readonly followMs?: number;
	readonly hooks?: {
		/** Product-level parking beyond the kernel's own approvals — the ask
		 *  extension's pending questions are the known case. A non-empty
		 *  list means the run is waiting for a person, so `abort()` refuses
		 *  (a voided draft is not what "stop" means when someone is being
		 *  asked) unless forced. */
		readonly parkedBy?: (sessionId: string) => readonly string[];
		/** ADR-0067 (9.6): an uncertain execution the product repairs itself when it claims the session (`activate`), e.g. a
		 *  question cut off by a restart. Not the person's to judge, so a session only observed does not offer it for a verdict. */
		readonly repairs?: (sessionId: string, execution: { readonly name: string; readonly executionId: string }) => boolean;
		/** After `abort()` has aborted a run: the product's cleanup, e.g.
		 *  finishing paid jobs the run left in flight. */
		readonly onAbort?: (sessionId: string, runId: string) => Promise<void> | void;
		/** After a run has settled — its terminal delivered to every
		 *  listener, the session idle again. The product's "what next": a
		 *  follow-up turn (`service.run`), a resume when the last uncertain
		 *  verdict is in (`uncertainRemaining === 0`), a notification. The
		 *  service itself never starts a run on its own. Runs after the
		 *  store check, so a mismatched session never reaches it. */
		readonly onSettled?: (settled: SettledRun) => Promise<void> | void;
		/** ADR-0067 (9.6), Activate: the session was just claimed here for the first time (opening it only observes). The product
		 *  installs what may write or start a run: its task and peer deliveries, repairs. What it returns is disposed when the
		 *  session object is dropped (rebuilt, behind, lost, reopened). */
		readonly activate?: (sessionId: string, session: Session) => readonly (() => void)[] | void | Promise<readonly (() => void)[] | void>;
		/** ADR-0067 (9.2): the product still has something of the session in hand that will write when it returns (a title or
		 *  follow-up request, a sidecar write): the session is not let go yet. Ask `settle` again when it is done. */
		readonly busy?: (sessionId: string) => boolean;
	};
}

/** What `hooks.onSettled` receives. */
export interface SettledRun {
	readonly sessionId: string;
	readonly runId: string;
	/** The terminal's outcome kind: completed | aborted | error | max_turns | max_tokens | hook_stopped. */
	readonly outcome: string;
	/** Executions still awaiting a human verdict after this run. */
	readonly uncertainRemaining: number;
	/** The highest seq this run delivered. */
	readonly highWater: number;
	/** ADR-0057: input a steer handed this run that it never admitted — the
	 *  run sealed first. The host's "what next" is usually a new run with it. */
	readonly unadmitted: readonly (string | readonly ContentBlock[])[];
}

export interface RunHandle {
	readonly runId: string;
	/** Settles when the run has reached its terminal and the last event has
	 *  been delivered to every listener. Rejects only if the runtime threw
	 *  (a poisoned session); a run that fails still SETTLES — its failure is
	 *  a terminal event, not an exception. */
	readonly done: Promise<void>;
}

export interface RunOptions {
	readonly source?: MessageSource;
	/** ADR-0058 §8: the receipt a task wake carries (the host's onWake hands it over), recorded on the run's user_input. */
	readonly via?: UserInputVia;
	/** The log holds an open run from a previous process: resume it to its
	 *  terminal first, then start this turn. Without this the call refuses
	 *  with `OpenRunError` — the service never resumes silently. */
	readonly resumeFirst?: boolean;
}

export type AbortOutcome =
	| { readonly kind: "idle" }
	| { readonly kind: "parked"; readonly runId: string; readonly approvals: readonly ApprovalRequest[]; readonly reasons: readonly string[] }
	| { readonly kind: "stopped"; readonly runId: string; readonly settled: Promise<void> };

export interface DrainReport {
	/** Sessions with a tool executing when drain began; waited for, up to the grace. */
	readonly waitedFor: readonly string[];
	/** Sessions whose run is waiting for a person — untouched, resumable. */
	readonly parked: readonly string[];
	/** Sessions streaming (no tool executing) — cut when the process exits, resumable. */
	readonly interrupted: readonly string[];
	/** The subset of `waitedFor` still executing when the grace ran out. */
	readonly timedOut: readonly string[];
}

export interface OpenRun {
	readonly sessionId: string;
	readonly runId: string;
}

interface Held {
	readonly id: string;
	agent: Agent;
	session: Session;
	live: Run | null;
	pumping: Promise<void> | null;
	executing: number;
	highWater: number;
	/** The names of the lines steered into the live run, oldest first. The run admits every waiting line at once, so the ones
	 *  still waiting are always the last of these. */
	lines: string[];
	/** Woken at each event the run lands, and at its end. */
	landed: (() => void)[];
	/** An append was refused because another process holds the lock: this session's log is ahead of the disk and it
	 *  writes no more. It is forgotten and built again from the store at the next use. */
	lost: boolean;
	/** Set once a settled run's terminal was not found on the service's store. */
	mismatch: StoreMismatchError | null;
	/** ADR-0057: what the latest run accepted and never admitted, keyed by its terminal. */
	unadmitted: { readonly runId: string; readonly terminalSeq: number; readonly items: readonly (string | readonly ContentBlock[])[] } | null;
	/** ADR-0067: released (this process holds no lock on it; opening and reading only), claimed (the lock is held: writes may go
	 *  on), releasing (the session was found idle and is being let go: a new entry waits, then claims afresh). */
	state: "released" | "claimed" | "releasing";
	releasing: Promise<void> | null;
	/** Entries that write, in progress (claimed, not finished): the session is not let go under one. */
	ops: number;
	/** What `hooks.activate` installed on this object, disposed when it is dropped; null until it was activated. */
	disposers: (() => void)[] | null;
	/** The one activation of this object (ADR-0067 9.6), shared by every entry that claimed it; null once disposed. */
	activation: Promise<void> | null;
}

export class SessionService {
	readonly #store: SessionStore;
	readonly #open: SessionServiceOptions["open"];
	readonly #hooks: NonNullable<SessionServiceOptions["hooks"]>;
	/** id → the opening (memoized, so two concurrent callers share one open). */
	readonly #opening = new Map<string, Promise<Held>>();
	/** id → the held session, once open. */
	readonly #held = new Map<string, Held>();
	/** id → who is watching it, held here or not. */
	readonly #followers: Followers;
	#draining = false;

	constructor(options: SessionServiceOptions) {
		this.#store = options.store;
		this.#open = options.open;
		this.#hooks = options.hooks ?? {};
		this.#followers = new Followers(options.followMs ?? 500, (id) => this.#follow(id));
	}

	// ---- the registry -------------------------------------------------------

	async #hold(sessionId: string): Promise<Held> {
		const existing = this.#opening.get(sessionId);
		if (existing !== undefined) return existing;
		const opening = (async (): Promise<Held> => {
			const agent = await this.#open(sessionId);
			const session = await agent.session({ id: sessionId });
			const held: Held = { id: sessionId, agent, session, live: null, pumping: null, executing: 0, highWater: -1, lines: [], landed: [], lost: false, mismatch: null, unadmitted: null, state: "released", releasing: null, ops: 0, disposers: null, activation: null };
			this.#held.set(sessionId, held);
			return held;
		})();
		this.#opening.set(sessionId, opening);
		try {
			return await opening;
		} catch (err) {
			this.#opening.delete(sessionId);
			throw err;
		}
	}

	/**
	 * The live process other than this one that holds the session's write lock, or null (finding #42). Always null while a run
	 * is live here. It also drops a session this process had opened and another has since written (or holds): its log in memory
	 * is no longer the session's, so the next use builds it again from the store. Nothing is opened or written.
	 */
	heldElsewhere(sessionId: string): { readonly pid: number } | null {
		const held = this.#held.get(sessionId);
		if (held !== undefined && held.live !== null) return null;
		const holder = this.#store.holder(sessionId);
		if (held !== undefined && (held.lost || holder !== null || this.#behind(held))) this.#forget(sessionId);
		return holder;
	}

	/** The store holds more of this session than the open log does: another process appended. */
	#behind(held: Held): boolean {
		return (this.#store.load(held.id).at(-1)?.event.seq ?? -1) > held.session.log.lastSeq;
	}

	#forget(sessionId: string): void {
		const held = this.#held.get(sessionId);
		this.#held.delete(sessionId);
		this.#opening.delete(sessionId);
		if (held !== undefined) this.#disposeHeld(held);
	}

	/** ADR-0067 (9.4): a dropped session object takes its subscriptions, timers and deliveries with it, so a rebuilt one never
	 *  leaves a second delivery subscribed. Only once nothing runs in it: a run's own end drops it then (`#pump`). Never
	 *  `agent.close()`, which would close the shared store. */
	#disposeHeld(held: Held): void {
		if (held.live !== null || held.ops > 0 || held.disposers === null) return;
		for (const dispose of held.disposers.splice(0)) {
			try {
				dispose();
			} catch {
				// a product's disposer never keeps the next one from running
			}
		}
		held.disposers = null;
		held.activation = null;
	}

	/**
	 * ADR-0067 (9.1): every entry that may write first claims the session. Until the claim has succeeded nothing is admitted and
	 * no model request is made. Released: the lock is taken and the file's last seq must be the one this object's log ends at;
	 * another process wrote since (behind), so the object is dropped and built again from the store, and claimed afresh. Held by
	 * another live process: refused, nothing written (the caller's input is not committed). Releasing: wait for it, then claim.
	 * The entry is counted (`ops`) in the same step the claim lands, so no release can fall between.
	 */
	async #claimed(sessionId: string): Promise<Held> {
		// held by another live process: refused before anything is opened here (and a stale object here is dropped)
		const holder = this.heldElsewhere(sessionId);
		if (holder !== null) throw new HeldElsewhereError(sessionId, holder.pid);
		for (let rebuilds = 0; ; ) {
			const held = await this.#hold(sessionId);
			if (held.lost) {
				this.#forget(sessionId);
				continue;
			}
			if (held.releasing !== null) {
				await held.releasing;
				continue;
			}
			if (held.state === "claimed") {
				held.ops += 1;
				try {
					await this.#activate(held); // a second entry that claimed alongside the first waits for the same activation
				} catch (err) {
					held.ops -= 1;
					throw err;
				}
				return held;
			}
			const claim = await claimSession(this.#store, sessionId, held.session.log.lastSeq + 1);
			if (this.#held.get(sessionId) !== held) continue; // dropped while it claimed: look again
			if (claim.kind === "claimed") {
				held.state = "claimed";
				held.ops += 1;
				try {
					await this.#activate(held); // the entry waits for the product's repairs: they land before its own write
				} catch (err) {
					held.ops -= 1;
					throw err;
				}
				return held;
			}
			if (claim.kind === "held") throw new HeldElsewhereError(sessionId, claim.pid);
			// behind: another process wrote while it was let go. Only these rebuilds count toward the three tries (a lost object or a
			// release waited for is not a try)
			if (++rebuilds >= 3) throw new StaleWriterError(claim.seq, held.session.log.lastSeq + 1);
			this.#forget(sessionId);
		}
	}

	/** One activation per object, stored: every entry that claimed it awaits the same one, so none writes before the product's
	 *  repairs and deliveries are in place (two entries arriving together on a released session both get `claimed`). */
	#activate(held: Held): Promise<void> {
		return (held.activation ??= this.#activation(held));
	}

	async #activation(held: Held): Promise<void> {
		// a delivery that took a step on its own (a task ended, a wake was refused) may have left the session idle
		const disposers = (held.disposers = [onSessionChanged(held.session, () => queueMicrotask(() => this.#letGoIfIdle(held)))]);
		const session = held.session;
		try {
			const installed = (await this.#hooks.activate?.(held.id, session)) ?? [];
			disposers.push(...installed);
			if (held.disposers !== disposers || held.session !== session) for (const dispose of installed) dispose(); // dropped meanwhile
		} catch {
			// a product's activation that throws leaves the session claimed and writable; its own error is its to report
		}
	}

	/** An entry that writes, from its claim to its end; then the session is let go if it is idle. */
	async #writing<T>(sessionId: string, fn: (held: Held) => Promise<T>): Promise<T> {
		const held = await this.#claimed(sessionId);
		try {
			return await fn(held);
		} finally {
			held.ops -= 1;
			this.#letGoIfIdle(held);
		}
	}

	/** ADR-0067 (9.2): nothing of the session is running, waiting for a person, or about to write. */
	#idle(held: Held): boolean {
		if (held.live !== null || held.pumping !== null || held.ops > 0 || held.lines.length > 0 || held.lost || held.mismatch !== null) return false;
		if (held.session.pendingApprovals().length > 0 || (this.#hooks.parkedBy?.(held.id) ?? []).length > 0) return false;
		if (held.session.uncertainExecutions().length > 0 || openRunId(this.#store.load(held.id)) !== undefined) return false;
		return sessionQuiet(held.session) && !(this.#hooks.busy?.(held.id) ?? false);
	}

	/** ADR-0067 (9.1 rule 3): decided and started in one synchronous step. From the moment the state is `releasing` an entry waits
	 *  for the release and claims afresh; a release refused because something was queued behind it leaves the session claimed. */
	#letGoIfIdle(held: Held): void {
		if (held.state !== "claimed" || this.#held.get(held.id) !== held || !this.#idle(held)) return;
		held.state = "releasing";
		held.releasing = releaseSession(this.#store, held.id).then(
			(r) => {
				held.state = r.kind === "released" ? "released" : "claimed";
			},
			() => {
				held.state = "claimed"; // the lock is not known to be let go: it is still this process's
			},
		);
		void held.releasing.finally(() => {
			held.releasing = null;
		});
	}

	/** The product finished something `hooks.busy` named (a title written, a wake started or refused): let the session go if it is
	 *  idle now. */
	settle(sessionId: string): void {
		const held = this.#held.get(sessionId);
		if (held !== undefined) this.#letGoIfIdle(held);
	}

	/** ADR-0067 (9.3): a write of the product's that belongs to the session's owner (a card, who started it): claimed first, like
	 *  every other write, so it never lands while another process holds the session. */
	write<T>(sessionId: string, fn: (session: Session) => T | Promise<T>): Promise<T> {
		return this.#writing(sessionId, async (held) => fn(held.session));
	}

	/** Whether this process holds the session's lock now (claimed, and not letting it go). */
	isClaimed(sessionId: string): boolean {
		return this.#held.get(sessionId)?.state === "claimed";
	}

	/** One look at a watched session that is not running here: what the store has past the last line sent, from whoever
	 *  wrote it. */
	#follow(sessionId: string): void {
		const held = this.#held.get(sessionId);
		if (held !== undefined && held.live !== null) return;
		const records = this.#store.load(sessionId);
		if ((records.at(-1)?.event.seq ?? -1) <= this.#followers.sent(sessionId)) return;
		// dropped BEFORE the lines go out: a listener that reads the log back (`events`) must find them there
		if (held !== undefined && this.#behind(held)) this.#forget(sessionId);
		this.#followers.publish(sessionId, records.map((r) => r.event));
	}

	/** Rebuild an IDLE session from the factory — the product's definition
	 *  changed (its tool set, its prompt) and the next run should see it.
	 *  Observers are carried over. Refuses while a run is in flight. */
	async reopen(sessionId: string): Promise<void> {
		if (this.heldElsewhere(sessionId) !== null) return; // nothing here to rebuild: the next use builds it
		const held = await this.#hold(sessionId);
		if (held.live !== null) throw new InFlightError(sessionId, held.live.runId);
		const agent = await this.#open(sessionId);
		const session = await agent.session({ id: sessionId });
		// a run that started while the factory worked keeps the session it started on: the rebuild is refused, not swapped under it
		const racing = held.live as Held["live"]; // (the await above may have changed it; the compiler's narrowing does not know)
		if (racing !== null) throw new InFlightError(sessionId, racing.runId);
		this.#disposeHeld(held); // the old object's deliveries go with it
		held.agent = agent;
		held.session = session;
		if (held.state !== "released") await this.#activate(held);
	}

	/** Fan out every event on the open log that the watchers have not had, in seq order. A run's events arrive through
	 *  `#pump`, but a verdict given while no run is live (`resolveUncertain`, an offline `approve`) is appended straight to
	 *  the log; reading the log here — not the one event in hand — is what keeps an event appended outside a run from being
	 *  skipped when a run's next event reaches a subscriber first. */
	#publish(held: Held): void {
		this.#followers.publish(held.id, held.session.log.all);
	}

	// ---- runs -----------------------------------------------------------------

	#pump(held: Held, run: Run): RunHandle {
		held.live = run;
		held.lines = [];
		const wake = (): void => held.landed.splice(0).forEach((w) => w());
		this.#followers.pause(held.id);
		const pumping = (async (): Promise<void> => {
			try {
				for await (const event of run) {
					// ADR-0057: the ingress sealed before the terminal was appended,
					// so what never landed is known by the time it is delivered.
					if (event.type === "terminal") held.unadmitted = { runId: run.runId, terminalSeq: event.seq, items: run.unadmitted() };
					held.executing = Math.max(0, held.executing + executionDelta(event));
					held.highWater = Math.max(held.highWater, event.seq);
					this.#publish(held);
					wake();
				}
			} catch (err) {
				if (err instanceof LockedError || err instanceof StaleWriterError) held.lost = true; // taken from under a claim: abnormal (ADR-0067 9.1 rule 4)
				throw err;
			} finally {
				if (held.live === run) {
					held.live = null;
					held.pumping = null;
					held.executing = 0;
					this.#followers.resume(held.id);
				}
				wake();
			}
			// the one-truth check: what this run wrote must be on the store the
			// service was given. Persist-first means the terminal is on disk
			// before it was yielded above; a store that does not hold it is a
			// different store.
			if (held.highWater >= 0 && !this.#store.load(held.id).some((r) => r.event.seq === held.highWater)) {
				held.mismatch = new StoreMismatchError(held.id, run.runId, held.highWater);
				throw held.mismatch;
			}
			// ADR-0067 (9.2): the run's what-next has run before the session is let go
			held.ops += 1;
			try {
				await this.#settled(held, run);
			} finally {
				held.ops -= 1;
				this.#letGoIfIdle(held);
			}
		})();
		held.pumping = pumping;
		void pumping.catch(() => {}); // a host that does not await `done` gets no unhandled rejection
		return { runId: run.runId, done: pumping };
	}

	async #settled(held: Held, run: Run): Promise<void> {
		{
			if (this.#hooks.onSettled !== undefined) {
				const terminal = [...held.session.log.all].reverse().find((e) => e.type === "terminal");
				await this.#hooks.onSettled({
					sessionId: held.id,
					runId: run.runId,
					outcome: terminal !== undefined && terminal.type === "terminal" ? terminal.outcome.kind : "unknown",
					uncertainRemaining: held.session.uncertainExecutions().length,
					highWater: held.highWater,
					unadmitted: run.unadmitted(),
				});
			}
		}
	}

	/** ADR-0057 — hand the session's live run a person's input; it is
	 *  admitted at the run's next Safe Admission boundary. Refuses with
	 *  `NotRunningError` when no run is live, and with the runtime's
	 *  `RunClosedError` once the run's ingress has sealed — either way the
	 *  host starts a new run with the input. `line` names it, for `retract`:
	 *  unique across runs, so a name kept too long never means another line. */
	steer(sessionId: string, input: string | readonly ContentBlock[]): { readonly runId: string; readonly line: string } {
		const held = this.#held.get(sessionId);
		const live = held?.live ?? null;
		if (held === undefined || live === null) throw new NotRunningError(sessionId);
		live.steer(input);
		const line = crypto.randomUUID();
		held.lines.push(line);
		return { runId: live.runId, line };
	}

	/** ADR-0057 — take back the person's input the live run has not admitted yet (a task notice stays): the `line` a steer
	 *  named, or every one, whoever sent it. `items` is what came back. The run gives its lines back all together, so the
	 *  ones not named are steered again here, in order and with nothing awaited between: no boundary can fall in the gap.
	 *  Nothing to take back when no run is live, or once the run has read the line. */
	retract(sessionId: string, line?: string): { readonly runId: string | null; readonly count: number; readonly items: readonly (string | readonly ContentBlock[])[] } {
		const held = this.#held.get(sessionId);
		const live = held?.live ?? null;
		if (held === undefined || live === null) return { runId: null, count: 0, items: [] };
		if (line !== undefined && !held.lines.includes(line)) return { runId: live.runId, count: 0, items: [] };
		const waiting = live.retract();
		const names = held.lines.slice(held.lines.length - waiting.length);
		held.lines = line === undefined ? [] : names.filter((name) => name !== line);
		const items = waiting.filter((_, i) => line === undefined || names[i] === line);
		if (line !== undefined) waiting.forEach((content, i) => void (names[i] !== line && live.steer(content)));
		return { runId: live.runId, count: items.length, items };
	}

	/** ADR-0057 — what the run that ended at `terminalSeq` accepted and never
	 *  admitted; null when nothing, or when that is not the latest terminal. */
	unadmittedAt(sessionId: string, terminalSeq: number): { readonly runId: string; readonly items: readonly (string | readonly ContentBlock[])[] } | null {
		const u = this.#held.get(sessionId)?.unadmitted ?? null;
		return u !== null && u.terminalSeq === terminalSeq && u.items.length > 0 ? { runId: u.runId, items: u.items } : null;
	}

	/** Start a turn. Refuses with `InFlightError` (one run per session),
	 *  `OpenRunError` (a previous process died inside a run — see
	 *  `resumeFirst`) or `DrainingError`. */
	async run(sessionId: string, input: string | readonly ContentBlock[], options: RunOptions = {}): Promise<RunHandle> {
		if (this.#draining) throw new DrainingError();
		return this.#writing(sessionId, async (held) => {
			if (held.mismatch !== null) throw held.mismatch;
			if (held.live !== null) throw new InFlightError(sessionId, held.live.runId);
			const open = openRunId(this.#store.load(sessionId));
			if (open !== undefined) {
				if (options.resumeFirst !== true) throw new OpenRunError(sessionId, open);
				await this.#pump(held, held.session.resume()).done;
			}
			const run = held.session.run(input, { ...(options.source !== undefined ? { source: options.source } : {}), ...(options.via !== undefined ? { via: options.via } : {}) });
			return this.#pump(held, run);
		});
	}

	/** Drive the open run (one a previous process left, or one parked at an
	 *  approval that has since been answered) to its terminal. */
	async resume(sessionId: string): Promise<RunHandle> {
		if (this.#draining) throw new DrainingError();
		return this.#writing(sessionId, async (held) => {
			if (held.mismatch !== null) throw held.mismatch;
			if (held.live !== null) throw new InFlightError(sessionId, held.live.runId);
			return this.#pump(held, held.session.resume());
		});
	}

	/** Stop the run in flight. A run waiting for a person (a kernel approval,
	 *  or whatever `hooks.parkedBy` names) is PARKED, not running: aborting
	 *  it would void the draft the answer is meant to continue, so the
	 *  service refuses and says who is being waited for — `force` overrides.
	 *  "stopped" means the abort was delivered; `settled` resolves when the
	 *  run's terminal is written (a tool that ignores the abort signal keeps
	 *  the run open until it returns — the kernel does not kill tools). The
	 *  `onAbort` hook runs on the abort, not on the settle. */
	async abort(sessionId: string, options: { readonly force?: boolean } = {}): Promise<AbortOutcome> {
		if (this.heldElsewhere(sessionId) !== null) return { kind: "idle" }; // no run here to stop
		const held = await this.#hold(sessionId);
		const run = held.live;
		if (run === null) return { kind: "idle" };
		const approvals = held.session.pendingApprovals();
		const reasons = this.#hooks.parkedBy?.(sessionId) ?? [];
		if ((approvals.length > 0 || reasons.length > 0) && options.force !== true) {
			return { kind: "parked", runId: run.runId, approvals, reasons };
		}
		run.abort();
		const settled = held.pumping?.catch(() => {}) ?? Promise.resolve();
		await this.#hooks.onAbort?.(sessionId, run.runId);
		return { kind: "stopped", runId: run.runId, settled };
	}

	// ---- decisions ------------------------------------------------------------

	/** Answer a kernel approval. `needsResume` is true when no run was live
	 *  to consume the answer (the process that asked is gone): the decision
	 *  is durable, and `resume()` is what makes the run continue. A request
	 *  takes ONE answer: `verdict` is the decision on the log, which is not
	 *  this one when another client answered first, and null when the request
	 *  closed with none (its run ended). */
	async approve(sessionId: string, decisionId: string, allow: boolean, reason?: string): Promise<{ readonly needsResume: boolean; readonly verdict: "approved" | "denied" | null }> {
		const held = await this.#writing(sessionId, async (held) => {
			const wasLive = held.live !== null;
			await held.session.approve(decisionId, allow, reason);
			// a live run appends the verdict itself and `#pump` fans it out once it
			// is on disk; only a verdict appended with no run live is published here
			if (held.live === null) this.#publish(held);
			return { held, wasLive };
		});
		return { needsResume: !held.wasLive, verdict: await this.#verdict(held.held, decisionId) };
	}

	/** The decision the log holds for a request. A live run writes it itself just after it is answered, so this waits for the
	 *  run's next event while the request is still open in it; a request that closed, or whose run ended, is not waited for. */
	async #verdict(held: Held, decisionId: string): Promise<"approved" | "denied" | null> {
		for (;;) {
			for (const e of held.session.log.all) if (e.type === "permission_decided" && e.decisionId === decisionId) return e.decision;
			if (held.live === null || !held.session.pendingApprovals().some((p) => p.decisionId === decisionId)) return null;
			await new Promise<void>((resolve) => held.landed.push(resolve));
		}
	}

	/** ADR-0062 § 10b: take back the session's last line (the session's rule says when): its content, or null. The veto is
	 *  appended with no run live, so it is published here, as an idle verdict is. */
	async rewind(sessionId: string): Promise<string | readonly ContentBlock[] | null> {
		return this.#writing(sessionId, async (held) => {
			const content = await held.session.rewind();
			if (content !== null) this.#publish(held);
			return content;
		});
	}

	/** Empty, and nothing opened, while another process holds the session: its questions are not this host's. `holder` is
	 *  `heldElsewhere`'s answer when the caller has just asked it (one snapshot asks once); omitted, it is asked here. */
	async pendingApprovals(sessionId: string, holder: { readonly pid: number } | null = this.heldElsewhere(sessionId)): Promise<readonly ApprovalRequest[]> {
		if (holder !== null) return [];
		return (await this.#hold(sessionId)).session.pendingApprovals();
	}

	/** Empty while another process holds the session: what is executing there is running, not uncertain. `holder` as for
	 *  `pendingApprovals`. */
	async uncertainExecutions(sessionId: string, holder: { readonly pid: number } | null = this.heldElsewhere(sessionId)): Promise<ReturnType<Session["uncertainExecutions"]>> {
		if (holder !== null) return [];
		return (await this.#hold(sessionId)).session.uncertainExecutions().filter((u) => !(this.#hooks.repairs?.(sessionId, u) ?? false));
	}

	/** Record a verdict on an uncertain execution. `remaining` is how many
	 *  still await one; the host resumes when it reaches zero — the service
	 *  does not start runs on its own. An action takes ONE verdict: the reply
	 *  carries the one on the log, which is not this one when another client
	 *  answered first. That is read before anything is claimed, so a late
	 *  verdict is told whoever holds the session, and writes nothing. */
	async resolveUncertain(sessionId: string, executionId: string, resolution: "rerun" | "abandoned"): Promise<{ readonly remaining: number; readonly resolution?: "rerun" | "abandoned" }> {
		const given = this.verdictOn(sessionId, executionId);
		if (given !== null) return given;
		return this.#writing(sessionId, async (held) => {
			await held.session.resolveUncertain(executionId, resolution);
			if (held.live === null) this.#publish(held);
			return this.verdictOn(sessionId, executionId) ?? { remaining: held.session.uncertainExecutions().length };
		});
	}

	/** The verdict an execution already has, and how many others await one; null when it has none. Read from the store's file as it
	 *  is now, not from the session open here, which may be behind another process's writes (ADR-0067). Claims nothing. */
	verdictOn(sessionId: string, executionId: string): { readonly remaining: number; readonly resolution: "rerun" | "abandoned" } | null {
		const events = this.#store.load(sessionId).map((r) => r.event);
		for (const e of events) {
			if (e.type !== "tool_execution_resolved" || e.executionId !== executionId) continue;
			return { remaining: [...executionLedger(events).values()].filter((r) => r.status === "uncertain").length, resolution: e.resolution };
		}
		return null;
	}

	// ---- observation ----------------------------------------------------------

	/** Every event after `after` — the ones on disk now, then the live ones
	 *  as they land — exactly once each, in order. Returns the unsubscribe.
	 *  The replay reads the OPEN session's own log, never a second copy. A session another process holds is not opened:
	 *  it is read from the store, and followed there for as long as someone watches. */
	async subscribe(sessionId: string, after: number, listener: Listener): Promise<() => void> {
		const held = this.heldElsewhere(sessionId) === null ? await this.#hold(sessionId) : null;
		const log = held?.session.log.all ?? this.events(sessionId);
		const channel = this.#followers.join(sessionId, log.at(-1)?.seq ?? -1);
		const leave = tail(() => log.filter((e) => e.seq > after), channel, after, listener);
		this.#followers.arm(sessionId, this.isRunning(sessionId));
		return () => {
			leave();
			this.#followers.left(sessionId);
		};
	}

	/** The durable log after `after`. An open session answers from its own
	 *  log; a session this process has not opened is read from the store
	 *  (a cold read, nothing opened). */
	events(sessionId: string, after = -1): Event[] {
		const held = this.#held.get(sessionId);
		const events = held !== undefined ? held.session.log.all : this.#store.load(sessionId).map((r) => r.event);
		// the log's seq is its index (EventLog refuses a discontinuity): no scan, and with no `after` no copy either — a
		// host that read every event's frames through a filtered copy spent seconds per replay on a long Work. Read-only.
		return (after < 0 ? events : events.slice(after + 1)) as Event[];
	}

	isRunning(sessionId: string): boolean {
		return this.#held.get(sessionId)?.live !== null && this.#held.get(sessionId)?.live !== undefined;
	}

	/** The highest seq this process has delivered for the session, −1 before any. */
	highWater(sessionId: string): number {
		return this.#held.get(sessionId)?.highWater ?? -1;
	}

	executingCount(): number {
		let n = 0;
		for (const held of this.#held.values()) n += held.executing;
		return n;
	}

	get draining(): boolean {
		return this.#draining;
	}

	/** The run a previous process left without a terminal on this session,
	 *  or null. The plain read the transport's snapshot needs. */
	openRun(sessionId: string): string | null {
		return openRunId(this.#store.load(sessionId)) ?? null;
	}

	/** True once a settled run proved the factory's store is not this one. */
	mismatched(sessionId: string): boolean {
		return this.#held.get(sessionId)?.mismatch !== null && this.#held.get(sessionId)?.mismatch !== undefined;
	}

	/** Boot recovery: every session on the store whose last run has no
	 *  terminal. The host decides what to do with them (resume, or leave
	 *  for the next request to find). */
	openRuns(): OpenRun[] {
		const out: OpenRun[] = [];
		for (const sessionId of this.#store.ids()) {
			const runId = openRunId(this.#store.load(sessionId));
			if (runId !== undefined) out.push({ sessionId, runId });
		}
		return out;
	}

	// ---- process lifecycle -------------------------------------------------

	/** Stop accepting runs; wait up to `graceMs` for executing tools; report.
	 *  Nothing is aborted here — a run cut by the process exiting is
	 *  resumable, and the report says which sessions those are. */
	async drain(graceMs: number): Promise<DrainReport> {
		this.#draining = true;
		const waitedFor: string[] = [];
		const parked: string[] = [];
		const interrupted: string[] = [];
		const waits: Promise<void>[] = [];
		for (const held of this.#held.values()) {
			if (held.live === null) continue;
			if (held.executing > 0) {
				waitedFor.push(held.id);
				if (held.pumping !== null) waits.push(held.pumping.catch(() => {}));
				continue;
			}
			const askedFor = held.session.pendingApprovals().length > 0 || (this.#hooks.parkedBy?.(held.id) ?? []).length > 0;
			(askedFor ? parked : interrupted).push(held.id);
		}
		if (waits.length === 0) return { waitedFor, parked, interrupted, timedOut: [] };
		let timer: ReturnType<typeof setTimeout> | undefined;
		const deadline = new Promise<"timeout">((resolve) => {
			timer = setTimeout(() => resolve("timeout"), graceMs);
		});
		const outcome = await Promise.race([Promise.allSettled(waits).then(() => "done" as const), deadline]);
		if (timer !== undefined) clearTimeout(timer);
		const timedOut = outcome === "timeout" ? waitedFor.filter((id) => (this.#held.get(id)?.executing ?? 0) > 0) : [];
		return { waitedFor, parked, interrupted, timedOut };
	}

	/** Abort every live run, wait up to `graceMs` for each to settle (a
	 *  tool that ignores the abort keeps its run open until it returns),
	 *  then forget every session. Whatever did not settle is resumable by
	 *  the next process — persist-first means nothing delivered is lost.
	 *  The STORE is not closed here: the host owns it and calls
	 *  `await store.closeAll()` when its process ends. */
	async close(graceMs = 0): Promise<void> {
		this.#draining = true;
		const settling: Promise<void>[] = [];
		for (const held of this.#held.values()) {
			held.live?.abort();
			if (held.pumping !== null) settling.push(held.pumping.catch(() => {}));
		}
		if (settling.length > 0 && graceMs > 0) {
			let timer: ReturnType<typeof setTimeout> | undefined;
			await Promise.race([Promise.all(settling), new Promise<void>((resolve) => {
				timer = setTimeout(resolve, graceMs);
			})]);
			if (timer !== undefined) clearTimeout(timer);
		}
		this.#held.clear();
		this.#opening.clear();
		this.#followers.clear();
	}
}

export function createSessionService(options: SessionServiceOptions): SessionService {
	return new SessionService(options);
}
