import { useEffect, useRef, useState, useSyncExternalStore, type RefObject } from "react";
import { heardApps } from "./computer.js";
import { heard } from "./kisopages.js";

/**
 * The desktop app's site views: real browser views that the app's main process lays over this page, where a hole is
 * (apps/desktop/src/browser). Main checks every call (who sends it, from which frame and origin, its shape, the tab), so nothing
 * here is trusted there. A browser has no `kisoBrowser`, and `kiso web` keeps its frames (panels/Preview.tsx, panels/Open.tsx).
 *
 * One watcher for every hole on the page places each view and lifts kiso's page over them while one of its menus, dialogs or toasts
 * stands over a hole (the lift: the 12-16 spike). It runs only when something may have moved: a change in the page, a resize, a scroll;
 * then each frame until the holes have stood still for a moment and no overlay is open. An idle page does no work per frame.
 */

interface Bridge {
	readonly call: (payload: unknown) => Promise<unknown>;
	readonly listen: (listener: (event: unknown) => void) => void;
}
declare global {
	interface Window {
		readonly kisoBrowser?: Bridge;
	}
}

type Go = "back" | "forward" | "reload" | "stop";
type TabEvent = { type: "navigated"; tab: string; url: string; canBack: boolean; canForward: boolean } | { type: "loading"; tab: string; loading: boolean } | { type: "failed"; tab: string; reason: string } | { type: "closed"; tab: string } | TermEvent;
/** of a terminal: what runs in front of its shell, a link in it to open, or that it ended */
export type TermEvent = { type: "term"; tab: string; running: string } | { type: "term-link"; tab: string; url: string } | { type: "closed"; tab: string; reason?: string };

export const hasSiteView = (): boolean => window.kisoBrowser !== undefined;

/** What the address bar opens on desktop: any http or https site, but never this app's own host. `example.com` is https. */
export function siteUrl(raw: string): string | null {
	const text = raw.trim();
	const local = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i.test(text);
	let url: URL;
	try {
		url = new URL(/^[a-z][a-z0-9+.-]*:(?!\d)/i.test(text) ? text : `${local ? "http" : "https"}://${text}`);
	} catch {
		return null;
	}
	if ((url.protocol !== "http:" && url.protocol !== "https:") || url.username !== "" || url.password !== "" || url.origin === location.origin) return null;
	return url.href;
}

/** An address and nothing else: with its scheme, this computer's, or a bare name with a port. */
const ADDRESS = /^([a-z][a-z0-9+.-]*:\/\/|(localhost|127\.0\.0\.1|\[::1\]|[\w-]+(?=:\d))(:\d+)?([/?#]|$))/i;
/** A host by its look: a name with a dot and no number right after the last one, or four numbers. */
const HOST = /^([^\s/?#:@]+\.[^\s/?#:@.\d][^\s/?#:@.]+|\d+(\.\d+){3})(:\d+)?([/?#]\S*)?$/;
/** A file's name by its ending, with or without a line. Some of these end sites too (`.md`, `.rs`, `.sh`). */
const FILE = /^[^?#]*\.(md|mdx|txt|rst|log|csv|tsv|json|jsonl|ya?ml|toml|xml|lock|env|cfg|conf|ini|html?|css|scss|[cm]?[jt]sx?|vue|svelte|py|rb|rs|go|java|kt|swift|cc?|cpp|hh?|hpp|cs|php|pl|sh|zsh|sql|lua|ipynb|pdf|docx?|xlsx?|pptx?|png|jpe?g|gif|svg|webp|ico|mov|mp[34]|zip|gz)(:\d+)*$/i;
/**
 * What the start field's text may be, beside a file: "address", never a file's name; "site", a site when no file is found; "either", the
 * same, but its ending is a file's, so it is a site only when chosen: a long folder's list is cut short, and may not hold the file.
 */
export const readsAs = (text: string): "address" | "site" | "either" | null => (ADDRESS.test(text) ? "address" : !HOST.test(text) ? null : FILE.test(text) ? "either" : "site");

/** kiso's own things that stand over the page: while one of them meets a hole, kiso's page is over the views. */
const OVERLAY = '[role="menu"], [role="dialog"], [role="listbox"], dialog[open], .menu, .pmenu, .cmenu, .uppop, .toast, .tip.show, .row-tip, .edge-tip, [data-overlay]';
/** frames a hole must stand still before the watcher sleeps (a transition may pause between steps) */
const STILL = 12;

interface Hole {
	readonly el: HTMLElement;
	readonly tab: string;
	last: DOMRect | null;
	front: boolean | null;
}

const holes = new Set<Hole>();
const listeners = new Map<string, (event: TabEvent) => void>();
let frame = 0;
let still = 0;
let lifted = false;
let path = "";
/** the watcher's runs, for the proofs: an idle page adds none */
let runs = 0;
let watching = false;
let hearing = false;

const same = (a: DOMRect | null, b: DOMRect): boolean => a !== null && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
const meets = (a: DOMRect, b: DOMRect): boolean => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

/** The window, with each hole cut out of the ground; its bottom corners are the card's. */
function holesPath(rects: readonly DOMRect[]): string {
	if (rects.length === 0) return "";
	const r = 12;
	const cut = rects.map(({ x, y, right, bottom }) => `M${x} ${y}H${right}V${bottom - r}A${r} ${r} 0 0 1 ${right - r} ${bottom}H${x + r}A${r} ${r} 0 0 1 ${x} ${bottom - r}Z`);
	return `path(evenodd, "M0 0H${innerWidth}V${innerHeight}H0Z${cut.join("")}")`;
}

function tick(): void {
	frame = 0;
	runs += 1;
	const bridge = window.kisoBrowser;
	if (bridge === undefined) return;
	let moving = false;
	const fronts: DOMRect[] = [];
	for (const hole of holes) {
		const rect = hole.el.getBoundingClientRect();
		const seen = rect.width > 0 && rect.height > 0 && document.visibilityState === "visible";
		if (seen && !same(hole.last, rect)) (moving = true, void bridge.call({ op: "bounds", tab: hole.tab, rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height } }));
		if (seen !== hole.front) void bridge.call({ op: seen ? "front" : "back", tab: hole.tab });
		hole.last = rect;
		hole.front = seen;
		if (seen) fronts.push(rect);
	}
	const all = Array.from(document.querySelectorAll(OVERLAY), (el) => [el, el.getBoundingClientRect()] as const).filter(([, r]) => r.width > 0 && r.height > 0);
	const over = all.some(([, r]) => fronts.some((f) => meets(r, f)));
	// the veil over a model's page stands still with its page: it lifts, and does not keep the watcher awake
	const open = all.filter(([el]) => !el.hasAttribute("data-veil"));
	if (over !== lifted) void bridge.call({ op: "lift", on: (lifted = over) });
	const next = holesPath(fronts);
	if (next !== path) {
		path = next;
		document.documentElement.style.setProperty("--holes", next);
		document.documentElement.toggleAttribute("data-holes", next !== "");
	}
	still = moving || open.length > 0 ? 0 : still + 1;
	if (still < STILL && holes.size > 0) frame = requestAnimationFrame(tick);
}

/** Something may have moved: look each frame until all is still again. */
function wake(): void {
	still = 0;
	if (frame === 0) frame = requestAnimationFrame(tick);
}

const resized = new ResizeObserver(wake);

function changed(records: readonly MutationRecord[]): boolean {
	const was = new Map<Node, Map<string, string | null>>();
	for (const r of records) {
		if (r.target === document.documentElement) continue;
		if (r.type !== "attributes") return true;
		const of = was.get(r.target) ?? new Map<string, string | null>();
		if (!of.has(r.attributeName!)) of.set(r.attributeName!, r.oldValue);
		was.set(r.target, of);
	}
	return [...was].some(([node, of]) => [...of].some(([name, old]) => (node as Element).getAttribute(name) !== old));
}

/** What main says of the tabs, heard once: from the page's start (main.tsx), so no page of the model's is missed. */
function hear(bridge: Bridge): void {
	if (hearing) return;
	hearing = true;
	bridge.listen((event) => {
		const e = event as TabEvent;
		listeners.get(e.tab)?.(e);
		if (e.type === "closed" && living.delete(e.tab)) told();
		const was = e.type === "term" ? living.get(e.tab) : undefined;
		if (was !== undefined && e.type === "term") living.set(e.tab, { ...was, running: e.running });
		heard(e);
		heardApps(e);
	});
	// the terminals main kept while this page loaded again: claimed now, each given a tab again by its conversation
	void bridge.call({ op: "terms" }).then((answer) => ((answer as { terms?: Living[] }).terms?.forEach((x) => living.set(x.tab, { ...x, restored: true })), told()), () => undefined);
	// what stood before this page listened: a page of the model's opened while no Workbench was drawn, or before kiso's page loaded again
	void bridge.call({ op: "models" }).catch(() => undefined);
}

/** The holes on the page, watched once one is there: no cost to a page with none. */
function watch(bridge: Bridge): void {
	hear(bridge);
	if (watching) return;
	watching = true;
	// the page's own changes (a menu added, a tab hidden, a panel opened), but not the watcher's own mark on the root, nor an attribute
	// taken away and given back the same (React does that to a form's fields at each render)
	new MutationObserver((records) => changed(records) && wake()).observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeOldValue: true });
	for (const on of ["resize", "scroll"] as const) addEventListener(on, wake, { capture: true, passive: true });
	document.addEventListener("visibilitychange", wake);
	Object.defineProperty(window, "kisoSiteRuns", { get: () => runs });
}

/** From now on the model's pages are heard (state/kisopages.ts), whether or not a hole is on the page: from the page's start (main.tsx). */
export const watchPages = (): void => void (window.kisoBrowser !== undefined && hear(window.kisoBrowser));

/** A model's page where `hole` is: placed there and in front while it can be seen. It is the model's: never opened or closed here. */
export function useModelView(tab: string, hole: RefObject<HTMLElement | null>): void {
	useEffect(() => {
		const el = hole.current;
		const bridge = window.kisoBrowser;
		if (bridge === undefined || el === null || tab === "") return;
		watch(bridge);
		const mine: Hole = { el, tab, last: null, front: null };
		holes.add(mine);
		resized.observe(el);
		wake();
		return () => (holes.delete(mine), resized.unobserve(el), void bridge.call({ op: "back", tab }), wake());
	}, [tab]);
}
/**
 * The desktop app's terminals (ADR-0068): main opens, ends and draws them; this page places each one's view where its tab's hole is
 * (`useModelView`), hears what runs in it, and never types into it or reads it.
 */
type Living = { readonly tab: string; readonly work: string; readonly running: string; restored?: boolean; /** the tab that asked */ readonly at?: number };
const living = new Map<string, Living>();
/** a terminal asked of main for a tab (`<work>#<tab>`) and not yet answered: no second one is asked for it */
const asking = new Set<string>();
let version = 0;
const watchers = new Set<() => void>();
const told = (): void => void ((version += 1), watchers.forEach((f) => f()));
/** what main has open, for a conversation; re-read when it changes */
export const useLiving = (): number => useSyncExternalStore((f) => (watchers.add(f), () => void watchers.delete(f)), () => version);
export const livingTerms = (work: string): readonly Living[] => [...living.values()].filter((x) => x.work === work);
export const isLiving = (tab: string): boolean => living.has(tab);
export const askingIn = (work: string): boolean => [...asking].some((k) => k.startsWith(`${work}#`));
/**
 * A terminal for the tab `at` of a conversation, once. `given` hands its id to that tab (the side of the conversation that asked, not
 * the one in front) before anything looks for shells no tab names; answered after the tab has gone, its shell is found with no tab, and
 * closed. A shell that could not start is answered with the reason.
 */
export async function openTerm(cwd: string, work: string, at: number, given: (tab: string) => void, failed: (why: string) => void): Promise<void> {
	const key = `${work}#${at}`;
	if (asking.has(key)) return;
	asking.add(key);
	const answer = ((await window.kisoBrowser?.call({ op: "term", cwd, work }).catch(() => undefined)) ?? { error: "" }) as { tab?: string; error?: string };
	if (answer.tab !== undefined) living.set(answer.tab, { tab: answer.tab, work, running: "", at }), given(answer.tab);
	else failed(answer.error ?? "");
	asking.delete(key);
	told();
}
/** what runs in a conversation's terminals, for the delete's question; after its yes they end with no other question */
export const runningIn = (work: string): readonly string[] => livingTerms(work).flatMap((x) => (x.running === "" ? [] : [x.running]));
export const endTermsOf = (work: string): void => livingTerms(work).forEach((x) => void window.kisoBrowser?.call({ op: "end", tab: x.tab }));
/** The panel's colours, read from kiso's tokens where the terminal stands, for every terminal: sent when they change. */
let theme = "";
const solid = (colour: string, under: readonly number[] = [255, 255, 255]): string => {
	const [r = 0, g = 0, b = 0, a = 1] = (colour.match(/[\d.]+/g) ?? []).map(Number);
	return `#${[r, g, b].map((c, i) => Math.round(c * a + under[i]! * (1 - a)).toString(16).padStart(2, "0")).join("")}`;
};
export function themeTerms(el: HTMLElement): void {
	const bg = getComputedStyle(el).backgroundColor;
	const under = (bg.match(/[\d.]+/g) ?? []).map(Number);
	const of = (token: string): string => {
		const probe = el.appendChild(document.createElement("i"));
		probe.style.color = `var(${token})`;
		const colour = getComputedStyle(probe).color;
		probe.remove();
		return solid(colour, under);
	};
	const ground = solid(bg);
	const dark = under.slice(0, 3).reduce((a, c) => a + c, 0) < 384;
	const next = JSON.stringify({ op: "theme", dark, ground, ink: of("--ink"), mute: of("--mute"), line: of("--line") });
	if (next !== theme) void window.kisoBrowser?.call(JSON.parse((theme = next)));
}
/** false: something runs in it, and the person kept it */
export const closeTerm = async (tab: string): Promise<boolean> => ((await window.kisoBrowser?.call({ op: "close", tab })) as { closed?: boolean } | undefined)?.closed !== false;
export const hearTerm = (tab: string, listener: (e: TermEvent) => void): (() => void) => (listeners.set(tab, listener as (e: TabEvent) => void), () => void listeners.delete(tab));
/** in front, with the focus */
export const focusTerm = (tab: string): void => void window.kisoBrowser?.call({ op: "front", tab });

/** The person takes the model's page, or gives it back. */
export const handOver = (tab: string, give: boolean): void => void window.kisoBrowser?.call({ op: give ? "give" : "take", tab });

export interface SiteView {
	/** its tab, once main has opened it */
	readonly tab: string | null;
	readonly at: string;
	readonly loading: boolean;
	readonly failed: string | null;
	readonly canBack: boolean;
	readonly canForward: boolean;
	readonly go: (to: Go) => void;
	readonly outside: () => void;
}

/**
 * The view for `url` while `hole` is on the page: placed where the hole is, in front while it can be seen, closed when it goes. An empty `url` has no view yet. With
 * `output` (a kiso session's key), a page the model made on its preview server, in the outputs' own partition, held to that server.
 */
export function useSiteView(url: string, hole: RefObject<HTMLElement | null>, output?: string, anew?: number): SiteView {
	const bridge = window.kisoBrowser;
	const tab = useRef<string | null>(null);
	const blank = url === "";
	const [at, setAt] = useState(url);
	const [loading, setLoading] = useState(false);
	const [failed, setFailed] = useState<string | null>(null);
	const [history, setHistory] = useState({ canBack: false, canForward: false });
	const [id, setId] = useState<string | null>(null);

	useEffect(() => {
		const el = hole.current;
		if (bridge === undefined || el === null || blank) return;
		watch(bridge);
		let gone = false;
		let mine: Hole | null = null;
		void bridge.call(output === undefined ? { op: "open", url } : { op: "output", url, key: output }).then((answer) => {
			const id = (answer as { tab?: string }).tab;
			if (id === undefined) return setFailed((answer as { error?: string }).error ?? "");
			if (gone) return void bridge.call({ op: "close", tab: id });
			setId((tab.current = id));
			listeners.set(id, (e) => {
				if (e.type === "navigated") (setAt(e.url), setHistory({ canBack: e.canBack, canForward: e.canForward }));
				else if (e.type === "loading") (setLoading(e.loading), e.loading && setFailed(null));
				else if (e.type === "failed") setFailed(e.reason);
				else if (e.type === "closed") setId((tab.current = null));
			});
			holes.add((mine = { el, tab: id, last: null, front: null }));
			resized.observe(el);
			wake();
		});
		return () => {
			gone = true;
			if (mine !== null) (holes.delete(mine), resized.unobserve(el));
			const id = tab.current;
			tab.current = null;
			if (id !== null) (listeners.delete(id), void bridge.call({ op: "close", tab: id }));
			wake();
		};
		// the tab lives as long as the hole: a new address is a navigation (below), not a new tab
	}, [bridge, blank]);

	const asked = useRef(anew);
	useEffect(() => {
		if (tab.current !== null && output === undefined && (url !== at || anew !== asked.current)) void bridge?.call({ op: "navigate", tab: tab.current, url });
		asked.current = anew;
		// only an address the person typed, or Open on a page card, navigates; one the view reached is already there
	}, [url, anew]);

	const go = (to: Go): void => void (tab.current !== null && bridge?.call({ op: "go", tab: tab.current, to }));
	const outside = (): void => void (tab.current !== null && bridge?.call({ op: "outside", tab: tab.current }));
	return { tab: id, at, loading, failed, ...history, go, outside };
}
