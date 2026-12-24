import { createContext, useContext } from "react";
import { inApp } from "../state/in-app.js";
import { FILES, type What } from "../state/sides.js";

/** Opening a tab of the Workbench from anywhere: a chip or a link in the stream, a row in the rail. */
export const OpenContext = createContext<(what: What) => void>(() => undefined);
export const useOpenTab = (): ((what: What) => void) => useContext(OpenContext);

/** The Workbench's keys, as the Start page shows them. The desktop app's only: in a browser ⇧⌘B, ⇧⌘D and ⌘J are the browser's own
 *  (bookmarks, a bookmark of every tab, downloads). None is a key of the app's menu (apps/desktop/src/menu.ts). */
export const KEYS: Readonly<Partial<Record<What["kind"], string>>> = { changes: "⇧⌘D", page: "⇧⌘B", files: "⇧⌘F", term: "⌘J" };

/** What a key press opens, or null: only in the desktop app, ⌘ with or without ⇧ and nothing else held; ⇧⌘B where it has its browser. */
export function keyed(e: KeyboardEvent): What | null {
	if (!inApp() || !e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return null;
	const k = e.key.toLowerCase();
	if (!e.shiftKey) return k === "j" && window.kisoBrowser !== undefined ? { kind: "term", id: null, n: 0 } : null;
	return k === "d" ? { kind: "changes" } : k === "f" ? FILES : k === "b" && window.kisoBrowser !== undefined ? { kind: "page", url: "" } : null;
}
