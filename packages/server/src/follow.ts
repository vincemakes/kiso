import type { Event } from "@vincemakes/kiso-core";
import type { Listener } from "./tail.js";

interface Channel {
	readonly listeners: Set<Listener>;
	/** The last seq fanned out to `listeners`: everything after it on the log is owed to them, whoever appended it. */
	sent: number;
	timer: ReturnType<typeof setInterval> | null;
}

/**
 * Who watches which session, apart from whether this process has it open (finding #42). A session another process drives is
 * watched without being opened, and is looked at on a timer; a run live here pushes its own events. So a timer exists
 * exactly while a session has a watcher and no run here, and the last watcher to leave takes it along.
 */
export class Followers {
	readonly #channels = new Map<string, Channel>();

	constructor(
		private readonly everyMs: number,
		private readonly look: (sessionId: string) => void,
	) {}

	/** The listeners of a session; `from` is where a new channel starts: the end of the log its first watcher replays. */
	join(sessionId: string, from: number): Set<Listener> {
		let channel = this.#channels.get(sessionId);
		if (channel === undefined) this.#channels.set(sessionId, (channel = { listeners: new Set(), sent: from, timer: null }));
		return channel.listeners;
	}

	sent(sessionId: string): number {
		return this.#channels.get(sessionId)?.sent ?? Number.POSITIVE_INFINITY;
	}

	/** Everything on `log` the watchers have not had, in order. The log's seq is its index. */
	publish(sessionId: string, log: readonly Event[]): void {
		const channel = this.#channels.get(sessionId);
		if (channel === undefined) return;
		for (let i = channel.sent + 1; i < log.length; i++) {
			const event = log[i]!;
			channel.sent = event.seq;
			for (const listener of [...channel.listeners]) {
				try {
					listener(event);
				} catch {
					channel.listeners.delete(listener); // a throwing observer leaves; the run does not
				}
			}
		}
		this.#drop(sessionId);
	}

	arm(sessionId: string, running: boolean): void {
		const channel = this.#channels.get(sessionId);
		if (channel === undefined || channel.timer !== null || running || channel.listeners.size === 0) return;
		channel.timer = setInterval(() => {
			try {
				this.look(sessionId);
			} catch {
				// a log that cannot be read is told where it is read on purpose; the next look tries again
			}
		}, this.everyMs);
		channel.timer.unref?.();
	}

	/** A run starts here: it pushes its own events. */
	pause(sessionId: string): void {
		const channel = this.#channels.get(sessionId);
		if (channel === undefined || channel.timer === null) return;
		clearInterval(channel.timer);
		channel.timer = null;
	}

	resume(sessionId: string): void {
		this.arm(sessionId, false);
	}

	/** A watcher left. */
	left(sessionId: string): void {
		this.#drop(sessionId);
	}

	clear(): void {
		for (const id of [...this.#channels.keys()]) {
			this.pause(id);
			this.#channels.delete(id);
		}
	}

	#drop(sessionId: string): void {
		if (this.#channels.get(sessionId)?.listeners.size !== 0) return;
		this.pause(sessionId);
		this.#channels.delete(sessionId);
	}
}
