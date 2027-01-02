/**
 * Who may act in a model's tab, and the one queue its calls go through (plan-desktop-browser-2026-12-20, section 5). Pure: no Electron
 * here (scripts/checks/lease.mjs).
 *
 * The lease is the model's (`agent`) until the person takes it (`transferring`, then `human`), and the model's again only when the
 * person gives it back. Each change raises its id, so a snapshot taken under an older one is stale. The model's calls run one after the
 * other. A call says when it is about to send what cannot be taken back (`sent`); from then on a takeover waits for it a while, and
 * what it did is `uncertain` if it does not end in time. Nothing is ever run again by itself.
 */
import type { BrowserReply } from "./steps.js";
import { productName } from "./names.js";

export type Holder = "agent" | "transferring" | "human";

/** How a call ended: its own answer, or why it was not run, or that it was sent and nobody knows what it did. */
export type Ended<T> = { readonly kind: "done"; readonly value: T; readonly taken?: true } | { readonly kind: "refused"; readonly why: string } | { readonly kind: "uncertain" };

/** what a takeover waits for a call that was already sent */
export const SENT_WAIT_MS = 2_000;

/** the id of every lease when its tab is made */
export const FIRST_LEASE = 1;

export class Taken extends Error {}
const STOPPED = "it was stopped before it was sent";
export const TAKEN = "the person took over before it was sent";

interface Job {
	/** answers the caller; once */
	readonly end: (ended: Ended<unknown>) => void;
	sent: boolean;
	/** what it will be, once it is through */
	run?: Promise<unknown>;
}

const after = (ms: number): Promise<"late"> => new Promise((resolve) => setTimeout(() => resolve("late"), ms));

export class Lease {
	#holder: Holder = "agent";
	#id = FIRST_LEASE;
	#tail: Promise<unknown> = Promise.resolve();
	readonly #waiting = new Set<Job>();
	#running: Job | undefined;
	#ended: string | undefined;
	/** while the person has it: the calls that came since wait for this */
	#back: { promise: Promise<void>; resolve: () => void } | undefined;
	readonly #wait: number;
	/** told of every change of holder, and of the end (live.ts shows it) */
	onChange: () => void = () => undefined;

	constructor(wait: number = SENT_WAIT_MS) {
		this.#wait = wait;
	}

	get holder(): Holder {
		return this.#holder;
	}
	get id(): number {
		return this.#id;
	}
	/** the call of the model's that runs now, as a token: a hand-over waits for it to end (live.ts) */
	get running(): object | undefined {
		return this.#running;
	}

	/** A call of the model's, after every one before it. While the person has the lease it waits, and spends nothing, until it is given back
	 *  or the tab is gone. `sent()` is called right before what cannot be undone; it throws when the person took over before that, or the
	 *  call was stopped (`stop`), which takes it out of the queue at once. */
	run<T>(call: (sent: () => void) => Promise<T>, stop?: AbortSignal): Promise<Ended<T>> {
		if (this.#ended !== undefined) return Promise.resolve({ kind: "refused", why: this.#ended });
		if (stop?.aborted === true) return Promise.resolve({ kind: "refused", why: STOPPED });
		let over = false;
		let answer: (ended: Ended<T>) => void = () => undefined;
		const answered = new Promise<Ended<T>>((resolve) => (answer = resolve));
		const job: Job = { end: (ended) => void (!over && ((over = true), answer(ended as Ended<T>))), sent: false };
		this.#waiting.add(job);
		stop?.addEventListener("abort", () => (this.#waiting.delete(job), !job.sent && job.end({ kind: "refused", why: STOPPED })), { once: true });
		this.#tail = this.#tail.then(async () => {
			if (!this.#waiting.delete(job)) return;
			while (!over && this.#ended === undefined && this.#back !== undefined) await Promise.race([this.#back.promise, answered]);
			if (over) return;
			if (this.#ended !== undefined) return job.end({ kind: "refused", why: this.#ended });
			const lease = this.#id;
			this.#running = job;
			const sent = (): void => {
				if (over || stop?.aborted === true || this.#id !== lease || this.#holder !== "agent") throw new Taken();
				job.sent = true;
			};
			const taken = { kind: "refused", why: TAKEN } as const;
			job.run = call(sent).then(
				(value) => job.end(this.#id === lease ? { kind: "done", value } : job.sent ? { kind: "done", value, taken: true } : taken),
				(error: unknown) => job.end(job.sent ? { kind: "uncertain" } : error instanceof Taken || this.#id !== lease ? taken : { kind: "refused", why: `it failed: ${(error as Error).message}` }),
			);
			// once it is answered the next one goes, even when what was sent never ends (it is uncertain then)
			await answered;
			if (this.#running === job) this.#running = undefined;
		});
		return answered;
	}

	/** The person takes it: what waits is refused, and what was sent is waited for; when that does not end in time, it is `uncertain`. */
	async take(): Promise<void> {
		if (this.#holder !== "agent" || this.#ended !== undefined) return;
		this.#holder = "transferring";
		this.#id++;
		this.onChange();
		let resolve = (): void => undefined;
		this.#back = { promise: new Promise((r) => (resolve = r)), resolve: () => resolve() };
		for (const job of this.#waiting) job.end({ kind: "refused", why: TAKEN });
		this.#waiting.clear();
		const job = this.#running;
		if (job?.sent === true && job.run !== undefined && (await Promise.race([job.run, after(this.#wait)])) === "late") job.end({ kind: "uncertain" });
		if (this.#holder === "transferring") (this.#holder = "human"), this.onChange();
	}

	/** Given back: the model's again, under a new id, so it looks before it acts. */
	give(): void {
		if (this.#holder === "agent" || this.#ended !== undefined) return;
		this.#holder = "agent";
		this.#id++;
		const back = this.#back;
		this.#back = undefined;
		back?.resolve();
		this.onChange();
	}

	/** The tab is gone: every call waiting is refused with why, and so is every one to come. One sent already is uncertain. */
	end(why: string): void {
		if (this.#ended !== undefined) return;
		this.#ended = why;
		for (const job of this.#waiting) job.end({ kind: "refused", why });
		this.#waiting.clear();
		if (this.#running !== undefined) this.#running.end(this.#running.sent ? { kind: "uncertain" } : { kind: "refused", why });
		this.#back?.resolve();
	}
}

/** A call on a page, after the ones before it and under its lease, in words for the model. `reads`: it only reads the page, which was opened
 *  (`open`) or is looked at (`look`), so a takeover cuts it short rather than leaves it undone. */
export async function queued(page: string, lease: Lease, call: (sent: () => void) => Promise<BrowserReply>, stop?: AbortSignal, reads?: "open" | "look"): Promise<BrowserReply> {
	const ended = await lease.run(call, stop);
	if (ended.kind === "done") return ended.taken === true ? { ...ended.value, text: `${ended.value.text}\nThe person took over ${page} as it ended: what it did stands. Look again once it is given back.` } : ended.value;
	if (ended.kind === "uncertain") return { text: `It was sent, and ${page} was taken over or ended before it was through: it may have taken effect, in part or in whole. ${productName()} does not repeat it: look before you act again.`, error: "failed" };
	if (ended.why === TAKEN && reads === "open") return { text: `Page ${page} is open, and the person took it over before ${productName()} looked at it. Look at ${page} once they give it back.` };
	if (ended.why === TAKEN && reads === "look") return { text: `The look at ${page} was cut short: the person took it over. Look again once they give it back.`, error: "refused" };
	return { text: `Nothing was done: ${ended.why}.`, error: "refused" };
}
