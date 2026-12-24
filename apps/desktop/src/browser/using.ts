import type { System } from "./owner.js";

/**
 * Using a page, beside looking at it (the leader's ruling of 2026-12-23). A page of the conversation's own (a file of its folder on the
 * preview server, or a server its own commands started) is used as it is looked at. A port the person allowed only to be looked at is
 * another matter: the first click, typing or key there asks, in words about using the page, and that yes holds for the port in this
 * conversation while the same processes listen on it. Full access never asks. Scrolling and going back change nothing on a server, so
 * they never ask.
 */

export const portOf = (url: URL): number => Number(url.port || (url.protocol === "https:" ? 443 : 80));

/** the actions that ask, on a port the person allowed only to be looked at */
export const asksToUse = (act: string | undefined): boolean => act === "click" || act === "type" || act === "press";

/** Who listens on a port now, in one string: a yes is for these processes. */
export const listenersOf = (system: System | null, port: number): string => [...(system?.listeners.get(port) ?? [])].sort((a, b) => a - b).join(",");

export interface UseFacts {
	readonly full: boolean;
	/** the conversation's own: a proved file's origin, or a port of its commands */
	readonly own: boolean;
	readonly allowed: ReadonlySet<number>;
	/** the ports the person said yes to using, and who listened on each then */
	readonly using: ReadonlyMap<number, string>;
}

/** Whether using `url` needs the person's yes now. Without the system's answer, a yes cannot be shown to hold. */
export function needsYes(facts: UseFacts, url: URL, system: System | null): boolean {
	const port = portOf(url);
	if (facts.full || facts.own || !facts.allowed.has(port)) return false;
	return system === null || facts.using.get(port) !== listenersOf(system, port);
}

/** The yes that using `url` needs now, to ask for and to keep; undefined when it needs none. */
export const yesFor = (facts: UseFacts, url: URL, system: System | null): { readonly origin: string; readonly port: number; readonly listeners: string } | undefined =>
	needsYes(facts, url, system) ? { origin: url.origin, port: portOf(url), listeners: listenersOf(system, portOf(url)) } : undefined;

/** Why the person's yes does not hold for who listens now: it is for who listened when they were asked, and another program there was not asked about. */
export const askedOther = (asked: ReadonlyMap<number, string>, now: { readonly origin: string; readonly port: number; readonly listeners: string }): string | undefined =>
	asked.get(now.port) === now.listeners ? undefined : `The program listening at ${now.origin} changed while the person was asked, so their yes is not for it. Nothing was done: act again to ask them anew.`;
