import type { BaseWindow, Rectangle } from "electron";

/**
 * Kiso's window beside an app it uses (the owner's design, 2026-12-30): by the person's key alone (⌥⌘B, the page's top row, the View
 * menu), a column 380 points wide at the right of the display the window is on, kept on top on its own Space (on another, the bar under
 * the app has the keys); back by the same key to exactly where it was. Minimised, the key does nothing. Nothing here
 * shows, focuses or raises the window, or touches the app's: the person stays in the app they are in, and the model acts in the
 * background, so the column may lie over the app's window. Kiso's own window in full screen leaves it first, once however often the
 * key is pressed meanwhile. A display with no room left for the app beside the column (under 760 by 520 points) is refused, and said
 * so. A display changed while beside (the Dock resized) leaves the window where it is while a display still shows it; unplugged, the
 * column goes to the display the window is on now; back, a place on no display keeps its size, in the middle of that one. Quit while beside:
 * the place to keep is the one before (`normal`), and being on top is never kept, so the next launch opens as usual. No Electron here.
 */
export const COLUMN = 380;
const GAP = 8;

/** a place a display still shows enough of (window.ts reads the one kept with it) */
export const seen = ({ x, y, width, height }: Rectangle, areas: readonly Rectangle[]): boolean => areas.some((a) => x < a.x + a.width - 80 && x + width > a.x + 80 && y >= a.y - 1 && y < a.y + a.height - 40);

/** the column in a display's work area, or undefined where it would leave the app no room */
export const column = (a: Rectangle): Rectangle | undefined => (a.width < COLUMN * 2 || a.height < 520 ? undefined : { x: a.x + a.width - COLUMN - GAP, y: a.y + GAP, width: COLUMN, height: a.height - GAP * 2 });

/** back: the place it was while a display shows it; else its size, at most the display's, in the middle of `now` */
export function back(was: Rectangle, areas: readonly Rectangle[], now: Rectangle): Rectangle {
	if (seen(was, areas)) return was;
	const width = Math.min(was.width, now.width), height = Math.min(was.height, now.height);
	return { x: Math.round(now.x + (now.width - width) / 2), y: Math.round(now.y + (now.height - height) / 2), width, height };
}

type Win = Pick<BaseWindow, "getBounds" | "getNormalBounds" | "isMaximized" | "isMinimized" | "isFullScreen" | "setFullScreen" | "getMinimumSize" | "setMinimumSize" | "setAlwaysOnTop" | "setBounds" | "maximize"> & { once(event: "leave-full-screen", f: () => void): unknown };
export interface Screen {
	/** the work area of the display a place is on */
	areaOf(r: Rectangle): Rectangle;
	areas(): readonly Rectangle[];
	/** Reduce motion is on: no animated resize */
	reduced(): boolean;
}
export interface Side {
	readonly on: boolean;
	toggle(): void;
	/** a display came, went or changed */
	moved(): void;
	/** while beside, the place it came from: the one to keep */
	normal(): Rectangle | undefined;
}

export function beside(window: Win, screen: Screen, said: (on: boolean, why?: "small") => void): Side {
	let was: { bounds: Rectangle; max: boolean } | undefined;
	/** where the person last put the small window, and the column it was put in */
	let mine: Rectangle | undefined;
	let placed: Rectangle | undefined;
	/** leaving full screen, to go beside after */
	let leaving = false;
	const min = window.getMinimumSize() as [number, number];
	const place = (r: Rectangle): void => void window.setBounds((placed = r), !screen.reduced());
	const go = (): void => {
		if (window.isFullScreen()) return void (window.once("leave-full-screen", () => ((leaving = false), go())), (leaving = true), window.setFullScreen(false));
		const area = screen.areaOf(window.getBounds()), to = column(area);
		if (to === undefined) return said(false, "small");
		const b = window.getBounds(), max = window.isMaximized() && JSON.stringify(b) === JSON.stringify(area); was = { bounds: max ? window.getNormalBounds() : b, max };
		window.setMinimumSize(COLUMN - 40, min[1]);
		window.setAlwaysOnTop(true, "floating");
		place(mine !== undefined && seen(mine, [area]) ? mine : to);
		said(true);
	};
	const off = (): void => {
		const now = window.getBounds();
		if (placed !== undefined && JSON.stringify(now) !== JSON.stringify(placed)) mine = now;
		const to = back(was!.bounds, screen.areas(), screen.areaOf(now)), max = was!.max;
		was = undefined;
		window.setAlwaysOnTop(false);
		place(to);
		window.setMinimumSize(...min);
		if (max) window.maximize();
		said(false);
	};
	return {
		get on() {
			return was !== undefined;
		},
		toggle: () => (leaving || window.isMinimized() ? undefined : was === undefined ? go() : off()),
		moved() {
			if (was === undefined || seen(window.getBounds(), screen.areas())) return;
			const to = column(screen.areaOf(window.getBounds()));
			if (to === undefined) off();
			else place(to);
		},
		normal: () => was?.bounds,
	};
}
