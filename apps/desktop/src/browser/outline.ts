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

/** The lines, at most MAX_ENTRIES, and how many were left out. `clean` takes the secrets out, before anything is cut; `secret`: whether a
 *  field's value is one, whatever it looks like. */
export function outlineOf(nodes: readonly AxNode[], clean: Clean, secret: (name: string, value: string) => boolean): { readonly lines: readonly string[]; readonly left: number; readonly targets: ReadonlyMap<number, Target> } {
	const byId = new Map(nodes.map((n) => [n.nodeId, n]));
	const out: string[] = [];
	const targets = new Map<number, Target>();
	/** the last line when it is text, and the block it stands in: the pieces of one line are joined */
	let open: { block: string; said: string } | undefined;
	let room = MORE;
	const flush = (): void => {
		if (open !== undefined) {
			const read = long(clean(open.said), room);
			room = read.room;
			out.push(`text: ${read.shown}`);
		}
		open = undefined;
	};
	// a stack, not a call for each level: a page may be nested deeper than calls may
	const stack = nodes.filter((n) => n.parentId === undefined || !byId.has(n.parentId)).map((node) => ({ node, block: node.nodeId, named: false, framed: false })).reverse();
	const seen = new Set<string>();
	for (let at = stack.pop(); at !== undefined; at = stack.pop()) {
		const { node } = at;
		if (seen.has(node.nodeId)) continue;
		seen.add(node.nodeId);
		const role = text(node.role);
		const name = text(node.name);
		let { block, named } = at;
		// what is in a frame is read, never acted on: Kiso acts in the page's own document only
		const framed = at.framed || role === "Iframe" || (role === "RootWebArea" && byId.has(node.parentId ?? ""));
		if (node.ignored !== true) {
			if (role === "StaticText") {
				if (!named && name !== "") {
					if (open !== undefined && open.block === block && open.said.length + name.length < MAX_TEXT) open.said += ` ${name}`;
					else {
						flush();
						open = { block, said: name };
					}
				}
				continue;
			}
			const focusable = node.properties?.some((p) => p.name === "focusable" && p.value.value === true) === true;
			if (NAMED.has(role) || (focusable && name !== "" && !PAGE.has(role))) {
				flush();
				const level = node.properties?.find((p) => p.name === "level")?.value.value;
				const value = text(node.value);
				const shown = value !== "" && HOLDERS.has(role) && secret(name, value) ? HIDDEN : `"${cut(clean(value))}"`;
				const is = states(node);
				const ref = node.backendDOMNodeId !== undefined && !SEEN.has(role) && !framed && out.length < MAX_ENTRIES ? node.backendDOMNodeId : undefined;
				if (ref !== undefined) targets.set(ref, { role, name });
				out.push(`${ref === undefined ? "" : `[e${ref}] `}${role}${role === "heading" && level !== undefined ? ` ${String(level)}` : ""}${name === "" ? " (no name)" : ` "${cut(clean(name))}"`}${value === "" ? "" : ` = ${shown}`}${is.length > 0 ? ` (${is.join(", ")})` : ""}`);
				if (FIELDS.has(role)) continue;
				named = name !== "" && role !== "dialog" && role !== "alertdialog";
			}
			if (!INLINE.has(role)) block = node.nodeId;
		}
		for (const id of [...(node.childIds ?? [])].reverse()) {
			const child = byId.get(id);
			if (child !== undefined) stack.push({ node: child, block, named, framed });
		}
	}
	flush();
	return { lines: out.slice(0, MAX_ENTRIES), left: Math.max(0, out.length - MAX_ENTRIES), targets };
}
