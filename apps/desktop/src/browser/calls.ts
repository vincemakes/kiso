/**
 * What kiso's page may ask of main about its page tab (plan-desktop-browser-2026-12-20, section 4.1), and who may ask. Pure: no Electron
 * here (scripts/checks/calls.mjs forges each check). bridge.ts reads the facts off the IPC event and acts only on what `admit` lets through.
 */

export type Rect = { readonly x: number; readonly y: number; readonly width: number; readonly height: number };

export type Call =
	| { readonly op: "open"; readonly url: string }
	| { readonly op: "navigate"; readonly tab: string; readonly url: string }
	| { readonly op: "bounds"; readonly tab: string; readonly rect: Rect }
	| { readonly op: "close" | "front" | "back"; readonly tab: string };

/** What the page hears of its tab. */
export type TabEvent =
	| { readonly type: "navigated"; readonly tab: string; readonly url: string; readonly title: string }
	| { readonly type: "loading"; readonly tab: string; readonly loading: boolean }
	| { readonly type: "failed"; readonly tab: string; readonly url: string; readonly reason: string }
	| { readonly type: "closed"; readonly tab: string; readonly reason: string };

/** Far more than any screen, in the page's own pixels. */
const MAX_SIDE = 16_384;
const MAX_URL = 8_192;
const TAB_ID = /^t[0-9a-f]{16}$/;

const KEYS: Readonly<Record<Call["op"], readonly string[]>> = {
	open: ["op", "url"],
	navigate: ["op", "tab", "url"],
	bounds: ["op", "tab", "rect"],
	close: ["op", "tab"],
	front: ["op", "tab"],
	back: ["op", "tab"],
};

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
const exactly = (value: Record<string, unknown>, keys: readonly string[]): boolean => Object.keys(value).length === keys.length && keys.every((k) => Object.hasOwn(value, k));
const side = (n: unknown, min: number): n is number => typeof n === "number" && Number.isFinite(n) && n >= min && n <= MAX_SIDE;
const url = (u: unknown): u is string => typeof u === "string" && u.length > 0 && u.length <= MAX_URL && /^https?:\/\//i.test(u);

/** The payload, or null: unknown keys, a missing one, a wrong type, or a value out of range. */
export function parseCall(payload: unknown): Call | null {
	if (!isRecord(payload) || typeof payload["op"] !== "string" || !Object.hasOwn(KEYS, payload["op"])) return null;
	const op = payload["op"] as Call["op"];
	if (!exactly(payload, KEYS[op])) return null;
	if ("tab" in payload && (typeof payload["tab"] !== "string" || !TAB_ID.test(payload["tab"]))) return null;
	if ("url" in payload && !url(payload["url"])) return null;
	if (op === "bounds") {
		const r = payload["rect"];
		if (!isRecord(r) || !exactly(r, ["x", "y", "width", "height"]) || !side(r["x"], -MAX_SIDE) || !side(r["y"], -MAX_SIDE) || !side(r["width"], 0) || !side(r["height"], 0)) return null;
	}
	return payload as Call;
}

/** Who sent it, read off the IPC event by bridge.ts; the objects are compared by identity. */
export interface Sender {
	readonly sender: unknown;
	/** kiso's page, the only one with the bridge */
	readonly mainUi: unknown;
	/** null when the frame is gone */
	readonly frame: unknown;
	readonly mainFrame: unknown;
	/** the sending frame's origin */
	readonly frameOrigin: string | undefined;
	/** the kiso host's origin; undefined before it listens */
	readonly hostOrigin: string | undefined;
}

export type Admitted = { readonly ok: true; readonly call: Call } | { readonly ok: false; readonly reason: string };

/**
 * The four checks, then the tab: `ownerOf` is main's registry, and only a tab it made for the person may be named.
 * A tab id the page invents, or one of the model's, is refused.
 */
export function admit(from: Sender, payload: unknown, ownerOf: (tab: string) => "person" | "model" | undefined): Admitted {
	if (from.sender !== from.mainUi || from.mainUi === undefined) return { ok: false, reason: "not kiso's page" };
	if (from.frame === null || from.frame !== from.mainFrame) return { ok: false, reason: "not the page's main frame" };
	if (from.hostOrigin === undefined || from.frameOrigin !== from.hostOrigin) return { ok: false, reason: "not the host's origin" };
	const call = parseCall(payload);
	if (call === null) return { ok: false, reason: "not a valid call" };
	if (call.op !== "open") {
		const owner = ownerOf(call.tab);
		if (owner === undefined) return { ok: false, reason: "no such tab" };
		if (owner !== "person") return { ok: false, reason: "not the person's tab" };
	}
	return { ok: true, call };
}
