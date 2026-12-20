import electron = require("electron");

/**
 * What the app gives its page beyond a browser's, on kiso's own host only: main answers with the host's whole origin (scheme, host and
 * port) when the asker is kiso's page and its main frame, so another server on 127.0.0.1 gets nothing. Frames get no preload, so a
 * preview never has it, and the sites' views get none at all.
 * - `kisoPathOf`: where a file the person dropped or chose is on this computer, so that a file of any size can go to the model by its
 *   path. An empty string for a file that has no place on disk (a pasted picture). Nothing is read here.
 * - `kisoBrowser`: the page tab's real view (src/browser/bridge.ts). Main checks who calls, from which frame and origin, the call's
 *   shape and the tab, whatever is sent here. Only while the app's switch for it is on (KISO_DESKTOP_VIEW=1).
 */
const own = electron.ipcRenderer.sendSync("kiso:own-origin") as { origin?: string; view?: boolean } | undefined;
if (typeof own?.origin === "string" && own.origin !== "" && own.origin === location.origin) {
	electron.contextBridge.exposeInMainWorld("kisoPathOf", (file: File): string => electron.webUtils.getPathForFile(file));
	if (own.view === true)
		electron.contextBridge.exposeInMainWorld("kisoBrowser", {
			call: (payload: unknown): Promise<unknown> => electron.ipcRenderer.invoke("kiso:browser", payload),
			/** one listener for the page's life; a second replaces the first */
			listen: (listener: (event: unknown) => void): void => {
				electron.ipcRenderer.removeAllListeners("kiso:browser-event");
				electron.ipcRenderer.on("kiso:browser-event", (_event, payload: unknown) => listener(payload));
			},
		});
}
