import { on } from "./acts.js";
import { onOutside, siteOf } from "./outside.js";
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
	readonly search: boolean;
	readonly filled: string;
	/** for Enter in a field: the names of what would submit its form; `card`: the form holds a card field */
	readonly sends: string;
	readonly card: boolean;
}

/** Run on the target with `this` the element. */
export const STAKES = `function () {
	const el = this, at = (e, n) => e?.getAttribute?.(n) ?? null, form = el.closest?.("form") ?? null;
	const named = (e) => [at(e, "aria-label"), e.tagName === "INPUT" ? e.value : null, e.innerText ?? e.textContent, at(e, "title")].filter(Boolean).join(" ").replace(/\\s+/g, " ").slice(0, 300);
	const submit = (e) => (e.tagName === "BUTTON" && !/^(button|reset)$/i.test(at(e, "type") ?? "")) || (e.tagName === "INPUT" && /^(submit|image)$/i.test(e.type));
	const submits = form !== null && submit(el), all = form === null ? [] : [...form.elements];
	const sent = (n) => (submits ? at(el, "form" + n) : null) ?? at(form, n);
	const words = named(el);
	const field = el.tagName === "TEXTAREA" || el.isContentEditable || (el.tagName === "INPUT" && !/^(submit|image|button|reset|checkbox|radio|file|range|color|hidden)$/i.test(el.type));
	return { form: form === null ? null : { method: String(sent("method") ?? "get").toLowerCase(), action: new URL(sent("action") ?? "", document.baseURI).href }, submits, words, field, search: el.type === "search" || at(el, "role") === "searchbox" || el.closest?.("[role=search]") !== null, filled: [el.type ?? "", at(el, "autocomplete") ?? "", at(el, "name") ?? "", el.id ?? ""].join(" "), sends: all.filter(submit).map(named).join(" | "), card: all.some((e) => /^cc-/i.test(at(e, "autocomplete") ?? "") || /cvc|cvv|card.?num/i.test((at(e, "name") ?? "") + " " + e.id)) };
}`;

/** words of a step that completes a payment, a purchase or a transfer of money, which the model never presses; the Chinese forms as
 *  escapes (the tree holds no CJK) */
const PAYS = /\b(pay now|buy now|place (your )?order|complete (the |your )?(purchase|order)|confirm (and|&) pay|(transfer|send) money|pay)\b|\u652f\u4ed8|\u4ed8\u6b3e|\u7acb\u5373\u8d2d\u4e70|\u63d0\u4ea4\u8ba2\u5355|\u786e\u8ba4\u8ba2\u5355|\u8f6c\u8d26|\u6c47\u6b3e/i;
/** words of a step that sends, publishes or removes, or leads towards paying */
const WORDS = /\b(send|submit|publish|post|reply|delete|remove|buy|order|checkout|check out|add to (cart|bag|basket)|confirm|cancel|unsubscribe|merge|deploy|sign out|log out)\b|\u52a0\u5165\u8d2d\u7269\u8f66|\u53d1\u9001|\u63d0\u4ea4|\u53d1\u5e03|\u56de\u590d|\u5220\u9664|\u79fb\u9664|\u8d2d\u4e70|\u4e0b\u5355|\u7ed3\u8d26|\u7ed3\u7b97|\u786e\u8ba4|\u53d6\u6d88|\u9000\u8ba2|\u5408\u5e76|\u90e8\u7f72|\u9000\u51fa/i;
const SECRET = /password|one-time-code|\bcc-/i;

/** Why a step on an outside page is asked about first (`ask`), or is the person's alone (`never`); neither when it is plain. `facts`
 *  null: the target could not be read, which is asked. `host`: the page's own. */
export function stakes(step: { readonly act: Act; readonly key?: string; readonly target?: string }, facts: Facts | null, host: string): { readonly ask?: string; readonly never?: string } {
	if (step.act === "scroll" || step.act === "back") return {};
	const enter = step.act === "press" && /(^|\+)Enter$/i.test(step.key ?? "");
	if (step.act === "press" && !enter) return {};
	// what is in a frame has no entry in the outline (outline.ts), so it is never acted on; what cannot be read is asked
	if (facts === null) return { ask: "Kiso could not read what it would act on" };
	if (step.act === "type") return SECRET.test(facts.filled) ? { never: "it is a password, one-time code or card field" } : {};
	const form = facts.form;
	const sends = (enter && facts.field) || facts.submits;
	// Enter in a form's field presses its submit
	const pays = PAYS.exec(enter && facts.field ? (form !== null ? facts.sends : "") : facts.words)?.[0];
	if (pays !== undefined) return { never: `${enter && facts.field ? "Enter here presses a submit that" : "its name"} says "${pays}", which pays or moves money` };
	if (form !== null && sends && facts.card) return { never: "it sends a form with a card field, which may pay" };
	if (enter && /\+/.test(step.key ?? "")) return { ask: `${step.key} may send what is written` };
	const away = form !== null && siteOf(form.action) !== host;
	if (form !== null && sends && (form.method !== "get" || away)) return { ask: away ? `it sends a form to ${siteOf(form.action) ?? form.action}, another host` : "it sends a form" };
	if (enter && facts.field && form === null && !facts.search) return { ask: "Enter in a field outside a form may send what is written" };
	const word = WORDS.exec(facts.words)?.[0];
	return word !== undefined && !(enter && facts.field) ? { ask: `its name says "${word}"` } : {};
}

/** What main says of a step on an outside page, read on its target as the page has it now; a target that does not answer is not read.
 *  `seal`: what the person's yes is bound to, the host, the target, its name, and its form's method and host. */
async function judged(tab: ModelTab, step: Step): Promise<ReturnType<typeof stakes> & { readonly seal: string }> {
	const node = /^e(\d+)$/.exec(step.target ?? "")?.[1];
	const facts = node === undefined ? null : ((await on<Facts>(tab.page, Number(node), STAKES).catch(() => undefined)) ?? null);
	const host = siteOf(tab.page.getURL()) ?? "";
	return { ...stakes(step, facts, host), seal: JSON.stringify([host, step.target, facts?.words, facts?.form?.method, siteOf(facts?.form?.action ?? "")]) };
}

/** A call on an outside page before main does it: a step is judged for its card (`ask`); the rest as outside.ts says. */
export async function outsideCall(tab: ModelTab, call: BrowserCall): Promise<BrowserReply | undefined> {
	if (call.op !== "judge" || !("step" in call) || call.step === undefined) return onOutside(call);
	const { ask, seal } = await judged(tab, call.step);
	return { text: ask ?? "", ask: ask !== undefined, ...(ask !== undefined ? { seal } : {}) };
}

/** An act on an outside page, judged again as it runs: the page may have changed under the card. The person's fields go to them. */
export async function beforeAct(tab: ModelTab, call: Step & { readonly allowed: boolean; readonly seal?: string }): Promise<BrowserReply | undefined> {
	const { ask, never, seal } = await judged(tab, call);
	if (never !== undefined) {
		// after the call ends: a take while it runs would answer it as taken over
		setTimeout(() => void tab.lease.take(), 0);
		return { text: `Page ${tab.id}: nothing was done to ${call.target}: ${never}, and that is the person's to do. The person has the page now. Ask them to do it in the Browser tab and to return control, then look again.`, error: "refused" };
	}
	if (ask !== undefined && !call.allowed) return { text: `Nothing was done: ${ask}, and a step that cannot be taken back is asked about first. The page changed since it was judged, and nobody was asked for this one: look again.`, error: "refused" };
	if (call.allowed && call.seal !== seal && (ask !== undefined || call.seal !== undefined)) return { text: "Nothing was done: what the person said yes to has changed since (the host, the target, its name or where its form goes). Look again: it is asked again.", error: "refused" };
	return undefined;
}
