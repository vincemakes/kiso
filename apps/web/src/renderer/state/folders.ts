import { useCallback, useEffect, useState } from "react";
import { changeWorkFolders, pickFolder, Refusal } from "./desk.js";
import { newFolders, noteFolders, unnoteFolder } from "./envnote.js";
import { isPhone } from "./phone.js";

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
 *  page's own browser. A phone never asks for the picker: it would open on the computer, even one beside it. While a picker is already
 *  open (409) nothing opens. */
export async function askFolder(add: boolean): Promise<string | null> {
	if (isPhone()) return (await browser.current?.(add)) ?? null;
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
		if (path !== null) noteFolders(key, session, true, path, (await changeWorkFolders(key, session, { add: path })).added.at(-1)?.path);
		return null;
	} catch (e) {
		return e instanceof Refusal ? e.message : null;
	}
}

/** What the composer does with a Work's folders. */
export interface WorkFolders {
	/** choose a folder and add it (the host's refusal in words, or null) */
	readonly add: () => Promise<string | null>;
	/** the real paths of those added since the last message */
	readonly fresh: () => readonly string[];
	/** take one of them out again, before the model is told of it */
	readonly drop: (real: string) => Promise<string | null>;
}
export const workFolders = (key: string | null, session: string, changed: () => void): WorkFolders => ({
	add: () => addFolderTo(key, session).finally(changed),
	fresh: () => newFolders(key, session),
	drop: (real) => {
		const back = unnoteFolder(key, session, real);
		return changeWorkFolders(key, session, { remove: real }).then(() => null, (e: unknown) => (back(), e instanceof Refusal ? e.message : String(e))).finally(changed);
	},
});
