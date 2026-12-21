import type { AgentSession } from "@vincemakes/kiso-runtime";

/** A pause in words: whole minutes under two hours, then hours, then days. */
export function pauseWords(ms: number): string {
	const minutes = Math.round(ms / 60_000);
	if (minutes < 120) return `${minutes} min`;
	const hours = Math.round(minutes / 60);
	return hours < 48 ? `${hours} h` : `${Math.round(hours / 24)} day`;
}

/** ADR-0055 Amendment 6: what the clear before a run's first request did, live and when the session is opened again; null for
 *  a prune made inside a run. The terminal's notice table turns it into a CLEARED row. */
export function coldClearLine(session: Pick<AgentSession, "coldClearAt">, seq: number): string | null {
	const c = session.coldClearAt(seq);
	if (c === null) return null;
	const k = (tokens: number): string => `${Math.round(tokens / 1000)}k`;
	return `✦ cleared old tool output${c.clearThinking ? " and thinking" : ""} after a ${pauseWords(c.idleMs)} pause: about ${k(c.before)} to ${k(c.after)} tokens`;
}
