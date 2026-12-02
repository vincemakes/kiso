/**
 * Seed encoding: `Message[]` → log events. The kernel's projection
 * (`projectMessages`, in core) reads the log; this is its inverse for the
 * framework's own shapes, and it lives here because only a host that starts
 * a log from a transcript needs it — the kernel never does (a run's log is
 * handed to `loop` already seeded). Round-trip property, pinned by tests:
 * `projectMessages(messagesToEvents(m)) === m`.
 *
 * The body moved verbatim from core's `kernel/project.ts` (the
 * messagesToEvents extraction).
 */
import type { EventInput, Message } from "@vincemakes/kiso-core";

/**
 * Encode seed messages into log events — LOSSLESSLY for the framework's own
 * shapes (Area 6): one `text_delta` per text block (boundaries preserved),
 * `source` on the first event of each message, `tags` on tool results,
 * content blocks passed through. Nothing a legal Message can express is
 * dropped.
 */
export function messagesToEvents(messages: readonly Message[]): EventInput[] {
	const out: EventInput[] = [];
	for (const msg of messages) {
		switch (msg.role) {
			case "user": {
				out.push({
					type: "user_input",
					content: msg.content,
					...(msg.source !== undefined ? { source: msg.source } : {}),
				});
				break;
			}
			case "assistant": {
				// D group: an explicit assistant_start/assistant_end pair frames
				// the message — adjacent and empty assistants round-trip.
				// bootstrap P1: the reasoning re-enters the log as its ORIGINAL
				// thinking event — the projection re-attaches it identically.
				if (msg.reasoning !== undefined) {
					out.push({ type: "thinking", text: msg.reasoning });
				}
				out.push({
					type: "assistant_start",
					...(msg.source !== undefined ? { source: msg.source } : {}),
				});
				for (const block of msg.blocks) {
					if (block.type === "text") {
						out.push({
							type: "text_start",
							...(msg.source !== undefined ? { source: msg.source } : {}),
						});
						out.push({ type: "text_delta", text: block.text });
						out.push({ type: "text_end" });
					} else {
						out.push({
							type: "tool_call_start",
							callId: block.callId,
							name: block.name,
							...(msg.source !== undefined ? { source: msg.source } : {}),
						});
						// 0.43.0 (#13): a block with rawInput encodes ONE delta (even ""), so Message → Events → Message is lossless
						if (block.rawInput !== undefined) out.push({ type: "tool_call_input_delta", callId: block.callId, inputJsonDelta: block.rawInput });
						out.push({
							type: "tool_call_end",
							callId: block.callId,
							name: block.name,
							input: block.input as Record<string, unknown>,
						});
					}
				}
				out.push({ type: "assistant_end" });
				break;
			}
			case "tool": {
				// D1: the FULL content (blocks included) is preserved — never
				// flattened to text.
				out.push({
					type: "tool_result",
					callId: msg.callId,
					content: msg.content,
					isError: msg.isError,
					...(msg.source !== undefined ? { source: msg.source } : {}),
					...(msg.tags !== undefined ? { tags: msg.tags } : {}),
				});
				break;
			}
		}
	}
	return out;
}
