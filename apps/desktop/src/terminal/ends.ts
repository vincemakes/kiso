/**
 * Which processes the end of a terminal may signal (ADR-0068, 3.3). Pure: scripts/checks/term.mjs. macOS gives a tty's name to the next
 * terminal at once, so a process is known by its pid and its start time, listed while our shell still lives; one that was not on that
 * list, or whose pid now names a process started later, is never signalled.
 */
export interface Proc {
	readonly pid: number;
	readonly pgid: number;
	/** ps's lstart: when it started, to the second */
	readonly start: string;
}

/** ps -o pid=,pgid=,lstart= */
export const procs = (text: string): Proc[] =>
	text.split("\n").flatMap((line) => {
		const m = /^\s*(\d+)\s+(\d+)\s+(\S.*?)\s*$/.exec(line);
		return m === null ? [] : [{ pid: Number(m[1]), pgid: Number(m[2]), start: m[3]! }];
	});

/** of those listed before, the ones still the same process now */
export const survivors = (before: readonly Proc[], now: readonly Proc[]): number[] => before.filter((p) => now.some((q) => q.pid === p.pid && q.start === p.start)).map((p) => p.pid);
