import type { Footer, State, Step } from "../state/model.js";
import { artifactsOf, focusOf } from "../stream/Artifacts.js";
import { changesOf } from "../state/panels.js";
import type { ArtifactRef } from "../../shared/frames.js";

/**
 * The rail's numbers and rows, derived from the stream's own state, so the
 * rail and the stream can never disagree: one reducer over the same log.
 * Usage is the latest run's; outputs and changes are the whole Work's.
 */

export interface Rail {
	readonly usage: Footer | null;
}

export function railOf(state: State): Rail {
	const turn = state.turns.at(-1);
	return { usage: turn === undefined ? null : (turn.footer ?? turn.live) };
}

/** One thing the Work made, newest first, once each (the same file written twice is one output). */
export interface RailOutput {
	readonly a: ArtifactRef;
	readonly focus: string;
	readonly at: number | null;
}

/** Whether an artifact is a thing made for a person: a picture a tool returned (not one it read), or a file a call brought into being.
 *  A file the Work only changed is in Changes alone; its code, styles and settings are no artifact at all (main/artifacts.ts). */
const made = (a: ArtifactRef, step: Step): boolean => (a.uri.startsWith("log:") ? step.name !== "read_file" : a.born === true);

/**
 * What the Work made, newest first, deduplicated by what they open: the rail's Outputs, the Start page's and the Outputs tab, one
 * rule for all three. A file the Work created and then edited is still one it made; at its latest step.
 */
export function outputsOf(state: State): RailOutput[] {
	const steps = [...state.turns].reverse().flatMap((turn) => [...turn.items].reverse().filter((i): i is Step => i.kind === "step"));
	const ours = new Set(steps.flatMap((s) => artifactsOf(s).filter((a) => made(a, s)).map(focusOf)));
	const seen = new Set<string>();
	const out: RailOutput[] = [];
	for (const step of steps)
		for (const a of artifactsOf(step)) {
			const focus = focusOf(a);
			if (seen.has(focus) || !ours.has(focus)) continue;
			seen.add(focus);
			out.push({ a, focus, at: step.endedAt ?? step.startedAt });
		}
	return out;
}

/** The files every run of the Work changed, summed per path (the rail's Changes: what this Work did to the folder). */
export function workChangesOf(state: State, root: string | null): { readonly path: string; readonly added: number; readonly removed: number; readonly created: boolean; readonly exact: boolean }[] {
	const byPath = new Map<string, { added: number; removed: number; created: boolean; exact: boolean }>();
	for (const turn of state.turns)
		for (const c of changesOf({ ...state, turns: [turn] }, root)) {
			const e = byPath.get(c.path) ?? { added: 0, removed: 0, created: false, exact: true };
			byPath.set(c.path, { added: e.added + c.added, removed: e.removed + c.removed, created: e.created || c.created, exact: e.exact && c.exact });
		}
	return [...byPath].map(([path, e]) => ({ path, ...e }));
}
