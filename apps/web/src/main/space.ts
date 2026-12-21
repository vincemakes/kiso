import { spoken } from "./attached.js";
import { realpathSync } from "node:fs";
import { isEnvironmentNote, SessionStore, type Agent } from "@vincemakes/kiso-runtime";
import { named, titleIfUnnamed, untitle } from "./names.js";
import { createSessionService, InFlightError, toWireEvent, type SessionService } from "@vincemakes/kiso-server";
import { createHttpHandler, type HttpHandlerOptions } from "@vincemakes/kiso-server/http";
import type { Event, KisoExtension, UserInputVia } from "@vincemakes/kiso-core";
import { sessionsFor, type SessionsHost } from "./sessions-tool.js";
import type { WireFrame } from "@vincemakes/kiso-protocol";
import { clearedFrames, createWebAgent, routeOf, type ModelChoice, type PermissionMode } from "./agent.js";
import { createTaskHub, taskFrames, type TaskHub } from "./tasks.js";
import { runRate, UsageIndex } from "./usage.js";
import { webSanitize } from "./sanitize.js";
import { StampCache, TimeIndex } from "./times.js";
import { artifactsOf, LogImages, type CallInfo } from "./artifacts.js";
import { lookIn } from "./looks.js";
import type { AtFrame, ToolOutputFrame } from "../shared/frames.js";
import { modelOrStandIn, runFail } from "./model-setup.js";
import type { AskBridge } from "./ask-bridge.js";

/** ADR-0062 § 10c: what the model reads for a question a restart cut off, so it asks again (the card cannot come back alone). */
const ASKED_AGAIN = "Not answered: kiso web restarted while this question was waiting, and the person never answered it. Ask it again: call ask_user with the same questions.";

/**
 * One project folder's sessions as a service: the store in the folder's
 * session directory, the hosted-session service over it, the task hub, the
 * web app's frames beside the wire events, and the HTTP handler under its
 * own route prefix. The host holds one space per folder in use; a Work is
 * served by the space of the folder it was started in.
 */

export interface SpaceOptions {
	readonly key: string;
	/** The folder the tools work in (the realpath). */
	readonly workspace: string;
	/** The session directory of that folder (`projects/<enc>/`). */
	readonly dir: string;
	readonly prefix: string;
	/** Read when a Work is opened, so a change in Settings reaches the Works opened after it; throws, in words, when no model can run. */
	readonly model: (ctx?: { readonly sessionId: string; readonly sessionsDir: string }) => ModelChoice;
	/** The permission tier of a Work. */
	readonly tierOf: (sessionId: string) => PermissionMode;
	readonly secretEnvNames?: readonly string[];
	readonly exposeThinking: boolean;
	readonly sanitizer: "default" | "web";
	readonly keepaliveMs?: number;
	readonly toolLimits?: { readonly minForegroundMs?: number; readonly maxForegroundMs?: number };
	/** ask for a follow-up after a run (off: `followUp` answers "" and sends nothing) */
	readonly followUps?: boolean;
	/** a task's end wakes an idle Work (ADR-0058 §8); off: the notice waits for the person's next line */
	readonly taskWake?: boolean;
	/** title a Work from its first message (Session.title), beside its first run */
	readonly titles?: boolean;
	/** ADR-0062 § 10c: the ask_user bridge; absent, Works carry no ask_user */
	readonly ask?: AskBridge;
	readonly browser?: (sessionId: string, tasks: TaskHub) => KisoExtension; // the desktop app's browser tool (browser-work.ts)
	/** ADR-0062: the sessions extension is on; a new Work is created with it */
	readonly sessions?: SessionsHost;
	/** a deleted Work's tombstone: such an id is never opened (no lock, no meta written for it) */
	readonly buried?: (sessionId: string) => boolean;
	/** after each run has settled (however short): the host's what-next, read from the store */
	readonly onSettled?: (sessionId: string, runId: string, store: SessionStore) => void;
}

export interface Space {
	readonly key: string;
	readonly workspace: string;
	readonly dir: string;
	readonly store: SessionStore;
	readonly service: SessionService;
	readonly tasks: TaskHub;
	/** image blocks of results, read from the logs */
	readonly images: LogImages;
	readonly handler: ReturnType<typeof createHttpHandler>;
	/** The Works this host has opened since it started (the ones that can be running). */
	readonly opened: () => ReadonlySet<string>;
	/** The line the person may send next after the run that ended at `seq`: asked of the Work's own model once, with the
	 *  run's own request as the prefix (Session.followUp); "" when off, not the latest run, not completed, or it failed. */
	readonly followUp: (sessionId: string, seq: number) => Promise<string>;
	readonly reopen: (sessionId: string) => Promise<"now" | "next">; // rebuilt so its next run reads its settings: now when idle, else once its run settles
	/** a model exists now (the tour started, or one was saved): the Works opened without one are rebuilt on it */
	readonly modelFound: () => Promise<unknown>;
	/** ADR-0062: a message waits in this Work's inbox: open it (refused when another process holds it) and have it look */
	readonly poke: (sessionId: string) => Promise<"handed" | "woke" | "waiting">;
	/** The model sent nothing, twice, and the run waits for the person: send it again ("extend": 5 minutes for its first word); false when not held */
	readonly answerStall: (sessionId: string, choice: "retry" | "extend") => boolean;
	readonly stallHeld: (sessionId: string) => boolean; // held for the person: the sidebar shows it as waiting
	/** ADR-0062 § 10b: take back the person's last line (its content, for the box), or null when it cannot be */
	readonly rewind: (sessionId: string) => Promise<unknown>;
	/** Orderly exit, in the order that keeps every run resumable (packages/server README): `drain` first, then the host stops listening, then `close`. */
	readonly drain: (graceMs: number) => Promise<unknown>;
	readonly close: () => Promise<void>;
}

const HEAD_LINES = 12;
const DELTAS = new Set<Event["type"]>(["thinking", "text_delta"]);

export function createSpace(options: SpaceOptions): Space {
	const store = new SessionStore(options.dir);
	const tasks = createTaskHub(options.dir);
	// the Work's own model (a Work can switch it in the composer), null when none: its route prices its usage, its window sizes its context
	const modelOf = (sessionId: string): ModelChoice | null => {
		try {
			return options.model({ sessionId, sessionsDir: options.dir });
		} catch {
			return null;
		}
	};
	const route = (sessionId: string): string => ((m) => (m === null ? "unknown" : routeOf(m)))(modelOf(sessionId));

	const opened = new Set<string>();
	const sessions = new Map<string, Awaited<ReturnType<Agent["session"]>>>();
	const followUps = new Map<string, Promise<string>>();
	// owner 2026-11-03: a Work is titled by a summary of its first message, once, beside its first run; the person's
	// own name wins, before or after, and a failure leaves the first request's title. A first message sent in the last
	// minute, not "a run is live": a quick run can end before its first event is seen here, and a replayed old one is old
	const titled = new Set<string>();
	// What is decided from the log and the name file, not from memory: a Work with no name and a first request is asked for a title whenever
	// a run of it settles (no page needs to be watching), and when it is opened (a host that restarted since the first ask). A host life
	// asks at most twice for a Work: the first time, and once more after a failure (a provider timeout, a refusal), so a Work whose only
	// ask failed is not left with its first request as its name for good.
	const tries = new Map<string, number>();
	// a line the person took back (rewind: user_input_replaced with no content) names nothing
	const vetoed = (events: readonly Event[]): Set<number> => new Set(events.flatMap((e) => (e.type === "user_input_replaced" && e.content === null ? [e.replaces] : [])));
	const autoTitles = new Map<string, string>(); // the titles this host made, so a rewind can tell them from the person's names
	const firstText = (sessionId: string): string => {
		const events = store.load(sessionId).map((r) => r.event);
		const first = ((v) => events.find((e) => e.type === "user_input" && !v.has(e.seq)))(vetoed(events));
		if (first === undefined || first.type !== "user_input") return "";
		const parts = typeof first.content === "string" ? [first.content] : spoken(first.content).map((b) => (b.type === "text" ? b.text : ""));
		return parts.filter((p) => !isEnvironmentNote(p) && !p.startsWith("This session was forked from the session ")).join(" ").trim(); // the one note filter is the runtime's
	};
	const ensureTitle = (sessionId: string): void => {
		const text = options.titles === true && (tries.get(sessionId) ?? 0) < 2 && !named(options.dir, sessionId) && !service.isRunning(sessionId) ? firstText(sessionId) : "";
		if (text !== "") ask(sessionId, text);
	};
	// ADR-0067 (9.2): a title asked and not answered yet, or about to be asked: the Work is not let go under it
	const titling = new Set<string>();
	const titleSoon = new Set<string>();
	const titleLater = (sessionId: string): void => {
		titleSoon.add(sessionId);
		setTimeout(() => (titleSoon.delete(sessionId), ensureTitle(sessionId), service.settle(sessionId)), 0);
	};
	const ask = (sessionId: string, text: string): void => {
		const session = sessions.get(sessionId);
		if (session === undefined || !service.isClaimed(sessionId)) return; // ADR-0067 (9.3): an owner's write, only for a Work this host holds
		tries.set(sessionId, (tries.get(sessionId) ?? 0) + 1);
		titling.add(sessionId);
		const done = (): void => (titling.delete(sessionId), service.settle(sessionId));
		const failed = (): void => (titling.delete(sessionId), ensureTitle(sessionId), service.settle(sessionId));
		// ADR-0067: a title that cannot be written (the name file's lock held elsewhere, an fs error) is skipped, never an unhandled
		// rejection that takes the host down; it is asked again when a run of the Work settles or the Work is opened
		const write = (name: string): void => {
			try {
				if (service.isClaimed(sessionId)) titleIfUnnamed(options.dir, sessionId, name);
				autoTitles.set(sessionId, name);
			} catch {
				// skipped: ensureTitle asks again at the next settle or open
			}
			done();
		};
		void session.title(text, { signal: AbortSignal.timeout(15_000) }).then((name) => (name === "" ? failed() : write(name)), failed);
	};
	const title = (sessionId: string, event: Extract<Event, { type: "user_input" }>): void => {
		const session = sessions.get(sessionId);
		if (options.titles !== true || session === undefined || titled.has(sessionId) || Date.now() - times.at(sessionId, event.seq) > 60_000) return;
		if (((v) => service.events(sessionId).some((e) => e.type === "user_input" && e.seq < event.seq && !v.has(e.seq)))(vetoed(service.events(sessionId))) || named(options.dir, sessionId)) return;
		titled.add(sessionId);
		const text = typeof event.content === "string" ? event.content : spoken(event.content).map((b) => (b.type === "text" && !isEnvironmentNote(b.text) ? b.text : "")).join(" ").trim();
		if (text !== "" || typeof event.content === "string" || spoken(event.content).length === event.content.length) ask(sessionId, text);
	};
	const followUp = (sessionId: string, seq: number): Promise<string> => {
		const session = sessions.get(sessionId);
		const end = [...service.events(sessionId)].reverse().find((e) => e.type === "terminal");
		if (options.followUps !== true || session === undefined || service.isRunning(sessionId) || store.holder(sessionId) !== null || end?.seq !== seq || end.outcome.kind !== "completed") return Promise.resolve("");
		// work still going in the background: the run is not the end of it, so no "next message" is guessed
		if (tasks.managerFor(sessionId).list().some((t) => t.endedAt === undefined)) return Promise.resolve("");
		const at = `${sessionId}:${seq}`;
		if (!followUps.has(at)) {
			// as the terminal does: a slow suggestion is no suggestion; and only the latest ones are kept
			followUps.set(at, session.followUp({ maxTokens: 200, signal: AbortSignal.timeout(15_000) }).catch(() => ""));
			for (const old of [...followUps.keys()].slice(0, -200)) followUps.delete(old);
		}
		return followUps.get(at)!;
	};
	const standIns = new Set<string>(); // Works opened before any model existed (model-setup.ts): rebuilt once one does
	const stale = new Set<string>(); // Works whose model changed mid-run: rebuilt when the run settles, before the next can start
	const reopen = (id: string): Promise<"now" | "next"> =>
		service.reopen(id).then(() => (stale.delete(id), "now" as const), (e: unknown) => (e instanceof InFlightError ? (stale.add(id), "next" as const) : Promise.reject(e)));
	// ADR-0067 (9.4): a message from another Work may start a run here only when this host claimed the Work to wake it (poke), or
	// once a run of it has settled here; a Work claimed for a person's line takes its waiting messages into that line's run
	const wakeMay = new Set<string>();
	const service = createSessionService({
		store,
		hooks: {
			onSettled: async (s: { readonly sessionId: string; readonly runId: string }) => {
				options.onSettled?.(s.sessionId, s.runId, store);
				if (stale.has(s.sessionId)) await reopen(s.sessionId).catch(() => {}); // a run that won the race keeps it stale; another error is the next run's to say
				wakeMay.add(s.sessionId);
				titleLater(s.sessionId); // after the run has let go of the Work
			},
			busy: (sessionId) => titling.has(sessionId) || titleSoon.has(sessionId),
			// ADR-0067 (9.6): what may write or start a run is installed once the Work is claimed here, never when it is only opened
			activate: async (sessionId, session) => {
				// a task's end wakes an idle Work, as it does the terminal: one run whose input is the notice (ADR-0058 §8). The
				// delivery hands the notice over once; a person's run that started in the same moment refuses it (in flight), so the
				// wake waits for that run to end and goes then, rather than being dropped. A wake refused for good (another process
				// holds the Work) rejects: the delivery takes the notice back for the next run
				const wakeRun = (w: { readonly content: string; readonly via: UserInputVia }): Promise<void> =>
					new Promise<void>((started, never) => {
						const go = (tries: number): void =>
							void service.run(sessionId, w.content, { source: "system", via: w.via }).then(
								() => started(),
								(e: unknown) => (e instanceof InFlightError && tries < 600 ? setTimeout(() => go(tries + 1), 1000) : never(e)),
							);
						go(0);
					});
				const stops = [session.useTasks(tasks.managerFor(sessionId), { wake: options.taskWake !== false, onWake: wakeRun }), () => void wakeMay.delete(sessionId)];
				const repairs: Promise<unknown>[] = [];
				// ADR-0062: messages from other Works, read from its inbox now and whenever one is written
				if (options.sessions !== undefined) {
					// a hand-off starts no run, and spends none of the chain's wakes: the message rides the next run
					const { mayWake, wouldWake } = options.sessions;
					const here = (ask: (rootId: string) => boolean) => (rootId: string): boolean => wakeMay.has(sessionId) && ask(rootId);
					stops.push(session.usePeers({ root: options.dir, onWake: wakeRun, mayWake: here(mayWake), wouldWake: here(wouldWake), onAccepted: () => void options.ask?.replaceWaiting(sessionId) }));
					// ADR-0062 § 5: a send cut off by a crash is run again; it writes the same message id, so the receiver takes it once
					for (const u of session.interruptedExecutions()) if (u.name === "message") repairs.push(session.resolveUncertain(u.executionId, "rerun").catch(() => undefined));
				}
				// ADR-0062 § 10c: a question cut off by a restart is asked again when the run resumes (ask_user is idempotent); only an
				// interrupted one, never one a live run is still asking (ADR-0038)
				for (const u of session.interruptedExecutions()) if (u.name === "ask_user") repairs.push(session.resolveUncertain(u.executionId, "rerun", ASKED_AGAIN).catch(() => undefined));
				await Promise.all(repairs);
				titleLater(sessionId); // a Work claimed again after a restart, still unnamed
				return stops;
			},
			// what activation repairs above is not offered to the person for a verdict while the Work is only looked at (ADR-0067 9.6)
			repairs: (_id, u) => u.name === "ask_user" || (u.name === "message" && options.sessions !== undefined),
		},
		open: async (sessionId) => {
			if (options.buried?.(sessionId) === true) throw new Error(`the Work ${sessionId} was deleted`); // whatever path asked
			opened.add(sessionId);
			const sessionsExt = options.sessions === undefined ? undefined : sessionsFor({ key: options.key, sessionId }, options.sessions);
			return createWebAgent({
				store,
				workspace: options.workspace,
				model: modelOrStandIn(() => options.model({ sessionId, sessionsDir: options.dir }), (none) => void (none ? standIns.add(sessionId) : standIns.delete(sessionId))),
				tier: () => options.tierOf(sessionId),
				sessionId,
				tasks,
				...(options.secretEnvNames !== undefined ? { secretEnvNames: options.secretEnvNames } : {}),
				...(options.toolLimits !== undefined ? { toolLimits: options.toolLimits } : {}),
				...(sessionsExt !== undefined ? { sessions: sessionsExt } : {}),
				...(options.ask !== undefined ? { ask: await options.ask.extension() } : {}),
				...(options.browser !== undefined ? { browser: options.browser(sessionId, tasks) } : {}),
				// ADR-0067 (9.6): opening a Work only observes it; `activate` installs the rest once it is claimed
				onCompaction: (data) => watching.get(sessionId)?.forEach((push) => push({ event: "compaction", data })),
				// the wait for the model's next response, stamped with the host's clock (the page's may differ); kept for a stream that opens mid-wait
				onWait: (w) => {
					const frame = { event: "wait", data: { ...w, at: Date.now() } };
					if (w.phase === "idle") waits.delete(sessionId);
					else waits.set(sessionId, frame);
					watching.get(sessionId)?.forEach((push) => push(frame));
				},
				onSession: (sessionId, session) => void sessions.set(sessionId, session),
			});
		},
	});

	const windowOf = (sessionId: string): number | null => ((m) => (m?.kind === "profile" ? (m.contextWindow ?? null) : null))(modelOf(sessionId));
	const times = new TimeIndex(store);
	const stamps = new StampCache(store);
	const usages = new UsageIndex();
	const watching = new Map<string, Set<(frame: WireFrame) => void>>(); // the open streams of each Work, for a frame no event brings
	const waits = new Map<string, WireFrame>(); // each Work's open wait for the model, if any
	const augment: NonNullable<HttpHandlerOptions["augment"]> = (event: Event, sessionId: string): readonly WireFrame[] => {
		const frames: WireFrame[] = [];
		// when it happened: for every wire event but the two delta types, which are too many
		if (!DELTAS.has(event.type) && toWireEvent(event) !== null) {
			const at: AtFrame = { seq: event.seq, ts: times.at(sessionId, event.seq) };
			frames.push({ event: "at", data: at });
		}
		if (event.type === "user_input") title(sessionId, event);
		frames.push(...derived(event, sessionId));
		return frames;
	};
	/** The tool, input and execution start of the call a result answers, from the log before it. */
	// an index of each Work's calls, extended as its log grows (a replay asked once per result, from seq 0, before)
	const calls = new Map<string, { upTo: number; byId: Map<string, { name: string; input: Record<string, unknown>; started: number | null }> }>();
	const callOf = (sessionId: string, callId: string): CallInfo | null => {
		const events = service.events(sessionId);
		let held = calls.get(sessionId);
		if (held === undefined || held.upTo > events.length) calls.set(sessionId, (held = { upTo: 0, byId: new Map() }));
		for (; held.upTo < events.length; held.upTo++) {
			const e = events[held.upTo]!;
			if (e.type === "tool_call_end") held.byId.set(e.callId, { name: e.name, input: (e.input ?? {}) as Record<string, unknown>, started: held.byId.get(e.callId)?.started ?? null });
			else if (e.type === "tool_execution_started") {
				const c = held.byId.get(e.callId);
				if (c !== undefined) c.started = e.seq;
			}
		}
		const c = held.byId.get(callId);
		return c === undefined ? null : { name: c.name, input: c.input, startedAt: c.started === null ? null : times.at(sessionId, c.started) };
	};
	const realWorkspace = (): string => {
		try {
			return realpathSync(options.workspace);
		} catch {
			return options.workspace;
		}
	};
	const derived = (event: Event, sessionId: string): readonly WireFrame[] => {
		if (event.type === "usage") {
			const frame = usages.frameAt(sessionId, service.events(sessionId), event.seq, route(sessionId));
			return frame === null ? [] : [{ event: "usage", data: { ...frame, window: windowOf(sessionId) } }];
		}
		if (event.type === "terminal") {
			const events = service.events(sessionId);
			const totals = usages.totalsAt(sessionId, events, event.seq, route(sessionId));
			// the rate reads the durable stamps, not the arrival clock: `usage` and the deltas are sent with no time, and one first asked for here would read as now
			const stamp = stamps.upTo(sessionId, event.seq);
			return totals === null ? runFail(event) : [{ event: "run_usage", data: { seq: event.seq, ...totals, tokPerSec: runRate(events, event.seq, totals.output, (seq) => stamp.get(seq) ?? times.at(sessionId, seq)) } }, ...runFail(event)];
		}
		if (event.type === "tool_result") {
			const call = callOf(sessionId, event.callId), artifacts = artifactsOf(event, sessionId, call, realWorkspace(), options.dir);
			const text = typeof event.content === "string" ? event.content : event.content.map((b) => (b.type === "text" ? b.text : `[${b.type}]`)).join("\n");
			const lines = text.split("\n");
			const frame: ToolOutputFrame = {
				seq: event.seq,
				callId: event.callId,
				isError: event.isError,
				head: lines.slice(0, HEAD_LINES),
				lines: lines.length,
				bytes: Buffer.byteLength(text),
				truncated: lines.length > HEAD_LINES,
				...((event.tags ?? []).includes("created") ? { created: true as const } : {}),
				...(artifacts.length > 0 ? { artifacts } : {}), ...lookIn(call, event.isError, text, options.workspace),
			};
			return [{ event: "tool_output", data: frame }];
		}
		return event.type === "microcompacted" ? clearedFrames(sessions.get(sessionId), event.seq) : [];
	};

	const taskSource = taskFrames({ hub: tasks, dir: options.dir, opened: (id) => opened.has(id), events: (id) => service.events(id), held: (id) => store.holder(id) !== null, session: (id) => sessions.get(id) });
	// the source a stream holds while it is open: it also keeps the Work's usage index for that long (finding #60)
	const frames: NonNullable<HttpHandlerOptions["frames"]> = (sessionId, push) => {
		const stop = taskSource(sessionId, push);
		const unwatched = usages.watch(sessionId);
		watching.set(sessionId, (watching.get(sessionId) ?? new Set()).add(push));
		const open = waits.get(sessionId);
		if (open !== undefined) push({ ...open, data: { ...(open.data as object), at: Date.now() } }); // stamped as it is sent, or the wait would start at 0 here
		return () => (stop?.(), watching.get(sessionId)?.delete(push), unwatched());
	};

	const handler = createHttpHandler(service, {
		bodyLimit: 32 * 1024 * 1024, // a line with its pictures, each up to 5 MB and a third more as base64: the server's 1 MB refused one of 800 KB
		prefix: options.prefix,
		// the host's guard has already run: bearer token, Host and Origin
		authorize: () => true,
		augment,
		frames,
		projection: { exposeThinking: options.exposeThinking, ...(options.sanitizer === "default" ? {} : { sanitize: webSanitize }) },
		...(options.keepaliveMs !== undefined ? { keepaliveMs: options.keepaliveMs } : {}),
		compress: (req) => req.headers["x-forwarded-proto"] === "https", // a device at the remote address (remote.ts): its first open replays the Work over a phone's network
	});

	return {
		key: options.key,
		workspace: options.workspace,
		dir: options.dir,
		store,
		service,
		tasks,
		images: new LogImages(options.dir),
		handler,
		opened: () => opened,
		followUp, reopen,
		modelFound: () => Promise.all([...standIns].map((id) => reopen(id).catch(() => {}))), // a running Work takes it once its run settles
		answerStall: (sessionId, choice) => sessions.get(sessionId)?.answerStall(choice) ?? false,
		stallHeld: (sessionId) => (waits.get(sessionId)?.data as { phase?: string } | undefined)?.phase === "held",
		// the first line taken back takes its title with it: the next line names the Work (owner's dogfood, F15)
		rewind: async (sessionId) => ((back) => (back !== null && firstText(sessionId) === "" && untitle(options.dir, sessionId, autoTitles.get(sessionId)) && (titled.delete(sessionId), tries.delete(sessionId)), back))(await service.rewind(sessionId)),
		// ADR-0067, the owner's decision on question 4: a Work nobody holds is claimed here to run the wake
		poke: async (sessionId) => {
			if (service.heldElsewhere(sessionId) !== null) return "waiting"; // its own process reads its inbox
			wakeMay.add(sessionId);
			try {
				await service.write(sessionId, () => undefined);
			} catch {
				wakeMay.delete(sessionId);
				return "waiting"; // taken by another process meanwhile: that one reads its inbox
			}
			return sessions.get(sessionId)?.pokePeers() ?? "waiting";
		},
		drain: (graceMs) => service.drain(graceMs),
		close: async () => {
			await tasks.close();
			await store.closeAll();
		},
	};
}
