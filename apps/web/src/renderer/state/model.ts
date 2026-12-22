import type { SessionState, WireEvent } from "@vincemakes/kiso-protocol";
import { fmt, pauseWords, t, thousands, tokens } from "../i18n/index.js";
import type { AtFrame, CompactionFrame, RunFailFrame, TaskRow, TasksFrame, ToolOutputFrame, UsageFrame } from "../../shared/frames.js";
import { noticesOf, type Notice } from "./notice.js";
import { nameStop, stepOfTask, titleOf } from "./taskname.js";
import { peerOf, type Peer } from "./peers.js";
import { contentText, picturesAt, splitLine, type Attached } from "./line.js";
import { waitOf, type Wait, type WaitFrame } from "./wait.js";

export type { Attached };

/**
 * The stream's model: wire events and host frames in, the turns the stream draws out. A pure reducer
 * over one ordered input, so the same code builds the view live, after a page reload (the whole log
 * replayed) and in the proofs. Nothing here knows React or the DOM.
 *
 * A turn is one run: the person's line, then the process (thinking, text
 * that precedes a tool, steps, approvals) and, after the last step, the
 * answer. A step is a tool call, never a thought.
 */

export interface Thinking {
	readonly kind: "thinking";
	readonly id: string;
	readonly seq: number;
	text: string;
	/** the first sentence of each paragraph so far — what the one line pages through */
	startedAt: number | null;
	endedAt: number | null;
}

export interface Text {
	readonly kind: "text";
	readonly id: string;
	readonly seq: number;
	text: string;
}

export type StepStatus = "calling" | "waiting" | "running" | "done" | "failed" | "denied" | "interrupted";

export interface Step {
	readonly kind: "step";
	readonly id: string;
	readonly seq: number;
	readonly callId: string;
	name: string;
	input: Readonly<Record<string, unknown>> | null;
	status: StepStatus;
	startedAt: number | null;
	endedAt: number | null;
	output: ToolOutputFrame | null;
	error: string | null;
	/** set when the result says the command moved to the background */
	taskId: string | null;
	subject?: string; // finding #5: a task_stop's task by its name
}

export interface Ask {
	readonly kind: "ask";
	readonly id: string;
	readonly seq: number;
	readonly decisionId: string;
	readonly callId: string;
	readonly name: string;
	readonly input: Readonly<Record<string, unknown>>;
	decision: "open" | "approved" | "denied";
}

/** A line the person added while the run was live (a steer), with what they attached to it. */
export interface Steer { readonly kind: "steer"; readonly id: string; readonly seq: number; readonly text: string; readonly pictures: readonly string[]; readonly files: readonly Attached[] }

export type Item = Thinking | Text | Step | Ask | Steer | Notice | Peer;

export interface Footer {
	readonly fresh: number | null;
	readonly output: number | null;
	readonly cacheRate: number | null;
	readonly cacheRead: number | null;
	readonly costUsd: number | null;
	readonly calls: number;
	/** the run's decode rate (output over the calls' own time, as the terminal measures it); null when it would not be a measurement */
	readonly tokPerSec?: number | null;
}

export interface Turn {
	readonly id: string;
	readonly user: string;
	/** the person's pictures in the line that started the run: `log:<seq>/<n>`, read from the log like a result's */
	readonly pictures: readonly string[];
	/** the files they attached to it (the composer sends each as its own text block, `<name>:` and a fence) */
	readonly files: readonly Attached[];
	/** a run a task's end started (a wake): it opens on the notice, not on a line of the person's */
	readonly woke?: boolean;
	readonly items: Item[];
	phase: "running" | "ended";
	startedAt: number | null;
	endedAt: number | null;
	outcome: string | null;
	/** what a run that did not finish cleanly says: the error's message, the hook's name, the rounds it used */
	detail: string | null;
	/** the run's usage so far, from the usage frames */
	live: Footer | null;
	/** the run's usage at its end, from run_usage */
	footer: Footer | null;
	/** the seq of the run's `terminal`: where a fork from this reply is cut */
	endSeq: number | null;
	/** the run failed on the model's account (the run_fail frame): a card to act on */
	fail?: RunFailFrame["kind"] | null;
	/** the model has been asked and has said nothing yet (the `wait` frame); absent otherwise */
	wait?: Wait | null;
}

export interface State {
	readonly turns: Turn[];
	readonly tasks: readonly TaskRow[];
	/** a command runs in the background here or in the process that has the Work */
	readonly taskBusy?: boolean;
	/** the latest request's size as the log reports it (fresh + cached input), and the window the profile states */
	context: { readonly tokens: number | null; readonly window: number | null };
	/** the size a clear left, for the wait right after it; the next bill or a compaction ends it */
	cleared: number | null;
	/** the time of the latest `at` frame: where a thinking block starts */
	lastAt: number | null;
	/** the event the next `at` frame belongs to */
	last: { readonly seq: number; readonly type: string; readonly itemId: string | null } | null;
	/** what the host says about the session: an open run, uncertain executions, whether a run is live */
	snapshot: SessionState | null;
	/** a bumped counter the view reads to know something changed */
	version: number;
}

export type Input =
	| { readonly kind: "event"; readonly event: WireEvent }
	| { readonly kind: "frame"; readonly name: string; readonly data: unknown }
	| { readonly kind: "snapshot"; readonly state: SessionState };

export const initialState = (): State => ({ turns: [], tasks: [], context: { tokens: null, window: null }, cleared: null, lastAt: null, last: null, snapshot: null, version: 0 });


const currentTurn = (s: State): Turn | undefined => s.turns.at(-1);

/** The "moved to the background" sentence the shell's result carries. */
const BACKGROUND = /\bbackground task (t\d+)\b/;

function closeThinking(turn: Turn, ts: number | null): void {
	for (const item of turn.items) if (item.kind === "thinking" && item.endedAt === null) item.endedAt = ts ?? Date.now();
}

function stepOf(turn: Turn | undefined, callId: string): Step | undefined {
	return turn?.items.find((i): i is Step => i.kind === "step" && i.callId === callId);
}

/** Apply one input; mutates and returns the state with a new version. */
/** The page's own sign that the step in progress can be moved to the background: a running shell step (a command or a ready wait). */
export const detachableStep = (s: State): boolean => (s.turns.at(-1)?.items ?? []).some((i) => i.kind === "step" && i.name === "shell" && i.status === "running");

export function reduce(s: State, input: Input): State {
	s.version += 1;
	if (input.kind === "snapshot") {
		s.snapshot = input.state;
		return s;
	}
	if (input.kind === "frame") {
		frame(s, input.name, input.data);
		return s;
	}
	const e = input.event;
	const turn = currentTurn(s);
	s.last = { seq: e.seq, type: e.type, itemId: null };
	const note = (item: Item): void => {
		s.last = { seq: e.seq, type: e.type, itemId: item.id };
	};
	switch (e.type) {
		case "user_input": {
			const text = contentText(e.content);
			if ((e as { source?: string }).source === "system") {
				// a runtime notice, not the person: a quiet line inside a live run, nothing otherwise
				// ADR-0062: a line from another session is its own row, not a notice
				const via = (e as { via?: Parameters<typeof peerOf>[1] }).via;
				const peer = peerOf(e.seq, via, text);
				const items: readonly (Notice | Peer)[] = peer !== null ? [peer] : noticesOf(text, via, (id) => { const st = stepOfTask(s, id); const c = typeof st?.input?.["command"] === "string" ? st.input["command"] : ""; return c === "" ? null : titleOf(c, st?.input?.["description"]); }).map((line, i) => ({ kind: "notice", id: i === 0 ? `n${e.seq}` : `n${e.seq}-${i}`, seq: e.seq, ...line }));
				if (turn !== undefined && turn.phase === "running") turn.items.push(...items);
				// no run live: a task's end woke the Work, and this input starts its run, which opens on the notice
				else s.turns.push({ id: `t${e.seq}`, user: "", woke: true, pictures: [], files: [], items: [...items], phase: "running", startedAt: null, endedAt: null, outcome: null, detail: null, live: null, footer: null, endSeq: null });
				note(items[0]!);
				return s;
			}
			if (turn !== undefined && turn.phase === "running") {
				const item: Steer = { kind: "steer", id: `u${e.seq}`, seq: e.seq, ...splitLine(e.content), pictures: picturesAt(e.seq, e.content) };
				turn.items.push(item);
				note(item);
			} else {
				const line = splitLine(e.content);
				s.turns.push({ id: `t${e.seq}`, user: line.text, pictures: picturesAt(e.seq, e.content), files: line.files, items: [], phase: "running", startedAt: null, endedAt: null, outcome: null, detail: null, live: null, footer: null, endSeq: null });
			}
			return s;
		}
		// ADR-0062 § 10b: a line taken back (a veto, no content) goes with the run it started
		case "user_input_replaced":
			return (e.content === null && ((at) => at >= 0 && s.turns.splice(at, 1))(s.turns.findIndex((u) => u.id === `t${e.replaces}`)), s);
		case "thinking": {
			if (turn === undefined) return s;
			let item = turn.items.at(-1);
			if (item?.kind !== "thinking" || item.endedAt !== null) {
				item = { kind: "thinking", id: `k${e.seq}`, seq: e.seq, text: "", startedAt: s.lastAt, endedAt: null };
				turn.items.push(item);
			}
			item.text += e.text;
			return s;
		}
		case "text_start":
		case "text_delta": {
			if (turn === undefined) return s;
			let item = turn.items.at(-1);
			if (item?.kind !== "text" || e.type === "text_start") {
				if (e.type === "text_delta" && item?.kind === "text") {
					// a delta after a text_start already made this item
				} else {
					item = { kind: "text", id: `x${e.seq}`, seq: e.seq, text: "" };
					turn.items.push(item);
				}
			}
			if (e.type === "text_delta" && item?.kind === "text") item.text += e.text;
			if (item !== undefined) note(item);
			return s;
		}
		case "tool_call_start":
		case "tool_call_end": {
			if (turn === undefined) return s;
			let step = stepOf(turn, e.callId);
			if (step === undefined) {
				step = { kind: "step", id: `s${e.callId}`, seq: e.seq, callId: e.callId, name: e.name, input: null, status: "calling", startedAt: null, endedAt: null, output: null, error: null, taskId: null };
				turn.items.push(step);
			}
			if (e.type === "tool_call_end") nameStop(s, Object.assign(step, { input: e.input }));
			note(step);
			return s;
		}
		case "permission_requested": {
			if (turn === undefined) return s;
			const step = stepOf(turn, e.callId);
			if (step !== undefined) step.status = "waiting";
			const ask: Ask = { kind: "ask", id: `a${e.decisionId}`, seq: e.seq, decisionId: e.decisionId, callId: e.callId, name: e.name, input: e.input, decision: "open" };
			turn.items.push(ask);
			note(ask);
			return s;
		}
		case "permission_decided": {
			const ask = turn?.items.find((i): i is Ask => i.kind === "ask" && i.decisionId === e.decisionId);
			if (ask === undefined) return s;
			ask.decision = e.decision;
			const step = stepOf(turn, ask.callId);
			if (step !== undefined) step.status = e.decision === "denied" ? "denied" : "calling";
			return s;
		}
		case "tool_execution_started": {
			const step = stepOf(turn, e.callId);
			if (step !== undefined) {
				step.status = "running";
				note(step);
			}
			return s;
		}
		case "tool_execution_succeeded":
		case "tool_execution_resolved": // cut off by a restart, then settled by "run it again" or "skip it": interrupted, not an error
		case "tool_execution_failed": {
			const step = stepOf(turn, e.callId);
			if (step === undefined) return s;
			step.status = e.type === "tool_execution_failed" ? "failed" : e.type === "tool_execution_resolved" ? "interrupted" : "done";
			if (e.type === "tool_execution_failed") step.error = e.error;
			note(step);
			return s;
		}
		case "tool_result": {
			const step = stepOf(turn, e.callId);
			if (step === undefined) return s;
			step.status = e.isError ? (step.status === "denied" || step.status === "interrupted" ? step.status : "failed") : step.status === "failed" ? "failed" : "done";
			note(step);
			return s;
		}
		case "draft_voided": {
			if (turn === undefined) return s;
			// model output after voidFromSeq was never committed; a step that began executing is a fact and stays
			const keep = turn.items.filter((i) => !(i.seq > e.voidFromSeq && (i.kind === "thinking" || i.kind === "text" || (i.kind === "step" && i.startedAt === null && i.status === "calling"))));
			turn.items.splice(0, turn.items.length, ...keep);
			return s;
		}
		case "summarized":
			return ((s.cleared = null), s);
		case "terminal": {
			if (turn === undefined) return s;
			turn.phase = "ended";
			turn.wait = null;
			turn.outcome = e.outcome.kind;
			const o = e.outcome;
			turn.detail = o.kind === "error" ? o.error.message : o.kind === "hook_stopped" ? o.hook : o.kind === "max_turns" ? String(o.turns) : null;
			turn.endSeq = e.seq;
			s.last = { seq: e.seq, type: e.type, itemId: null };
			return s;
		}
		default:
			return s;
	}
}

function frame(s: State, name: string, data: unknown): void {
	const turn = currentTurn(s);
	switch (name) {
		case "at": {
			const { seq, ts } = data as AtFrame;
			s.lastAt = ts;
			const last = s.last;
			if (turn === undefined || last === null || last.seq !== seq) return;
			const step = last.itemId === null ? undefined : turn.items.find((i): i is Step => i.kind === "step" && i.id === last.itemId);
			if (last.type === "user_input") turn.startedAt ??= ts; // finding #8: a steer, a notice or a peer line inside the run never restarts it
			else if (last.type === "terminal") {
				turn.endedAt = ts;
				closeThinking(turn, ts);
			} else if (last.type === "tool_execution_started" && step !== undefined) {
				step.startedAt = ts;
				closeThinking(turn, ts);
			} else if ((last.type === "tool_result" || last.type === "tool_execution_succeeded" || last.type === "tool_execution_failed") && step !== undefined) {
				step.endedAt = ts;
			} else if (last.type === "tool_call_start" || last.type === "tool_call_end" || last.type === "text_start" || last.type === "permission_requested") closeThinking(turn, ts);
			return;
		}
		case "usage": {
			if (turn === undefined) return;
			const f = data as UsageFrame;
			const u = f.turn;
			turn.live = { fresh: u.fresh, output: u.output, cacheRate: u.cacheRate, cacheRead: u.cacheRead, costUsd: u.costUsd, calls: u.calls };
			s.context = { tokens: f.call.fresh === null || f.call.cacheRead === null ? null : f.call.fresh + f.call.cacheRead, window: f.window };
			s.cleared = null;
			return;
		}
		case "run_fail": {
			if (turn !== undefined && ["key-refused", "no-credit", "model-not-found"].includes((data as RunFailFrame).kind)) turn.fail = (data as RunFailFrame).kind; // another kind: the run's own line, not a guessed card
			return;
		}
		case "run_usage": {
			if (turn === undefined) return;
			const u = data as Footer;
			turn.footer = { fresh: u.fresh, output: u.output, cacheRate: u.cacheRate, cacheRead: u.cacheRead, costUsd: u.costUsd, calls: u.calls, tokPerSec: u.tokPerSec ?? null };
			return;
		}
		case "tool_output": {
			const out = data as ToolOutputFrame;
			const step = stepOf(turn, out.callId);
			if (step === undefined) return;
			step.output = out;
			const moved = BACKGROUND.exec(out.head.join(" "));
			if (moved !== null) step.taskId = moved[1]!;
			return;
		}
		case "compaction": {
			const f = data as CompactionFrame;
			if (f.outcome === "cleared") {
				// told again when a stream reconnects: the event's number keeps it one line
				if (turn?.items.some((i) => i.id === `cleared${f.seq}`) !== false) return;
				s.cleared = f.post; // only the first time told: a repeat must not outlive the bill after it
				turn.items.push({ kind: "notice", id: `cleared${f.seq}`, seq: f.seq, text: fmt(f.thinking ? t.compactCleared : t.compactClearedOutput, { pause: pauseWords(f.idleMs), pre: thousands(f.pre), post: thousands(f.post) }), name: "", tone: "", code: "" });
				return;
			}
			// an outcome this page does not know (a host newer than the page; the version line asks for a reload) draws nothing, never a guess
			const text = f.outcome === "failed" ? t.compactFailed : f.outcome === "discarded" ? fmt(t.compactDiscarded, { pre: tokens(f.pre), post: tokens(f.post), wrote: tokens(f.wrote) }) : null;
			if (text !== null) turn?.items.push({ kind: "notice", id: `compaction${s.version}`, seq: s.last?.seq ?? 0, text, name: "", tone: "", code: "" });
			return;
		}
		case "wait":
			if (turn?.phase === "running") turn.wait = waitOf(data as WaitFrame, s.cleared);
			return;
		case "tasks":
			Object.assign(s, { tasks: (data as TasksFrame).tasks, taskBusy: (data as TasksFrame).busy });
			return;
		default:
	}
}

/** What the view draws for a turn: the process (everything but the trailing
 *  text), the answer (that trailing text, once nothing follows it), and which
 *  approvals are still open (they never fold). */
export function split(turn: Turn): { process: Item[]; answer: Text | null; openAsks: Ask[] } {
	const items = turn.items;
	const last = items.at(-1);
	const answer = last?.kind === "text" ? last : null;
	return { process: answer === null ? items : items.slice(0, -1), answer, openAsks: items.filter((i): i is Ask => i.kind === "ask" && i.decision === "open") };
}

/** The process region is folded when the run has ended, not before: a
 *  streaming answer does not fold it. In the quiet form (`every` off) it is
 *  folded while live too. The person's choice wins either way. */
export const folded = (turn: Turn, userChoice: boolean | undefined, every = true): boolean => userChoice ?? (!every || turn.phase === "ended");
