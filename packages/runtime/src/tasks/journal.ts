/**
 * ADR-0058 §6 — the task journal: execution truth for work that no longer
 * sits inside a tool call.
 *
 * One append-only JSONL file per task. Every record that gates an external
 * effect is DURABLE — written and fsynced — before the effect may begin:
 * `planned` before the runner is spawned, `command_started` before the
 * command runs, `terminal` before the task counts as ended. That is what
 * lets `verdictOf` read a crash honestly: an absent record proves its effect
 * never began; a present one proves only that it may have.
 *
 * The session log is conversation truth and never records a process
 * lifecycle; this journal never records what the model knows. Neither
 * decides the other's facts. `result_claimed` (ADR-0058 Amendment 7) is no
 * exception: it says which tool execution took a transition over — so the
 * delivery never notices it — not that the model saw it; that is the
 * session log's, a durable successful tool_result for that execution.
 */

import { closeSync, existsSync, fsyncSync, openSync, readFileSync, writeSync } from "node:fs";

export type TaskProfile = "oneshot" | "service";

/** A launch without a shell: the file and its arguments, verbatim. */
export interface TaskLaunch {
	readonly kind: "exec";
	readonly file: string;
	readonly args: readonly string[];
}

/** Who an agent task is: its role and the child's session id. */
export interface TaskAgent {
	readonly role: string;
	readonly session: string;
	/** 0.49.0 B: a writer — its end is its COLLECTION. The process ending
	 *  is not the result: the parent collects what it left (a patch, an
	 *  acceptance) and records `collected`, and only then has it ended. */
	readonly collect?: true;
}

/** 0.49.0 B: how a writer's collection ended. */
export type CollectionOutcome = "collected" | "unchanged" | "stopped" | "failed";

export type TaskRecord =
	| {
			readonly type: "planned";
			readonly ts: number;
			readonly taskId: string;
			/** "process": a runner owns the command (it survives kiso).
			 *  "foreground": a shell command promoted past its wait — the kiso
			 *  process that started it owns it (ADR-0058 3b, D1). */
			readonly backend: "process" | "foreground";
			readonly command: string;
			readonly cwd: string;
			readonly profile: TaskProfile;
			/** The tool invocation that started the task, when one did. */
			readonly executionId?: string;
			/** A literal substring of the output that means "ready". */
			readonly readyWhen?: string;
			/** ADR-0058 3d: an argv launch — the runner starts `file` with
			 *  exactly `args`, no shell; `command` is then only the label. */
			readonly launch?: TaskLaunch;
			/** ADR-0058 §5: an agent task — a child kiso and its own session. */
			readonly agent?: TaskAgent;
	  }
	| { readonly type: "runner_started"; readonly ts: number; readonly pid: number; readonly startedAt: string }
	| { readonly type: "command_started"; readonly ts: number }
	| { readonly type: "ready"; readonly ts: number; readonly match: string }
	| { readonly type: "stop_requested"; readonly ts: number; readonly by: "person" | "model" | "exit" }
	/** A stop the runner could not confirm: these pids may outlive it. No
	 *  terminal follows — the verdict stays `unknown`. */
	| { readonly type: "stop_unconfirmed"; readonly ts: number; readonly pids: readonly number[] }
	/** An adopted command whose hand-over to the task failed after the task
	 *  was recorded (its output could not be prepared). The command is
	 *  running — it was never "not run" — and nothing here owns its end: the
	 *  verdict is `unknown`, and no terminal is written for it. */
	| { readonly type: "handover_failed"; readonly ts: number; readonly reason: string }
	/** `error`: the command never started (no shell, a missing cwd) — then
	 *  there is no exit code and none is invented. */
	| { readonly type: "terminal"; readonly ts: number; readonly exitCode: number | null; readonly signal: string | null; readonly error?: string }
	/** ADR-0058 Amendment 7: the tool execution `executionId` — the CLAIMING
	 *  call (task_stop's own, the shell call's own), not the task's starter —
	 *  reports `transition` in its result, so it is never noticed. */
	| { readonly type: "result_claimed"; readonly ts: number; readonly transition: ClaimedTransition; readonly executionId: string }
	/** 0.49.0 B: the parent's collection of a writer finished — the LAST
	 *  record of its end; until it is written the writer has not ended. */
	| { readonly type: "collected"; readonly ts: number; readonly outcome: CollectionOutcome; readonly reason?: string };

/** A transition as the model is told it — a notice's or a result's name. */
export type ClaimedTransition = "ready" | "exited" | "failed" | "stopped" | "unknown";

/**
 * ADR-0058 Amendment 23 (#705) — a torn tail is SEALED, never truncated.
 *
 * The runner, the manager (in every kiso process that holds the task) and a
 * runner left by an older kiso all append to one journal, so cutting bytes
 * off it could cut another writer's record. Instead, a writer that finds
 * the journal ending in an unreadable run (a record cut by a crash or a
 * short write) appends, in the SAME write as its record, a `torn_tail`
 * marker naming the run's length in bytes. `readRecords` skips a run only
 * when such a marker follows it directly with the matching length; any
 * other unreadable line followed by a record is still corruption.
 *
 * - a complete record that lacks only its newline is a record: the newline
 *   goes first, no marker;
 * - a line from the old fault — a fragment with a complete record joined
 *   onto it — is never sealed, so such a journal stays loudly corrupt;
 * - two writers sealing the same run both write a marker; the second
 *   follows a record, not the run, and is ignored;
 * - a marker is framing, never returned as a record.
 *
 * `packages/tools-node/src/journal-frame.ts` carries the same writer side
 * for the runner (it cannot import this package); a test keeps the two
 * byte-identical.
 */
export const TORN_TAIL = "torn_tail";

type Line = { readonly start: number; readonly end: number };
type Kind = { readonly kind: "blank" } | { readonly kind: "bad"; readonly text: string } | { readonly kind: "record"; readonly value: unknown };

function linesOf(buf: Buffer): Line[] {
	const out: Line[] = [];
	for (let start = 0; start < buf.length; ) {
		const nl = buf.indexOf(0x0a, start);
		if (nl < 0) {
			out.push({ start, end: buf.length });
			break;
		}
		out.push({ start, end: nl });
		start = nl + 1;
	}
	return out;
}

function classify(buf: Buffer, l: Line): Kind {
	const text = buf.toString("utf8", l.start, l.end);
	if (text.trim() === "") return { kind: "blank" };
	try {
		return { kind: "record", value: JSON.parse(text) as unknown };
	} catch {
		return { kind: "bad", text };
	}
}

const isMarker = (v: unknown): v is { type: string; bytes: number } => typeof v === "object" && v !== null && (v as { type?: unknown }).type === TORN_TAIL && typeof (v as { bytes?: unknown }).bytes === "number";

/** The old fault: a fragment with a complete record appended onto it. No
 *  record nests an object with a "type" key, so a real fragment never
 *  holds one. */
function isJoined(text: string): boolean {
	for (let p = text.indexOf('{"type":"', 1); p > 0; p = text.indexOf('{"type":"', p + 1)) {
		try {
			const v = JSON.parse(text.slice(p)) as unknown;
			if (typeof v === "object" && v !== null && typeof (v as { type?: unknown }).type === "string") return true;
		} catch {
			// not a record from here
		}
	}
	return false;
}

/** What goes before the next record, given the journal's bytes now. */
export function sealFor(buf: Buffer, ts: number = Date.now()): Buffer {
	if (buf.length === 0) return Buffer.alloc(0);
	const endsLine = buf[buf.length - 1] === 0x0a;
	const lines = linesOf(buf);
	let runStart = -1;
	let joined = false;
	for (let i = lines.length - 1; i >= 0; i--) {
		const c = classify(buf, lines[i]!);
		if (c.kind === "blank") continue;
		if (c.kind === "record") break;
		runStart = lines[i]!.start;
		if (isJoined(c.text)) joined = true;
	}
	const newline = Buffer.from(endsLine ? "" : "\n");
	if (runStart < 0 || joined) return newline;
	const bytes = (endsLine ? buf.length - 1 : buf.length) - runStart;
	return Buffer.concat([newline, Buffer.from(`${JSON.stringify({ type: TORN_TAIL, ts, bytes })}\n`)]);
}

/** Tests only: the write a short write is planted in. */
export const journalIo = { write: (fd: number, buf: Buffer): number => writeSync(fd, buf) };

/** Append one record and fsync it before returning — the write-ahead step.
 *  A short write leaves this writer's own half as a torn tail: it is
 *  sealed and the WHOLE record written again, once — never the remainder,
 *  which another writer's record may already follow. */
export function appendRecord(file: string, record: TaskRecord): void {
	const line = Buffer.from(`${JSON.stringify(record)}\n`);
	const fd = openSync(file, "a", 0o600);
	try {
		let out = Buffer.concat([sealFor(readFileSync(file)), line]);
		if (journalIo.write(fd, out) !== out.length) {
			out = Buffer.concat([sealFor(readFileSync(file)), line]);
			const n = journalIo.write(fd, out);
			if (n !== out.length) throw new Error(`task journal ${file}: a short write, twice (${n} of ${out.length} bytes)`);
		}
		if (process.platform === "win32") syncFile(file);
		else fsyncSync(fd);
	} finally {
		closeSync(fd);
	}
}

/** Windows: an append handle cannot be flushed (FlushFileBuffers needs
 *  write access, which append mode drops), and the append must stay an
 *  append (the runner and the manager both write the journal) — so the
 *  flush goes through a read-write handle of its own. */
export function syncFile(file: string): void {
	const fd = openSync(file, "r+");
	try {
		fsyncSync(fd);
	} finally {
		closeSync(fd);
	}
}

/** fsync a directory, so a file created in it survives a power loss too. */
export function fsyncDir(dir: string): void {
	// Windows opens no directory as a file, so the entry is not flushed
	// here: a process crash loses nothing, but the entry's power-loss
	// ordering is not the guarantee POSIX's directory fsync gives (the
	// Windows durability contract is P6's to state)
	if (process.platform === "win32") return;
	const fd = openSync(dir, "r");
	try {
		fsyncSync(fd);
	} finally {
		closeSync(fd);
	}
}

/** A journal that is not a sequence of records with at most a torn tail. */
export class TaskJournalCorruptError extends Error {
	readonly file: string;
	readonly line: number;
	constructor(file: string, line: number) {
		super(`task journal ${file} is corrupt at line ${line} — a record follows an unreadable one`);
		this.name = "TaskJournalCorruptError";
		this.file = file;
		this.line = line;
	}
}

/** Every complete record, in order. A torn LAST run (a write cut by a
 *  crash) is not a record: it is dropped, never guessed at. A run sealed by
 *  a matching `torn_tail` marker directly after it is skipped. Any other
 *  unreadable line with a record after it is corruption, and it fails
 *  loudly — the verdicts are inferences from what is present, so nothing
 *  is skipped. */
export function readRecords(file: string): TaskRecord[] {
	if (!existsSync(file)) return [];
	const buf = readFileSync(file);
	const out: TaskRecord[] = [];
	let run: { readonly line: number; readonly start: number } | null = null;
	const lines = linesOf(buf);
	for (let i = 0; i < lines.length; i++) {
		const l = lines[i]!;
		const c = classify(buf, l);
		if (c.kind === "blank") continue;
		if (c.kind === "bad") {
			run ??= { line: i + 1, start: l.start };
			continue;
		}
		if (isMarker(c.value)) {
			// honoured only directly after its run, with its length; elsewhere ignored
			if (run !== null && c.value.bytes !== l.start - 1 - run.start) throw new TaskJournalCorruptError(file, run.line);
			run = null;
			continue;
		}
		if (run !== null) throw new TaskJournalCorruptError(file, run.line);
		out.push(c.value as TaskRecord);
	}
	return out;
}

/**
 * What the journal proves, given whether the recorded runner is still the
 * live process it was (pid AND OS start time — never a bare pid).
 *
 *   starting      planned (or runner_started) and the runner may still act
 *   not_run       the command provably never ran
 *   running       command_started, the runner verified alive
 *   unknown       command_started, the runner gone, no terminal — the
 *                 person decides; the task is never re-run
 *   ended         the terminal, as recorded
 */
export type TaskState =
	| { readonly kind: "starting" }
	| { readonly kind: "not_run" }
	| { readonly kind: "running"; readonly ready: boolean }
	| { readonly kind: "unknown" }
	| { readonly kind: "ended"; readonly exitCode: number | null; readonly signal: string | null; readonly stopped: boolean; readonly error?: string };

/** How long a `planned` without a runner may wait for its runner to speak
 *  before it counts as never run — the runner's first act is its record. */
export const RUNNER_START_WINDOW_MS = 30_000;

export function verdictOf(records: readonly TaskRecord[], runnerAlive: boolean, now: number = Date.now()): TaskState {
	const has = (type: TaskRecord["type"]) => records.some((r) => r.type === type);
	const terminal = records.find((r): r is Extract<TaskRecord, { type: "terminal" }> => r.type === "terminal");
	if (terminal !== undefined)
		return {
			kind: "ended",
			exitCode: terminal.exitCode,
			signal: terminal.signal,
			stopped: has("stop_requested"),
			...(terminal.error !== undefined ? { error: terminal.error } : {}),
		};
	const planned = records.find((r) => r.type === "planned");
	if (planned === undefined) return { kind: "not_run" };
	// a stop that left survivors, or a hand-over that failed, after the command
	// ran: its end is not known, whether or not whoever recorded that is still
	// alive (an adopted task's owner is the kiso itself)
	if (has("command_started") && (has("stop_unconfirmed") || has("handover_failed"))) return { kind: "unknown" };
	if (has("command_started")) return runnerAlive ? { kind: "running", ready: has("ready") } : { kind: "unknown" };
	if (has("runner_started")) return runnerAlive ? { kind: "starting" } : { kind: "not_run" };
	return now - planned.ts < RUNNER_START_WINDOW_MS ? { kind: "starting" } : { kind: "not_run" };
}

/** The recorded runner identity, if the runner has spoken. */
export function runnerOf(records: readonly TaskRecord[]): { readonly pid: number; readonly startedAt: string } | undefined {
	const r = records.find((x): x is Extract<TaskRecord, { type: "runner_started" }> => x.type === "runner_started");
	return r === undefined ? undefined : { pid: r.pid, startedAt: r.startedAt };
}
