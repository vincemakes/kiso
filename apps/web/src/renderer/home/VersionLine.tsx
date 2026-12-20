import { useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { fmt, t } from "../i18n/index.js";
import { inApp } from "../state/in-app.js";
import { fetchUpdate } from "../state/update.js";
import { apart } from "../../shared/update.js";

declare const __KISO_WEB_VERSION__: string;
/** The release this page was built for (vite.config.ts). */
export const PAGE = __KISO_WEB_VERSION__;

/**
 * An upgrade replaces the page's files under a running host, so the page can be a newer release than the host it talks to, and lack
 * doors it counts on (finding #53): one line over everything says what is left to do, for as long as it is so. A page that was open
 * before the host was restarted is the older one, and needs a reload instead. The restart itself is the person's: a run may be going.
 */
export function VersionLine(): ReactNode {
	const [host, setHost] = useState(PAGE);
	const left = apart(PAGE, host);
	useEffect(() => {
		const look = (): void => void (document.visibilityState === "visible" && void fetchUpdate().then((u) => setHost(u.current), () => undefined));
		look();
		addEventListener("focus", look);
		document.addEventListener("visibilitychange", look);
		// while it shows, it goes by itself soon after the restart
		const timer = left === null ? undefined : setInterval(look, 5000);
		return () => (removeEventListener("focus", look), document.removeEventListener("visibilitychange", look), clearInterval(timer));
	}, [left]);
	if (left === null) return null;
	return createPortal(
		<div className="verline" data-kind="version-line" data-left={left} role="status">
			<b>{left === "restart" ? t.hostBehind : t.pageBehind}</b>
			{left === "reload" ? <button type="button" data-act="reload-page" onClick={() => location.reload()}>{t.reloadPage}</button> : null}
			<span>{fmt(inApp() ? t.versionsApartInApp : t.versionsApart, { host, page: PAGE })}</span>
		</div>,
		document.body,
	);
}
