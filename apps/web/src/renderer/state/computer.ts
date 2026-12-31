import { useEffect, useRef, useSyncExternalStore } from "react";

/**
 * The model's `computer` tool, as the desktop app's main says it is (apps/desktop/src/computer): per conversation, what it said of its
 * latest calls, the apps' icons, and who holds each page of an app. Plain text all of it, an app's own words among them; an icon is a
 * `data:image/png` main made. A browser has no `kisoBrowser`, and nothing here is ever heard.
 */
export interface AppNamed {
	readonly call: string;
	readonly app: string;
	readonly bundle?: string;
	readonly act: string;
	readonly level?: "look" | "use";
	/** Drawn from the call's own input: main has not said the app's level yet. */
	readonly unnamed?: true;
	readonly name?: string;
	readonly why?: string;
	/** `open` with a file: its whole path; `outside`, when it is outside the conversation's folder (asked even for an app allowed) */
	readonly copy?: string;
	readonly outside?: true;
	/** signed ad hoc: the card says so (main's ADHOC_LINE, word for word), and `no` is what the model reads of a Don't allow */
	readonly adhoc?: true;
	readonly no?: string;
	readonly waiting?: true;
	/** the app is not one Kiso may use, and why */
	readonly refused?: string;
	/** a step asked every time: the look whose picture it acts on (`call`), and the target's frame, both in the window's points */
	readonly picture?: { readonly call: string; readonly width: number; readonly height: number; readonly window?: readonly [number, number] };
	readonly frame?: readonly [number, number, number, number];
	/** a click at a point: in the picture's pixels; a drag's two ends, each a frame in window points or a point in picture pixels */
	readonly at?: readonly [number, number];
	readonly ends?: readonly ({ readonly frame: readonly [number, number, number, number] } | { readonly at: readonly [number, number] })[];
}
export interface AppWork {
	readonly named: readonly AppNamed[];
	readonly icons: Readonly<Record<string, string>>;
	/** by page (`a3`): who has it now */
	readonly held: Readonly<Record<string, "agent" | "human">>;
	/** a macOS permission Kiso Computer Use needs was taken away */
	readonly gone?: "accessibility" | "screenRecording";
	/** how many times the person pressed Stop on an app's bar in this conversation */
	readonly stops?: number;
	/** by page: its app's bundle */
	readonly apps?: Readonly<Record<string, string>>;
}

let all: ReadonlyMap<string, AppWork> = new Map();
const told = new Set<() => void>();
const subscribe = (f: () => void): (() => void) => (told.add(f), () => void told.delete(f));
const ICON = /^data:image\/png;base64,[\w+/=]+$/;

/** Kiso's window beside an app (apps/desktop/src/beside.ts); `small`: the display had no room, said for a moment */
let side: { readonly on: boolean; readonly why?: "small" } = { on: false };
const sideTold = (s: typeof side): void => ((side = s), (document.documentElement.dataset["beside"] = s.on ? "1" : "0"), told.forEach((f) => f()));
export const useBeside = (): typeof side => useSyncExternalStore(subscribe, () => side);

/** What main said: `{type: "computer", work, named, icons?, held?, gone?}`, or `{type: "beside", on, why?}`; anything else is not of this tool. */
export function heardApps(e: { readonly type: string }): void {
	if (e.type === "beside") {
		const b = e as unknown as typeof side;
		sideTold({ on: b.on === true, ...(b.why === "small" ? { why: b.why } : {}) });
		if (b.why === "small") setTimeout(() => side.why !== undefined && sideTold({ on: side.on }), 6_000);
		return;
	}
	if (e.type !== "computer") return;
	const { work, named, icons, held, gone, stops, apps } = e as unknown as AppWork & { work: string };
	const was = all.get(work);
	const fine = Object.fromEntries(Object.entries(icons ?? {}).filter(([, v]) => ICON.test(v)));
	all = new Map(all).set(work, { named, icons: { ...was?.icons, ...fine }, held: held ?? was?.held ?? {}, apps: apps ?? was?.apps ?? {}, ...(gone !== undefined ? { gone } : {}), ...(typeof stops === "number" ? { stops } : {}) });
	for (const f of told) f();
}

const of = (sessionId: string): AppWork | undefined => [...all].find(([w]) => w.slice(w.lastIndexOf("/") + 1) === sessionId)?.[1];
/** A conversation's apps as main last said; the same object until it says more. */
export const useApps = (sessionId: string): AppWork | undefined => useSyncExternalStore(subscribe, () => of(sessionId));
export const appNamed = (w: AppWork | undefined, call: string | undefined): AppNamed | undefined => (call === undefined ? undefined : w?.named.find((n) => n.call === call));
/** A running step on an app's page the person holds: it waits for them, whatever its call says it does. */
export const personHas = (w: AppWork | undefined, s: { readonly name: string; readonly status: string; readonly input: Readonly<Record<string, unknown>> | null } | undefined): boolean =>
	s?.name === "computer" && s.status === "running" && typeof s.input?.["page"] === "string" && w?.held[s.input["page"]] === "human";
/** A card for a call main has not named yet (a reload, a phone, a late event): from the call's own input, in plain words. */
export const appOf = (callId: string, i: Readonly<Record<string, unknown>>): AppNamed => ((act) => ({ call: callId, app: typeof i["app"] === "string" && act === "open" ? i["app"] : "", act, unnamed: true as const, ...(act === "open" ? { level: "use" as const } : {}) }))(String(i["action"] ?? ""));
/** The page's work, as main names it, for a call back to main. */
export const workOf = (sessionId: string): string | undefined => [...all.keys()].find((w) => w.slice(w.lastIndexOf("/") + 1) === sessionId);
/** The run stops when the person presses Stop on the bar of one of its apps (a press heard before this view was drawn is not acted on). */
export function useAppStop(sessionId: string, stop: () => void): void {
	const stops = useApps(sessionId)?.stops ?? 0;
	const seen = useRef(stops);
	useEffect(() => void (stops > seen.current && ((seen.current = stops), stop())), [stops, stop]);
}
