import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { app, BaseWindow, clipboard, Menu, screen, WebContentsView, type MenuItemConstructorOptions, type Rectangle } from "electron";
import { openOutside } from "./guard.js";

/** Where the window was, in the app's own folder; a place on a display that is gone is forgotten, its size is not. */
const file = (): string => join(app.getPath("userData"), "window.json");

function lastBounds(): Partial<Rectangle> {
	try {
		const { x, y, width, height } = JSON.parse(readFileSync(file(), "utf8")) as Rectangle;
		if (![x, y, width, height].every(Number.isFinite)) return {};
		const seen = screen.getAllDisplays().some(({ workArea: a }) => x < a.x + a.width - 80 && x + width > a.x + 80 && y >= a.y - 1 && y < a.y + a.height - 40);
		return seen ? { x, y, width, height } : { width, height };
	} catch {
		return {};
	}
}

/** The right click's menu: the page draws none. */
function contextMenu(view: WebContentsView): void {
	const page = view.webContents;
	page.on("context-menu", (_event, p) => {
		const items: MenuItemConstructorOptions[] = [];
		if (p.misspelledWord !== "") items.push(...p.dictionarySuggestions.slice(0, 4).map((word) => ({ label: word, click: () => page.replaceMisspelling(word) })), { type: "separator" });
		if (/^https?:/i.test(p.linkURL)) items.push({ label: "Open Link in Browser", click: () => openOutside(p.linkURL) }, { label: "Copy Link", click: () => clipboard.writeText(p.linkURL) }, { type: "separator" });
		if (p.isEditable) items.push({ role: "cut", enabled: p.editFlags.canCut }, { role: "copy", enabled: p.editFlags.canCopy }, { role: "paste", enabled: p.editFlags.canPaste }, { role: "selectAll" });
		else if (p.selectionText.trim() !== "") items.push({ role: "copy" });
		if (items.length > 0) Menu.buildFromTemplate(items).popup();
	});
}

export interface AppWindow {
	readonly window: BaseWindow;
	readonly view: WebContentsView;
	readonly show: () => void;
}

/** The one window and kiso's page in it. Closing hides it: runs go on and their notifications still come. */
export function createWindow(quitting: () => boolean): AppWindow {
	const window = new BaseWindow({ width: 1280, height: 820, minWidth: 420, minHeight: 480, ...lastBounds(), show: false, title: "Kiso", backgroundColor: "#ffffff" });
	const view = new WebContentsView({
		// the page watches for notices while the window is hidden
		webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false, backgroundThrottling: false },
	});
	view.setBackgroundColor("#ffffff");
	window.contentView.addChildView(view);
	const fit = (): void => view.setBounds({ x: 0, y: 0, width: window.getContentBounds().width, height: window.getContentBounds().height });
	fit();
	window.on("resize", fit);
	contextMenu(view);

	const remember = (): void => {
		try {
			writeFileSync(file(), JSON.stringify(window.getNormalBounds()));
		} catch {
			// the next launch opens at the usual size
		}
	};
	const hide = (): void => {
		// a window hidden in full screen would leave its empty space behind
		if (!window.isFullScreen()) return window.hide();
		window.once("leave-full-screen", () => window.hide());
		window.setFullScreen(false);
	};
	window.on("close", (event) => {
		remember();
		if (quitting()) return;
		event.preventDefault();
		hide();
	});
	app.on("before-quit", remember);
	const show = (): void => {
		if (window.isMinimized()) window.restore();
		window.show();
		view.webContents.focus();
	};
	return { window, view, show };
}
