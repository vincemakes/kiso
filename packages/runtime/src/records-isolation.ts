/**
 * The legacy read side of session records. The feature is retired: nothing
 * extracts, derives or writes records any more, and no new `context_records`
 * or `context_reprojected` event is produced. Logs written while it existed
 * can still hold a non-empty projection, and the kernel renders the selected
 * one (`project.ts`), so these two functions keep those bytes away from every
 * model request, read side, wherever the runtime hands messages to a model:
 * the message is the program-written user message (`source: "system"`) whose
 * content equals a projection stored in this session's log. Anything else,
 * including a `context_bootstrap` message, passes untouched; with no
 * non-empty projection in the log the input is returned as the same object,
 * so such requests are byte-identical.
 */
import type { Adapter, Event, Message, StreamOptions, UserMessage } from "@vincemakes/kiso-core";

const storedBlocks = (events: readonly Event[]): ReadonlySet<string> => {
	const blocks = new Set<string>();
	for (const e of events) if ((e.type === "context_records" || e.type === "context_reprojected") && typeof e.projection === "string" && e.projection !== "") blocks.add(e.projection);
	// a lease bootstrap is never a records block, even if its bytes happened to match one
	for (const e of events) if (e.type === "context_bootstrap") blocks.delete(e.projection);
	return blocks;
};

const isProgramMessage = (m: Message): m is UserMessage & { readonly content: string } => m.role === "user" && m.source === "system" && typeof m.content === "string";

/** `messages` without any stored record projection; the same array when there is none to remove. */
export function stripRecordProjections(messages: readonly Message[], events: readonly Event[]): readonly Message[] {
	if (!messages.some(isProgramMessage)) return messages;
	const blocks = storedBlocks(events);
	if (blocks.size === 0) return messages;
	const kept = messages.filter((m) => !(isProgramMessage(m) && blocks.has(m.content)));
	return kept.length === messages.length ? messages : kept;
}

/** An adapter that never sends a stored record projection; the request object passes as is when nothing is removed. */
export function withoutRecordProjections(adapter: Adapter, events: () => readonly Event[]): Adapter {
	return {
		stream: (options: StreamOptions) => {
			const messages = stripRecordProjections(options.messages, events());
			return adapter.stream(messages === options.messages ? options : { ...options, messages });
		},
	};
}
