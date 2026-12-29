import type { Footer, State, Step, Turn } from "../state/model.js";
import { artifactsOf, focusOf } from "../stream/Artifacts.js";
import { changesOf } from "../state/panels.js";
import type { ArtifactRef } from "../../shared/frames.js";
import { candidates } from "../stream/Answer.js";
import { render } from "../state/markdown.js";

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

/** Whether an artifact is a thing made for a person: a picture a tool returned (not one it read, nor one the browser or `computer` took
 *  of a page or an app: the model's own look), or a file a call brought into being, a picture saved by the model too. A file the Work
 *  only changed is in Changes alone; its code, styles and settings are no artifact at all (main/artifacts.ts). */
const made = (a: ArtifactRef, step: Step): boolean => (a.uri.startsWith("log:") ? !["read_file", "browser", "computer"].includes(step.name) : a.born === true);

/**
 * What the Work made, newest first, deduplicated by what they open: the rail's Outputs, the Start page's and the Outputs tab, one
 * rule for all three. A file the Work created and then edited is still one it made; at its latest step.
 */
export function outputsOf(state: State): RailOutput[] {
	const steps = [...state.turns].reverse().flatMap((turn) => [...turn.items].reverse().filter((i): i is Step => i.kind === "step"));
	const ours = oursOf(state.turns);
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

/** What the Work made, by what each opens: the one rule (made) over all its turns, so a file made and later edited is still its own. */
export const oursOf = (turns: readonly Turn[]): ReadonlySet<string> =>
	new Set(turns.flatMap((turn) => turn.items.filter((i): i is Step => i.kind === "step").flatMap((s) => artifactsOf(s).filter((a) => made(a, s)).map(focusOf))));

/** An answer's chips: what this turn's steps opened that the Work made, once each, in the order the turn reached them. */
export function madeIn(turn: Turn, ours: ReadonlySet<string>): ArtifactRef[] {
	const seen = new Set<string>();
	return turn.items.flatMap((i) => (i.kind === "step" ? artifactsOf(i) : [])).filter((a) => ours.has(focusOf(a)) && !seen.has(focusOf(a)) && Boolean(seen.add(focusOf(a))));
}

/** The paths a text names, kept by its item (an item is changed in place): only the text being written is read again. */
const NAMED = new WeakMap<object, { readonly text: string; readonly root: string; readonly paths: readonly string[] }>();
const LAST = new WeakMap<Turn, ReadonlyMap<string, readonly ArtifactRef[]>>();

/** Where a turn's words first name each file the Work made, once that file is made: a text's id, the files it is first to name.
 *  No text is read before the turn made a file; the same map is answered while nothing changed (its readers draw only on a change). */
export function placedIn(turn: Turn, ours: ReadonlySet<string>, root: string): ReadonlyMap<string, readonly ArtifactRef[]> {
	const made = new Map<string, ArtifactRef>(), done = new Set<string>(), out = new Map<string, ArtifactRef[]>();
	for (const i of turn.items) {
		if (i.kind === "step") for (const a of artifactsOf(i)) if (a.uri.startsWith("file:") && ours.has(focusOf(a))) made.set(focusOf(a), a);
		if (i.kind !== "text" || made.size === 0) continue;
		const kept = NAMED.get(i), paths = kept?.text === i.text && kept.root === root ? kept.paths : candidates(render(i.text, false), root);
		NAMED.set(i, { text: i.text, root, paths });
		const here = paths.filter((p) => made.has(p) && !done.has(p) && Boolean(done.add(p)));
		if (here.length > 0) out.set(i.id, here.map((p) => made.get(p)!));
	}
	const last = LAST.get(turn);
	return last?.size === out.size && [...out].every(([k, v]) => last.get(k)?.map((f) => f.uri).join() === v.map((f) => f.uri).join()) ? last : (LAST.set(turn, out), out);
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
