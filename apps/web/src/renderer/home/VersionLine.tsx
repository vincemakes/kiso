import { useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { fmt, t } from "../i18n/index.js";
import { inApp } from "../state/in-app.js";
import { fetchUpdate } from "../state/update.js";
import { apart, type UpdateReply } from "../../shared/update.js";

declare const __KISO_WEB_VERSION__: string;
/** The release this page was built for (vite.config.ts). */
export const PAGE = __KISO_WEB_VERSION__;
/** The build this page was loaded from: its entry script, as the host names its own (none in development) */
const OWN = document.querySelector('script[type="module"][src^="/assets/"]')?.getAttribute("src") ?? null;
/** One release, two builds (a host restarted on main under a page left open): told as two releases are; a host that names none, nothing. */
const rebuilt = (b: UpdateReply["build"]): "restart" | "reload" | null => (b?.started == null || OWN === null || OWN === b.started ? null : OWN === b.now ? "restart" : "reload");

/**
 * An upgrade replaces the page's files under a running host, so the page can be a newer release than the host it talks to, and lack
 * doors it counts on (finding #53): one line over everything says what is left to do, for as long as it is so. A page that was open
 * before the host was restarted is the older one, and needs a reload instead. The restart itself is the person's: a run may be going.
 * Asked again when a stream reconnects (a restart), so the line comes before an older page draws what it cannot read.
 */
export function VersionLine(): ReactNode {
	const [{ current: host, build }, setHost] = useState<Pick<UpdateReply, "current" | "build">>({ current: PAGE });
	const [left, builds] = [apart(PAGE, host) ?? rebuilt(build), host === PAGE];
	useEffect(() => {
		const look = (): void => void (document.visibilityState === "visible" && void fetchUpdate().then(setHost, () => undefined));
		look();
		for (const type of ["focus", "kiso-reconnected"]) addEventListener(type, look);
		document.addEventListener("visibilitychange", look);
		// while it shows, it goes by itself soon after the restart
		const timer = left === null ? undefined : setInterval(look, 5000);
		return () => (["focus", "kiso-reconnected"].forEach((type) => removeEventListener(type, look)), document.removeEventListener("visibilitychange", look), clearInterval(timer));
	}, [left]);
	if (left === null) return null;
	return createPortal(
		<div className="verline" data-kind="version-line" data-left={left} role="status">
			<b>{left === "restart" ? (builds ? t.hostBehindBuild : t.hostBehind) : builds ? t.pageBehindBuild : t.pageBehind}</b>
			{left === "reload" ? <button type="button" data-act="reload-page" onClick={() => location.reload()}>{t.reloadPage}</button> : null}
			{builds ? null : <span>{fmt(inApp() ? t.versionsApartInApp : t.versionsApart, { host, page: PAGE })}</span>}
		</div>,
		document.body,
	);
}
