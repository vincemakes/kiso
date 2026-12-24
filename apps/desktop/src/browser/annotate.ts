import type { WebContents } from "electron";
import type { Call } from "./calls.js";
import { cleaner, keptAddress } from "./redact.js";
import { inTime, READ_FIELDS, secretsIn } from "./script.js";
import type { Tab } from "./tabs.js";

/**
 * The person's comments on a page (Annotate): which element is under their pointer, where the elements they commented on are now, and a
 * picture. Kiso's page draws all of it over the view, lifted (siteview.ts); nothing is put in the page. What finds the elements runs in
 * a world of Kiso's own, where the page's script has no handle on what it keeps and nothing the page changed is met. A field's value is
 * never read, nor any text of what can be typed in; what is read is cleaned here, as the browser tool cleans a page's words, and made
 * one line and quoted by kiso's page (state/comments.ts). A page that does not answer within a second answers nothing.
 */

const WORLD = 4_317;
const ANSWER_MS = 1_000;
const MAX_TEXT = 200;

/** what the world keeps: its document's mark (a new document has none, so a reload is seen), and each picked element by its id */
const KEPT = `(globalThis.kept ??= { doc: Math.random().toString(36).slice(2), els: new Map(), n: 0 })`;
/** an element's box in the top document's pixels, through the same-origin frames it stands in */
const BOX = `(e) => { const r = e.getBoundingClientRect(); let x = r.left, y = r.top; for (let w = e.ownerDocument.defaultView; w?.frameElement; w = w.parent) { const f = w.frameElement.getBoundingClientRect(); x += f.left + w.frameElement.clientLeft; y += f.top + w.frameElement.clientTop; } return [x, y, r.width, r.height]; }`;
const ROLES = `{ A: "link", BUTTON: "button", INPUT: "textbox", TEXTAREA: "textbox", SELECT: "combobox", IMG: "img", H1: "heading", H2: "heading", H3: "heading", H4: "heading", NAV: "navigation", FORM: "form", UL: "list", OL: "list", LI: "listitem", TABLE: "table", LABEL: "label", P: "paragraph", IFRAME: "frame" }`;
/** the element at a point, into same-origin frames (a cross-origin frame is the frame itself, and its origin); only its box while the
 *  pointer moves, and kept and described once it is picked */
const PICK = (x: number, y: number, keep: boolean): string => `(() => {
	const kept = ${KEPT}, box = ${BOX}, roles = ${ROLES};
	let d = document, x = ${x}, y = ${y}, e = null, frame = "";
	for (;;) {
		e = d.elementFromPoint(x, y);
		if (e?.tagName !== "IFRAME" && e?.tagName !== "FRAME") break;
		let inner = null;
		try { inner = e.contentDocument; } catch {}
		if (inner === null) { try { frame = new URL(e.src, location.href).origin; } catch { frame = "an unknown origin"; } break; }
		const r = e.getBoundingClientRect();
		[d, x, y] = [inner, x - r.left - e.clientLeft, y - r.top - e.clientTop];
	}
	if (e === null || !${keep}) return e === null ? null : { box: box(e) };
	// what can be typed in, or holds or stands in what can: its role and name only
	const typed = e.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(e.tagName) || e.querySelector("[contenteditable]:not([contenteditable=false]), input, textarea, select") !== null;
	const type = e.tagName === "INPUT" ? e.type : "";
	const role = e.getAttribute("role") || ({ checkbox: "checkbox", radio: "radio", range: "slider", submit: "button", button: "button", reset: "button" })[type] || roles[e.tagName] || e.tagName.toLowerCase();
	const name = e.getAttribute("aria-label") || [...(e.labels ?? [])].map((l) => l.innerText).join(" ") || e.getAttribute("alt") || e.getAttribute("title") || e.getAttribute("placeholder") || (/^(submit|button|reset)$/.test(type) ? e.value : "");
	const path = [];
	for (let n = e; n?.nodeType === 1 && path.length < 4; n = n.parentElement) {
		if (n.id) { path.unshift("#" + CSS.escape(n.id)); break; }
		let i = 1;
		for (let m = n.previousElementSibling; m; m = m.previousElementSibling) if (m.tagName === n.tagName) i++;
		path.unshift(n.tagName.toLowerCase() + (i > 1 ? ":nth-of-type(" + i + ")" : ""));
	}
	const id = "c" + ++kept.n;
	kept.els.set(id, new WeakRef(e));
	return { id, doc: kept.doc, box: box(e), role, name, selector: path.join(" > "), text: typed ? "" : (e.innerText ?? "").slice(0, ${MAX_TEXT} * 2), frame };
})()`;
const PINS = (ids: readonly string[]): string => `(() => { const kept = ${KEPT}, box = ${BOX}; return { doc: kept.doc, boxes: ${JSON.stringify(ids)}.map((id) => { const e = kept.els.get(id)?.deref(); return e?.isConnected ? box(e) : null; }) }; })()`;

type Box = readonly [number, number, number, number];
/** what the page says of the element, cleaned, and the address it was picked at */
export type Picked = { readonly id: string; readonly doc: string; readonly box: Box } & Readonly<Record<"role" | "name" | "selector" | "text" | "frame" | "address", string>>;

const ask = <T>(page: WebContents, code: string): Promise<T | null> => (page.isDestroyed() ? Promise.resolve(null) : inTime(page.executeJavaScriptInIsolatedWorld(WORLD, [{ code }]) as Promise<T>, ANSWER_MS).catch(() => null));
/** `f`: the hole's pixels per page pixel (the site's zoom, or a model's drawn scale, over kiso's page's zoom) */
const scaled = (box: Box | null, f: number): Box | null => (box === null ? null : [box[0] * f, box[1] * f, box[2] * f, box[3] * f]);

/** The element at a point of the hole: its box only, or (`keep`) kept and described, its words cleaned of what the page's secret fields
 *  hold, and the address cleaned too. */
export async function pick(page: WebContents, f: number, x: number, y: number, keep: boolean): Promise<Picked | { readonly box: Box } | null> {
	const found = await ask<Picked>(page, PICK(x / f, y / f, keep));
	if (found === null || !keep) return found === null ? null : { box: scaled(found.box, f)! };
	// with the page's secrets unread, nothing of its words can be cleaned: its role and selector alone go
	const fields = await ask<[string, string, string, string][]>(page, READ_FIELDS);
	const clean = cleaner(secretsIn(fields ?? []));
	const [name, text] = fields === null ? ["", ""] : [clean(found.name), clean(found.text.replace(/\s+/g, " ").trim()).slice(0, MAX_TEXT)];
	return { ...found, box: scaled(found.box, f)!, role: clean(found.role), name, selector: clean(found.selector), text, frame: clean(found.frame), address: clean(keptAddress(page.getURL())) };
}

/** Where the picked elements are now, null for one that is gone; and the document's mark. */
export async function pins(page: WebContents, f: number, ids: readonly string[]): Promise<{ readonly doc: string; readonly boxes: readonly (Box | null)[] } | null> {
	const found = await ask<{ doc: string; boxes: (Box | null)[] }>(page, PINS(ids));
	return found === null ? null : { doc: found.doc, boxes: found.boxes.map((b) => scaled(b, f)) };
}

/** A wheel over the hole, to the page under it, at the place the person sees (`zoom`: kiso's page's). */
export const wheel = (page: WebContents, zoom: number, x: number, y: number, dx: number, dy: number): void => void (page.isDestroyed() || page.sendInputEvent({ type: "mouseWheel", x: Math.round(x * zoom), y: Math.round(y * zoom), deltaX: -dx, deltaY: -dy }));

/** What the person sees of the page, as a JPEG at most 1,600 pixels wide. */
export async function picture(page: WebContents): Promise<{ readonly jpeg: string } | null> {
	const image = await inTime(page.capturePage(), ANSWER_MS * 3).catch(() => null);
	if (image === null || image.isEmpty()) return null;
	const sized = image.getSize().width > 1_600 ? image.resize({ width: 1_600 }) : image;
	return { jpeg: sized.toJPEG(80).toString("base64") };
}

/** One of the comments' calls (bridge.ts), on a tab of the person's or an output's, or on a model's page the person has taken. */
export async function annotate(tab: Tab | undefined, zoom: number, call: Extract<Call, { op: "point" | "pins" | "wheel" | "picture" }>): Promise<unknown> {
	if (tab === undefined || (tab.owner === "model" && tab.lease.holder !== "human")) return { error: "Kiso is using this page" };
	const page = tab.view.webContents;
	const f = (tab.owner === "model" ? tab.size.scale : page.getZoomFactor()) / zoom;
	if (call.op === "point") return (await pick(page, f, call.x, call.y, call.keep)) ?? { error: "no answer" };
	if (call.op === "pins") return (await pins(page, f, call.ids)) ?? { error: "no answer" };
	if (call.op === "wheel") return wheel(page, zoom, call.x, call.y, call.dx, call.dy), {};
	return (await picture(page)) ?? { error: "no picture" };
}
