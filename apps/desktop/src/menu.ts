import { app, Menu, type MenuItemConstructorOptions } from "electron";
import { openOutside } from "./guard.js";

const HELP = "https://github.com/vincemakes/kiso#readme";

export interface MenuActions {
	readonly about: () => void;
	readonly newConversation: () => void;
	readonly openFolder: () => void;
	/** ⌘W: the focused terminal's tab, else the window */
	readonly close: () => void;
	readonly settings: () => void;
	readonly sidebar: () => void;
	readonly reload: () => void;
	/** steps from the usual size; 0: back to it */
	readonly zoom: (step: number) => void;
	/** the window beside the app Kiso uses, or back to its full size */
	readonly beside: () => void;
}

/** The menu bar and the Dock's menu: the usual items with the usual keys, and the page's own actions under names the page uses. */
export function setMenus(act: MenuActions): void {
	const line: MenuItemConstructorOptions = { type: "separator" };
	const item = (label: string, accelerator: string, click: () => void): MenuItemConstructorOptions => ({ label, accelerator, click: () => click() });
	Menu.setApplicationMenu(
		Menu.buildFromTemplate([
			{
				label: app.name,
				submenu: [{ label: "About Kiso", click: () => act.about() }, line, item("Settings…", "Cmd+,", act.settings), line, { role: "services" }, line, { role: "hide", label: "Hide Kiso" }, { role: "hideOthers" }, { role: "unhide" }, line, { role: "quit", label: "Quit Kiso" }],
			},
			{ label: "File", submenu: [item("New Conversation", "Cmd+N", act.newConversation), item("Open Folder…", "Cmd+O", act.openFolder), line, item("Close", "Cmd+W", act.close)] },
			{ label: "Edit", submenu: [{ role: "undo" }, { role: "redo" }, line, { role: "cut" }, { role: "copy" }, { role: "paste" }, { role: "pasteAndMatchStyle" }, { role: "delete" }, { role: "selectAll" }] },
			{
				label: "View",
				submenu: [item("Show or Hide the Sidebar", "Ctrl+Cmd+S", act.sidebar), item("Watch Beside the App", "Alt+Cmd+B", act.beside), line, item("Actual Size", "Cmd+0", () => act.zoom(0)), item("Zoom In", "Cmd+Plus", () => act.zoom(1)), { ...item("Zoom In", "Cmd+=", () => act.zoom(1)), visible: false, acceleratorWorksWhenHidden: true }, item("Zoom Out", "Cmd+-", () => act.zoom(-1)), line, item("Reload", "Cmd+R", act.reload), { role: "togglefullscreen" }],
			},
			{ role: "window", submenu: [{ role: "minimize" }, { role: "zoom" }, line, { role: "front" }] },
			{ role: "help", submenu: [{ label: "Kiso Help", click: () => openOutside(HELP) }] },
		]),
	);
	app.dock?.setMenu(Menu.buildFromTemplate([{ label: "New Conversation", click: () => act.newConversation() }]));
}
