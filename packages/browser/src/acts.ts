import type { WebContents } from "electron";
import { brief, clickables, clickText, outlineOf, text, type AxNode, type DomSnapshot, type Target } from "./outline.js";
import { name } from "./live.js";
import { productName } from "./names.js";
import { siteOf } from "./outside.js";
import { cutTo, lined, oneLine, secretField } from "./redact.js";
import { apart, cleanOf, docOf, inTime, loaded, pause } from "./script.js";
import type { Clean } from "./redact.js";
import type { Act, BrowserCall, BrowserReply } from "./steps.js";
import type { ModelTab } from "./tabs.js";

/**
 * The model acts in its own page as a person would: a click, typing, a key, the wheel, back (plan-desktop-browser-2026-12-20, sections 5
 * and 6). Each names a snapshot and an entry of its outline, and is checked against both before anything is sent: the same document,
 * the same lease, the node still there with its role, name and kind, shown, enabled, and a hit test at its centre landing on it.
 * Otherwise nothing is done, and the answer starts with STALE_SNAPSHOT or NOT_ACTIONABLE. Input goes through the debugger, never into
 * the page's own scripts.
 */

/** A snapshot of a page as `look` or an action left it. `kind`: the element's tag and its type, as `INPUT password`. */
export interface Snapshot {
	readonly id: string;
	readonly doc: string;
	readonly lease: number;
	readonly lines: readonly string[];
	readonly targets: ReadonlyMap<number, Target & { readonly kind: string }>;
	/** the node its outline starts at, when not the top: an act on it reads the page again from there */
	readonly from?: string;
}
/** What a page reads as now, for a new snapshot (pages.ts makes it). */
export type Seen = Omit<Snapshot, "id" | "lease">;

const KEPT = 5;
const SETTLE_MS = 300;
/** the requests an act started are waited for this long at most: a page that never stops asking is read as it is then */
const REQUESTS_MS = 5_000;
const LOAD_MS = 10_000;
const MAX_CHANGED = 20;
const snapshots = new WeakMap<object, { next: number; readonly all: Snapshot[] }>();

/** The name of a snapshot's entry as its outline gave it; undefined when that snapshot is no longer kept. */
export const targetName = (tab: Pick<ModelTab, "lease">, snapshot: string, target: string): string | undefined =>
	nameOf(snapshots.get(tab.lease)?.all.find((s) => s.id === snapshot)?.targets.get(Number(/^e(\d+)$/.exec(target)?.[1] ?? Number.NaN)));
/** An entry's accessible name in a snapshot, never a clickable's words, which are judged where the click lands (stakes.ts). */
export const accessibleName = (tab: Pick<ModelTab, "lease">, snapshot: string, target: string): string | undefined =>
	snapshots.get(tab.lease)?.all.find((s) => s.id === snapshot)?.targets.get(Number(/^e(\d+)$/.exec(target)?.[1] ?? Number.NaN))?.name || undefined;
/** an entry's name, or a clickable's words */
const nameOf = (t: Target | undefined): string | undefined => (t?.name || t?.text) ?? t?.name;

/** A new snapshot of the tab, under its lease now; the last few are kept. */
export function remember(tab: ModelTab, seen: Seen): Snapshot {
	const of = snapshots.get(tab.lease) ?? { next: 1, all: [] };
	snapshots.set(tab.lease, of);
	const snapshot = { ...seen, id: `s${of.next++}`, lease: tab.lease.id };
	of.all.push(snapshot);
	if (of.all.length > KEPT) of.all.shift();
	return snapshot;
}

/** The outline of what was seen, cleaned, and what a snapshot keeps of it. */
export async function outlined(tab: ModelTab, got: { readonly nodes: readonly AxNode[]; readonly dom?: DomSnapshot; readonly doc: string }, from?: string): Promise<{ readonly lines: readonly string[]; readonly left: number; readonly next?: number; readonly gone: boolean; readonly clean: Clean; readonly seen: Seen }> {
	const clean = await cleanOf(tab);
	const secret = (name: string, value: string): boolean => secretField(name) || /^•+$/.test(value) || [...tab.record.secrets].some((s) => s.replace(/\s+/g, " ").trim() === value);
	// read once for what is an entry on the whole page, then again with what can be clicked besides, from where it starts
	const clickable = got.dom === undefined ? new Map<number, string>() : clickables(got.dom, outlineOf(got.nodes, clean, secret).entries);
	const start = from === undefined ? undefined : Number(/^e(\d+)$/.exec(from)?.[1] ?? -1);
	const { lines, left, next, gone, targets } = outlineOf(got.nodes, clean, secret, { ...(start !== undefined ? { from: start } : {}), clickable });
	return { lines, left, ...(next !== undefined ? { next } : {}), gone, clean, seen: { doc: got.doc, lines, targets: await kinds(tab.page, targets), ...(from !== undefined && !gone ? { from } : {}) } };
}

const ask = <T>(page: WebContents, method: string, params?: object): Promise<T> => inTime(page.debugger.sendCommand(method, params) as Promise<T>);

type DomNode = { readonly backendNodeId: number; readonly nodeName: string; readonly attributes?: readonly string[]; readonly children?: readonly DomNode[]; readonly shadowRoots?: readonly DomNode[]; readonly contentDocument?: DomNode };
const kindOf = ({ nodeName, attributes = [] }: DomNode): string => `${nodeName} ${attributes.includes("type") ? attributes[attributes.indexOf("type") + 1] : ""}`.trim();

/** how long the page's whole tree may take: 50,000 elements took 300 to 325 ms in headless Chrome (12 MB) */
const KINDS_MS = 300;

/**
 * Each target's kind, read from the page in one call (one per entry took 0.3 to 0.7 s for 400 of them): `DOM.disable` after it, so the
 * page sends no stream of changes. Walked with a stack, as outline.ts does. Not read in time, or not at all (a tree nested past some 300
 * levels cannot be sent), a kind is "": unknown, which `act` does not count as a change.
 */
export async function kinds(page: WebContents, targets: ReadonlyMap<number, Target>): Promise<Snapshot["targets"]> {
	const found = new Map<number, string>();
	const walk = (root: DomNode): void => {
		for (const stack = [root]; stack.length > 0; ) {
			const node = stack.pop()!;
			if (targets.has(node.backendNodeId)) found.set(node.backendNodeId, kindOf(node));
			for (const next of [node.children, node.shadowRoots, node.contentDocument && [node.contentDocument]]) for (const child of next ?? []) stack.push(child);
		}
	};
	await inTime(page.debugger.sendCommand("DOM.getDocument", { depth: -1 }) as Promise<{ root: DomNode }>, KINDS_MS).then(({ root }) => walk(root)).catch(() => found.clear());
	await ask(page, "DOM.disable").catch(() => undefined);
	return new Map([...targets].map(([id, t]) => [id, { ...t, kind: found.get(id) ?? "" }] as const));
}

/** run on the target: its first box with a size, else its first label's, else its box */
export const FIRST_BOX = `([...this.getClientRects(), ...[...(this.labels ?? [])].flatMap((l) => [...l.getClientRects()])].find((b) => b.width > 0 && b.height > 0) ?? this.getBoundingClientRect())`;
/** In the page's own terms, of the target: where its centre is (or the point `at`, "x y"), and whether a person could use it there. Its
 *  centre is its first box's (a link over two lines); a control of no size is used on its label. A frame under the point is no hit. */
const STATE = `function (at) {
	const r = ${FIRST_BOX}, [x, y] = at ? at.split(" ").map(Number) : [r.left + r.width / 2, r.top + r.height / 2], s = getComputedStyle(this);
	const root = this.getRootNode(), hit = (root.elementFromPoint ? root : document).elementFromPoint(x, y);
	// in a label, a link or a button is no part of the control: it would open "Terms" instead of ticking the box
	const act = hit?.closest?.("a[href], button, [role=link], [role=button]"), labelled = (l) => (l === hit || l.contains(hit)) && !(act && act !== this && l.contains(act));
	const on = hit !== null && hit.tagName !== "IFRAME" && (hit === this || this.contains(hit) || [...(this.labels ?? [])].some(labelled));
	return { x, y, shown: this.isConnected && r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none", off: this.disabled === true || this.closest("[aria-disabled=true], fieldset[disabled]") !== null, on, tag: this.isContentEditable ? "EDITABLE" : this.tagName, type: String(this.type ?? ""), ro: this.readOnly === true, filled: [this.type ?? "", this.autocomplete ?? "", this.name ?? "", this.id ?? ""].join(" "), options: this.tagName === "SELECT" ? [...this.options].map((o) => [o.label, o.value, o.disabled || o.parentElement?.tagName === "OPTGROUP" && o.parentElement.disabled]) : [] };
}`;
const FOCUS = `function () { this.focus(); }`;
/** whether the target itself has the focus, in its own document or shadow root: one that only holds the focused field has not, nor a
 *  custom element whose open shadow root holds it (a closed root cannot be read, so such a host is taken as it was) */
export const FOCUSED_IN = `function () { return this.getRootNode().activeElement === this && !this.shadowRoot?.activeElement; }`;
/** what a target that did not keep the keyboard says, after "NOT_ACTIONABLE: <target>": it was focused, so the page's own scripts ran.
 *  PENDING THE OWNER: it replaces approved words ("did not take the keyboard. Nothing was done."). */
export const NOT_KEPT = "did not keep the keyboard, and the page may have changed when it was focused. Nothing was typed or pressed. Look again.";
const CENTRE = `function () { this.scrollIntoView({ block: "center", inline: "center" }); }`;
/** the last point a mouse event was sent at on each page, in its drawn pixels: a hover that pressed nothing goes back there */
export const mouseAt = new WeakMap<WebContents, { readonly x: number; readonly y: number }>();
/** The mouse back where it was before a hover that pressed nothing, or off the page, where it hovers nothing: what it showed leaves. */
export async function mouseBack(page: WebContents, was: { readonly x: number; readonly y: number } | undefined): Promise<void> {
	await Promise.resolve().then(() => page.debugger.sendCommand("Input.dispatchMouseEvent", { type: "mouseMoved", ...(was ?? { x: -1, y: -1 }), button: "none" })).catch(() => undefined);
	if (was === undefined) mouseAt.delete(page);
	else mouseAt.set(page, was);
}

/** a target is still once its centre stands where it stood over the last two gaps, STILL_MS and then a shorter one: one gap alone
 *  passes what bounces evenly (two reads a turn apart stand at the same place); it is waited for up to STILL_FOR_MS */
const [STILL_MS, STILL_FOR_MS] = [100, 1_000];

/** Where the target is once it stands still, and `moving` when it did not within STILL_FOR_MS; with `usable`, also until it is shown and
 *  nothing covers it, for that long. Read from main, between two reads: a page in a tab behind others has no animation frames. */
async function placed(page: WebContents, node: number, usable = false): Promise<(Where & { readonly moving: boolean }) | undefined> {
	const end = Date.now() + STILL_FOR_MS;
	const same = (a: Where | undefined, b: Where | undefined): boolean => a !== undefined && b !== undefined && Math.abs(a.x - b.x) < 1 && Math.abs(a.y - b.y) < 1;
	for (let last: Where | undefined, before: Where | undefined, gap = 0; ; gap++) {
		const now = await on<Where>(page, node, STATE);
		const still = same(now, last) && same(last, before);
		// at the limit, moving only where two reads differ: a slow page may give no third read in time
		if (now === undefined || (still && (!usable || (now.shown && now.on))) || Date.now() >= end) return now && { ...now, moving: last !== undefined && !(same(now, last) && (before === undefined || same(last, before))) };
		[before, last] = [last, now];
		await pause(gap % 2 === 0 ? STILL_MS : STILL_MS * 0.7);
	}
}
const SELECT = `function () { this.focus(); if (this.select) this.select(); else { const r = document.createRange(); r.selectNodeContents(this); getSelection().removeAllRanges(); getSelection().addRange(r); } }`;
/** a native list's option, or a date's value: its popup or its parts take no typing from the debugger */
/** the value is set through its prototype: a framework keeps its own setter on a field it controls, and would not hear the change */
const SET = `function (v) { this.focus(); if (this.tagName === "SELECT") v = [...this.options].find((o) => o.label.trim() === v.trim() || o.value === v).value; Object.getOwnPropertyDescriptor(Object.getPrototypeOf(this), "value").set.call(this, v); for (const t of ["input", "change"]) this.dispatchEvent(new Event(t, { bubbles: true })); }`;
const VALUE = `function () { return this.isContentEditable ? this.innerText : this.tagName === "SELECT" ? [this.selectedOptions[0]?.label ?? "", this.value] : this.value; }`;

type Point = { readonly x: number; readonly y: number };
type Where = { readonly x: number; readonly y: number; readonly shown: boolean; readonly off: boolean; readonly on: boolean; readonly tag: string; readonly type: string; readonly ro: boolean; readonly filled: string; readonly options: readonly (readonly [string, string, boolean?])[] };

const stale = (why: string): BrowserReply => ({ text: `STALE_SNAPSHOT: ${why} Nothing was done. Look again, and act on the new snapshot.`, error: "refused" });
/** after the pointer moved onto a target, the page's hover scripts ran: a refusal then says so, covered or gone from the pointer alike */
const hoverMoved = (target: string): BrowserReply => ({ text: `NOT_ACTIONABLE: The pointer moved onto ${target} and the page changed under it. Nothing was pressed. Look again.`, error: "refused" });
const notActionable = (why: string, quoted?: readonly string[]): BrowserReply => ({ text: `NOT_ACTIONABLE: ${why} Nothing was done.`, error: "refused", ...(quoted !== undefined ? { quoted } : {}) });

/** How `type` puts text in: typed, or set (a native list, a date); or why it cannot. */
function routeOf({ tag, type, ro }: Where): "typed" | "set" | string {
	if (tag === "EDITABLE" || tag === "TEXTAREA" || (tag === "INPUT" && /^(text|search|email|url|tel|password|number|)$/.test(type))) return ro ? "is read-only" : "typed";
	if (tag === "SELECT" || (tag === "INPUT" && /^(date|time|datetime-local|month|week)$/.test(type))) return ro ? "is read-only" : "set";
	if (tag !== "INPUT") return "is not a field";
	if (/^(checkbox|radio|submit|button|reset|image)$/.test(type)) return `is a ${type}: use \`click\``;
	return type === "range" ? "is a slider: use `press` with ArrowLeft or ArrowRight" : type === "file" ? "is a file field, and file choosers are refused" : `is a ${type} field, which cannot be typed into`;
}

/** The browser's own editing keys, which a key event alone does not do. Copy, cut and paste are not among them (CLIPBOARD). */
const COMMANDS: Readonly<Record<string, string>> = { a: "selectAll", z: "undo", y: "redo" };
/** Keys that read or write the clipboard, which is the person's: what they copied, maybe a password, would reach the page and the model. */
const CLIPBOARD = /^(?:(?:Alt|Shift)\+)*(?:(?:Control|Ctrl|Meta|Cmd)\+)(?:(?:Alt|Shift|Control|Ctrl|Meta|Cmd)\+)*[cxv]$|^(?:(?:\w+)\+)*(?:Shift\+(?:\w+\+)*(?:Insert|Delete)|(?:Control|Ctrl)\+(?:\w+\+)*Insert)$/i;

/** A key as the model writes one, `Shift+Tab` or `a`, for the debugger; null when it is not known. */
export function keyOf(written: string): { readonly key: string; readonly code: number; readonly modifiers: number; readonly text?: string; readonly command?: string } | null {
	const [, mods = "", key = ""] = /^((?:(?:Alt|Control|Ctrl|Meta|Cmd|Shift)\+)*)(.+)$/.exec(written) ?? [];
	const MODS: Record<string, number> = { Alt: 1, Control: 2, Ctrl: 2, Meta: 4, Cmd: 4, Shift: 8 };
	const modifiers = mods.split("+").reduce((m, p) => m | (MODS[p] ?? 0), 0);
	const plain = (modifiers & 6) === 0;
	const NAMED: Record<string, [number, string?]> = { Enter: [13, "\r"], Tab: [9], Escape: [27], Backspace: [8], Delete: [46], Space: [32, " "], ArrowUp: [38], ArrowDown: [40], ArrowLeft: [37], ArrowRight: [39], Home: [36], End: [35], PageUp: [33], PageDown: [34] };
	const named = NAMED[key];
	if (named !== undefined) return { key: key === "Space" ? " " : key, code: named[0], modifiers, ...(named[1] !== undefined && plain ? { text: named[1] } : {}) };
	if ([...key].length !== 1) return null;
	const command = plain ? undefined : key.toLowerCase() === "z" && (modifiers & 8) !== 0 ? "redo" : COMMANDS[key.toLowerCase()];
	return { key, code: key.toUpperCase().charCodeAt(0), modifiers, ...(plain ? { text: key } : {}), ...(command !== undefined ? { command } : {}) };
}

/**
 * An action, checked first, then sent (`sent` marks the moment, and is asked again before each later input: a person who took over
 * gets no more of it), then the page read again by `read`, which says instead why it may not be read, when it went to an address that
 * is not the conversation's.
 */
export async function act(tab: ModelTab, call: Extract<BrowserCall, { op: "act" }>, sent: () => void, read: (from?: string) => Promise<(Seen & { readonly gone?: boolean }) | string>, judge?: (at?: string) => Promise<BrowserReply | undefined>): Promise<BrowserReply> {
	const { page } = tab;
	const snapshot = snapshots.get(tab.lease)?.all.find((s) => s.id === call.snapshot);
	if (snapshot === undefined) return stale(`${call.snapshot} is not a snapshot of ${tab.id} that is kept.`);
	if (snapshot.lease !== tab.lease.id) return stale(`The person had control of the page since ${snapshot.id}.`);
	if ((await docOf(page)) !== snapshot.doc) return stale(`The page is another document than in ${snapshot.id}.`);
	let where: (Where & { readonly moving?: boolean }) | undefined;
	let node: number | undefined;
	if (call.target !== undefined) {
		node = /^e(\d+)$/.exec(call.target)?.[1] !== undefined ? Number(call.target.slice(1)) : undefined;
		const was = node === undefined ? undefined : snapshot.targets.get(node);
		if (was === undefined || node === undefined) return stale(`${call.target} is not an entry of ${snapshot.id} that can be acted on.`);
		const now = await ask<{ nodes: { role?: { value?: unknown }; name?: { value?: unknown } }[] }>(page, "Accessibility.getPartialAXTree", { backendNodeId: node, fetchRelatives: false }).catch(() => ({ nodes: [] }));
		const kind = await ask<{ node: DomNode }>(page, "DOM.describeNode", { backendNodeId: node }).then(({ node: n }) => kindOf(n), () => "");
		// a clickable is known by its words: a list that reuses its rows by index puts other words in the same node
		const wordsNow = (): Promise<string> => ask<DomSnapshot>(page, "DOMSnapshot.captureSnapshot", { computedStyles: [] }).then((d) => clickText(d, node!), () => "");
		let words = was.text === undefined ? undefined : await wordsNow();
		// hover words that leave with a short transition (stakes.ts moved the mouse back): waited for, as a target that moves is
		for (const end = Date.now() + STILL_FOR_MS; words !== was.text && words !== "" && Date.now() < end; ) (await pause(STILL_MS), (words = await wordsNow()));
		if (now.nodes[0] === undefined || text(now.nodes[0].role) !== was.role || text(now.nodes[0].name) !== was.name || words !== was.text || (was.kind !== "" && kind !== "" && kind !== was.kind)) return stale(`${call.target} is gone, or is no longer the ${was.role} it was in ${snapshot.id}.`);
		await ask(page, "DOM.scrollIntoViewIfNeeded", { backendNodeId: node }).catch(() => undefined);
		where = await placed(page, node);
		// covered (a fixed header, a banner that fades) or not shown yet: once more, in the middle of the view
		if (where !== undefined && !where.moving && (!where.shown || !where.on)) where = (await on(page, node, CENTRE), await placed(page, node, true));
		if (where?.moving === true) return notActionable(`${call.target} is still moving after a second. Look again once it stands still.`);
		if (where === undefined || !where.shown) return notActionable(`${call.target} is not shown. It may be in a menu or tab that is closed: open that first, then look again.`);
		if (where.off) return notActionable(`${call.target} is disabled.`);
		if (!where.on) return notActionable(`${call.target} is covered by something else at its centre, also when scrolled to the middle. Close what covers it (a banner or a dialog) or scroll, then look again.`);
	}
	const route = call.act === "type" && where !== undefined ? routeOf(where) : undefined;
	if (route !== undefined && route !== "typed" && route !== "set") return notActionable(`${call.target} ${route}.`);
	const option = where?.tag === "SELECT" ? where.options.find(([label, value]) => label.trim() === call.text!.trim() || value === call.text) : undefined;
	if (where?.tag === "SELECT" && option === undefined) return notActionable(`${call.target} has no option "${call.text}". Its options are below.`, where.options.filter((o) => o[2] !== true).slice(0, 20).map(([label]) => `- "${oneLine(label, 200)}"`));
	// a person cannot choose a disabled option; neither may the model
	if (option?.[2] === true) return notActionable(`${call.target}'s option "${call.text}" is disabled.`);
	const from = { url: page.getURL(), title: page.getTitle() };
	const secret = call.act === "type" && where !== undefined && (/password|one-time-code|\bcc-/i.test(where.filled) || secretField(`${where.filled} ${snapshot.targets.get(node!)!.name}`));
	if (secret) tab.record.secrets.add(call.text!);
	const history = page.navigationHistory;
	if (call.act === "back" && (!history.canGoBack() || history.getEntryAtIndex?.(history.getActiveIndex() - 1)?.url === "about:blank")) return notActionable("There is no page before this one.");
	if (call.key !== undefined && CLIPBOARD.test(call.key)) return notActionable(`${call.key} uses the clipboard, and the clipboard is the person's: use \`type\` to put text in a field.`);
	const key = call.key === undefined ? undefined : keyOf(call.key);
	if (call.key !== undefined && key === null) return notActionable(`\`${call.key}\` is not a key ${productName()} knows: name one as Enter, Tab, Escape, ArrowDown, Shift+Tab, or one character.`);
	const point = where ?? { x: tab.size.width / 2, y: 400 };
	// an outside page's step is judged where it lands, once the target stands there (stakes.ts); a click once the mouse is there, which
	// may show what was hidden (a card's "Add to cart"), and the point is read again: nothing comes between that and the press
	const hovering = call.act === "click" && node !== undefined && where !== undefined;
	const barred = hovering ? undefined : await judge?.(where === undefined ? undefined : `${where.x} ${where.y}`);
	if (barred !== undefined) return barred;
	// what is under the point pressed must be the target, whatever the hover did to it (a lift, a growth); one that left the point is
	// placed once more, at its new centre, and hovered and judged there: the point to go to next is the answer
	const hovered = async (at: Point, first: boolean): Promise<BrowserReply | Point | undefined> => {
		if ((await on<Where>(page, node!, STATE, `${at.x} ${at.y}`))?.on === true) return judge?.(`${at.x} ${at.y}`);
		const again = first ? await placed(page, node!, true) : undefined;
		return again !== undefined && !again.moving && again.shown && again.on ? { x: again.x, y: again.y } : hoverMoved(call.target!);
	};
	// from here the page is changed: a field that takes the focus runs the page's own scripts
	sent();
	const named = node === undefined ? undefined : nameOf(snapshot.targets.get(node));
	// what runs now is named on kiso's page by what main read, as its card was (live.ts)
	if (call.call !== undefined) name(tab, { call: call.call, site: siteOf(from.url) ?? URL.parse(from.url)?.host ?? "", ...(named ? { name: named } : {}) }, true);
	tab.point(where === undefined ? null : { x: where.x, y: where.y }, call.act, call.key, named?.slice(0, 40));
	if (node !== undefined && (call.act === "type" || call.act === "press")) {
		await on(page, node, call.act === "type" && route === "typed" ? SELECT : FOCUS);
		// a key or text goes to what has the focus: an element that cannot take it left it elsewhere, a field the act was not judged on
		if (route !== "set" && (await on<boolean>(page, node, FOCUSED_IN).catch(() => false)) !== true) return { text: `NOT_ACTIONABLE: ${call.target} ${NOT_KEPT}`, error: "refused" };
	}
	const since = Date.now();
	const refused = await send(page, call.act, point, tab.size, call, sent, key ?? undefined, route === "set" ? () => on(page, node!, SET, call.text) : undefined, hovering ? hovered : undefined);
	if (refused !== undefined) return refused;
	await pause(SETTLE_MS);
	// what a click fetched is read, not "Nothing changed" before it came; once it came, the page is given time to draw it
	if (tab.record.waiting(since)) {
		for (const end = Date.now() + REQUESTS_MS; tab.record.waiting(since) && Date.now() < end; ) await pause(50);
		await pause(SETTLE_MS);
	}
	await loaded(page, LOAD_MS);
	const holds = call.act === "type" && node !== undefined ? await on<string | readonly string[]>(page, node, VALUE).catch(() => undefined) : undefined;
	const got = await read(snapshot.from);
	// where its outline started is gone: the new one is the page's top, which no diff with the old window would say
	const [seen, gone] = typeof got === "string" ? [got, false] : [(({ gone: _, ...s }) => s)(got), got.gone === true];
	const what = { click: "Clicked", type: secret ? `Typed ${[...call.text!].length} characters into` : route === "set" ? "Set" : "Typed into", press: `Pressed ${call.key} in`, scroll: `Scrolled ${call.by} pixels at`, back: "Went back, leaving" }[call.act];
	const first = `${what} ${call.target ?? (call.act === "back" ? from.url : "the page")}${secret ? " (a secret field: what was typed is not shown)" : ""}.`;
	const kept = holds === undefined || [holds].flat().some((h) => h.replace(/\s+/g, " ").trim() === call.text!.replace(/\s+/g, " ").trim());
	const held = kept ? [] : [secret ? `It does not hold what was typed: it holds ${[...String([holds].flat()[0])].length} characters.` : `It holds "${lined(String([holds].flat()[0]).slice(0, 200))}", not what was typed.`];
	const modified = key != null && (key.modifiers & 6) !== 0 && key.command === undefined && key.text === undefined ? [`The browser itself does nothing with ${call.key}: only the page's own handlers heard it.`] : [];
	if (typeof seen === "string") return { text: [first, ...held, `${seen} Its outline was not read.`].join("\n") };
	const next = remember(tab, seen);
	const added = seen.lines.filter((l) => !snapshot.lines.includes(l));
	const removed = snapshot.lines.filter((l) => !seen.lines.includes(l));
	const list = (sign: string, lines: readonly string[]): string[] => [...lines.slice(0, MAX_CHANGED).map((l) => `${sign} ${l}`), ...(lines.length > MAX_CHANGED ? [`${sign} (${lines.length - MAX_CHANGED} more)`] : [])];
	return {
		text: [
			first,
			...held,
			...modified,
			...(seen.doc !== snapshot.doc ? [`A new document: ${page.getURL()} "${lined(page.getTitle())}".`] : page.getURL() !== from.url || page.getTitle() !== from.title ? [`Now at ${page.getURL()} "${lined(page.getTitle())}".`] : []),
			...(call.act === "scroll" ? [`The page stands at ${await (await apart(page))<number>("Math.round(scrollY)").catch(() => "?")} from its top.`] : []),
			...(gone ? [`${lined(cutTo(snapshot.from!, 40))} is no longer on the page: the outline starts at its top.`] : added.length + removed.length > 0 ? ["What changed in the outline:", ...list("+", added), ...list("-", removed.map(brief))] : ["Nothing changed in the outline."]),
			`Snapshot ${next.id} of ${tab.id}.`,
		].join("\n"),
	};
}

/** A function of the page's run on a node, in a world of Kiso's own. */
export async function on<T>(page: WebContents, node: number, fn: string, arg?: string): Promise<T | undefined> {
	const { frameTree } = await ask<{ frameTree: { frame: { id: string } } }>(page, "Page.getFrameTree");
	const { executionContextId } = await ask<{ executionContextId: number }>(page, "Page.createIsolatedWorld", { frameId: frameTree.frame.id });
	const { object } = await ask<{ object: { objectId: string } }>(page, "DOM.resolveNode", { backendNodeId: node, executionContextId }).catch(() => ({ object: { objectId: "" } }));
	if (object.objectId === "") return undefined;
	return (await ask<{ result: { value?: T } }>(page, "Runtime.callFunctionOn", { objectId: object.objectId, functionDeclaration: fn, returnByValue: true, ...(arg !== undefined ? { arguments: [{ value: arg }] } : {}) })).result.value;
}

/** The input, each part only while the model still has the page (`still`); a button or a key that went down always comes up. */
async function send(page: WebContents, action: Act, at: { x: number; y: number }, size: { readonly scale: number }, call: { readonly text?: string; readonly by?: number }, still: () => void, key?: NonNullable<ReturnType<typeof keyOf>>, set?: () => Promise<unknown>, hovered?: (at: Point, first: boolean) => Promise<BrowserReply | Point | undefined>): Promise<BrowserReply | undefined> {
	// at the size the page is drawn now, read at each input: it may be moved between the windows in the middle of an action (live.ts)
	const input = (method: string, params: { readonly [k: string]: unknown; readonly x?: number; readonly y?: number }): Promise<unknown> => {
		if (page.isDestroyed()) return Promise.resolve();
		const drawn = params.x !== undefined && params.y !== undefined ? { x: params.x * size.scale, y: params.y * size.scale } : undefined;
		if (drawn !== undefined && method === "Input.dispatchMouseEvent") mouseAt.set(page, drawn);
		return page.debugger.sendCommand(method, drawn !== undefined ? { ...params, ...drawn } : params);
	};
	let { x, y } = at;
	const pair = async (down: () => Promise<unknown>, up: () => Promise<unknown>): Promise<void> => {
		still();
		try {
			await down();
		} finally {
			await up().catch(() => undefined);
		}
	};
	if (action === "click") {
		still();
		const was = mouseAt.get(page);
		for (let first = true; ; first = false) {
			await input("Input.dispatchMouseEvent", { type: "mouseMoved", x, y, button: "none" });
			const next = await hovered?.({ x, y }, first);
			if (next === undefined) break;
			// refused after the hover: the page is left as it was seen, while it is still the model's
			if ("text" in next) return (await Promise.resolve().then(still).then(() => mouseBack(page, was), () => undefined), next);
			({ x, y } = next);
		}
		const mouse = (type: string) => () => input("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 });
		await pair(mouse("mousePressed"), mouse("mouseReleased"));
	} else if (action === "scroll") (still(), await input("Input.dispatchMouseEvent", { type: "mouseWheel", x, y, deltaX: 0, deltaY: call.by }));
	else if (action === "back") (still(), page.navigationHistory.goBack());
	else if (set !== undefined) (still(), await set());
	else if (action === "type" && call.text !== "") (still(), await input("Input.insertText", { text: call.text }));
	else {
		const k = key ?? { key: "Backspace", code: 8, modifiers: 0 };
		const of = { key: k.key, windowsVirtualKeyCode: k.code, modifiers: k.modifiers };
		await pair(() => input("Input.dispatchKeyEvent", { type: k.text === undefined ? "rawKeyDown" : "keyDown", ...of, ...(k.text !== undefined ? { text: k.text } : {}), ...(k.command !== undefined ? { commands: [k.command] } : {}) }), () => input("Input.dispatchKeyEvent", { type: "keyUp", ...of }));
	}
}
