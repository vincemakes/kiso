/** The permission guide's choices that need no window (ADR-0071): where its bar stands, where the logo points, the next step. */

export type Rect = { x: number; y: number; width: number; height: number };
export type Permissions = { accessibility?: unknown; screenRecording?: unknown };
/** System Settings as the helper sees it, with no permission: its window, how many it has (a sheet is one more), macOS asking. */
export type Settings = { ok: boolean; window?: Rect | null; windows?: number; password?: boolean };
export type Step = "accessibility" | "screenRecording" | "done";

const BAR = { width: 420, height: 84 };

/** Under the window when its display has room, else over the window's own bottom edge; always on that display. */
export function barPlace(win: Rect, area: Rect, bar = BAR): Rect {
	const below = win.y + win.height + 14;
	const y = below + bar.height <= area.y + area.height ? below : Math.max(area.y, win.y + win.height - bar.height - 18);
	const x = Math.min(Math.max(win.x + (win.width - bar.width) / 2, area.x + 8), area.x + area.width - bar.width - 8);
	return { x: Math.round(x), y: Math.round(y), ...bar };
}

/** The list, in the window's right pane: where the see-through logo shows the way to. */
export const listPoint = (win: Rect): { x: number; y: number } => ({ x: Math.round(win.x + win.width * 0.6), y: Math.round(win.y + Math.min(260, win.height * 0.35)) });

/** The first permission still off. */
export const stepOf = (p: Permissions): Step => (p.accessibility !== true ? "accessibility" : p.screenRecording !== true ? "screenRecording" : "done");

/** The logo passes over System Settings only while it has its one window, macOS asks for no password, and no drag is under way. */
export const logoShown = (s: Settings, dragging: boolean): boolean => !dragging && s.ok && s.window != null && s.windows === 1 && s.password !== true;
