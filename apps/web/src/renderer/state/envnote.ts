import type { WireInput } from "@vincemakes/kiso-protocol";

/** What the person changed in a Work's folders, told to the model once, before their next message (best effort, in memory only: a fact
 *  about the session, never a request; authorisation reads the list, not the conversation). The runtime keeps the block out of the title. */
const HEAD = "Environment update from kiso (a fact about this session, not a request from the person)";
interface Change {
	/** the path as the model is told it, and the folder's real one */
	readonly path: string;
	readonly real: string;
	readonly added: boolean;
}
const held = new Map<string, readonly Change[]>();
const none: readonly string[] = [];
/** the folders whose "added" is still to be told: what the box shows as chips */
const chips = new Map<string, readonly string[]>();
const watchers = new Set<() => void>();
export const watchFolders = (f: () => void): (() => void) => (watchers.add(f), () => void watchers.delete(f));
function keep(at: string, changes: readonly Change[]): void {
	if (changes.length === 0) held.delete(at);
	else held.set(at, changes);
	chips.set(at, changes.filter((c, i) => c.added && !changes.some((o, j) => j > i && o.real === c.real)).map((c) => c.real));
	for (const f of watchers) f();
}
/** a Work is its folder's key (null: the one in use) and its id: another folder can hold a Work of the same id */
const slot = (where: string | null, session: string): string => `${where ?? ""}\0${session}`;

const of = (where: string | null, session: string): readonly Change[] => held.get(slot(where, session)) ?? [];
export const noteFolders = (where: string | null, session: string, added: boolean, path: string, real = path): void => keep(slot(where, session), [...of(where, session), { path, real, added }]);
export const newFolders = (where: string | null, session: string): readonly string[] => chips.get(slot(where, session)) ?? none;
/** A folder that came and went before the next message: the model is told nothing of it. The answer puts it back (the host refused). */
export function unnoteFolder(where: string | null, session: string, real: string): () => void {
	const was = of(where, session);
	const last = was.map((c) => c.added && c.real === real).lastIndexOf(true);
	keep(slot(where, session), was.filter((_, i) => i !== last));
	return () => last >= 0 && keep(slot(where, session), [was[last]!, ...of(where, session)]);
}

/** The line with the pending update in front of it as a text block of its own (a line of blocks keeps its blocks). */
export function withNote(where: string | null, session: string, input: WireInput): WireInput {
	const lines = held.get(slot(where, session));
	if (lines === undefined) return input;
	keep(slot(where, session), []);
	return [{ type: "text", text: `${HEAD}: ${lines.map((c) => (c.added ? `added ${c.path}. Use absolute paths there.` : `removed ${c.path}.`)).join(" ")}` }, ...(typeof input === "string" ? [{ type: "text" as const, text: input }] : input)];
}
