import { useEffect, useState, useSyncExternalStore } from "react";
import { tellIphoneDown } from "../state/in-app.js";
import { fmt, t } from "../i18n/index.js";
import type { Session } from "../state/store.js";
import { Busy } from "./Busy.js";

/** What the person is told about a lost connection, and what Send says while it lasts. */
export interface Down {
	readonly text: string;
	readonly retry: (() => void) | null;
	/** when the link went down, and the seconds to the next try (null: none is planned); for a phone's list, which says so in its own words */
	readonly since?: number;
	readonly next?: number | null;
}

const offlineNow = (f: () => void): (() => void) => (addEventListener("online", f), addEventListener("offline", f), () => (removeEventListener("online", f), removeEventListener("offline", f)));

/** Nothing for a blip (under 2 s); "Reconnecting…" after; after 30 s the time of the next try and a button; "offline" at once. */
const none = (): (() => void) => () => undefined;
const OPEN = { state: { kind: "open" }, since: 0 } as const;
export function useLink(session: Session | null): Down | null {
	const [, tick] = useState(0);
	const link = useSyncExternalStore(session?.subscribe ?? none, session?.link ?? (() => OPEN));
	const offline = useSyncExternalStore(offlineNow, () => !navigator.onLine);
	useEffect(() => {
		if (link.state.kind === "open") return;
		const id = setInterval(() => tick((n) => n + 1), 1000);
		return () => clearInterval(id);
	}, [link]);
	const late = link.state.kind === "refused" || (link.state.kind !== "open" && Date.now() - link.since >= 30_000); // a try in flight too
	useEffect(() => (late ? tellIphoneDown() : undefined), [late, link.since]);
	if (link.state.kind === "open") return null;
	const since = link.since;
	if (offline) return { text: t.offline, retry: null, since, next: null };
	const now = Date.now();
	if (now - since < 2_000) return null;
	if (link.state.kind === "refused") return { text: t.cantReachNow, retry: null, since, next: null };
	if (now - since < 30_000) return { text: t.reconnecting, retry: null };
	if (link.state.kind !== "retrying") return { text: t.reconnecting, retry: null, since, next: 0 }; // after 30 s a try in flight: still down, trying now
	const next = Math.max(0, Math.ceil((link.state.nextAt - now) / 1000));
	return { text: fmt(t.cantReach, { s: next }), retry: session!.retryNow, since, next };
}

export const LinkLine = ({ down }: { readonly down: Down }) => (
	<div className="link" data-kind="link" role="status">
		<Busy seed="link" size={10} />
		{down.text}
		{down.retry !== null ? <> · <button onClick={down.retry} data-act="retry-now">{t.retryNow}</button></> : null}
	</div>
);
