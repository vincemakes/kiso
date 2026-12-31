import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";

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
	/** what main said of its latest calls (by the call's id), for their cards and the line of what runs now: the page's site, the name of
	 *  what it acts on, whether a typed field is a plain one, and whether it may not be undone. The page's own words: plain text. */
	readonly named?: readonly Named[];
	/** how many times main gave the page to the person (a sign-in): each time, once, it comes to the front (panels/Workbench.tsx) */
	readonly handed?: number;
	/** while a call waits for the person to sign in on it and give it back (ADR-0069 Amendment 3) */
	readonly waits?: true;
}
export interface Named {
	readonly call: string;
	readonly site: string;
	readonly name?: string;
	readonly field?: "plain" | "secret";
	readonly undo?: true;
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
		// a hand-over is new only after the page was first heard of: heard again after a reload, it is not given again
		if (!handed.has(page.tab)) handed.set(page.tab, page.handed ?? 0);
		next.set(page.tab, page);
	} else if (!(e.type === "closed" && next.delete(e.tab))) return;
	all = next;
	for (const f of told) f();
}

/** A conversation's own pages, the oldest first. */
/** Whether the conversation waits for the person to sign in: a page of its own is theirs while a call waits for it. As an approval waits. */
export const signingIn = (pages: readonly KisoPage[]): boolean => pages.some((p) => p.waits === true && p.holder === "human");
export const pagesOf = (pages: ReadonlyMap<string, KisoPage>, sessionId: string): readonly KisoPage[] => [...pages.values()].filter((p) => p.work.slice(p.work.lastIndexOf("/") + 1) === sessionId);

export function useKisoPages(sessionId: string): readonly KisoPage[] {
	const pages = useSyncExternalStore(subscribe, current);
	return useMemo(() => pagesOf(pages, sessionId), [pages, sessionId]);
}
export const useKisoPage = (tab: string): KisoPage | undefined => useSyncExternalStore(subscribe, current).get(tab);

/** What main said of a call of a conversation, on whichever of its pages; undefined when it said nothing (yet). */
export const namedIn = (pages: ReadonlyMap<string, KisoPage>, sessionId: string, call: string | undefined): Named | undefined =>
	call === undefined ? undefined : pagesOf(pages, sessionId).flatMap((p) => p.named ?? []).find((n) => n.call === call);
export const useNamed = (sessionId: string, call: string | undefined): Named | undefined => namedIn(useSyncExternalStore(subscribe, current), sessionId, call);

/** each page's hand-overs that were brought to the front already */
const handed = new Map<string, number>();
/** The pages main gave to the person since they were last brought to the front; each is given once, here. */
export function handedOver(pages: readonly KisoPage[]): readonly KisoPage[] {
	const fresh = pages.filter((p) => (p.handed ?? 0) > (handed.get(p.tab) ?? 0));
	for (const p of fresh) handed.set(p.tab, p.handed ?? 0);
	return fresh;
}

/** In the conversation on screen, a page main gives to the person from now on is opened in front (`open`: the right side opens with it).
 *  One given before the conversation came on screen is left to its Workbench, which brings it to the front and opens nothing. */
export function useHandOver(sessionId: string, open: (tab: string) => void): void {
	const pages = useKisoPages(sessionId);
	const on = useRef("");
	useEffect(() => {
		if (on.current === sessionId) for (const p of handedOver(pages)) open(p.tab);
		on.current = sessionId;
	}, [sessionId, pages.map((p) => `${p.tab}:${p.handed ?? 0}`).join()]);
}
