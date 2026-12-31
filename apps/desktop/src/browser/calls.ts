/**
 * What kiso's page may ask of main about its page tab (plan-desktop-browser-2026-12-20, section 4.1), and who may ask. Pure: no Electron
 * here (scripts/checks/calls.mjs forges each check). bridge.ts reads the facts off the IPC event and acts only on what `admit` lets through.
 */

import type { ComputerNamed } from "../computer/use.js";
import type { Named } from "./steps.js";

export type Rect = { readonly x: number; readonly y: number; readonly width: number; readonly height: number };

export type Call =
	| { readonly op: "open"; readonly url: string }
	/** a page the model made, on its preview server (a loopback address), in the outputs' partition of `key` */
	| { readonly op: "output"; readonly url: string; readonly key: string }
	| { readonly op: "go"; readonly tab: string; readonly to: Go }
	/** kiso's page over every site view while one of its menus or dialogs stands over a tab (the lift), or not */
	| { readonly op: "lift"; readonly on: boolean }
	/** kiso's page starts listening: tell it of every page of the model's, as it is now */
	| { readonly op: "models" }
	| { readonly op: "navigate"; readonly tab: string; readonly url: string }
	| { readonly op: "bounds"; readonly tab: string; readonly rect: Rect }
	| { readonly op: "close" | "front" | "back" | "outside"; readonly tab: string }
	/** a terminal of a deleted conversation: its delete asked already, so it ends with no question */
	| { readonly op: "end"; readonly tab: string }
	/** the person takes a model's page, or gives it back (live.ts) */
	| { readonly op: "take" | "give"; readonly tab: string }
	/** the person's comments on a page (annotate.ts): the element at a point of the hole, kept once picked; where those are now; a wheel; a picture */
	| { readonly op: "point"; readonly tab: string; readonly x: number; readonly y: number; readonly keep: boolean }
	| { readonly op: "pins"; readonly tab: string; readonly ids: readonly string[] }
	| { readonly op: "wheel"; readonly tab: string; readonly x: number; readonly y: number; readonly dx: number; readonly dy: number }
	| { readonly op: "picture"; readonly tab: string }
	/** a terminal (ADR-0068): a new one in `cwd` for the conversation `work`; the living ones, after a reload; it goes, asking when something runs */
	| { readonly op: "term"; readonly cwd: string; readonly work: string }
	| { readonly op: "terms" }
	/** the person takes an app back from the model's `computer` tool in a conversation: its grant and pages end at once */
	| { readonly op: "revoke-app"; readonly work: string; readonly bundle: string }
	/** the person's answer to an app's one question (Allow in this conversation: use; Look only: look), sent just before the yes; the
	 *  picture card's Show; the note's Turn on, which opens the permission guide */
	| { readonly op: "computer-level"; readonly work: string; readonly call: string; readonly level: "look" | "use" }
	| { readonly op: "computer-show"; readonly work: string; readonly page: string }
	| { readonly op: "computer-setup" }
	/** beside the app: the window's key (both ways), the strip's keys (the bar's), and the page the strip shows ("" for none) */
	| { readonly op: "beside" }
	| { readonly op: "computer-press"; readonly work: string; readonly page: string; readonly press: "stop" | "take" | "give" }
	| { readonly op: "computer-strip"; readonly work: string; readonly page: string }
	/** Settings: what is on and allowed now; the switch, which takes effect at the next start */
	| { readonly op: "computer-settings" }
	| { readonly op: "computer-switch"; readonly on: boolean }
	/** the panel's colours, from kiso's tokens, for the terminals */
	| { readonly op: "theme"; readonly dark: boolean; readonly ground: string; readonly ink: string; readonly mute: string; readonly line: string };

export type Go = "back" | "forward" | "reload" | "stop";
const GO: ReadonlySet<string> = new Set(["back", "forward", "reload", "stop"]);

/** What the page hears of its tab. */
export type TabEvent =
	| { readonly type: "navigated"; readonly tab: string; readonly url: string; readonly title: string; readonly canBack: boolean; readonly canForward: boolean }
	| { readonly type: "loading"; readonly tab: string; readonly loading: boolean }
	| { readonly type: "failed"; readonly tab: string; readonly url: string; readonly reason: string }
	| { readonly type: "closed"; readonly tab: string; readonly reason: string }
	/** a terminal's: what runs in front of its shell (empty when nothing), or a link in it to open in the Browser tab */
	| { readonly type: "term"; readonly tab: string; readonly running: string }
	| { readonly type: "term-link"; readonly tab: string; readonly url: string }
	/** a model's page, as the person sees it live: whose it is, who has it, its steps, and where its last action was, in the page's pixels */
	/** the model's `computer` steps of a conversation, for their cards (computer/use.ts) */
	| { readonly type: "computer"; readonly work: string; readonly named: readonly ComputerNamed[]; readonly gone?: "accessibility" | "screenRecording"; readonly icons?: Readonly<Record<string, string>>; readonly held?: Readonly<Record<string, "agent" | "human">>; readonly stops?: number; readonly apps?: Readonly<Record<string, string>> }
	/** Kiso's window went beside an app or back (src/beside.ts); `small`: the display has no room for it */
	| { readonly type: "beside"; readonly on: boolean; readonly why?: "small" }
	| { readonly type: "model"; readonly tab: string; readonly work: string; readonly url: string; readonly title: string; readonly holder: "agent" | "transferring" | "human"; readonly step: number; readonly width: number; readonly pointer: { readonly x: number; readonly y: number; readonly act: string; readonly key?: string; readonly name?: string } | null; readonly named: readonly Named[]; readonly handed: number; readonly waits?: true };

/** Far more than any screen, in the page's own pixels. */
const MAX_SIDE = 16_384;
const MAX_URL = 8_192;
const TAB_ID = /^t[0-9a-f]{16}$/;

const KEYS: Readonly<Record<Call["op"], readonly string[]>> = {
	open: ["op", "url"],
	output: ["op", "url", "key"],
	go: ["op", "tab", "to"],
	lift: ["op", "on"],
	models: ["op"],
	outside: ["op", "tab"],
	navigate: ["op", "tab", "url"],
	bounds: ["op", "tab", "rect"],
	close: ["op", "tab"],
	end: ["op", "tab"],
	front: ["op", "tab"],
	back: ["op", "tab"],
	take: ["op", "tab"],
	give: ["op", "tab"],
	point: ["op", "tab", "x", "y", "keep"],
	pins: ["op", "tab", "ids"],
	wheel: ["op", "tab", "x", "y", "dx", "dy"],
	picture: ["op", "tab"],
	term: ["op", "cwd", "work"],
	terms: ["op"],
	"revoke-app": ["op", "work", "bundle"],
	"computer-level": ["op", "work", "call", "level"],
	"computer-show": ["op", "work", "page"],
	"computer-setup": ["op"],
	beside: ["op"],
	"computer-press": ["op", "work", "page", "press"],
	"computer-strip": ["op", "work", "page"],
	"computer-settings": ["op"],
	"computer-switch": ["op", "on"],
	theme: ["op", "dark", "ground", "ink", "mute", "line"],
};

/** what kiso's page may do with a model's page: show it where its tab is, take it or give it back, and comment on it (once taken: annotate.ts) */
const MODEL_OPS: ReadonlySet<string> = new Set(["bounds", "front", "back", "take", "give", "point", "pins", "wheel", "picture"]);
/** and with a terminal: show it where its tab is, and close it */
const TERM_OPS: ReadonlySet<string> = new Set(["bounds", "front", "back", "close", "end"]);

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
	if (op === "output" && (!/^http:\/\/(127\.0\.0\.1|localhost):\d+\//i.test(payload["url"] as string) || typeof payload["key"] !== "string" || payload["key"].length > 256)) return null;
	if (op === "go" && (typeof payload["to"] !== "string" || !GO.has(payload["to"]))) return null;
	if ((op === "lift" || op === "computer-switch") && typeof payload["on"] !== "boolean") return null;
	if (op === "theme" && !(typeof payload["dark"] === "boolean" && ["ground", "ink", "mute", "line"].every((k) => typeof payload[k] === "string" && /^#[0-9a-f]{6}$/i.test(payload[k] as string)))) return null;
	if (op === "revoke-app" && !(typeof payload["work"] === "string" && payload["work"].length <= 512 && typeof payload["bundle"] === "string" && /^[\w.-]{1,255}$/.test(payload["bundle"]))) return null;
	if (op === "computer-level" && !(typeof payload["work"] === "string" && payload["work"].length <= 512 && typeof payload["call"] === "string" && payload["call"].length <= 256 && (payload["level"] === "look" || payload["level"] === "use"))) return null;
	if ((op === "computer-press" || op === "computer-strip") && !(typeof payload["work"] === "string" && payload["work"].length <= 512 && typeof payload["page"] === "string" && (op === "computer-strip" ? /^(a\d{1,9})?$/ : /^a\d{1,9}$/).test(payload["page"]) && (op === "computer-strip" || ["stop", "take", "give"].includes(payload["press"] as string)))) return null;
	if (op === "computer-show" && !(typeof payload["work"] === "string" && payload["work"].length <= 512 && typeof payload["page"] === "string" && /^a\d{1,9}$/.test(payload["page"]))) return null;
	if (op === "term" && !(typeof payload["cwd"] === "string" && payload["cwd"].startsWith("/") && payload["cwd"].length <= 4_096 && typeof payload["work"] === "string" && payload["work"].length <= 512)) return null;
	if ((op === "point" || op === "wheel") && !(side(payload["x"], -MAX_SIDE) && side(payload["y"], -MAX_SIDE) && (op === "point" ? typeof payload["keep"] === "boolean" : side(payload["dx"], -MAX_SIDE) && side(payload["dy"], -MAX_SIDE)))) return null;
	if (op === "pins" && !(Array.isArray(payload["ids"]) && payload["ids"].length <= 50 && payload["ids"].every((id) => typeof id === "string" && /^c\d{1,9}$/.test(id)))) return null;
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

export type Owner = "person" | "output" | "model" | "terminal";

/**
 * The four checks, then the tab: `ownerOf` is main's registry, and only a tab it made for kiso's page (the person's, or an output's)
 * may be named, or a model's page to be shown, taken and given back, and nothing else. A tab id the page invents is refused.
 */
export function admit(from: Sender, payload: unknown, ownerOf: (tab: string) => Owner | undefined): Admitted {
	if (from.sender !== from.mainUi || from.mainUi === undefined) return { ok: false, reason: "not kiso's page" };
	if (from.frame === null || from.frame !== from.mainFrame) return { ok: false, reason: "not the page's main frame" };
	if (from.hostOrigin === undefined || from.frameOrigin !== from.hostOrigin) return { ok: false, reason: "not the host's origin" };
	const call = parseCall(payload);
	if (call === null) return { ok: false, reason: "not a valid call" };
	if ("tab" in call) {
		const owner = ownerOf(call.tab);
		if (owner === undefined) return { ok: false, reason: "no such tab" };
		if (owner === "terminal" ? !TERM_OPS.has(call.op) : owner === "model" ? !MODEL_OPS.has(call.op) : call.op === "take" || call.op === "give") return { ok: false, reason: owner === "terminal" ? "not a terminal's call" : owner === "model" ? "not the person's tab" : "not the model's tab" };
		if (owner === "output" && (call.op === "navigate" || call.op === "outside")) return { ok: false, reason: "an output stays on its page" };
	}
	return { ok: true, call };
}
