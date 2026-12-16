import { useCallback, useEffect, useState } from "react";
import { changeWorkFolders, pickFolder, Refusal } from "./desk.js";
import { noteFolders } from "./envnote.js";

interface Browsing {
	/** the folder is added to a Work, not opened */
	readonly add: boolean;
	/** the chosen path, or null: closed with none */
	readonly done: (path: string | null) => void;
}
type Browse = (add: boolean) => Promise<string | null>;
const browser: { current: Browse | null } = { current: null };

/** The page's own folder browser: what the page draws while it is open, and the call that opens it. */
export function useBrowser(): readonly [Browsing | null, Browse] {
	const [browsing, setBrowsing] = useState<Browsing | null>(null);
	const browse = useCallback<Browse>((add) => new Promise((resolve) => setBrowsing({ add, done: (path) => (setBrowsing(null), resolve(path)) })), []);
	useEffect(() => {
		browser.current = browse;
		return () => void (browser.current = null);
	}, [browse]);
	return [browsing, browse];
}

/** A folder of the computer kiso runs on, or null: the system's picker there, else (a page on a phone, a computer without a picker) the
 *  page's own browser. While a picker is already open (409) nothing opens. */
export async function askFolder(add: boolean): Promise<string | null> {
	try {
		return (await pickFolder()).path ?? null;
	} catch (e) {
		return e instanceof Refusal && e.status === 409 ? null : ((await browser.current?.(add)) ?? null);
	}
}

/** Choose a folder and add it to a Work; a refusal comes back in the host's words (null: added, or cancelled). */
export async function addFolderTo(key: string | null, session: string): Promise<string | null> {
	try {
		const path = await askFolder(true);
		if (path !== null) (await changeWorkFolders(key, session, { add: path }), noteFolders(key, session, `added ${path}. Use absolute paths there.`));
		return null;
	} catch (e) {
		return e instanceof Refusal ? e.message : null;
	}
}
