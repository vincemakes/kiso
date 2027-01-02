import { accessibleName, FIRST_BOX, mouseAt, mouseBack, on, targetName } from "./acts.js";
import { apart } from "./script.js";
import { secretField } from "./redact.js";
import { paneName, productName } from "./names.js";
import { handOver, name } from "./live.js";
import { allowedHere, onOutside, siteOf } from "./outside.js";
import type { Act, BrowserCall, BrowserReply, Step } from "./steps.js";
import type { ModelTab } from "./tabs.js";

/**
 * ADR-0069 section 4: on an outside site, a step that cannot be taken back is asked about first, in every mode; a password, a one-time
 * code or a card number is never typed by the model. Judged by main on the target as the page has it, read in an isolated world (acts.ts
 * `on`), so the page's own scripts cannot change the answer; a form's method and address are read as attributes, which a field named
 * `action` cannot hide. It is a guess by role, name and form, and misses some (the ADR says which).
 */

/** What a target is, for this rule; read by STAKES. */
export interface Facts {
	readonly form: { readonly method: string; readonly action: string } | null;
	/** it submits its form when clicked (a submit button, an image or submit input) */
	readonly submits: boolean;
	readonly words: string;
	readonly field: boolean;
	/** a box of several lines: a textarea or an editable element */
	readonly multi: boolean;
	/** a plain link: an http(s) address, not a button by its role */
	readonly link: boolean;
	readonly search: boolean;
	readonly filled: string;
	/** for Enter in a field: the names of what would submit its form; `card`: the form holds a card field */
	readonly sends: string;
	readonly card: boolean;
	/** the words of the row or item it is in, whatever its hover shows: a yes is bound to them */
	readonly row?: string;
	/** judged by the words under the click (a long box), not by all its words */
	readonly pointed?: boolean;
	/** a radio, a checkbox or a switch: a choice, which pays nothing by itself */
	readonly choice?: boolean;
}

/** a card field, by its autocomplete, name, id or label; one definition for the field typed into and the form it is in */
const CARD = /\bcc-|cvc|cvv|card.?num|security.?code/i;
export const SECRET = new RegExp(`password|one.?time.?code|${CARD.source}`, "i");

/** what a row says of a running time, which moves between the card and the yes: a clock (h:mm), seconds, minutes and hours, in
 *  English and in Chinese. Never days, months or years, nor plain digits: they tell one bill, plan or invoice from another. */
// a clock or a unit may run straight into the next element's words ("0:42Place bid"): it ends where a digit or a lower-case letter does not follow;
// a unit in capitals where no letter follows; a one-letter unit may run into a capitalised word ("3sPlace bid"), never into "L", "Ah" or "W"
export const TIMES = /\b\d+(?::\d\d)+(?!\d)|\b\d+\s*(?:(?:[Ss]ec(?:ond)?|[Mm]in(?:ute)?|[Hh](?:ou)?r)s?(?![a-z])|(?:SEC(?:OND)?|MIN(?:UTE)?|H(?:OU)?R)S?(?![A-Za-z])|[smh](?![a-z]|[A-Z](?![a-z][a-z])))|\d+\s*(?:\u79d2|\u5206\u949f|\u5c0f\u65f6)/g;

/** Run on the target with `this` the element. A part of a button or a link is judged as it, a part of a label as its control; a
 *  control's form is its own `.form`, which a button with `form="id"` outside its form has too. A box with no role of more than 40
 *  characters is judged by the words under the click (`point`) and by its first 40; with no point, or one that cannot be read, by all. */
export const STAKES = `function (point) {
	const at = (e, n) => e?.getAttribute?.(n) ?? null, card = new RegExp(${JSON.stringify(CARD.source)}, "i"), times = new RegExp(${JSON.stringify(TIMES.source)}, "g");
	const el = this.closest?.("button, a[href], input, select, textarea, [role=button], [role=link]") ?? this.closest?.("label")?.control ?? this;
	const form = "form" in el && el.tagName !== "FORM" ? el.form : (el.closest?.("form") ?? null);
	// a field is named by its labels, not by what is written in it; a button input by its value
	// a button or a link in an editable box is no field: being editable is inherited
	const pressed = (e) => e.matches?.("button, a[href], [role=button], [role=link]") === true;
	const box = (e) => e.tagName === "TEXTAREA" || (e.isContentEditable && !pressed(e)) || (e.tagName === "INPUT" && !/^(submit|image|button|reset)$/i.test(e.type));
	const labels = (e) => [...(e.labels ?? [])].map((l) => l.textContent).join(" ");
	// a name as the engine gives it, in part: what aria-labelledby points to, a picture's alt, an SVG's title
	const by = (e) => (at(e, "aria-labelledby") ?? "").split(/\\s+/).map((id) => (id && e.getRootNode().getElementById?.(id)?.textContent) || "").join(" ");
	const drawn = (e) => [...(e.querySelectorAll?.("img[alt], svg title") ?? [])].map((p) => p.alt ?? p.textContent).join(" ");
	const named = (e) => (box(e) ? [at(e, "aria-label"), by(e), labels(e), at(e, "title")] : [at(e, "aria-label"), by(e), e.tagName === "INPUT" ? e.value : null, e.innerText ?? e.textContent, drawn(e), at(e, "title")]).filter(Boolean).join(" ").replace(/\\s+/g, " ").trim().slice(0, 300);
	const submit = (e) => (e.tagName === "BUTTON" && !/^(button|reset)$/i.test(at(e, "type") ?? "")) || (e.tagName === "INPUT" && /^(submit|image)$/i.test(e.type));
	const filled = (e) => [e.type ?? "", at(e, "autocomplete") ?? "", at(e, "name") ?? "", e.id ?? "", at(e, "aria-label") ?? "", labels(e)].join(" ");
	const submits = form !== null && submit(el), all = form === null ? [] : [...form.elements];
	const sent = (n) => (submits ? at(el, "form" + n) : null) ?? at(form, n);
	const search = el.type === "search" || at(el, "role") === "searchbox" || el.closest?.("[role=search]") !== null;
	// a form with neither a method nor an address ("" or "#" is none) is sent by the page's script, which may do anything: no GET, a search's aside
	const method = sent("method") ?? (/^#?$/.test((sent("action") ?? "").trim()) && !search ? "script" : "get");
	const field = el.tagName === "TEXTAREA" || (el.isContentEditable && !pressed(el)) || (el.tagName === "INPUT" && !/^(submit|image|button|reset|checkbox|radio|file|range|color|hidden)$/i.test(el.type));
	const whole = named(el), [x, y] = (point ?? "").split(" ").map(Number);
	let hit = point && el === this && !this.hasAttribute("role") && whole.length > 40 ? (this.getRootNode().elementFromPoint?.(x, y) ?? null) : null;
	while (hit !== null && hit !== this && this.contains(hit) && named(hit) === "") hit = hit.parentElement;
	// the row a yes is bound to: a list's item, or the nearest box with more words outside buttons than the target's own while it is
	// short ("EditDelete" is no row); less its running times
	const loose = (e) => (e.nodeType === 3 ? e.data : e.nodeType !== 1 || e.matches("button, [role=button]") ? "" : [...e.childNodes].map(loose).join("")).trim();
	const own = loose(this).length;
	let row = this.closest?.("li, tr, article, [role=row], [role=listitem], [role=option]") ?? null;
	for (let p = this.parentElement; row === null && p !== null; p = p.parentElement) if (loose(p).length > own) row = (p.textContent ?? "").trim().length <= 300 ? p : undefined;
	let said = row?.textContent ?? "";
	for (const t of row ? row.querySelectorAll("[role=timer]") : []) if (t.textContent.trim() !== "") said = said.split(t.textContent).join(" ");
	return { form: form === null ? null : { method: String(method).toLowerCase(), action: new URL(sent("action") ?? "", document.baseURI).href }, submits, words: hit !== null && this.contains(hit) ? \`\${named(hit)} | \${whole.slice(0, 40)}\` : whole, field, multi: el.tagName === "TEXTAREA" || el.isContentEditable, link: el.tagName === "A" && /^https?:/.test(el.href) && at(el, "role") !== "button", search, filled: filled(el), sends: all.filter(submit).map(named).filter(Boolean).join(" | "), card: all.some((e) => card.test(filled(e))), row: said.replace(times, " ").replace(/\\s+/g, " ").trim().slice(0, 200), pointed: hit !== null && this.contains(hit), choice: /^(radio|checkbox)$/i.test(el.type ?? "") || /^(radio|checkbox|switch|menuitemradio|menuitemcheckbox)$/.test(at(el, "role") ?? "") };
}`;
/** A key with no target goes to what has the focus, through open shadow roots; in a frame, or inside a custom element whose shadow
 *  root is closed (the focus stops at its host), it is not read (null). */
export const FOCUSED = `(() => {
	let f = document.activeElement;
	while (f?.shadowRoot?.activeElement) f = f.shadowRoot.activeElement;
	if (f === null || f === document.body || f === document.documentElement) return { form: null, submits: false, words: "", field: false, multi: false, link: false, search: false, filled: "", sends: "", card: false };
	return /^I?FRAME$/.test(f.tagName) || (f.tagName.includes("-") && f.shadowRoot === null) ? null : (${STAKES}).call(f);
})()`;

/** words of a step that completes a payment, a purchase or a transfer of money, which the model never presses; the Chinese forms as
 *  escapes (the tree holds no CJK) */
const PAYS = /\b(pay now|buy now|place (your )?order|complete (the |your )?(purchase|order)|confirm (and|&) pay|(transfer|send) money|pay)\b|\u7acb\u5373\u652f\u4ed8|\u786e\u8ba4\u652f\u4ed8|\u652f\u4ed8|\u4ed8\u6b3e|\u7acb\u5373\u8d2d\u4e70|\u63d0\u4ea4\u8ba2\u5355|\u786e\u8ba4\u8ba2\u5355|\u8f6c\u8d26|\u6c47\u6b3e/i;
/** a name that is such a command and nothing more: a plain link is handed over only then */
const COMMAND = new RegExp(`^(?:${PAYS.source})$`, "i");
/** words of a step that sends, publishes or removes, or leads towards paying */
const WORDS = /\b(send|submit|publish|post|reply|delete|remove|buy|order|checkout|check out|add to (cart|bag|basket)|confirm|cancel|refund|unsubscribe|merge|deploy|sign out|log out|transfer|donate|withdraw|(place )?bid|approve|deactivate|purchase|subscribe|start (a |your )?subscription|renew)\b|\u8ba2\u9605|\u7eed\u8ba2|\u7eed\u8d39|\u8f6c\u8ba9|\u6350\u6b3e|\u6350\u8d60|\u63d0\u73b0|\u64a4\u56de|\u51fa\u4ef7|\u6279\u51c6|\u505c\u7528|\u52a0\u5165\u8d2d\u7269\u8f66|\u53d1\u9001|\u63d0\u4ea4|\u53d1\u5e03|\u56de\u590d|\u5220\u9664|\u79fb\u9664|\u8d2d\u4e70|\u4e0b\u5355|\u7ed3\u8d26|\u7ed3\u7b97|\u786e\u8ba4|\u53d6\u6d88|\u9000\u8ba2|\u9000\u6b3e|\u5408\u5e76|\u90e8\u7f72|\u9000\u51fa/i;

/** Why a step on an outside page is asked about first (`ask`), or is the person's alone (`never`); neither when it is plain. `facts`
 *  null: the target could not be read, which is asked. `host`: the page's own. Keys as acts.ts `keyOf` reads them. */
export function stakes(step: { readonly act: Act; readonly key?: string; readonly target?: string }, facts: Facts | null, host: string): { readonly ask?: string; readonly never?: string } {
	if (step.act === "scroll" || step.act === "back") return {};
	const [, mods = "", key = ""] = /^((?:(?:Alt|Control|Ctrl|Meta|Cmd|Shift)\+)*)(.+)$/.exec(step.key ?? "") ?? [];
	const press = step.act === "press", enter = press && key === "Enter", space = press && (key === "Space" || key === " ");
	// one character types, as Space does in a field
	const typing = step.act === "type" || (press && !enter && /^(Space|.)$/u.test(key) && !/Control|Ctrl|Meta|Cmd/.test(mods));
	if (press && !enter && !space && !typing) return {};
	// what is in a frame has no entry in the outline (outline.ts), so it is never acted on; what cannot be read is asked
	if (facts === null) return { ask: `${productName()} could not read what it would act on` };
	if (typing && (step.act === "type" || facts.field) && SECRET.test(facts.filled)) return { never: "it is a password, one-time code or card field" };
	// Space on what is not a field presses it
	if (space && !facts.field) return stakes({ act: "click" }, facts, host);
	if (step.act !== "click" && !enter) return {};
	// a click in a field only puts the caret there
	if (step.act === "click" && facts.field) return {};
	const form = facts.form;
	// Enter in a form's field presses its submit, so it is judged by the submit's names
	const inField = enter && facts.field;
	const name = inField ? (form !== null ? facts.sends : "") : facts.words;
	const pays = PAYS.exec(name)?.[0];
	const plainLink = !inField && facts.link && !COMMAND.test(name.replace(/^[\s\p{P}\p{S}]+|[\s\p{P}\p{S}]+$/gu, ""));
	// a choice that says "pay" (Pay in store) chooses, it pays nothing: asked, not handed over
	if (pays !== undefined && !plainLink && !facts.choice) return { never: `${inField ? "Enter here presses a submit that" : "its name"} says "${pays}", which pays or moves money` };
	if (form !== null && (inField || facts.submits) && facts.card) return { never: "it sends a form with a card field, which may pay" };
	if (enter && mods !== "") return { ask: `${step.key} may send what is written` };
	const site = form !== null ? siteOf(form.action) : null, away = form !== null && site !== host;
	// an address that is no site's (mailto:, data:) is the page's to write: only its kind is said
	const kind = /^[a-z][a-z0-9+.-]*:/i.exec(form?.action ?? "")?.[0].toLowerCase();
	const to = site !== null ? `${site}, another host` : `${kind !== undefined ? `a ${kind}` : "an"} address, which is no site`;
	if (form !== null && (inField || facts.submits) && (form.method !== "get" || away)) return { ask: away ? `it sends a form to ${to}` : "it sends a form" };
	if (inField && !facts.search && (form === null || facts.multi || facts.sends === "")) return { ask: form === null ? "Enter in a field outside a form may send what is written" : facts.multi ? "Enter in a box of several lines may send what is written" : "Enter here may send its form, which has no named button" };
	const word = (pays !== undefined ? [pays] : WORDS.exec(name))?.[0];
	return word !== undefined ? { ask: `${inField ? "Enter here presses a submit that" : "its name"} says "${word}"` } : {};
}

/** What main says of a step on an outside page, read on its target as the page has it now; a target that does not answer is not read.
 *  It is judged by the name the model read as well, each name alone. `seal`: what the person's yes is bound to, the host, the page's
 *  path, the target, its name, its row, and its form's method and host. */
async function judged(tab: ModelTab, step: Step, at?: string): Promise<ReturnType<typeof stakes> & { readonly seal: string; readonly facts: Facts | null; readonly host: string }> {
	const node = /^e(\d+)$/.exec(step.target ?? "")?.[1];
	const read = async (point?: string): Promise<Facts | null | undefined> => (node !== undefined ? on<Facts>(tab.page, Number(node), STAKES, point) : step.act === "press" ? (await apart(tab.page))<Facts | null>(FOCUSED) : undefined);
	// a card is judged where the act will click, in view and hovered as the act will (acts.ts), but only on a page the model holds with
	// nothing running on it: the person's page is not moved, nor one an act is between its hover and its press on; else by all its words
	const idle = (): boolean => tab.lease.holder === "agent" && tab.use.calls === 0 && allowedHere(tab.page);
	const was = mouseAt.get(tab.page);
	const hovered = node !== undefined && at === undefined && idle() ? await hoverAt(tab, Number(node), idle) : undefined;
	const facts = (await read(hovered ?? at).catch(() => undefined)) ?? null;
	// the page left as the model last saw it, after a no as well; one whose hover words stay after the mouse left meets STALE once
	if (hovered !== undefined && idle()) await mouseBack(tab.page, was);
	const host = siteOf(tab.page.getURL()) ?? "";
	// not for a box judged where it is clicked: the engine names a focusable row from all its words
	const known = step.snapshot !== undefined && step.target !== undefined && facts !== null && facts.pointed !== true ? accessibleName(tab, step.snapshot, step.target) : undefined;
	const [byWords, byName] = [stakes(step, facts, host), known ? stakes(step, { ...facts!, words: known, filled: `${facts!.filled} ${known}` }, host) : {}];
	const verdict = byWords.never !== undefined ? byWords : byName.never !== undefined ? byName : byWords.ask !== undefined ? byWords : byName;
	return { ...verdict, facts, host, seal: JSON.stringify([host, URL.parse(tab.page.getURL())?.pathname, step.target, facts?.words, facts?.row, facts?.form?.method, siteOf(facts?.form?.action ?? "")]) };
}

/** The target brought into view and the mouse moved to its centre, as an act does before it presses: that point, "x y". */
async function hoverAt(tab: ModelTab, node: number, idle: () => boolean): Promise<string | undefined> {
	const send = (method: string, params: object): Promise<unknown> => Promise.resolve().then(() => tab.page.debugger.sendCommand(method, params)).catch(() => undefined);
	await send("DOM.scrollIntoViewIfNeeded", { backendNodeId: node });
	const [x, y] = await on<unknown>(tab.page, node, MIDDLE).then((at) => (Array.isArray(at) ? (at as number[]) : []), () => []);
	// still the model's, with nothing else running, after the scroll: else the mouse stays where it is
	if (typeof x !== "number" || typeof y !== "number" || !idle()) return undefined;
	const drawn = { x: x * tab.size.scale, y: y * tab.size.scale };
	await send("Input.dispatchMouseEvent", { type: "mouseMoved", ...drawn, button: "none" });
	mouseAt.set(tab.page, drawn);
	return `${x} ${y}`;
}
const MIDDLE = `function () { const r = ${FIRST_BOX}; return [r.left + r.width / 2, r.top + r.height / 2]; }`;

/** A call on an outside page before main does it: a step is judged for its card (`ask`); the rest as outside.ts says. */
export async function outsideCall(tab: ModelTab, call: BrowserCall): Promise<BrowserReply | undefined> {
	if (call.op !== "judge" || !("step" in call) || call.step === undefined) return onOutside(call);
	const { ask, seal, facts, host } = await judged(tab, call.step);
	// the card shows what the yes is bound to: the host and the name in the seal, and that it may not be undone
	const words = facts?.words || (call.step.snapshot !== undefined && call.step.target !== undefined ? targetName(tab, call.step.snapshot, call.step.target) : undefined);
	if (call.call !== undefined) name(tab, { call: call.call, site: host, ...(words ? { name: words } : {}), ...(call.step.act === "type" && facts !== null ? { field: secret(facts, words) } : {}), ...(ask !== undefined ? { undo: true } : {}) });
	return { text: ask ?? "", ask: ask !== undefined, ...(ask !== undefined ? { seal } : {}) };
}

/** whether what is typed into a field may be a secret, by its kind and by its name, as acts.ts judges it to keep it out of answers */
const secret = (facts: Facts, name: string | undefined): "secret" | "plain" => (SECRET.test(facts.filled) || secretField(`${facts.filled} ${name ?? ""}`) ? "secret" : "plain");

/** What main says of a call on a page of this computer, for its card: its host and port, what it acts on by its name in the snapshot
 *  the model named, and for `type` whether the field is a secret one. */
export async function namedHere(tab: ModelTab, call: BrowserCall): Promise<undefined> {
	if (call.op !== "judge" || !("page" in call) || call.call === undefined) return undefined;
	const { call: id, step } = call;
	const node = /^e(\d+)$/.exec(step?.target ?? "")?.[1];
	const facts = step?.act === "type" && node !== undefined ? await on<Facts>(tab.page, Number(node), STAKES).catch(() => undefined) : undefined;
	const named = step?.snapshot !== undefined && step.target !== undefined ? targetName(tab, step.snapshot, step.target) : undefined;
	name(tab, { call: id, site: URL.parse(tab.page.getURL())?.host ?? "", ...(named ? { name: named } : {}), ...(facts ? { field: secret(facts, named) } : {}) });
	return undefined;
}

/** An act on an outside page, judged again as it runs, at the point it clicks (`at`): the page may have changed under the card. The
 *  person's fields go to them. */
export async function beforeAct(tab: ModelTab, call: Step & { readonly allowed: boolean; readonly seal?: string }, at?: string): Promise<BrowserReply | undefined> {
	const { ask, never, seal } = await judged(tab, call, at);
	if (never !== undefined) {
		// after the call ends (live.ts): a take while it runs would answer it as taken over
		void handOver(tab);
		return { text: `Page ${tab.id}: nothing was done to ${call.target}: ${never}, and that is the person's to do. The person has the page now. Ask them to do it in ${paneName()} and to return control, then look again.`, error: "refused" };
	}
	if (ask !== undefined && !call.allowed) return { text: `Nothing was done: ${ask}, and a step that cannot be taken back is asked about first. The page changed since it was judged, and nobody was asked for this one: look again.`, error: "refused" };
	if (call.allowed && call.seal !== seal && (ask !== undefined || call.seal !== undefined)) return { text: "Nothing was done: what the person said yes to has changed since (the host, the page, the target, its name, its row or where its form goes). Look again: it is asked again.", error: "refused" };
	return undefined;
}
