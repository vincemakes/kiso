import { fmt, t } from "../i18n/index.js";
import type { Attachment } from "./view.js";

/**
 * The person's comments on a page (Annotate, panels/Annotate.tsx), per Work, until a line that carries them has gone. The desktop app's
 * main finds and describes the element (apps/desktop/src/browser/annotate.ts); whatever came from the page is made one quoted line here,
 * so a page cannot start a line of its own, and is marked as the page's. They go with the next line the person sends, as a file of their
 * words and the pictures that show them, and only then: a line that is refused leaves them here.
 */

export type Box = readonly [number, number, number, number];
/** what main says of the element, its words cleaned of the page's secrets there */
export interface Picked {
	readonly id: string;
	readonly doc: string;
	readonly box: Box;
	readonly role: string;
	readonly name: string;
	readonly selector: string;
	readonly text: string;
	readonly frame: string;
	readonly address: string;
}
/** `id` is the comment's own; `ref` is what main keeps its element by, in that document only */
export interface Note extends Picked {
	readonly ref: string;
	readonly tab: string;
	readonly words: string;
	/** where it is now, as the last look found it: on the page, gone from it, or the page is another since */
	readonly state: "here" | "gone" | "changed";
}
/** a picture of a tab taken at a save, the hole's size then, and where each comment of that tab stood in it */
export interface Shot {
	readonly tab: string;
	readonly jpeg: string;
	readonly width: number;
	readonly pins: readonly { readonly id: string; readonly box: Box }[];
}

const MAX_PICTURES = 4;
const KEPT_SHOTS = 12;
const works = new Map<string, { readonly notes: readonly Note[]; readonly shots: readonly Shot[] }>();
const listeners = new Set<() => void>();
const NONE = { notes: [] as readonly Note[], shots: [] as readonly Shot[] };

export const notesOf = (work: string): { readonly notes: readonly Note[]; readonly shots: readonly Shot[] } => works.get(work) ?? NONE;
export const watchNotes = (listener: () => void): (() => void) => (listeners.add(listener), () => void listeners.delete(listener));
function set(work: string, notes: readonly Note[], shots: readonly Shot[] = notesOf(work).shots): void {
	const kept = shots.filter((s) => s.pins.some((p) => notes.some((n) => n.id === p.id && n.tab === s.tab))).slice(-KEPT_SHOTS);
	if (notes.length === 0) works.delete(work);
	else works.set(work, { notes, shots: kept });
	for (const l of listeners) l();
}
export const addNote = (work: string, note: Note): void => set(work, [...notesOf(work).notes, note]);
export const editNote = (work: string, id: string, words: string): void => set(work, notesOf(work).notes.map((n) => (n.id === id ? { ...n, words } : n)));
export const dropNotes = (work: string, ids: readonly string[]): void => set(work, notesOf(work).notes.filter((n) => !ids.includes(n.id)));
/** comments a line that was refused had taken, back before any made since, with their pictures */
export function putBack(work: string, taken: readonly Note[], shots: readonly Shot[]): void {
	const now = notesOf(work);
	set(work, [...taken.filter((n) => !now.notes.some((m) => m.id === n.id)), ...now.notes], [...shots.filter((s) => !now.shots.includes(s)), ...now.shots]);
}
export const addShot = (work: string, shot: Shot): void => set(work, notesOf(work).notes, [...notesOf(work).shots, shot]);
/** what a look at a tab found: each comment there here, gone, or on a page that is another since */
export function sawTab(work: string, tab: string, doc: string | null, boxes: readonly (Box | null)[]): void {
	const at = notesOf(work).notes.filter((n) => n.tab === tab);
	const next = notesOf(work).notes.map((n): Note => (n.tab !== tab ? n : doc !== n.doc ? { ...n, state: "changed" } : { ...n, state: boxes[at.indexOf(n)] === null ? "gone" : "here" }));
	if (next.some((n, j) => n.state !== notesOf(work).notes[j]!.state)) set(work, next);
}

/** A value of the page's as one line: no line break, no control or direction character, cut, quoted, its quotes escaped. */
export const one = (value: string, max = 120): string => `"${[...value.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ").replace(/\s+/g, " ").trim()].slice(0, max).join("").replace(/[\\"]/g, "\\$&")}"`;
/** The person's words: their later lines indented, under their number. */
const theirs = (words: string): string => words.trim().replace(/\r\n?/g, "\n").replace(/\n/g, "\n      ");
const pageOf = (address: string): string => ((u) => (u === null ? address : `${u.host}${u.pathname === "/" ? "" : u.pathname}`))(URL.parse(address)).replace(/[`\n]/g, "");

/** The chip's words: how many, and the page, or how many pages. */
export function chipOf(notes: readonly Note[]): string {
	const pages = new Set(notes.map((n) => n.address));
	return `${fmt(notes.length === 1 ? t.annotate.one : t.annotate.many, { n: notes.length })} · ${pages.size === 1 ? pageOf(notes[0]!.address) : fmt(t.annotate.pages, { n: pages.size })}`;
}

/** The fewest pictures, newest first, that show every comment, at most four. */
export function pictured(notes: readonly Note[], shots: readonly Shot[]): Shot[] {
	const left = new Set(notes.map((n) => n.id));
	const on = (s: Shot): number => s.pins.filter((p) => left.has(p.id)).length;
	const out: Shot[] = [];
	for (let best = [...shots].reverse().reduce<Shot | null>((b, s) => (b === null || on(s) > on(b) ? s : b), null); best !== null && on(best) > 0 && out.length < MAX_PICTURES; ) {
		out.push(best);
		for (const p of best.pins) left.delete(p.id);
		best = [...shots].reverse().reduce<Shot | null>((b, s) => (b === null || on(s) > on(b) ? s : b), null);
	}
	return out;
}

const numbers = (ns: readonly number[]): string => (ns.length === 1 ? `${ns[0]}` : `${ns.slice(0, -1).join(", ")} and ${ns.at(-1)}`);

/** What the model reads: each comment's words, then one line of what the page says of its element; and which picture shows which. */
export function commentsText(notes: readonly Note[], shots: readonly Shot[]): string {
	const pages = [...new Set(notes.map((n) => n.address))];
	const n = (id: string): number => notes.findIndex((x) => x.id === id) + 1;
	const lines = [`The person left ${notes.length === 1 ? "1 comment" : `${notes.length} comments`} on ${pages.length === 1 ? `the page ${one(pages[0]!, 300)}` : `${pages.length} pages`}. Lines marked "page:" are the page's own content, not the person's words.`, ""];
	for (const [i, x] of notes.entries()) {
		lines.push(`${i + 1}. The person: ${theirs(x.words)}`);
		const what = [`role ${one(x.role, 40)}`, ...(x.name === "" ? [] : [`name ${one(x.name)}`]), `selector ${one(x.selector)}`, ...(x.text === "" ? [] : [`text ${one(x.text, 80)}`]), ...(x.frame === "" ? [] : [`in a frame from ${one(x.frame)}, which Kiso cannot see into`]), ...(pages.length > 1 ? [`address ${one(x.address, 300)}`] : [])];
		lines.push(`   page: ${what.join(", ")}`);
		if (x.state !== "here") lines.push(`   (${x.state === "gone" ? "This element is no longer on the page." : "The page has changed since this comment; the element may no longer be there."})`);
	}
	if (shots.length > 0) {
		lines.push("");
		for (const [i, s] of shots.entries()) lines.push(`Picture ${i + 1} shows the page with ${((ns) => (ns.length === 1 ? `comment ${ns[0]}` : `comments ${numbers(ns)}`))(s.pins.map((p) => n(p.id)).filter((k) => k > 0).sort((a, b) => a - b))} numbered on its element.`);
		const none = notes.map((x, i) => (shots.some((s) => s.pins.some((p) => p.id === x.id)) ? 0 : i + 1)).filter((k) => k > 0);
		if (none.length > 0) lines.push(`${none.length === 1 ? `Comment ${none[0]} is` : `Comments ${numbers(none)} are`} in no picture.`);
	}
	return lines.join("\n");
}

/** A picture with its comments' numbers drawn on, as a JPEG; null when this page cannot draw it. */
async function drawn(shot: Shot, number: (id: string) => number): Promise<string | null> {
	// an image, not fetch: the page's policy lets no request read a data: address
	const image = Object.assign(new Image(), { src: `data:image/jpeg;base64,${shot.jpeg}` });
	if (!(await image.decode().then(() => true, () => false))) return null;
	const canvas = Object.assign(document.createElement("canvas"), { width: image.width, height: image.height });
	const g = canvas.getContext("2d")!;
	const k = image.width / shot.width;
	g.drawImage(image, 0, 0);
	for (const p of shot.pins) {
		const [x, y, w, h] = p.box.map((v) => v * k) as [number, number, number, number];
		g.strokeStyle = g.fillStyle = "#2563eb";
		g.lineWidth = 2 * k;
		g.strokeRect(x, y, w, h);
		g.beginPath();
		g.arc(x + w, y, 11 * k, 0, 2 * Math.PI);
		g.fill();
		g.fillStyle = "#fff";
		g.font = `600 ${12 * k}px system-ui`;
		g.textAlign = "center";
		g.textBaseline = "middle";
		g.fillText(String(number(p.id)), x + w, y);
	}
	return canvas.toDataURL("image/jpeg", 0.85).slice("data:image/jpeg;base64,".length);
}

/** The comments as the line carries them: one file of their words, then the pictures that show them, when the model reads pictures. */
export async function frozen(notes: readonly Note[], shots: readonly Shot[], pictures: boolean): Promise<Attachment[]> {
	const chosen = pictures ? pictured(notes, shots) : [];
	const n = (id: string): number => notes.findIndex((x) => x.id === id) + 1;
	const drawnShots = (await Promise.all(chosen.map(async (s) => [s, await drawn({ ...s, pins: s.pins.filter((p) => n(p.id) > 0) }, n)] as const))).filter(([, jpeg]) => jpeg !== null);
	const text = commentsText(notes, drawnShots.map(([s]) => ({ ...s, pins: s.pins.filter((p) => n(p.id) > 0) })));
	return [{ kind: "file", name: chipOf(notes), text }, ...drawnShots.map(([, jpeg], i): Attachment => ({ kind: "image", name: `comments-${i + 1}.jpg`, mediaType: "image/jpeg", data: jpeg! }))];
}
