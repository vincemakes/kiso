/** The page is in the desktop app's window, which makes room for its traffic lights (apps/desktop/src/window.ts). The app has a version of its own, so a version shown there says that it is the agent's. */
export const inApp = (): boolean => document.documentElement.dataset["lights"] !== undefined;

type Kiso = { readonly postMessage: (message: unknown) => void };
const iphone = (): Kiso | undefined => (window as unknown as { webkit?: { messageHandlers?: { kiso?: Kiso } } }).webkit?.messageHandlers?.kiso;

/** The page is in Kiso for iPhone (ADR-0074), whose web view alone has the `kiso` message handler (apps/ios ShellViewController). */
export const inIphoneApp = (): boolean => iphone() !== undefined;

/** Ask Kiso for iPhone to open its own Settings: notices, Face ID, pairing and signing out live there, not on the computer. */
export const openIphoneSettings = (): void => iphone()?.postMessage({ open: "settings" });

/** Tell Kiso for iPhone the link to the computer has not come back for 30 s: the app asks the computer itself, and if nobody answers it shows
 * its own screen for that, by the computer's name, with its retries and the way to another computer. */
export const tellIphoneDown = (): void => iphone()?.postMessage({ link: "down" });
/** Open `path` (a page, a PDF, a video or a sound) in Kiso for iPhone's own viewer, which asks the computer for it with the phone's session,
 *  with the panel's modes (`[mode, label]`) for its switch; another mode chosen there, the app presses that mode's button on the panel. */
export const openIphoneViewer = (key: string | null, path: string, modes: readonly (readonly [string, string])[]): void => iphone()?.postMessage({ open: "preview", key, path, modes });
