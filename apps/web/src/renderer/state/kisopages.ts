import { useMemo, useSyncExternalStore } from "react";

/**
 * The model's pages, as the desktop app's main says they are (its browser/live.ts): each one's latest state, kept for the page's life.
 * siteview.ts passes on what main says. A conversation sees only its own: main names a conversation `<folder>/<session>`.
 */
export interface KisoPage {
	readonly tab: string;
	readonly work: string;
	readonly url: string;
	readonly title: string;
	readonly holder: "agent" | "transferring" | "human";
	readonly step: number;
	/** how wide the model sees it, in its own pixels, as is the pointer; it is always 800 high */
	readonly width: number;
	readonly pointer: { readonly x: number; readonly y: number; readonly act: string; readonly key?: string; readonly name?: string } | null;
}

let all: ReadonlyMap<string, KisoPage> = new Map();
const told = new Set<() => void>();
export const current = (): ReadonlyMap<string, KisoPage> => all;
const subscribe = (f: () => void): (() => void) => (told.add(f), () => void told.delete(f));

/** What main said of a tab: a model's page's latest state, or that a tab closed. Anything else is not of a model's page. */
export function heard(e: { readonly type: string; readonly tab: string }): void {
	const next = new Map(all);
	if (e.type === "model") {
		const { type: _, ...page } = e as KisoPage & { readonly type: string };
		next.set(page.tab, page);
	} else if (!(e.type === "closed" && next.delete(e.tab))) return;
	all = next;
	for (const f of told) f();
}

/** A conversation's own pages, the oldest first. */
export const pagesOf = (pages: ReadonlyMap<string, KisoPage>, sessionId: string): readonly KisoPage[] => [...pages.values()].filter((p) => p.work.slice(p.work.lastIndexOf("/") + 1) === sessionId);

export function useKisoPages(sessionId: string): readonly KisoPage[] {
	const pages = useSyncExternalStore(subscribe, current);
	return useMemo(() => pagesOf(pages, sessionId), [pages, sessionId]);
}
export const useKisoPage = (tab: string): KisoPage | undefined => useSyncExternalStore(subscribe, current).get(tab);
