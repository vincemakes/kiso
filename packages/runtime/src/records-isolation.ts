/** placeholder for the red step: behaviour lands in the next commit */
import type { Adapter, Event, Message } from "@vincemakes/kiso-core";
export function stripRecordProjections(messages: readonly Message[], _events: readonly Event[]): readonly Message[] {
	return messages;
}
export function withoutRecordProjections(adapter: Adapter, _events: () => readonly Event[]): Adapter {
	return adapter;
}
