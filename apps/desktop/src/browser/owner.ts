import { execFile } from "node:child_process";

/**
 * Whether a local server belongs to a session (plan-desktop-browser-2026-12-20, section 4.3, "Grants"): the process listening on the
 * port descends from a command the session ran. Asked again at each use, since a port can be reused, a child can detach and a server
 * can restart. `descends` is pure (scripts/checks/owner.mjs); the two readers ask the system.
 *
 * The roots, the pids of the commands a session ran, live in the host process and no message brings them to main yet: until one does,
 * main passes none, and only the grants it is given (the preview server, a test's) open anything.
 */

export interface ProcessRow {
	readonly pid: number;
	readonly ppid: number;
}

/** `pid` is one of `roots` or below one of them, in this table of the system's processes. A loop in the table ends the walk. */
export function descends(pid: number, roots: ReadonlySet<number>, table: readonly ProcessRow[]): boolean {
	const parent = new Map(table.map((row) => [row.pid, row.ppid]));
	const seen = new Set<number>();
	for (let at: number | undefined = pid; at !== undefined && at > 1 && !seen.has(at); at = parent.get(at)) {
		if (roots.has(at)) return true;
		seen.add(at);
	}
	return false;
}

const run = (file: string, args: readonly string[]): Promise<string> =>
	new Promise((resolve) => execFile(file, args, { timeout: 2_000, encoding: "utf8" }, (error, out) => resolve(error === null ? out : "")));

/** The pids listening on a TCP port of this computer; none when nothing does or the question fails. */
export async function listenersOf(port: number): Promise<number[]> {
	const out = await run("/usr/sbin/lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-Fp"]);
	return [...out.matchAll(/^p(\d+)$/gm)].map(([, pid]) => Number(pid));
}

export async function processTable(): Promise<ProcessRow[]> {
	const out = await run("/bin/ps", ["-axo", "pid=,ppid="]);
	return [...out.matchAll(/^\s*(\d+)\s+(\d+)\s*$/gm)].map(([, pid, ppid]) => ({ pid: Number(pid), ppid: Number(ppid) }));
}

/** Every listener on the port descends from a root, and there is one. */
export async function ownsPort(port: number, roots: ReadonlySet<number>): Promise<boolean> {
	if (roots.size === 0) return false;
	const [listeners, table] = await Promise.all([listenersOf(port), processTable()]);
	return listeners.length > 0 && listeners.every((pid) => descends(pid, roots, table));
}
