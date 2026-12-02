/** Test helper: a log seeded from messages, via the public `messagesToEvents` (the kernel takes an already-seeded log). */
import { EventLog, type Message } from "@vincemakes/kiso-core";
import { messagesToEvents } from "@vincemakes/kiso-runtime";

export function seeded(messages: readonly Message[], log: EventLog = new EventLog()): EventLog {
	for (const ev of messagesToEvents(messages)) log.append(ev);
	return log;
}
