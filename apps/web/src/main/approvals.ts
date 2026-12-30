import type { Space } from "./space.js";

/**
 * Approvals that wait for a person, and runs that end, while the person is looking elsewhere.
 *
 * The page says where it is (`presence`: which Work, whether the tab has the focus), and every second this looks at the Works the host has
 * opened: an approval that waits and is not in front of the person is announced once, and so is a run that ended out of sight. Notices
 * are kept in a short numbered list the page reads (`/desk/notices`) and shows as a browser notification when the person turned them
 * on; a proof also gets a copy in a file. A Work marked unread (a run of it settled out of sight) is cleared once the person is in front
 * of it. What is announced is the tool's name and the folder's name, never what the tool was asked to
 * do: a command can carry a secret.
 */

export interface Presence {
	readonly key: string;
	readonly session: string;
	readonly focused: boolean;
	/** when the page said so (ms); a page that stopped saying so is not present */
	readonly at: number;
}

export interface Notice {
	readonly seq: number;
	readonly kind: "approval" | "done";
	readonly key: string;
	readonly sessionId: string;
	/** approval only */
	readonly decisionId?: string;
	readonly tool?: string;
	readonly folder: string;
}

/** A question the phones were told of that no longer waits (phones.ts sends it, to replace the question on the lock screen). */
export type Answered = Omit<Notice, "seq" | "kind"> & { readonly kind: "answered" };

const FRESH_MS = 15_000;
const KEEP = 50;

export class ApprovalWatch {
	readonly #spaces: () => Iterable<Space>;
	readonly #notify: ((notice: Notice) => void) | undefined;
	readonly #presence: () => Presence | null;
	readonly #unread: (sessionId: string, on: boolean) => void;
	readonly #answered: ((answered: Answered) => void) | undefined;
	/** decisions already announced, per `key/session`; forgotten once answered */
	readonly #told = new Map<string, Set<string>>();
	/** Works seen running at the last look */
	readonly #running = new Set<string>();
	readonly #notices: Notice[] = [];
	#seq = 0;
	#timer: ReturnType<typeof setInterval> | undefined;

	constructor(spaces: () => Iterable<Space>, notify: ((notice: Notice) => void) | undefined, presence: () => Presence | null, unread: (sessionId: string, on: boolean) => void = () => undefined, answered?: (answered: Answered) => void) {
		this.#spaces = spaces;
		this.#notify = notify;
		this.#presence = presence;
		this.#unread = unread;
		this.#answered = answered;
	}

	start(everyMs = 1_000): void {
		this.#timer = setInterval(() => void this.poll(), everyMs);
		this.#timer.unref();
	}

	stop(): void {
		clearInterval(this.#timer);
	}

	/** The notices after `seq` (the page keeps the last number it saw), and the newest number. */
	since(seq: number): { readonly seq: number; readonly notices: readonly Notice[] } {
		return { seq: this.#seq, notices: this.#notices.filter((n) => n.seq > seq) };
	}

	#announce(notice: Omit<Notice, "seq">): void {
		const full = { ...notice, seq: ++this.#seq };
		this.#notices.push(full);
		if (this.#notices.length > KEEP) this.#notices.shift();
		this.#notify?.(full);
	}

	#here(): Presence | null {
		const p = this.#presence();
		return p !== null && p.focused && Date.now() - p.at < FRESH_MS ? p : null;
	}

	/** Whether the person is looking at something other than this Work. */
	away(key: string, sessionId: string): boolean {
		const here = this.#here();
		return here === null || here.key !== key || here.session !== sessionId;
	}

	async poll(): Promise<void> {
		const here = this.#here();
		if (here !== null) this.#unread(here.session, false);
		for (const space of this.#spaces()) {
			for (const sessionId of space.opened()) {
				const id = `${space.key}/${sessionId}`;
				const away = here === null || here.key !== space.key || here.session !== sessionId;
				const folder = space.workspace.split("/").pop() ?? "";
				const running = space.service.isRunning(sessionId);
				if (running) this.#running.add(id);
				else if (this.#running.delete(id) && away) this.#announce({ kind: "done", key: space.key, sessionId, folder });
				// a failed read is not an answer: this conversation waits for the next look, and what it was told stays as it was
				const pending = running ? await space.service.pendingApprovals(sessionId).catch(() => null) : [];
				if (pending === null) continue;
				const told = this.#told.get(id) ?? new Set<string>();
				const still = new Set<string>();
				for (const approval of pending) {
					if (told.has(approval.decisionId)) still.add(approval.decisionId);
					else if (away) {
						still.add(approval.decisionId);
						this.#announce({ kind: "approval", key: space.key, sessionId, decisionId: approval.decisionId, tool: approval.name, folder });
					}
				}
				for (const decisionId of told) if (!still.has(decisionId)) this.#answered?.({ kind: "answered", key: space.key, sessionId, decisionId, folder });
				if (still.size === 0) this.#told.delete(id);
				else this.#told.set(id, still);
			}
		}
	}
}
