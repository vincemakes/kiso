import { useEffect, useRef, useState, type RefObject } from "react";

/**
 * The desktop app's page tab: a real browser view that the app's main process lays over this page, where `hole` is
 * (apps/desktop/src/browser). Main checks every call (who sends it, from which frame and origin, its shape, the tab), so nothing
 * here is trusted there. A browser has no `kisoBrowser`, and `kiso web` keeps its frame (panels/Preview.tsx).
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

type TabEvent = { type: "navigated"; tab: string; url: string } | { type: "loading"; tab: string; loading: boolean } | { type: "failed"; tab: string; reason: string } | { type: "closed"; tab: string };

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

/** One listener for the page's life, handing each tab its own events. */
const listeners = new Map<string, (event: TabEvent) => void>();
let listening = false;

const same = (a: DOMRect | null, b: DOMRect): boolean => a !== null && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;

/** The view for `url` while `hole` is on the page: placed where the hole is, in front while it can be seen, closed when it goes. */
export function useSiteView(url: string, hole: RefObject<HTMLElement | null>): { readonly at: string; readonly loading: boolean; readonly failed: string | null; readonly reload: () => void } {
	const bridge = window.kisoBrowser;
	const tab = useRef<string | null>(null);
	const [at, setAt] = useState(url);
	const [loading, setLoading] = useState(false);
	const [failed, setFailed] = useState<string | null>(null);

	useEffect(() => {
		if (bridge === undefined) return;
		if (!listening) {
			listening = true;
			bridge.listen((event) => {
				const e = event as TabEvent;
				listeners.get(e.tab)?.(e);
			});
		}
		let gone = false;
		let frame = 0;
		let last: DOMRect | null = null;
		let front: boolean | null = null;
		const place = (): void => {
			const id = tab.current;
			const el = hole.current;
			if (id !== null && el !== null) {
				const rect = el.getBoundingClientRect();
				const seen = rect.width > 0 && rect.height > 0 && document.visibilityState === "visible";
				if (seen && !same(last, rect)) void bridge.call({ op: "bounds", tab: id, rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height } });
				if (seen !== front) void bridge.call({ op: seen ? "front" : "back", tab: id });
				last = rect;
				front = seen;
			}
			frame = requestAnimationFrame(place);
		};
		void bridge.call({ op: "open", url }).then((answer) => {
			const id = (answer as { tab?: string }).tab;
			if (id === undefined) return setFailed((answer as { error?: string }).error ?? "");
			if (gone) return void bridge.call({ op: "close", tab: id });
			tab.current = id;
			listeners.set(id, (e) => {
				if (e.type === "navigated") setAt(e.url);
				else if (e.type === "loading") (setLoading(e.loading), e.loading && setFailed(null));
				else if (e.type === "failed") setFailed(e.reason);
				else if (e.type === "closed") tab.current = null;
			});
			frame = requestAnimationFrame(place);
		});
		return () => {
			gone = true;
			cancelAnimationFrame(frame);
			const id = tab.current;
			tab.current = null;
			if (id !== null) (listeners.delete(id), void bridge.call({ op: "close", tab: id }));
		};
		// the tab lives as long as the hole: a new address is a navigation (below), not a new tab
	}, [bridge]);

	useEffect(() => {
		if (tab.current !== null && url !== at) void bridge?.call({ op: "navigate", tab: tab.current, url });
		// only an address the person typed navigates; one the view reached is already there
	}, [url]);

	const reload = (): void => void (tab.current !== null && bridge?.call({ op: "navigate", tab: tab.current, url: at }));
	return { at, loading, failed, reload };
}
