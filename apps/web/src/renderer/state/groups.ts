import { editDiff, linesOf } from "./diff.js";
import type { Item, Step, Text } from "./model.js";
import type { Notice } from "./notice.js";

/**
 * A run's process as the stream draws it: narration and groups of steps
 * taking turns. A group is the run of steps between two narration blocks;
 * thinking goes in the group it precedes, a decided approval in the group of
 * its step. A steer or a notice stands on its own line, but in the quiet form
 * a background task's end joins a group that has a step. Pure: the proofs
 * read the same labels the page draws.
 */

export type Segment =
	| { readonly kind: "group"; readonly id: string; readonly items: readonly Item[] }
	| { readonly kind: "say"; readonly item: Text }
	| { readonly kind: "line"; readonly item: Item };

export function segmentsOf(items: readonly Item[], quiet = false): Segment[] {
	const out: Segment[] = [];
	let group: Item[] | null = null;
	for (const item of items) {
		const joins = quiet && item.kind === "notice" && item.ended === true && group?.some((i) => i.kind === "step") === true;
		if (joins || item.kind === "thinking" || item.kind === "step" || item.kind === "ask") {
			if (group === null) out.push({ kind: "group", id: item.id, items: (group = []) });
			group.push(item);
			continue;
		}
		group = null;
		out.push(item.kind === "text" ? { kind: "say", item } : { kind: "line", item });
	}
	return out;
}

/** The quiet form's rows of an opened group: reads that stand together and all succeeded are one row (an array). */
export function rowsOf(items: readonly Item[]): (Item | Step[])[] {
	const out: (Item | Step[])[] = [];
	for (const item of items) {
		const last = out.at(-1);
		if (item.kind !== "step" || item.name !== "read_file" || item.status !== "done" || item.taskId !== null) out.push(item);
		else if (Array.isArray(last)) last.push(item);
		else out.push([item]);
	}
	return out.map((r) => (Array.isArray(r) && r.length === 1 ? r[0]! : r));
}

/** The lines a step changed, only where the count is exact: a successful edit (its old and new text) or a write that created its file. */
export function delta(step: Step): { readonly added: number; readonly removed: number } | "modified" | null {
	if (step.status !== "done") return null;
	if (step.name === "edit_file") {
		const diff = editDiff(step.input);
		return diff.length === 0 ? "modified" : { added: diff.filter((l) => l.kind === "add").length, removed: diff.filter((l) => l.kind === "del").length };
	}
	if (step.name !== "write_file") return null;
	const content = step.input?.["content"];
	// a final newline ends the last line; it does not start another
	return step.output?.created === true && typeof content === "string" ? { added: linesOf(content).length, removed: 0 } : "modified";
}

/** A group's changed lines: the sum when every change in it is exact, "modified" when one is not, null when nothing changed. */
export function groupDelta(steps: readonly Step[]): { readonly added: number; readonly removed: number } | "modified" | null {
	const all = steps.map(delta).filter((d) => d !== null);
	if (all.length === 0) return null;
	if (all.includes("modified")) return "modified";
	const exact = all.filter((d) => d !== "modified");
	return { added: exact.reduce((n, d) => n + d.added, 0), removed: exact.reduce((n, d) => n + d.removed, 0) };
}

/** A tool's name as a person reads it: an MCP tool `mcp__server__tool` is "server · tool". */
export const pretty = (name: string): string => name.replace(/^mcp__(.+?)__(.+)$/, "$1 · $2");

type Phrases = Readonly<Record<string, readonly [string, string]>>;

/** What a step did, as the group line counts it: a write that created its file is a creation. */
const verbOf = (step: Step): string => (step.name === "write_file" && step.output?.created === true ? "create_file" : step.name === "browser" && ["eval", "close"].includes(String(step.input?.["action"])) ? `browser_${String(step.input!["action"])}` : step.name === "browser" && ["click", "type", "press", "scroll", "back"].includes(String(step.input?.["action"])) ? "browser_act" : step.name === "computer" && ["click", "set", "type", "press", "scroll", "menu", "drag"].includes(String(step.input?.["action"])) ? "computer_act" : step.name);

/**
 * The group line: counts by verb in the order of first use ("Ran 3 commands, read a file, created a file"), past three verbs
 * "and N more actions", then the background tasks that ended (`ended`), then "(N failed)", theirs with the steps'. `phrases` holds each verb's one and many form; `{tool}` names a tool it has no words for.
 */
export interface GroupWords {
	readonly more: string;
	readonly moreOne: string;
	readonly failed: string;
	readonly ended: string;
	readonly endedOne: string;
	readonly denied: string;
	readonly interrupted: string;
	readonly none: Readonly<Record<"denied" | "interrupted", Phrases>>;
}

/** A step refused, or stopped before it finished, is never counted under a done word ("ran", "edited"): it is named beside. */
const notDone = (step: Step): "denied" | "interrupted" | null => (step.status === "denied" || step.status === "interrupted" ? step.status : null);

export function groupLabel(steps: readonly Step[], phrases: Phrases, words: GroupWords, ended: readonly Notice[] = []): string {
	const counts = new Map<string, number>();
	const ran = steps.filter((s) => notDone(s) === null), denied = steps.filter((s) => notDone(s) === "denied"), stopped = steps.filter((s) => notDone(s) === "interrupted");
	for (const step of ran) counts.set(verbOf(step), (counts.get(verbOf(step)) ?? 0) + 1);
	const said = [...counts].slice(0, 3).map(([verb, n]) => {
		const [one, many] = phrases[verb] ?? phrases["*"]!;
		return (n === 1 ? one : many).replace("{n}", String(n)).replace("{tool}", pretty(verb));
	});
	const rest = [...counts].slice(3).reduce((sum, [, n]) => sum + n, 0);
	let text = said.join(", ");
	if (rest > 0) text += ` ${(rest === 1 ? words.moreOne : words.more).replace("{n}", String(rest))}`;
	if (ended.length > 0) text += `, ${(ended.length === 1 ? words.endedOne : words.ended).replace("{n}", String(ended.length))}`;
	const failed = steps.filter((s) => s.status === "failed").length + ended.filter((n) => n.tone === "fail").length;
	if (failed > 0) text += ` ${words.failed.replace("{n}", String(failed))}`;
	// nothing ran: the line leads with what was refused (else what stopped), in one phrase; the other is named beside
	const lead = ran.length > 0 || ended.length > 0 ? null : denied.length > 0 ? "denied" : stopped.length > 0 ? "interrupted" : null;
	if (lead !== null) {
		const these = lead === "denied" ? denied : stopped, [one, many] = these.every((s) => s.name === "shell") ? words.none[lead]["shell"]! : words.none[lead]["*"]!;
		text = (these.length === 1 ? one : many).replace("{n}", String(these.length)) + text;
	}
	if (denied.length > 0 && lead !== "denied") text += ` ${words.denied.replace("{n}", String(denied.length))}`;
	if (stopped.length > 0 && lead !== "interrupted") text += ` ${words.interrupted.replace("{n}", String(stopped.length))}`;
	return text.charAt(0).toUpperCase() + text.slice(1);
}
