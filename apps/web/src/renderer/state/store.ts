import { ClientError, createClient, type ConnectionState, type SessionClient } from "@vincemakes/kiso-client";
import { worded } from "./said.js";
import type { WireInput } from "@vincemakes/kiso-protocol";
import { detachableStep, initialState, reduce, type Input, type State } from "./model.js";
import { background } from "./desk.js";
import { fmt, t } from "../i18n/index.js";
import { unadmittedInput } from "./unadmitted.js";
import { draftOf, picturesOf, splitLine, type Attached } from "./line.js";
import { withNote } from "./envnote.js";
import type { View } from "./view.js";

/**
 * A Work's page state and its connection to the host, kept apart: the state (the reducer's turns, the unsent bits of a conversation)
 * outlives the connection, so the page can keep a few Works' state and show one again at once. `attach` opens the one long-lived event
 * stream into the model (the shown Work holds it; a Work in the cache holds none), `detach` closes it. And what a person can do (send, add a line, stop, answer an
 * approval, resume an interrupted run, give a verdict on an execution that
 * may or may not have happened). Inputs are queued and applied once per
 * animation frame, so a burst of thinking deltas is one render.
 */

export interface Session {
	readonly state: State;
	readonly subscribe: (listener: () => void) => () => void;
	readonly version: () => number;
	/** the log as the host had it when the Work opened has been drawn (until then the page shows that it is loading) */
	readonly loaded: () => boolean;
	/** since it was attached, both the host's answer and the log up to it are in the state: only then does the state say whether a run is live */
	readonly current: () => boolean;
	/** a short message for the person (a refused stop), or null */
	readonly message: () => string | null;
	/** the stream's connection, and since when it has not been open; one object per change */
	readonly link: () => { readonly state: ConnectionState; readonly since: number };
	/** dial again now (the button; the browser also does it when it is back online, visible or focused) */
	readonly retryNow: () => void;
	/** a line: text, or text with pictures and files (content blocks) */
	readonly send: (input: WireInput) => Promise<void>;
	readonly steer: (input: WireInput) => Promise<void>;
	/** the person's steers the run has not admitted yet, oldest first: drawn at once, gone when the run takes them */
	readonly pending: () => readonly { readonly id: number; readonly text: string; readonly pictures: readonly string[]; readonly files: readonly Attached[] }[];
	/** take one waiting steer back (that one only, RS-4); its text, for the box when editing, or null: the run has already read it */
	readonly unsteer: (id: number) => Promise<ReturnType<typeof draftOf> | null>;
	/** stop the step and send every waiting steer now, as the next turn: another page's too, since the stop would drop it */
	readonly sendNow: () => Promise<void>;
	readonly abort: () => Promise<void>;
	/** `reason`: what the model reads of a no, when the card has its own (an app signed ad hoc) */
	readonly approve: (decisionId: string, allow: boolean, reason?: string) => Promise<void>;
	readonly resume: () => Promise<void>;
	readonly verdict: (executionId: string, resolution: "rerun" | "abandoned") => Promise<void>;
	/** what is drawn is from before a switch away: until the host has been asked again, an approval or a running state in it is not current */
	readonly stale: () => boolean;
	/** how the Work was left (reading position, unsent line): kept with its state */
	readonly view: View;
	/** open the stream: a first time it replays the log; after a detach it resumes from the last event the reducer applied */
	readonly attach: () => void;
	/** close the stream and apply what it brought, keeping the state */
	readonly detach: () => void;
}

/** What the model is handed for a declined step of the browser, after `[Permission denied] ` (the kernel's denial): without it, it hears
 *  only "denied by user", looks again and asks the same step once more. Model-facing words: change them only with the owner. */
export const BROWSER_DENIED = "The person declined this step. Do not ask for it again: go on without it, or ask the person in your answer.";

export function openSession(options: { readonly baseUrl: string; readonly sessionId: string; /** the Work's folder key (null: the one in use) */ readonly key: string | null; readonly onRefused?: () => void }): Session {
	const client = createClient({ baseUrl: options.baseUrl, fetch: worded });
	const api: SessionClient = client.session(options.sessionId);
	const state = initialState();
	const listeners = new Set<() => void>();
	let queue: Input[] = [];
	// the last event the reducer APPLIED (not merely received: the queue drains once a frame): where a stream resumes after a detach
	const view: View = { pos: null, draft: null, back: null };
	let applied = -1;
	let stale = false;
	let attached = false;
	let current = false;
	let scheduled = false;
	let message: string | null = null;
	// ADR-0057: a steer is admitted at the next safe boundary; until then the page draws it as waiting
	let waiting: { readonly id: number; readonly input: WireInput; /** what the host was given: the input, and a note the host had for it */ readonly sent: WireInput; /** its name at the host, once there */ readonly line: Promise<string | undefined>; readonly text: string; readonly pictures: readonly string[]; readonly files: readonly Attached[] }[] = [];
	let waitingId = 0;
	let runOpen = false; // an input of the person's that opens a run is not a waiting line it read
	let atEnd: typeof waiting = []; // what this page still had waiting when the last run ended
	const setWaiting = (next: typeof waiting): void => ((waiting = next), listeners.forEach((l) => l()));
	let messageTimer: ReturnType<typeof setTimeout> | undefined;
	const flush = (): void => {
		scheduled = false;
		const batch = queue;
		queue = [];
		for (const input of batch) {
			reduce(state, input);
			if (input.kind === "event") applied = input.event.seq;
			else if (input.kind === "snapshot") stale = false; // the host's answer is in the state only now, not when it came
		}
		current ||= target !== null && applied >= target; // the target is set as its snapshot is queued, so that is applied too
		for (const l of listeners) l();
	};
	const push = (input: Input): void => {
		queue.push(input);
		if (!scheduled) {
			scheduled = true;
			requestAnimationFrame(flush);
		}
	};
	const say = (text: string): void => {
		message = text;
		clearTimeout(messageTimer);
		messageTimer = setTimeout(() => {
			message = null;
			push({ kind: "frame", name: "message", data: null });
		}, 5_000);
		push({ kind: "frame", name: "message", data: text });
	};
	/** Finding #54: lines that found no run go back to the person: into the box (the composer takes `view.back`), in their order, with what was attached. */
	const giveBack = (lines: readonly WireInput[]): void => {
		const drafts = [...(view.back === null ? [] : [view.back]), ...lines.map(draftOf)];
		view.back = { text: drafts.map((d) => d.text).filter((x) => x !== "").join("\n\n"), attached: drafts.flatMap((d) => d.attached) };
		push({ kind: "frame", name: "message", data: message }); // drawn at the next frame
	};
	/** Ask the host what it knows: an open run, uncertain executions, whether a run is live. */
	// the replay is caught up once the stream has reached the last event the host had when the Work opened
	let lastSeq = -1;
	let target: number | null = null;
	let loaded = false;
	// catching up ends when the stream reaches the host's high water at open: a durable seq, compared by value (not every durable event is
	// on the wire, so events are never counted). Until then a replayed user_input or terminal asks nothing; one read follows. An event
	// past that seq is live, whenever it arrives: a run that starts, or ends, during the catch-up is read at once.
	let caughtUp = false;
	const catchUp = (): void => {
		if (caughtUp || target === null || lastSeq < target) return;
		caughtUp = true;
		void refresh();
	};
	// refreshes overlap (the page's load, an action, an event): only the answer to the latest question counts, or an early answer
	// arriving late (the run not started yet) would hide a live run (no Stop beside an approval)
	let asked = 0;
	let heldTimer: ReturnType<typeof setTimeout> | undefined;
	const refresh = async (): Promise<void> => {
		const mine = (asked += 1);
		try {
			const snapshot = await api.state();
			if (mine !== asked) return;
			target ??= snapshot.highWater;
			loaded ||= lastSeq >= target;
			push({ kind: "snapshot", state: snapshot });
			// finding #42: while another process holds the Work, ask again: it can let go (or be killed) without writing a line
			clearTimeout(heldTimer);
			if (snapshot.heldBy !== undefined && ctl !== null) heldTimer = setTimeout(() => void refresh(), 2_000);
			catchUp();
		} catch (error) {
			// the host answered with a refusal (no model is set up yet): there is nothing to load, and the page shows why
			if (error instanceof ClientError && !loaded) {
				loaded = true;
				push({ kind: "frame", name: "message", data: message });
			}
			// the host is away; the stream reconnects and asks again
		}
	};
	let ctl: AbortController | null = null;
	let link = { state: { kind: "connecting" } as ConnectionState, since: Date.now() };
	const wake = (): void => (document.hidden ? undefined : api.retryNow());
	const seen = (): void => void (document.hidden || refresh()); // the tab is back in front: what the host says now (a restart while it was away)
	let stopped = false;
	const handedBack = new Set<string>();
	/** Input a steer handed to a run that never admitted it is the person's next message: a new run. A frame can be replayed
	 *  (a reconnect, a reload), so it counts only while its terminal is still the last event on the log. */
	const startUnadmitted = async (data: { readonly runId: string; readonly items: readonly WireInput[] }, terminalSeq: number, stopped: boolean): Promise<void> => {
		const input = unadmittedInput(data.items);
		if (input === null || handedBack.has(data.runId) || (target !== null && terminalSeq < target)) return; // a replayed old one: its terminal is not the last event
		handedBack.add(data.runId);
		// a stop is not a send: the person's added line is not run behind their back, and not lost either: the page that sent it has it
		// back in its box; another page says it (that one may be closed)
		if (stopped) {
			const mine = new Set(atEnd.map((w) => JSON.stringify(w.sent)));
			const [own, others] = [true, false].map((is) => data.items.filter((i) => mine.has(JSON.stringify(i)) === is)) as [WireInput[], WireInput[]];
			if (own.length > 0) giveBack(own);
			if (others.length > 0) say(fmt(t.notSent, { line: others.map((i) => draftOf(i).text).join("\n\n") }));
			return;
		}
		try {
			if ((await api.state()).highWater === terminalSeq) await act(() => api.run(input));
		} catch (e) {
			handedBack.delete(data.runId);
			// ADR-0067 (9.5): another process took the Work first; nothing was written, so the lines come back to the box
			if (e instanceof ClientError && e.code === "locked") giveBack(data.items);
		}
	};
	/** Open the stream. After a detach it resumes one event early: the last event applied is replayed with the frames that follow it (the
	 *  host replays an event with the frames beside it, and a cut can fall between the two), the event itself is skipped here and its
	 *  frames apply again, idempotently (`at` only when it still names the last event, usage, run_usage and tool_output assign, tasks
	 *  replace). Frames of earlier events are not replayed, so none applies twice. `tasks` comes afresh. */
	const attach = (): void => {
		if (ctl !== null) return;
		const mine = (ctl = new AbortController());
		stale = attached; // a first attach draws nothing yet; a later one starts from a past that the first read of the host replaces
		attached = true;
		target = null;
		[caughtUp, current] = [false, false];
		link = { state: { kind: "connecting" } as ConnectionState, since: Date.now() };
		for (const e of ["online", "focus"]) addEventListener(e, wake);
		document.addEventListener("visibilitychange", wake);
		document.addEventListener("visibilitychange", seen);
		void refresh();
		void (async () => {
			for await (const ev of api.events({
				signal: mine.signal,
				after: Math.max(-1, applied - 1),
				paused: () => document.hidden,
				onState: (state) => {
					if (state.kind === "open" && link.state.kind !== "open") void (refresh(), dispatchEvent(new Event("kiso-reconnected"))); // back: ask again what the host knows, and which build it runs (VersionLine)
					if (state.kind === "refused" && state.status === 401) options.onRefused?.(); // only a lost sign-in is the whole page's; another 4xx ends this Work's stream
					link = { state, since: state.kind === "open" ? 0 : link.state.kind === "open" ? Date.now() : link.since };
					for (const l of listeners) l();
				},
			})) {
				if (ev.kind === "event") {
					if (ev.event.seq <= applied) continue; // the overlapping event: already drawn
					lastSeq = ev.event.seq;
					const live = caughtUp || (target !== null && lastSeq > target);
					loaded ||= target !== null && lastSeq >= target;
					if (ev.event.type === "terminal") stopped = ev.event.outcome.kind === "aborted";
					push({ kind: "event", event: ev.event });
					// the run took the oldest waiting line (admission keeps their order); at its end none is waiting any more
					if (live && runOpen && waiting.length > 0 && ev.event.type === "user_input" && (ev.event as { source?: string }).source !== "system") setWaiting(waiting.slice(1));
					if (ev.event.type === "user_input") runOpen = true;
					if (ev.event.type === "terminal") {
						[runOpen, atEnd] = [false, waiting];
						if (live && waiting.length > 0) setWaiting([]);
					}
					if (live && (ev.event.type === "terminal" || ev.event.type === "user_input")) void refresh();
					catchUp();
				} else if (ev.kind === "frame") {
					push({ kind: "frame", name: ev.event, data: ev.data });
					if (ev.event === "unadmitted") void startUnadmitted(ev.data as Parameters<typeof startUnadmitted>[0], lastSeq, stopped);
				}
			}
		})();
	};
	/** Close the stream, keeping the state: what it brought is applied first, so `applied` is where it really stood. */
	const detach = (): void => {
		if (ctl === null) return;
		flush();
		ctl.abort();
		ctl = null;
		clearTimeout(heldTimer);
		removeEventListener("online", wake);
		removeEventListener("focus", wake);
		document.removeEventListener("visibilitychange", wake);
		document.removeEventListener("visibilitychange", seen);
	};
	let sending: Promise<unknown> | null = null;
	const act = async (fn: () => Promise<unknown>): Promise<void> => {
		try {
			await fn();
		} finally {
			void refresh();
		}
	};
	const resume = (): Promise<void> => act(() => api.resume()).catch((e: unknown) => say(e instanceof Error ? e.message : String(e))); // never a silent refusal (finding #42)
	/** One line to the live run, drawn as waiting until the run takes it. */
	const post = async (sent: WireInput, input: WireInput = sent): Promise<void> => {
		const id = ++waitingId;
		const reply = api.steer(sent);
		setWaiting([...waiting, { id, input, sent, line: reply.then((r) => r.line, () => undefined), ...splitLine(typeof input === "string" ? input : [...input]), pictures: picturesOf(input) }]);
		try {
			await reply;
		} catch (e) {
			setWaiting(waiting.filter((w) => w.id !== id));
			throw e;
		}
	};
	const over = (e: unknown): boolean => e instanceof ClientError && (e.code === "idle" || e.code === "closed");
	/** Lines into the live run, in order: each leaves `lines` once the host has it. A run that is over takes no more: the rest stay. */
	const join = async (lines: WireInput[]): Promise<void> => {
		try {
			for (; lines.length > 0; lines.shift()) await post(lines[0]!);
		} catch (e) {
			if (!over(e)) throw e;
		}
	};
	/** Lines as one next message, a run of its own. The run `closing` may take a moment to end (409 in_flight, up to 10 s). Another
	 *  run that took its place (a task's end woke the Work, another page sent) is not waited out: the lines join it. What found no
	 *  place is still in `lines` when this throws. */
	const deliver = async (lines: WireInput[], closing: string | undefined): Promise<void> => {
		for (let tries = 0; lines.length > 0; tries++) {
			try {
				await api.run(unadmittedInput(lines)!);
				lines.length = 0;
			} catch (e) {
				if (!(e instanceof ClientError && e.code === "in_flight") || tries >= 50) throw e;
				if (e.runId !== closing) await join(lines);
				if (lines.length > 0) await new Promise((r) => setTimeout(r, 200));
			}
		}
	};
	/** A line for the live run, admitted at its next boundary; with no run to join, or one already closing, it starts a run of its own. */
	const steerLine = async (text: WireInput): Promise<void> => {
		const line = withNote(options.key, options.sessionId, text);
		try {
			await post(line, text);
		} catch (e) {
			if (!over(e)) throw e;
			await deliver([line], (e as ClientError).runId);
		}
	};
	return {
		state,
		subscribe: (l) => {
			listeners.add(l);
			return () => listeners.delete(l);
		},
		version: () => state.version,
		loaded: () => loaded,
		current: () => current,
		message: () => message,
		link: () => link,
		retryNow: () => api.retryNow(),
		// an open run is resumed to its end first: the new line is not lost and the old run is not abandoned
		// a Stop pressed while the line is still on its way (sent, the run not started yet) waits for the run, then stops it
		// a run the page has not seen start yet (409 in_flight) takes the line as a steer, rather than bouncing it back into the box
		send: (text) => act(() => (sending = api.run(withNote(options.key, options.sessionId, text), state.snapshot?.openRun != null && !state.snapshot.running ? { resumeFirst: true } : {}).catch((e: unknown) => (e instanceof ClientError && e.code === "in_flight" ? steerLine(text) : Promise.reject(e)))).finally(() => void (sending = null))),
		steer: (text) => act(() => steerLine(text)),
		pending: () => waiting,
		unsteer: async (id) => {
			const gone = waiting.find((w) => w.id === id);
			const line = await gone?.line;
			const back = line !== undefined && (await api.retract(line)).count > 0;
			setWaiting(waiting.filter((w) => w.id !== id));
			if (gone !== undefined && back) return draftOf(gone.input);
			say(t.alreadyRead); // in the box it would be sent twice
			return null;
		},
		sendNow: () =>
			act(async () => {
				if (waiting.length === 0) return;
				await Promise.all(waiting.map((w) => w.line));
				if ((await api.state()).pendingApprovals.length > 0) return say(t.parked); // the stop would be refused: the lines stay where they are
				// a step that can go to the background goes there, and the lines are read in this run; an older host (null) stops as before.
				// Nothing moved while the page still shows the step running: it ended in between, and the lines are read at the next safe point.
				const moved = await background(options.key, options.sessionId).then((r) => r.moved.length, () => null);
				if (moved !== null && (moved > 0 || detachableStep(state))) return;
				const lines = [...((await api.retract()).items ?? [])];
				setWaiting([]);
				if (lines.length === 0) return say(t.alreadyRead);
				// Finding #54. From here the lines are nowhere but in `lines`. The invariant: when this returns, every line taken back is in a
				// run or in the box. Each step takes a line out of `lines` only once the host has it, and whatever is left goes to the box.
				try {
					const stop = await api.abort();
					// an approval opened since the look above: the run was not stopped, so they go back into it
					if (stop.kind === "parked") (say(t.parked), await join(lines));
					if (lines.length > 0) lines[0] = withNote(options.key, options.sessionId, lines[0]!);
					await deliver(lines, stop.kind === "stopped" ? stop.runId : undefined);
				} catch {
					giveBack(lines);
				}
			}),
		abort: () =>
			act(async () => {
				await sending?.catch(() => undefined);
				const reply = await api.abort();
				if (reply.kind === "parked") say(t.parked);
			}),
		approve: (decisionId, allow, reason) =>
			act(async () => {
				// a step of the browser the person declined: the model hears that it is not to ask it again (finding W6 of 2026-12-28)
				const browser = state.turns.some((turn) => turn.items.some((i) => i.kind === "ask" && i.decisionId === decisionId && i.name === "browser"));
				const { needsResume, verdict } = await api.approve(decisionId, allow, allow ? undefined : (reason ?? (browser ? BROWSER_DENIED : undefined)));
				// RS-3: another page answered first, or the run ended: say which answer stood (undefined: a host from before the field, which does not tell)
				if (verdict !== undefined && verdict !== (allow ? "approved" : "denied")) return say(verdict === "approved" ? t.lostToAllow : verdict === "denied" ? t.lostToDeny : t.askClosed);
				// the run that asked is gone: the answer is on the log, resuming continues it (two pages with one answer: one resumes it)
				if (needsResume) await api.resume().catch((e: unknown) => (e instanceof ClientError && e.code === "in_flight" ? undefined : Promise.reject(e)));
			}),
		resume,
		verdict: (executionId, resolution) =>
			act(async () => {
				const { remaining, resolution: stands } = await api.resolveUncertain(executionId, resolution);
				// RS-5: another client answered first: say which answer stands, and start nothing on this one (undefined: a host from before the field)
				if (stands !== undefined && stands !== resolution) return say(fmt(t.lostVerdict, { answer: stands === "rerun" ? t.rerun : t.abandon }));
				// the last verdict is in: the run can go on. In flight: another page resumed it first, which is what this answer asked for
				if (remaining === 0) await api.resume().catch((e: unknown) => (e instanceof ClientError && e.code === "in_flight" ? undefined : e instanceof ClientError && e.code === "locked" ? say(t.savedElsewhere) : Promise.reject(e)));
			}).catch((e: unknown) => say(e instanceof Error ? e.message : String(e))), // never a silent refusal
		stale: () => stale,
		view,
		attach,
		detach,
	};
}

/** What the page was opened with: the one-time connect code in the address fragment is read once and removed at once. */
export function launchParams(): { code: string | null; sessionId: string | null; auto: string | null } {
	const params = new URLSearchParams(location.hash.slice(1));
	history.replaceState(history.state, "", location.pathname); // a phone's step (state/phone.ts) stays, so a reload knows where it was
	return { code: params.get("c"), sessionId: params.get("session"), auto: params.get("input") };
}
