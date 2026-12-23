import type { WebContents } from "electron";
import { text, type Target } from "./outline.js";
import { secretField } from "./redact.js";
import { apart, docOf, inTime, pause } from "./script.js";
import type { Act, BrowserCall, BrowserReply } from "./steps.js";
import { loaded, type ModelTab } from "./tabs.js";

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
}
/** What a page reads as now, for a new snapshot (pages.ts makes it). */
export type Seen = Omit<Snapshot, "id" | "lease">;

const KEPT = 5;
const SETTLE_MS = 300;
const LOAD_MS = 10_000;
const MAX_CHANGED = 20;
const snapshots = new WeakMap<object, { next: number; readonly all: Snapshot[] }>();

/** A new snapshot of the tab, under its lease now; the last few are kept. */
export function remember(tab: ModelTab, seen: Seen): Snapshot {
	const of = snapshots.get(tab.lease) ?? { next: 1, all: [] };
	snapshots.set(tab.lease, of);
	const snapshot = { ...seen, id: `s${of.next++}`, lease: tab.lease.id };
	of.all.push(snapshot);
	if (of.all.length > KEPT) of.all.shift();
	return snapshot;
}

const ask = <T>(page: WebContents, method: string, params?: object): Promise<T> => inTime(page.debugger.sendCommand(method, params) as Promise<T>);

/** Each target's kind, read from the page. */
export async function kinds(page: WebContents, targets: ReadonlyMap<number, Target>): Promise<Snapshot["targets"]> {
	const kind = (id: number): Promise<string> => ask<{ node: { nodeName: string; attributes?: string[] } }>(page, "DOM.describeNode", { backendNodeId: id }).then(({ node: { nodeName, attributes = [] } }) => `${nodeName} ${attributes[attributes.indexOf("type") + 1] ?? ""}`.trim(), () => "");
	return new Map(await Promise.all([...targets].map(async ([id, t]) => [id, { ...t, kind: await kind(id) }] as const)));
}

/** In the page's own terms, of the target: where its centre is, and whether a person could use it there. */
const STATE = `function () {
	const r = this.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2, s = getComputedStyle(this);
	const root = this.getRootNode(), hit = (root.elementFromPoint ? root : document).elementFromPoint(x, y);
	const on = hit !== null && (hit === this || this.contains(hit) || [...(this.labels ?? [])].some((l) => l === hit || l.contains(hit)));
	return { x, y, shown: this.isConnected && r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none", off: this.disabled === true || this.closest("[aria-disabled=true], fieldset[disabled]") !== null, on, field: this.isContentEditable || /^(INPUT|TEXTAREA)$/.test(this.tagName), filled: [this.type ?? "", this.autocomplete ?? "", this.name ?? "", this.id ?? ""].join(" ") };
}`;
const FOCUS = `function () { this.focus(); }`;
const SELECT = `function () { this.focus(); if (this.select) this.select(); else { const r = document.createRange(); r.selectNodeContents(this); getSelection().removeAllRanges(); getSelection().addRange(r); } }`;

type Where = { readonly x: number; readonly y: number; readonly shown: boolean; readonly off: boolean; readonly on: boolean; readonly field: boolean; readonly filled: string };

const stale = (why: string): BrowserReply => ({ text: `STALE_SNAPSHOT: ${why} Nothing was done. Look again, and act on the new snapshot.`, error: "refused" });
const notActionable = (why: string): BrowserReply => ({ text: `NOT_ACTIONABLE: ${why} Nothing was done.`, error: "refused" });

/** A key as the model writes one, `Shift+Tab` or `a`, for the debugger; null when it is not known. */
export function keyOf(written: string): { readonly key: string; readonly code: number; readonly modifiers: number; readonly text?: string } | null {
	const [, mods = "", key = ""] = /^((?:(?:Alt|Control|Ctrl|Meta|Cmd|Shift)\+)*)(.+)$/.exec(written) ?? [];
	const MODS: Record<string, number> = { Alt: 1, Control: 2, Ctrl: 2, Meta: 4, Cmd: 4, Shift: 8 };
	const modifiers = mods.split("+").reduce((m, p) => m | (MODS[p] ?? 0), 0);
	const plain = (modifiers & 6) === 0;
	const NAMED: Record<string, [number, string?]> = { Enter: [13, "\r"], Tab: [9], Escape: [27], Backspace: [8], Delete: [46], Space: [32, " "], ArrowUp: [38], ArrowDown: [40], ArrowLeft: [37], ArrowRight: [39], Home: [36], End: [35], PageUp: [33], PageDown: [34] };
	const named = NAMED[key];
	if (named !== undefined) return { key: key === "Space" ? " " : key, code: named[0], modifiers, ...(named[1] !== undefined && plain ? { text: named[1] } : {}) };
	if ([...key].length !== 1) return null;
	return { key, code: key.toUpperCase().charCodeAt(0), modifiers, ...(plain ? { text: key } : {}) };
}

/** An action, checked first, then sent once (`sent` marks the moment), then the page read again by `read`. */
export async function act(tab: ModelTab, call: Extract<BrowserCall, { op: "act" }>, sent: () => void, read: () => Promise<Seen>): Promise<BrowserReply> {
	const { page } = tab;
	const snapshot = snapshots.get(tab.lease)?.all.find((s) => s.id === call.snapshot);
	if (snapshot === undefined) return stale(`${call.snapshot} is not a snapshot of ${tab.id} that is kept.`);
	if (snapshot.lease !== tab.lease.id) return stale(`The person had control of the page since ${snapshot.id}.`);
	if ((await docOf(page)) !== snapshot.doc) return stale(`The page is another document than in ${snapshot.id}.`);
	let where: Where | undefined;
	let node: number | undefined;
	if (call.target !== undefined) {
		node = /^e(\d+)$/.exec(call.target)?.[1] !== undefined ? Number(call.target.slice(1)) : undefined;
		const was = node === undefined ? undefined : snapshot.targets.get(node);
		if (was === undefined || node === undefined) return stale(`${call.target} is not an entry of ${snapshot.id} that can be acted on.`);
		const now = await ask<{ nodes: { role?: { value?: unknown }; name?: { value?: unknown } }[] }>(page, "Accessibility.getPartialAXTree", { backendNodeId: node, fetchRelatives: false }).catch(() => ({ nodes: [] }));
		const [kind] = (await kinds(page, new Map([[node, was]]))).values();
		if (now.nodes[0] === undefined || text(now.nodes[0].role) !== was.role || text(now.nodes[0].name) !== was.name || kind?.kind !== was.kind) return stale(`${call.target} is gone, or is no longer the ${was.role} "${was.name}" it was.`);
		await ask(page, "DOM.scrollIntoViewIfNeeded", { backendNodeId: node }).catch(() => undefined);
		where = await on(page, node, STATE);
		if (where === undefined || !where.shown) return notActionable(`${call.target} is not shown.`);
		if (where.off) return notActionable(`${call.target} is disabled.`);
		if (!where.on) return notActionable(`${call.target} is covered by something else at its centre.`);
		if (call.act === "type" && !where.field) return notActionable(`${call.target} is not a field.`);
	}
	const from = { url: page.getURL(), title: page.getTitle() };
	const secret = call.act === "type" && where !== undefined && (/password|one-time-code|\bcc-/i.test(where.filled) || secretField(`${where.filled} ${snapshot.targets.get(node!)!.name}`));
	if (secret) tab.record.secrets.add(call.text!);
	if (call.act === "back" && !page.navigationHistory.canGoBack()) return notActionable("There is no page before this one.");
	const key = call.key === undefined ? undefined : keyOf(call.key);
	if (call.key !== undefined && key === null) return notActionable(`\`${call.key}\` is not a key Kiso knows: name one as Enter, Tab, Escape, ArrowDown, Shift+Tab, or one character.`);
	const point = where ?? { x: tab.size.width / 2, y: 400 };
	// from here the page is changed: a field that takes the focus runs the page's own scripts
	sent();
	if (node !== undefined && (call.act === "type" || call.act === "press")) await on(page, node, call.act === "type" ? SELECT : FOCUS);
	await send(page, call.act, point, call, key ?? undefined);
	await pause(SETTLE_MS);
	await loaded(page, LOAD_MS);
	const seen = await read();
	const next = remember(tab, seen);
	const added = seen.lines.filter((l) => !snapshot.lines.includes(l));
	const removed = snapshot.lines.filter((l) => !seen.lines.includes(l));
	const list = (sign: string, lines: readonly string[]): string[] => [...lines.slice(0, MAX_CHANGED).map((l) => `${sign} ${l}`), ...(lines.length > MAX_CHANGED ? [`${sign} (${lines.length - MAX_CHANGED} more)`] : [])];
	const what = { click: "Clicked", type: secret ? `Typed ${[...call.text!].length} characters into` : "Typed into", press: `Pressed ${call.key} in`, scroll: `Scrolled ${call.by} pixels at`, back: "Went back, leaving" }[call.act];
	return {
		text: [
			`${what} ${call.target ?? (call.act === "back" ? from.url : "the page")}${secret ? " (a secret field: what was typed is not shown)" : ""}.`,
			...(seen.doc !== snapshot.doc ? [`A new document: ${page.getURL()} "${page.getTitle()}".`] : page.getURL() !== from.url || page.getTitle() !== from.title ? [`Now at ${page.getURL()} "${page.getTitle()}".`] : []),
			...(call.act === "scroll" ? [`The page stands at ${await (await apart(page))<number>("Math.round(scrollY)").catch(() => "?")} from its top.`] : []),
			...(added.length + removed.length > 0 ? ["What changed in the outline:", ...list("+", added), ...list("-", removed)] : ["Nothing changed in the outline."]),
			`Snapshot ${next.id} of ${tab.id}.`,
		].join("\n"),
	};
}

/** A function of the page's run on a node, in a world of Kiso's own. */
async function on<T>(page: WebContents, node: number, fn: string): Promise<T | undefined> {
	const { frameTree } = await ask<{ frameTree: { frame: { id: string } } }>(page, "Page.getFrameTree");
	const { executionContextId } = await ask<{ executionContextId: number }>(page, "Page.createIsolatedWorld", { frameId: frameTree.frame.id });
	const { object } = await ask<{ object: { objectId: string } }>(page, "DOM.resolveNode", { backendNodeId: node, executionContextId }).catch(() => ({ object: { objectId: "" } }));
	if (object.objectId === "") return undefined;
	return (await ask<{ result: { value?: T } }>(page, "Runtime.callFunctionOn", { objectId: object.objectId, functionDeclaration: fn, returnByValue: true })).result.value;
}

async function send(page: WebContents, action: Act, { x, y }: { x: number; y: number }, call: { readonly text?: string; readonly by?: number }, key?: NonNullable<ReturnType<typeof keyOf>>): Promise<void> {
	const input = (method: string, params: object): Promise<unknown> => page.debugger.sendCommand(method, params);
	if (action === "click") for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) await input("Input.dispatchMouseEvent", { type, x, y, button: type === "mouseMoved" ? "none" : "left", clickCount: 1 });
	else if (action === "scroll") await input("Input.dispatchMouseEvent", { type: "mouseWheel", x, y, deltaX: 0, deltaY: call.by });
	else if (action === "back") page.navigationHistory.goBack();
	else if (action === "type" && call.text !== "") await input("Input.insertText", { text: call.text });
	else {
		const k = key ?? { key: "Backspace", code: 8, modifiers: 0 };
		await input("Input.dispatchKeyEvent", { type: k.text === undefined ? "rawKeyDown" : "keyDown", key: k.key, windowsVirtualKeyCode: k.code, modifiers: k.modifiers, ...(k.text !== undefined ? { text: k.text } : {}) });
		await input("Input.dispatchKeyEvent", { type: "keyUp", key: k.key, windowsVirtualKeyCode: k.code, modifiers: k.modifiers });
	}
}
