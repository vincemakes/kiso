import { execFile } from "node:child_process";
import { connect } from "node:net";
import type { Command } from "./steps.js";

/**
 * Whether a local server belongs to a conversation (plan-desktop-browser-2026-12-20, section 4.3, "Grants"): every process listening on
 * the port descends from a command the conversation runs. Nothing about a server is remembered: the whole question is asked again at
 * each use, since a port can be reused, a child can detach and a server can restart. `ownedPorts` and `Roots` are pure
 * (scripts/checks/owner.mjs); `readSystem` asks the system.
 *
 * The roots, the pids of the commands, come from the host process (messages.ts). A pid alone could be another program's after its own
 * ended, so each is bound to the start time it had when it was first looked up.
 */

export interface ProcessRow {
	readonly pid: number;
	readonly ppid: number;
	/** when the system says it started */
	readonly started: string;
}

export interface System {
	/** the pids listening on each TCP port of this computer */
	readonly listeners: ReadonlyMap<number, ReadonlySet<number>>;
	readonly processes: ReadonlyMap<number, ProcessRow>;
}

/** An answer of the system's, and which question it answers: they can come out of order (pages.ts). */
export interface Answer {
	readonly asked: number;
	readonly system: System | null;
}

/** The root that `pid` is or is below, in this table of the system's processes. A loop in the table ends the walk. */
export function rootOf(pid: number, roots: ReadonlySet<number>, processes: ReadonlyMap<number, ProcessRow>): number | undefined {
	const seen = new Set<number>();
	for (let at: number | undefined = pid; at !== undefined && at > 1 && !seen.has(at); at = processes.get(at)?.ppid) {
		if (!processes.has(at)) return undefined;
		if (roots.has(at)) return at;
		seen.add(at);
	}
	return undefined;
}

/** The commands of one conversation. */
export class Roots {
	/** pid to its start time; undefined until it is first looked up, null when it was not there then */
	readonly #started = new Map<number, string | null | undefined>();
	/** the last question to the system before each was known: its answer, and an older one's, says nothing of it */
	readonly #since = new Map<number, number>();

	/** `asked`: how many times the system had been asked by now. */
	set(commands: readonly Command[], asked = 0): void {
		for (const pid of [...this.#started.keys()]) if (!commands.some((c) => c.pid === pid)) this.#started.delete(pid);
		for (const { pid, started } of commands) if (!this.#started.has(pid)) (this.#started.set(pid, started), this.#since.set(pid, asked));
	}

	has(pid: number): boolean {
		return this.#started.has(pid);
	}

	/** The ones that are still the process they were, in the answer to question number `asked`. */
	live(processes: ReadonlyMap<number, ProcessRow>, asked = Infinity): Set<number> {
		const live = new Set<number>();
		for (const [pid, known] of this.#started) {
			if (asked <= this.#since.get(pid)!) continue;
			const now = processes.get(pid)?.started ?? null;
			if (known === undefined) this.#started.set(pid, now);
			if (now !== null && (known === undefined || known === now)) live.add(pid);
			// gone once is gone for good: its number may come back as another's
			else if (now === null) this.#started.set(pid, null);
		}
		return live;
	}
}

/** Every port whose listeners all descend from a live root, with the roots they descend from. */
export function ownedPorts(roots: Roots, system: System, asked?: number): Map<number, ReadonlySet<number>> {
	const live = roots.live(system.processes, asked);
	const owned = new Map<number, ReadonlySet<number>>();
	if (live.size === 0) return owned;
	for (const [port, pids] of system.listeners) {
		const from = [...pids].map((pid) => rootOf(pid, live, system.processes));
		if (from.length > 0 && from.every((root) => root !== undefined)) owned.set(port, new Set(from as number[]));
	}
	return owned;
}

const run = (file: string, args: readonly string[]): Promise<string> => new Promise((resolve) => execFile(file, args, { timeout: 2_000, encoding: "utf8", maxBuffer: 8 * 1024 * 1024, env: { ...process.env, LC_ALL: "C", TZ: "UTC" } }, (error, out) => resolve(error === null ? out : "")));

/** Both questions, off main's thread; null when the system does not answer, and then nothing is anyone's. */
export async function readSystem(): Promise<System | null> {
	return systemOf(...(await Promise.all([run("/usr/sbin/lsof", ["-nP", "-iTCP", "-sTCP:LISTEN", "-Fpn"]), run("/bin/ps", ["-axo", "pid=,ppid=,lstart="])])));
}

/** Their two answers read; an empty one is a question that failed. */
export function systemOf(open: string, table: string): System | null {
	const processes = new Map([...table.matchAll(/^\s*(\d+)\s+(\d+)\s+(\S.*?)\s*$/gm)].map(([, pid, ppid, started]) => [Number(pid), { pid: Number(pid), ppid: Number(ppid), started: started! }]));
	const listeners = new Map<number, Set<number>>();
	let pid = 0;
	for (const line of open.split("\n")) {
		if (line.startsWith("p")) pid = Number(line.slice(1));
		const port = /^n.*:(\d+)$/.exec(line)?.[1];
		if (port !== undefined) listeners.set(Number(port), (listeners.get(Number(port)) ?? new Set()).add(pid));
	}
	// kiso's host always listens: no listener at all is no answer
	return processes.size === 0 || listeners.size === 0 ? null : { listeners, processes };
}

/**
 * What a command that has just ended left running (`npm run dev &`): kiso starts each command as the leader of a process group of its own,
 * and a process that lost its parent keeps its group. A group's number is free again once its last member ends, so it is read here once,
 * and what stays is known by its own number and start time from then on. `table`: rows of pid, group and start time.
 */
export function leftIn(group: number, table: string): Command[] {
	const rows = [...table.matchAll(/^\s*(\d+)\s+(\d+)\s+(\S.*?)\s*$/gm)].map(([, pid, pgid, started]) => ({ pid: Number(pid), pgid: Number(pgid), started: started! }));
	// the leader has ended: a process of that number is another's, and the group with it
	return rows.some((r) => r.pid === group) ? [] : rows.filter((r) => r.pgid === group).map(({ pid, started }) => ({ pid, started }));
}
export const leftBy = async (command: number): Promise<Command[]> => leftIn(command, await run("/bin/ps", ["-axo", "pid=,pgid=,lstart="]));

/** Whether anything answers there. */
export const answers = (host: string, port: number): Promise<boolean> =>
	new Promise((resolve) => {
		const socket = connect({ host: host.replace(/^\[|\]$/g, ""), port, timeout: 1_000 });
		const end = (is: boolean) => (): void => (socket.destroy(), resolve(is));
		socket.once("connect", end(true)).once("error", end(false)).once("timeout", end(false));
	});
