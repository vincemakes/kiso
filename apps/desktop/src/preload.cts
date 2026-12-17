import electron = require("electron");

/**
 * The one thing the app gives its page beyond a browser's: where a file the person dropped or chose is on this computer, so that a file
 * of any size can go to the model by its path. An empty string for a file that has no place on disk (a pasted picture). Nothing is read
 * here, and nothing else is given: no messages to main, no list of paths. Frames get no preload, so a preview never has it.
 */
if (location.hostname === "127.0.0.1") electron.contextBridge.exposeInMainWorld("kisoPathOf", (file: File): string => electron.webUtils.getPathForFile(file));
