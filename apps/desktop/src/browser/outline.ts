/**
 * A page as text, from the debugger's accessibility tree: headings, text, links, buttons and fields with their states, in the page's
 * order. The whole page, not only what the picture shows. Pure (scripts/checks/outline.mjs).
 */
import { HIDDEN, kept, type Clean } from "./redact.js";

interface Value {
	readonly value?: unknown;
}
export interface AxNode {
	readonly nodeId: string;
	readonly ignored?: boolean;
	readonly role?: Value;
	readonly name?: Value;
	readonly value?: Value;
	readonly properties?: readonly { readonly name: string; readonly value: Value }[];
	readonly parentId?: string;
	readonly childIds?: readonly string[];
	readonly backendDOMNodeId?: number;
}

/** An entry that can be acted on, as the outline named it: `e` and the debugger's node id. Kept with the snapshot (acts.ts). */
export interface Target {
	readonly role: string;
	readonly name: string;
	/** a clickable's words, as `clickables` gave them: an act reads them again (`clickText`), as it reads a name */
	readonly text?: string;
}

export const MAX_ENTRIES = 400;
const MAX_TEXT = 300;
/** a text to read is given whole up to MAX_LONG characters; what goes past MAX_TEXT shares MORE bytes for each outline */
const MAX_LONG = 4_000;
const MORE = 8_192;
/** roles that are an entry by themselves; whatever else can take the focus and has a name is one too */
const NAMED = new Set(["heading", "link", "button", "textbox", "searchbox", "checkbox", "radio", "switch", "combobox", "listbox", "option", "menuitem", "menuitemcheckbox", "menuitemradio", "tab", "slider", "spinbutton", "progressbar", "meter", "image", "img", "Iframe", "dialog", "alertdialog", "Date", "DateTime", "InputTime", "ColorWell", "DisclosureTriangle", "Video", "Audio"]);
/** parts of a line of text, not lines of their own */
const INLINE = new Set(["strong", "emphasis", "mark", "code", "superscript", "subscript", "deletion", "insertion", "time", "Abbr", "LabelText"]);
/** its children's text is its value, or the choices are entries already */
const FIELDS = new Set(["textbox", "searchbox", "spinbutton"]);
/** and these hold what a person typed or chose */
const HOLDERS = new Set([...FIELDS, "combobox"]);
const PAGE = new Set(["RootWebArea", "WebArea"]);
/** what is only read, never a target */
const SEEN = new Set(["heading", "image", "img", "Iframe", "dialog", "alertdialog", "progressbar", "meter", "Video", "Audio"]);

export const text = (value: Value | undefined): string => (value?.value === undefined || value.value === null ? "" : kept(String(value.value)).replace(/\s+/g, " ").trim());
const cut = (s: string): string => (s.length > MAX_TEXT ? `${s.slice(0, MAX_TEXT)}…` : s);
/** A line that is gone from the page, in short: what it said was read before. */
export const brief = cut;

/** A text to read, whole while `room` bytes last, and what is left of them. Cut, it says how much of it is shown: on an outside page
 *  there is no other way to the rest, and a model that could not read an answer asks for it by doing the step again (finding W8). */
function long(s: string, room: number): { readonly shown: string; readonly room: number } {
	if (s.length <= MAX_TEXT) return { shown: s, room };
	const all = Buffer.from(s.slice(0, MAX_LONG));
	const given = Buffer.byteLength(s.slice(0, MAX_TEXT)) + room;
	const kept = all.length <= given ? s.slice(0, MAX_LONG).replace(/[\uD800-\uDBFF]$/, "") : all.subarray(0, given).toString().replace(/\uFFFD+$/, "");
	return { shown: kept.length < s.length ? `${kept}… (cut: ${kept.length} of ${s.length} characters shown)` : kept, room: Math.max(0, given - all.length) };
}

/** In words: "checked", "disabled", "expanded". What is not said does not hold, but for a box or a disclosure, which say both. */
function states(node: AxNode): string[] {
	const has = new Map((node.properties ?? []).map((p) => [p.name, p.value.value]));
	const out: string[] = [];
	const checked = has.get("checked") ?? has.get("pressed");
	if (checked !== undefined) out.push(checked === "mixed" ? "partly on" : checked === true || checked === "true" ? "on" : "off");
	if (has.has("expanded")) out.push(has.get("expanded") === true ? "open" : "closed");
	for (const name of ["disabled", "readonly", "required", "selected", "focused"]) if (has.get(name) === true) out.push(name);
	const invalid = has.get("invalid");
	if (invalid !== undefined && invalid !== false && invalid !== "false") out.push("invalid");
	return out;
}

/** A line before the outline's window is chosen: text, whose room is given only when it is shown, or an entry, whose id only when it
 *  is. `at`: the debugger's node it starts at, where a later look may begin. */
type Line = { readonly at?: number; readonly said?: string; readonly line?: string; readonly ref?: number; readonly target?: Target };

/** The lines, at most MAX_ENTRIES from the entry `from` (the top when not given, or when it is gone), how many follow them, and the node
 *  the next look begins at (`next`). `clean` takes the secrets out, before anything is cut; `secret`: whether a field's value is one,
 *  whatever it looks like; `clickable`: what a person can click that has no role, with its text (`clickables`). `entries`: what can be
 *  acted on, on the whole page. */
export function outlineOf(nodes: readonly AxNode[], clean: Clean, secret: (name: string, value: string) => boolean, { from, clickable = new Map() }: { readonly from?: number; readonly clickable?: ReadonlyMap<number, string> } = {}): { readonly lines: readonly string[]; readonly left: number; readonly next?: number; readonly gone: boolean; readonly targets: ReadonlyMap<number, Target>; readonly entries: ReadonlySet<number> } {
	const byId = new Map(nodes.map((n) => [n.nodeId, n]));
	const all: Line[] = [];
	/** the last line when it is text, and the block it stands in: the pieces of one line are joined */
	let open: { block: string; said: string; at?: number } | undefined;
	const flush = (): void => void (open !== undefined && all.push({ said: open.said, ...(open.at !== undefined ? { at: open.at } : {}) }), (open = undefined));
	// a stack, not a call for each level: a page may be nested deeper than calls may
	const stack = nodes.filter((n) => n.parentId === undefined || !byId.has(n.parentId)).map((node) => ({ node, block: node.nodeId, named: false, framed: false })).reverse();
	const seen = new Set<string>();
	for (let at = stack.pop(); at !== undefined; at = stack.pop()) {
		const { node } = at;
		if (seen.has(node.nodeId)) continue;
		seen.add(node.nodeId);
		const role = text(node.role);
		const name = text(node.name);
		const id = node.backendDOMNodeId;
		let { block, named } = at;
		// what is in a frame is read, never acted on: Kiso acts in the page's own document only
		const framed = at.framed || role === "Iframe" || (role === "RootWebArea" && byId.has(node.parentId ?? ""));
		const clicks = id !== undefined && !framed ? clickable.get(id) : undefined;
		if (node.ignored !== true || clicks !== undefined) {
			if (role === "StaticText") {
				if (!named && name !== "") {
					if (open !== undefined && open.block === block && open.said.length + name.length < MAX_TEXT) open.said += ` ${name}`;
					else {
						flush();
						open = { block, said: name, ...(id !== undefined ? { at: id } : {}) };
					}
				}
				continue;
			}
			const focusable = node.properties?.some((p) => p.name === "focusable" && p.value.value === true) === true;
			if (NAMED.has(role) || (focusable && name !== "" && !PAGE.has(role)) || clicks !== undefined) {
				flush();
				const level = node.properties?.find((p) => p.name === "level")?.value.value;
				const value = text(node.value);
				const shown = value !== "" && HOLDERS.has(role) && secret(name, value) ? HIDDEN : `"${cut(clean(value))}"`;
				const is = states(node);
				const ref = id !== undefined && !SEEN.has(role) && !framed ? id : undefined;
				// one with no role is named by its text, which is still read below it
				const said = clicks !== undefined && !NAMED.has(role) && name === "" ? `clickable "${cut(clean(clicks))}"` : `${role}${role === "heading" && level !== undefined ? ` ${String(level)}` : ""}${name === "" ? " (no name)" : ` "${cut(clean(name))}"`}`;
				all.push({ line: `${said}${value === "" ? "" : ` = ${shown}`}${is.length > 0 ? ` (${is.join(", ")})` : ""}`, ...(id !== undefined ? { at: id } : {}), ...(ref !== undefined ? { ref, target: { role, name, ...(clicks !== undefined ? { text: clicks } : {}) } } : {}) });
				if (FIELDS.has(role)) continue;
				named = name !== "" && role !== "dialog" && role !== "alertdialog";
			}
			if (!INLINE.has(role)) block = node.nodeId;
		}
		for (const child of [...(node.childIds ?? [])].reverse()) {
			const next = byId.get(child);
			if (next !== undefined) stack.push({ node: next, block, named, framed });
		}
	}
	flush();
	const found = from === undefined ? 0 : all.findIndex((l) => l.at === from);
	const start = Math.max(0, found), end = start + MAX_ENTRIES;
	const targets = new Map<number, Target>();
	let room = MORE;
	const lines = all.slice(start, end).map((l) => {
		if (l.said === undefined) return (l.ref !== undefined && targets.set(l.ref, l.target!), `${l.ref === undefined ? "" : `[e${l.ref}] `}${l.line!}`);
		const read = long(clean(l.said), room);
		room = read.room;
		return `text: ${read.shown}`;
	});
	// where the next look begins: the first line left out, or the nearest before it that a node starts
	const next = end >= all.length ? undefined : (all.slice(start + 1, end + 1).reverse().find((l) => l.at !== undefined) ?? all.slice(end).find((l) => l.at !== undefined))?.at;
	return { lines, left: Math.max(0, all.length - end), ...(next !== undefined ? { next } : {}), gone: from !== undefined && found < 0, targets, entries: new Set(all.flatMap((l) => (l.ref !== undefined ? [l.ref] : []))) };
}

/** The debugger's DOM snapshot (`DOMSnapshot.captureSnapshot` with the cursor style), as much of it as `clickables` reads. */
export interface DomSnapshot {
	readonly strings: readonly string[];
	readonly documents: readonly { readonly nodes: { readonly parentIndex: readonly number[]; readonly nodeType: readonly number[]; readonly nodeName: readonly number[]; readonly nodeValue: readonly number[]; readonly backendNodeId: readonly number[]; readonly isClickable?: { readonly index: readonly number[] } }; readonly layout: { readonly nodeIndex: readonly number[]; readonly styles: readonly (readonly number[])[] } }[];
}
/** what is an entry by its own kind, or whose text is no one's name */
const NOT_CLICKABLE = /^(HTML|BODY|A|BUTTON|INPUT|SELECT|TEXTAREA|SUMMARY|OPTION|LABEL)$/;
const UNREAD = /^(STYLE|SCRIPT|TEMPLATE|NOSCRIPT)$/;
const CLICK_NAME = 100;

/**
 * What a person can click that has no role, by its node, with its text: an element whose cursor is a pointer where its parent's is not,
 * or that listens for clicks itself; not one inside an entry, nor one that holds one (`entries`: they reach it, as a card's own link
 * does, or a root that listens for every click), and only one that is drawn, with text that is. Nodes come in the document's order,
 * parents first, a shadow root's under its host.
 */
export function clickables(snapshot: DomSnapshot, entries: ReadonlySet<number>): Map<number, string> {
	const doc = snapshot.documents[0];
	if (doc === undefined) return new Map();
	const { nodes, layout } = doc, words = snapshot.strings;
	const { parentIndex: up, backendNodeId: ids } = nodes;
	const tag = (i: number): string => words[nodes.nodeName[i]!] ?? "";
	const [drawn, pointer] = [new Set(layout.nodeIndex), new Set(layout.nodeIndex.filter((_, i) => words[layout.styles[i]?.[0] ?? -1] === "pointer"))];
	const listens = new Set(nodes.isClickable?.index ?? []);
	const [under, holds] = [ids.map(() => false), ids.map(() => false)];
	for (let i = 0; i < ids.length; i++) under[i] = up[i]! >= 0 && (under[up[i]!]! || entries.has(ids[up[i]!]!));
	for (let i = ids.length - 1; i >= 0; i--) if (up[i]! >= 0 && (holds[i]! || entries.has(ids[i]!))) holds[up[i]!] = true;
	const found = new Map<number, string>();
	for (let i = 0; i < ids.length; i++) {
		const p = up[i]!;
		if (nodes.nodeType[i] !== 1 || !drawn.has(i) || NOT_CLICKABLE.test(tag(i)) || under[i] || holds[i] || entries.has(ids[i]!)) continue;
		if ((pointer.has(i) && !pointer.has(p)) || listens.has(i)) found.set(i, "");
	}
	return new Map([...wordsOf(snapshot, found)].flatMap(([i, said]) => (said === "" ? [] : [[ids[i]!, said]])));
}

/** A node's words as `clickables` reads them, from a new snapshot of the page; "" when it is gone or has none. */
export const clickText = (snapshot: DomSnapshot, id: number): string => {
	const i = snapshot.documents[0]?.nodes.backendNodeId.indexOf(id) ?? -1;
	return i < 0 ? "" : (wordsOf(snapshot, new Map([[i, ""]])).get(i) ?? "");
};

/** each element's drawn words of `found` (by index), up to CLICK_NAME characters, kept */
function wordsOf(snapshot: DomSnapshot, found: Map<number, string>): Map<number, string> {
	const { nodes, layout } = snapshot.documents[0]!, words = snapshot.strings, up = nodes.parentIndex;
	const drawn = new Set(layout.nodeIndex), unread = up.map(() => false);
	for (let i = 0; i < up.length; i++) unread[i] = up[i]! >= 0 && (unread[up[i]!]! || UNREAD.test(words[nodes.nodeName[up[i]!]!] ?? ""));
	for (let i = 0; i < up.length; i++) {
		if (nodes.nodeType[i] !== 3 || unread[i] || !drawn.has(i)) continue;
		const said = (words[nodes.nodeValue[i]!] ?? "").replace(/\s+/g, " ").trim();
		for (let p = up[i]!; said !== "" && p >= 0; p = up[p]!) {
			const had = found.get(p);
			if (had !== undefined && had.length < CLICK_NAME) found.set(p, `${had} ${said}`.trim().slice(0, CLICK_NAME));
		}
	}
	return new Map([...found].map(([i, said]) => [i, kept(said)]));
}
