/**
 * Background tasks (ADR-0058) for the web app's sessions.
 *
 * THE ONE FILE that reaches behind the public surface: the TaskManager and
 * its journal types are exported only from `@vincemakes/kiso-runtime/internal`
 * today. scripts/check-imports.mjs allows exactly this file to do so, and
 * the spike report proposes the root export that removes the exception.
 */
import { closeSync, fstatSync, openSync, readSync, statSync } from "node:fs";
import { join } from "node:path";
import type { Event } from "@vincemakes/kiso-core";
import type { AgentSession } from "@vincemakes/kiso-runtime";
import { deliveringTasks, readRecords, runnerOf, TaskManager, untoldTasks, type TaskInfo } from "@vincemakes/kiso-runtime/internal";
import type { HttpHandlerOptions } from "@vincemakes/kiso-server/http";
import { processTaskBackend, type ShellTasks } from "@vincemakes/kiso-tools-node";
import type { TaskRow, TasksFrame } from "../shared/frames.js";

export type { TaskInfo };
export { TaskManager };

export interface TaskHub {
	/** The `tasks` option of the coding tools: one manager per session. */
	readonly shellTasks: (sessionId: string | undefined) => ShellTasks | undefined;
	/** The manager itself, for `session.useTasks` and the frames. */
	readonly managerFor: (sessionId: string) => TaskManager;
	/** The tasks of a Work this host only watches: the journals read, nothing observed, announced or written (finding #42). */
	readonly look: (sessionId: string) => readonly TaskInfo[];
	/** The processes of the commands a Work runs now, the background tasks' runners among them. */
	readonly commands: (sessionId: string) => readonly number[];
	/** A foreground command started (the coding tools' `onCommand`): one of `commands` until it exits. */
	readonly started: (sessionId: string | undefined, child: { readonly pid?: number | undefined; once(event: "exit", heard: () => void): unknown }) => void;
	/** Who hears that a command of the Work ended (a foreground one by its pid), that a run of it settled, or that the Work was put away: one listener for each Work, the last one given. */
	readonly heed: (sessionId: string, heard: (what: "ended" | "settled" | "over", pid?: number) => void) => void;
	/** The Work was archived or deleted. */
	readonly over: (sessionId: string) => void;
	/** A run of the Work settled. */
	readonly settled: (sessionId: string) => void;
	/** Release a deleted Work's manager (its pollers and its place in the map). */
	readonly forget: (sessionId: string) => void;
	/** Stop every task the process owns and release the pollers. */
	readonly close: () => Promise<void>;
}

// the runner is started with process.execPath: plain node. The packaged desktop app names its own Node and the runner's unpacked copy
// (ADR-0070: its Electron cannot run as Node); its development build makes its Electron a plain node process, no application of its own.
// Taken once and removed: the commands the model runs inherit the host's environment, and a kiso started there must not use this app's
const [node, runner] = [process.env["KISO_TASK_NODE"], process.env["KISO_TASK_RUNNER"]];
delete process.env["KISO_TASK_NODE"];
delete process.env["KISO_TASK_RUNNER"];

export function createTaskHub(storeRoot: string): TaskHub {
	const backend = processTaskBackend(node !== undefined && runner !== undefined ? { program: node, runnerPath: runner } : process.versions["electron"] === undefined ? {} : { runnerEnv: { ELECTRON_RUN_AS_NODE: "1" } });
	const managers = new Map<string, TaskManager>();
	const readers = new Map<string, TaskManager>();
	const foreground = new Map<string, Set<number>>();
	const heeded = new Map<string, (what: "ended" | "settled" | "over", pid?: number) => void>();
	const managerFor = (sessionId: string): TaskManager => {
		let manager = managers.get(sessionId);
		if (manager === undefined) {
			manager = new TaskManager({ root: join(storeRoot, `${sessionId}.tasks`), backend });
			manager.observe();
			manager.subscribe((_task, transition) => transition !== "ready" && heeded.get(sessionId)?.("ended"));
			managers.set(sessionId, manager);
		}
		return manager;
	};
	return {
		// the manager satisfies ShellTasks structurally (tools-node takes no runtime dependency)
		shellTasks: (sessionId) => (sessionId === undefined ? undefined : (managerFor(sessionId) as unknown as ShellTasks)),
		managerFor,
		look: (sessionId) => {
			let reader = readers.get(sessionId);
			if (reader === undefined) readers.set(sessionId, (reader = new TaskManager({ root: join(storeRoot, `${sessionId}.tasks`), backend })));
			return reader.list();
		},
		commands: (sessionId) => {
			const manager = managerFor(sessionId);
			// a promoted command's journal names this process, so its own pid is `started`'s
			const runners = manager.list().filter((t) => t.backend === "process" && t.state.kind === "running").map((t) => runnerOf(readRecords(join(manager.root, t.id, "journal.jsonl")))?.pid);
			return [...(foreground.get(sessionId) ?? []), ...runners.filter((pid) => pid !== undefined)];
		},
		started: (sessionId, child) => {
			const { pid } = child;
			if (sessionId === undefined || pid === undefined) return;
			const pids = foreground.get(sessionId) ?? new Set();
			foreground.set(sessionId, pids.add(pid));
			child.once("exit", () => (pids.delete(pid), heeded.get(sessionId)?.("ended", pid)));
		},
		heed: (sessionId, heard) => void heeded.set(sessionId, heard),
		over: (sessionId) => heeded.get(sessionId)?.("over"),
		settled: (sessionId) => heeded.get(sessionId)?.("settled"),
		forget: (sessionId) => {
			heeded.get(sessionId)?.("over");
			heeded.delete(sessionId);
			managers.get(sessionId)?.close();
			managers.delete(sessionId);
			readers.delete(sessionId);
		},
		close: async () => {
			for (const manager of managers.values()) {
				await manager.stopAll("exit", 2_000, "moved");
				manager.close();
			}
		},
	};
}

/** A task's state in a person's words (the terminal's `/tasks` wording). */
export function stateLabel(task: TaskInfo): string {
	const s = task.state;
	switch (s.kind) {
		case "starting":
			return "starting";
		case "not_run":
			return "never ran";
		case "running":
			return task.stoppedBy !== undefined ? "stopping" : s.ready ? "ready" : "running";
		case "unknown":
			return "lost track";
		case "ended":
			if (s.stopped) return "stopped";
			if (s.error !== undefined) return "failed to start";
			return s.exitCode === 0 ? "exited 0" : s.exitCode !== null ? `failed ${s.exitCode}` : `ended ${s.signal ?? ""}`.trim();
	}
}

/** The last lines of a task's output file (read from its end, never whole). */
function tailOf(path: string, lines = 4): string[] {
	try {
		const fd = openSync(path, "r");
		try {
			const size = fstatSync(fd).size;
			const length = Math.min(size, 2048);
			const buf = Buffer.alloc(length);
			readSync(fd, buf, 0, length, size - length);
			return buf.toString("utf8").split("\n").filter((l) => l !== "").slice(-lines);
		} finally {
			closeSync(fd);
		}
	} catch {
		return [];
	}
}

export function rowsOf(list: readonly TaskInfo[], waiting: readonly string[] = [], now = Date.now()): TaskRow[] {
	return list.map((t) => ({
		id: t.id,
		label: stateLabel(t),
		command: t.command.split("\n")[0]!,
		startedAt: t.startedAt,
		endedAt: t.endedAt ?? null,
		elapsedMs: (t.endedAt ?? now) - t.startedAt,
		tail: tailOf(t.outputPath),
		...(waiting.includes(t.id) ? { waiting: true as const } : {}),
	}));
}

interface FrameSource {
	readonly hub: TaskHub;
	/** the folder the session logs are in */
	readonly dir: string;
	readonly opened: (sessionId: string) => boolean;
	readonly events: (sessionId: string) => readonly Event[];
	/** another process holds the Work */
	readonly held: (sessionId: string) => boolean;
	readonly session: (sessionId: string) => AgentSession | undefined;
}

/** The tasks frame: not tied to any event (a command can end while nothing else happens), so it is the host's own source, polled
 *  while a stream is open. A Work this host only watches says one thing: whether a command still runs in it. */
export function taskFrames({ hub, dir, opened, events, held, session }: FrameSource): NonNullable<HttpHandlerOptions["frames"]> {
	return (sessionId, push) => {
		let last = "";
		let read = { at: "", waiting: [] as readonly string[] };
		/** Read again only when the log or a task moved: a Work not held in memory is read from the disk. */
		const waitingOf = (list: readonly TaskInfo[]): readonly string[] => {
			if (!list.some((t) => t.endedAt !== undefined || t.state.kind === "unknown") || held(sessionId)) return [];
			const s = session(sessionId);
			if (s !== undefined && deliveringTasks(s)) return [];
			const size = statSync(join(dir, `${sessionId}.jsonl`), { throwIfNoEntry: false })?.size ?? 0;
			const at = `${size} ${list.map((t) => `${t.id}${stateLabel(t)}`).join()}`;
			if (at !== read.at) read = { at, waiting: untoldTasks(list, events(sessionId)) };
			return read.waiting;
		};
		const tick = (): void => {
			try {
				const mine = opened(sessionId);
				const list = mine ? hub.managerFor(sessionId).list() : hub.look(sessionId);
				const rows = mine ? rowsOf(list, waitingOf(list)) : [];
				const busy = list.some((t) => t.endedAt === undefined && t.state.kind !== "unknown");
				// elapsed time of a running task changes every tick; the state does not
				const key = JSON.stringify([busy, rows.map((r) => [r.id, r.label, r.waiting])]);
				if (key === last && !rows.some((r) => r.endedAt === null)) return;
				if (last === "" && !mine && !busy) return; // nothing to say of a Work only watched
				last = key;
				const frame: TasksFrame = { at: Date.now(), tasks: rows, busy };
				push({ event: "tasks", data: frame });
			} catch {
				// a corrupt journal is the terminal's to report; the stream goes on
			}
		};
		tick();
		const timer = setInterval(tick, 1_000);
		timer.unref();
		return () => clearInterval(timer);
	};
}
