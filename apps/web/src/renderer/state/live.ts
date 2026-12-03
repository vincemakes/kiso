import type { State } from "./model.js";

/** finding #42: the pid of another process holding the Work, or null. Its run is its own: watched here, never stopped or resumed here. */
export const elsewhereOf = (s: State): number | null => s.snapshot?.heldBy?.pid ?? null;

/** A run is live when the host says so, or another process holds the Work; a turn that never got its terminal after a restart is interrupted. */
export const isLive = (s: State): boolean => {
	const last = s.turns.at(-1);
	return last?.phase === "running" && (s.snapshot === null || s.snapshot.running || elsewhereOf(s) !== null);
};

export const isInterrupted = (s: State): boolean => s.turns.at(-1)?.phase === "running" && s.snapshot !== null && !s.snapshot.running && s.snapshot.openRun !== null && elsewhereOf(s) === null;
