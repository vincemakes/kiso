/** The page is in the desktop app's window, which makes room for its traffic lights (apps/desktop/src/window.ts). The app has a version of its own, so a version shown there says that it is the agent's. */
export const inApp = (): boolean => document.documentElement.dataset["lights"] !== undefined;

import { askViewer } from "./desk.js";

type Kiso = { readonly postMessage: (message: unknown) => void };
const iphone = (): Kiso | undefined => (window as unknown as { webkit?: { messageHandlers?: { kiso?: Kiso } } }).webkit?.messageHandlers?.kiso;

/** The page is in Kiso for iPhone (ADR-0074), whose web view alone has the `kiso` message handler (apps/ios ShellViewController). */
export const inIphoneApp = (): boolean => iphone() !== undefined;

/** Ask Kiso for iPhone to open its own Settings: notices, Face ID, pairing and signing out live there, not on the computer. */
export const openIphoneSettings = (): void => iphone()?.postMessage({ open: "settings" });

/** Open `path` in Kiso for iPhone's own viewer (a page, a PDF, a video or a sound: what the page cannot show on a phone), with the panel's modes
 *  (`[mode, label]`) for its switch; the host's refusal in words, or null. `onIphoneViewed`: the mode the person chose there to leave it. */
export const openIphoneViewer = (key: string | null, path: string, modes: readonly (readonly [string, string])[]): Promise<string | null> =>
	askViewer(key, path).then((v) => {
		// "again": its ticket ended (a restart, ten minutes unused) and the person asked for it anew, from the panel or a reply alike
		if (again !== null) removeEventListener("kiso-viewed", again);
		const heard = (again = (e: Event): void => {
			removeEventListener("kiso-viewed", heard);
			if (again === heard) again = null;
			if ((e as CustomEvent).detail === "again") void openIphoneViewer(key, path, modes);
		});
		addEventListener("kiso-viewed", heard);
		iphone()?.postMessage({ open: "preview", ...v, modes });
		return null;
	}, (e: Error) => e.message);
let again: ((e: Event) => void) | null = null;
export const onIphoneViewed = (chosen: (mode: string) => void): (() => void) => {
	const heard = (e: Event): void => chosen(String((e as CustomEvent).detail));
	addEventListener("kiso-viewed", heard);
	return () => removeEventListener("kiso-viewed", heard);
};
