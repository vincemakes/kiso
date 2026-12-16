import { fmt, t } from "../i18n/index.js";
import type { State } from "./model.js";

/** finding #42: the pid of another process holding the Work, or null. Its run is its own: watched here, never stopped or resumed here. */
export const elsewhereOf = (s: State): number | null => s.snapshot?.heldBy?.pid ?? null;

/** A run is live when the host says so, or another process holds the Work; a turn that never got its terminal after a restart is interrupted. */
/** Why nothing can be sent here while another process has the Work; `asks`: what its open run is waiting for is the person. */
export const heldLine = (s: State, asks: boolean): string | null => {
	const pid = elsewhereOf(s);
	return pid === null ? null : fmt(isLive(s) ? (asks ? t.elsewhereAsks : t.elsewhereSend) : s.taskBusy === true ? t.elsewhereTask : t.elsewhereIdle, { pid });
};

export const isLive = (s: State): boolean => {
	const last = s.turns.at(-1);
	return last?.phase === "running" && (s.snapshot === null || s.snapshot.running || elsewhereOf(s) !== null);
};

export const isInterrupted = (s: State): boolean => s.turns.at(-1)?.phase === "running" && s.snapshot !== null && !s.snapshot.running && s.snapshot.openRun !== null && elsewhereOf(s) === null;
