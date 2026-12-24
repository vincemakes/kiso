import electron = require("electron");

/** A terminal's page (page.ts), and only it (view.ts sets this preload): what it sends names its terminal, and main hears it only from
 *  that terminal's own view. It is given one thing. */
const id = new URLSearchParams(location.search).get("id") ?? "";
electron.contextBridge.exposeInMainWorld("kisoTerm", {
	send: (message: unknown): void => electron.ipcRenderer.send("kiso:term", id, message),
	/** one listener for the page's life */
	listen: (listener: (data: string) => void): void => {
		electron.ipcRenderer.removeAllListeners("kiso:term-out");
		electron.ipcRenderer.on("kiso:term-out", (_event, data: string) => listener(data));
	},
});
