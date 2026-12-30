import { isEnvironmentNote, type SessionStore } from "@vincemakes/kiso-runtime";
import type { Event } from "@vincemakes/kiso-core";
import { spoken } from "./attached.js";

/** What a Work's first request says, read from its log (moved from space.ts as it was, for titling). */

// a line the person took back (rewind: user_input_replaced with no content) names nothing
export const vetoed = (events: readonly Event[]): Set<number> => new Set(events.flatMap((e) => (e.type === "user_input_replaced" && e.content === null ? [e.replaces] : [])));
export const firstText = (store: SessionStore, sessionId: string): string => {
	const events = store.load(sessionId).map((r) => r.event);
	const first = ((v) => events.find((e) => e.type === "user_input" && !v.has(e.seq)))(vetoed(events));
	if (first === undefined || first.type !== "user_input") return "";
	const parts = typeof first.content === "string" ? [first.content] : spoken(first.content).map((b) => (b.type === "text" ? b.text : ""));
	return parts.filter((p) => !isEnvironmentNote(p) && !p.startsWith("This session was forked from the session ")).join(" ").trim(); // the one note filter is the runtime's
};
