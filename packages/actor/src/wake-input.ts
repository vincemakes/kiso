/**
 * ADR-0064 A3a — the first input of a wake run: fixed text with the fire's own
 * facts filled in, marked as the runtime's (`via.kind: "wake"`, core). It claims
 * nothing about the work beyond the revision it names (A2 invariant 3).
 */
import type { UserInputVia } from "@vincemakes/kiso-core";
import type { PendingWake } from "./reducer.js";

export type WakeRunInput = { readonly content: string; readonly source: "system"; readonly via: Extract<UserInputVia, { readonly kind: "wake" }> };

export function wakeRunInput(workId: string, wakes: readonly PendingWake[], revision: number): WakeRunInput {
	const first = wakes[0]!;
	const why = wakes.map((w) => `${w.cause}${w.observed !== undefined ? ` (${w.observed})` : ""}`).join("; ");
	return {
		content: `Wake: ${why}. The runtime started this run, not the person. The work snapshot at the head of this conversation is at revision ${revision}; newer events here take precedence over it.`,
		source: "system",
		via: { kind: "wake", wakeId: first.wakeId, workId, cause: first.cause },
	};
}
