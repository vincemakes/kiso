/**
 * ADR-0064 A3a — the wake router (actor RFC § 8; A3a spec § 5). The host says
 * which works are open and reports what happens (`signal`) and when time has
 * passed (`tick`); the router matches, dedupes, checks the budget and the
 * backoff, and appends one `wake_fired` through the work's own ledger. Nothing
 * is decided from memory: the dedupe keys, the budget window and the backoff
 * are read from the work log, so a restart decides the same way, and two
 * routers on one work are serialised by the log's sequence CAS.
 *
 * The only state kept here is a cache: which probes ran when, and the
 * suppressions not yet written (coalesced, A3a spec § 4.1). A crash loses at
 * most a suppression's count, never a wake.
 */
import { randomUUID } from "node:crypto";
import { StaleRevisionError } from "./log.js";
import { WorkLedger, WorkRefusedError } from "./ledger.js";
import type { WakeCause } from "./events.js";
import { dedupeKeyFor, holdBack, latestSlot, matches, nextDue, WAKE_DEFAULTS, wakeFacts, type WakeConfig, type WakeSignal } from "./wake.js";

export type Probe = (args: unknown, lastObserved: string | undefined) => Promise<{ readonly observed: string }>;

export type Fired = { readonly workId: string; readonly wakeId: string; readonly subscriptionId: string; readonly cause: WakeCause; readonly dedupeKey: string };

type Held = { readonly workId: string; readonly subscriptionId: string; readonly why: "budget" | "backoff"; count: number; readonly firstTs: number; lastKey: string };

export class WakeRouter {
	readonly #works = new Map<string, WorkLedger>();
	readonly #cfg: WakeConfig;
	readonly #probes: Readonly<Record<string, Probe>>;
	readonly #now: () => number;
	readonly #probedAt = new Map<string, number>();
	readonly #held = new Map<string, Held>();

	constructor(opts: { readonly config?: Partial<WakeConfig>; readonly probes?: Readonly<Record<string, Probe>>; readonly now?: () => number } = {}) {
		this.#cfg = { ...WAKE_DEFAULTS, ...opts.config };
		this.#probes = opts.probes ?? {};
		this.#now = opts.now ?? Date.now;
	}

	/** The host says which works are open; the router writes to them through their ledgers. */
	watch(ledger: WorkLedger): void {
		this.#works.set(ledger.view().commitment.id, ledger);
	}

	unwatch(workId: string): void {
		this.#works.delete(workId);
	}

	/** Something happened: every live matching subscription on every watched work decides. */
	async signal(s: WakeSignal): Promise<Fired[]> {
		const fired: Fired[] = [];
		for (const ledger of this.#works.values()) {
			const { commitment } = ledger.view();
			for (const sub of commitment.wakeSubscriptions) {
				if (!matches(sub, s)) continue;
				const f = await this.#decide(ledger, sub.subscriptionId, sub.cause, dedupeKeyFor(sub.subscriptionId, s), { source: s.cause === "external-event" ? s.source : undefined });
				if (f !== null) fired.push(f);
			}
		}
		return fired;
	}

	/** Time has passed: schedules whose slot is due, then probes whose period is up; pending suppressions are written when their window has closed. */
	async tick(now: number = this.#now()): Promise<Fired[]> {
		const fired: Fired[] = [];
		for (const ledger of this.#works.values()) {
			const { commitment } = ledger.view();
			for (const sub of commitment.wakeSubscriptions) {
				if (sub.cause === "schedule-due") {
					const slot = latestSlot(sub.match, now);
					if (slot === null) continue;
					const facts = wakeFacts(ledger.log.lines());
					if (facts.bySubscription.get(sub.subscriptionId)?.lastObserved === `slot:${slot}`) continue;
					const f = await this.#decide(ledger, sub.subscriptionId, sub.cause, `${sub.subscriptionId}:slot:${slot}`, { observed: `slot:${slot}` }, now);
					if (f !== null) {
						fired.push(f);
						// an `at` is one instant: it ends once it has fired
						if (typeof sub.match.at === "number") await ledger.unsubscribeWake(sub.subscriptionId, "fired");
					}
				} else if (sub.cause === "monitor-changed") {
					const probe = this.#probes[sub.match.probe as string];
					const last = this.#probedAt.get(sub.subscriptionId);
					if (probe === undefined || (last !== undefined && now < last + (sub.match.everyMs as number))) continue;
					this.#probedAt.set(sub.subscriptionId, now);
					const lastObserved = wakeFacts(ledger.log.lines()).bySubscription.get(sub.subscriptionId)?.lastObserved;
					let observed: string;
					try {
						observed = (await probe(sub.match.args, lastObserved)).observed;
					} catch {
						continue; // a probe that throws is a non-event: never a wake
					}
					if (observed === lastObserved) continue; // unchanged: nothing, and nothing is written
					const f = await this.#decide(ledger, sub.subscriptionId, sub.cause, `${sub.subscriptionId}:${observed}`, { observed }, now);
					if (f !== null) fired.push(f);
				}
			}
		}
		await this.#flush(now);
		return fired;
	}

	/** When the host should call `tick` next (null: nothing is time-driven). */
	nextDue(now: number = this.#now()): number | null {
		let next: number | null = null;
		for (const ledger of this.#works.values()) {
			const { commitment } = ledger.view();
			const due = nextDue(commitment.wakeSubscriptions, wakeFacts(ledger.log.lines()), this.#probedAt, now);
			if (due !== null && (next === null || due < next)) next = due;
		}
		return next;
	}

	async #decide(
		ledger: WorkLedger,
		subscriptionId: string,
		cause: WakeCause,
		dedupeKey: string,
		extra: { readonly observed?: string; readonly source?: string | undefined },
		now: number = this.#now(),
	): Promise<Fired | null> {
		const facts = wakeFacts(ledger.log.lines());
		if (facts.firedKeys.has(dedupeKey)) return null; // the same fact twice fires once
		const workId = ledger.view().commitment.id;
		const why = holdBack(facts, subscriptionId, now, this.#cfg);
		if (why !== null) {
			const key = `${workId}\0${subscriptionId}\0${why}`;
			const held = this.#held.get(key);
			if (held === undefined) this.#held.set(key, { workId, subscriptionId, why, count: 1, firstTs: now, lastKey: dedupeKey });
			else {
				held.count += 1;
				held.lastKey = dedupeKey;
			}
			return null;
		}
		try {
			const wakeId = randomUUID();
			await ledger.fireWake({ subscriptionId, cause, dedupeKey, wakeId, ...(extra.observed !== undefined ? { observed: extra.observed } : {}), ...(extra.source !== undefined ? { source: extra.source } : {}) });
			// a subscription that fires is no longer being held: write what it was owed first
			await this.#flush(now, subscriptionId);
			return { workId, wakeId, subscriptionId, cause, dedupeKey };
		} catch (error) {
			// another router won the sequence CAS, or the reducer saw the key already fired: that wake exists
			if (error instanceof StaleRevisionError || error instanceof WorkRefusedError) return null;
			throw error;
		}
	}

	/** Write the coalesced suppressions whose window has closed (or, with `only`, that subscription's now). */
	async #flush(now: number, only?: string): Promise<void> {
		for (const [key, h] of [...this.#held]) {
			if (only !== undefined ? h.subscriptionId !== only : now < h.firstTs + this.#cfg.budgetWindowMs) continue;
			const ledger = this.#works.get(h.workId);
			this.#held.delete(key);
			if (ledger === undefined) continue;
			try {
				await ledger.suppressWake({ subscriptionId: h.subscriptionId, why: h.why, count: h.count, firstTs: h.firstTs, lastDedupeKey: h.lastKey });
			} catch (error) {
				if (!(error instanceof WorkRefusedError)) throw error; // the subscription ended meanwhile: nothing to say
			}
		}
	}
}
