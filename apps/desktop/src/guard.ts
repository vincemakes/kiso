import { shell, type Session, type WebContents } from "electron";

/**
 * What a page may do here. kiso's own page is the only one the app loads: nothing navigates it away, nothing opens a second window, and
 * it is given two of the browser's permissions. `origin` is asked at each use: the host's address is known only once it listens.
 */

const ALLOWED: ReadonlySet<string> = new Set(["notifications", "clipboard-sanitized-write"]);

const originOf = (url: string): string | null => {
	try {
		return new URL(url).origin;
	} catch {
		return null;
	}
};

/** A link the person clicked goes to their browser, as from any app; only the web's own addresses do. */
export function openOutside(url: string): void {
	if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
}

export function guardSession(session: Session, origin: () => string | undefined): void {
	const ours = (asker: string | undefined): boolean => asker !== undefined && origin() !== undefined && originOf(asker) === origin();
	session.setPermissionCheckHandler((_page, permission, asker) => ALLOWED.has(permission) && ours(asker));
	session.setPermissionRequestHandler((_page, permission, answer, details) => answer(ALLOWED.has(permission) && details.isMainFrame && ours(details.requestingUrl)));
	session.setDevicePermissionHandler(() => false);
}

export function guardPage(page: WebContents, origin: () => string | undefined): void {
	const stay = (event: { preventDefault: () => void }, url: string): void => void (originOf(url) !== origin() && event.preventDefault());
	page.on("will-navigate", (event) => stay(event, event.url));
	page.on("will-redirect", (event) => event.isMainFrame && stay(event, event.url));
	page.on("will-attach-webview", (event) => event.preventDefault());
	// the page's frames have no right to open anything (their sandbox says so), so this is a link of the page itself
	page.setWindowOpenHandler(({ url }) => {
		if (originOf(url) !== origin()) openOutside(url);
		return { action: "deny" };
	});
}
