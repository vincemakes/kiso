import { useMemo, useRef, useSyncExternalStore } from "react";
import type { Attachment, View } from "./view.js";

const EMPTY: NonNullable<View["draft"]> = { text: "", attached: [] };
const watching = new WeakMap<View, Set<() => void>>();
type Next<T> = T | ((now: T) => T);
const step = <T,>(next: Next<T>, now: T): T => (typeof next === "function" ? (next as (now: T) => T)(now) : next);

/** The line not yet sent, what is attached to it and a held Send. The Work's memo is their only copy, written as they change and not after
 *  a drawing: the docked box can give way to the home screen's in the very drawing that would have shown what was just typed, and the new
 *  box has it all the same. A write from a box already gone (a refused send, a file read late) reaches the one on the page. */
export function useBox(view: View | undefined) {
	const own = useRef<View>({ pos: null, draft: null, back: null });
	const memo = view ?? own.current;
	const io = useMemo(() => {
		const all = watching.get(memo) ?? new Set<() => void>();
		watching.set(memo, all);
		const drawn = (): void => all.forEach((draw) => draw());
		const edit = (change: Partial<typeof EMPTY>): void => {
			const now = { ...(memo.draft ?? EMPTY), ...change };
			memo.draft = now.text === "" && now.attached.length === 0 ? null : now;
			drawn();
		};
		return {
			subscribe: (draw: () => void) => (all.add(draw), () => void all.delete(draw)),
			setText: (next: Next<string>): void => edit({ text: step(next, (memo.draft ?? EMPTY).text) }),
			setAttached: (next: Next<readonly Attachment[]>): void => edit({ attached: step(next, (memo.draft ?? EMPTY).attached) }),
			setWaiting: (held: NonNullable<View["held"]> | null): void => ((memo.held = held), drawn()),
		};
	}, [memo]);
	const { text, attached } = useSyncExternalStore(io.subscribe, () => memo.draft) ?? EMPTY;
	const waiting = useSyncExternalStore(io.subscribe, () => memo.held ?? null);
	return { text, attached, waiting, setText: io.setText, setAttached: io.setAttached, setWaiting: io.setWaiting };
}
