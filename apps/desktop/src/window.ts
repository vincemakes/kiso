import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { app, BaseWindow, clipboard, Menu, screen, systemPreferences, WebContentsView, type MenuItemConstructorOptions, type Rectangle } from "electron";
import { beside, seen, type Side } from "./beside.js";
import { openOutside } from "./guard.js";

/** Where the window was, in the app's own folder; a place on a display that is gone is forgotten, its size is not. */
const file = (): string => join(app.getPath("userData"), "window.json");

function lastBounds(): Partial<Rectangle> {
	try {
		const { x, y, width, height } = JSON.parse(readFileSync(file(), "utf8")) as Rectangle;
		if (![x, y, width, height].every(Number.isFinite)) return {};
		return seen({ x, y, width, height }, screen.getAllDisplays().map((d) => d.workArea)) ? { x, y, width, height } : { width, height };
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

/** The page's top row is 60 points high and its keys stand in its middle; so do the traffic lights, at any zoom of the page. What comes
 *  after them is the sidebar's key, whose icon starts at 92 (apps/web/src/renderer/styles/app.css), and they are 60 wide. */
const lightsAt = (zoom: number): { x: number; y: number } => ({ x: Math.round(Math.max(6, Math.min(20, 86 * zoom - 66))), y: Math.round(30 * zoom - 7) });

/** Whether the lights are in the page's top row: the page makes room for them (apps/web/src/renderer/styles/app.css). */
function sayLights(window: BaseWindow, view: WebContentsView): void {
	const say = (on: boolean): void => void view.webContents.executeJavaScript(`document.documentElement.dataset.lights = "${on ? 1 : 0}"; 0`).catch(() => undefined);
	view.webContents.on("dom-ready", () => {
		say(!window.isFullScreen());
		window.setWindowButtonPosition(lightsAt(view.webContents.getZoomFactor()));
	});
	window.on("enter-full-screen", () => say(false));
	window.on("leave-full-screen", () => say(true));
}

export interface AppWindow {
	readonly window: BaseWindow;
	readonly view: WebContentsView;
	readonly show: () => void;
	/** steps from the usual size; 0: back to it */
	readonly zoom: (step: number) => void;
	/** beside an app Kiso uses, and back */
	readonly side: Side;
}

/** The one window and kiso's page in it. Closing hides it: runs go on and their notifications still come. */
export function createWindow(quitting: () => boolean, said: (on: boolean, why?: "small") => void): AppWindow {
	const window = new BaseWindow({ width: 1280, height: 820, minWidth: 420, minHeight: 480, ...lastBounds(), show: false, title: "Kiso", vibrancy: "popover", visualEffectState: "active", backgroundColor: "#00000000", titleBarStyle: "hidden", trafficLightPosition: lightsAt(1) });
	const view = new WebContentsView({
		// the page watches for notices while the window is hidden
		webPreferences: { preload: join(import.meta.dirname, "preload.cjs"), sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false, backgroundThrottling: false },
	});
	// the window is the system's material, and the page lays its tint over it. "popover", because "sidebar" and "under-window" are nearly opaque
	// and show nothing of what is behind; always active, because the inactive one is a flat grey (Reduce transparency still makes it solid)
	view.setBackgroundColor("#00000000");
	window.contentView.addChildView(view);
	const fit = (): void => view.setBounds({ x: 0, y: 0, width: window.getContentBounds().width, height: window.getContentBounds().height });
	fit();
	window.on("resize", fit);
	contextMenu(view);
	sayLights(window, view);

	const side = beside(window, { areaOf: (r) => screen.getDisplayMatching(r).workArea, areas: () => screen.getAllDisplays().map((d) => d.workArea), reduced: () => systemPreferences.getAnimationSettings().prefersReducedMotion }, said);
	const moved = (): void => side.moved();
	screen.on("display-added", moved).on("display-removed", moved).on("display-metrics-changed", moved);
	// beside, the place kept is the one it came from
	const remember = (): void => {
		try {
			writeFileSync(file(), JSON.stringify(side.normal() ?? window.getNormalBounds()));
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
	const zoom = (step: number): void => {
		view.webContents.setZoomLevel(step === 0 ? 0 : Math.max(-1.5, Math.min(4, view.webContents.getZoomLevel() + step * 0.5)));
		window.setWindowButtonPosition(lightsAt(view.webContents.getZoomFactor()));
	};
	return { window, view, show, zoom, side };
}
