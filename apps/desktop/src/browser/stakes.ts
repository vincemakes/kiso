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
}

/** Run on the target with `this` the element. */
export const STAKES = `function () {
	const el = this, at = (e, n) => e?.getAttribute?.(n) ?? null, form = el.closest?.("form") ?? null;
	const submits = form !== null && ((el.tagName === "BUTTON" && !/^(button|reset)$/i.test(at(el, "type") ?? "")) || (el.tagName === "INPUT" && /^(submit|image)$/i.test(el.type)));
	const sent = (n) => (submits ? at(el, "form" + n) : null) ?? at(form, n);
	const words = [at(el, "aria-label"), el.tagName === "INPUT" ? el.value : null, el.innerText ?? el.textContent, at(el, "title")].filter(Boolean).join(" ").replace(/\\s+/g, " ").slice(0, 300);
	const field = el.tagName === "TEXTAREA" || el.isContentEditable || (el.tagName === "INPUT" && !/^(submit|image|button|reset|checkbox|radio|file|range|color|hidden)$/i.test(el.type));
	return { form: form === null ? null : { method: String(sent("method") ?? "get").toLowerCase(), action: new URL(sent("action") ?? "", document.baseURI).href }, submits, words, field, search: el.type === "search" || at(el, "role") === "searchbox" || el.closest?.("[role=search]") !== null, filled: [el.type ?? "", at(el, "autocomplete") ?? "", at(el, "name") ?? "", el.id ?? ""].join(" ") };
}`;

/** words of a step that sends, publishes, removes or pays; the Chinese forms as escapes (the tree holds no CJK) */
const WORDS = /\b(send|submit|publish|post|reply|delete|remove|pay|buy|order|checkout|check out|confirm|transfer|cancel|unsubscribe|merge|deploy|sign out|log out)\b|\u53d1\u9001|\u63d0\u4ea4|\u53d1\u5e03|\u56de\u590d|\u5220\u9664|\u79fb\u9664|\u652f\u4ed8|\u4ed8\u6b3e|\u8d2d\u4e70|\u4e0b\u5355|\u7ed3\u8d26|\u786e\u8ba4|\u8f6c\u8d26|\u53d6\u6d88|\u9000\u8ba2|\u5408\u5e76|\u90e8\u7f72|\u9000\u51fa/i;
const SECRET = /password|one-time-code|\bcc-/i;

/** Why a step on an outside page is asked about first (`ask`), or is the person's alone (`never`); neither when it is plain. `facts`
 *  null: the target could not be read, which is asked. `host`: the page's own. */
export function stakes(step: { readonly act: Act; readonly key?: string; readonly target?: string }, facts: Facts | null, host: string): { readonly ask?: string; readonly never?: string } {
	if (step.act === "scroll" || step.act === "back") return {};
	if (step.act === "type") return facts !== null && SECRET.test(facts.filled) ? { never: "it is a password, one-time code or card field, which is the person's to type" } : {};
	const enter = step.act === "press" && /(^|\+)Enter$/i.test(step.key ?? "");
	if (step.act === "press" && !enter) return {};
	if (enter && /\+/.test(step.key ?? "")) return { ask: `${step.key} may send what is written` };
	if (facts === null) return { ask: "Kiso could not read what it would act on" };
	const form = facts.form;
	const away = form !== null && siteOf(form.action) !== host;
	const sends = (enter && facts.field) || facts.submits;
	if (form !== null && sends && (form.method !== "get" || away)) return { ask: away ? `it sends a form to ${siteOf(form.action) ?? form.action}, another host` : "it sends a form" };
	if (enter && facts.field && form === null && !facts.search) return { ask: "Enter in a field outside a form may send what is written" };
	const word = WORDS.exec(facts.words)?.[0];
	return word !== undefined && !(enter && facts.field) ? { ask: `its name says "${word}"` } : {};
}

/** What main says of a step on an outside page, read on its target as the page has it now; a target that does not answer is not read. */
async function judged(tab: ModelTab, step: Step): Promise<ReturnType<typeof stakes>> {
	const node = /^e(\d+)$/.exec(step.target ?? "")?.[1];
	const facts = node === undefined ? null : ((await on<Facts>(tab.page, Number(node), STAKES).catch(() => undefined)) ?? null);
	return stakes(step, facts, siteOf(tab.page.getURL()) ?? "");
}

/** A call on an outside page before main does it: a step is judged for its card (`ask`); the rest as outside.ts says. */
export async function outsideCall(tab: ModelTab, call: BrowserCall): Promise<BrowserReply | undefined> {
	if (call.op !== "judge" || !("step" in call) || call.step === undefined) return onOutside(call);
	const { ask } = await judged(tab, call.step);
	return { text: ask ?? "", ask: ask !== undefined };
}

/** An act on an outside page, judged again as it runs: the page may have changed under the card. The person's fields go to them. */
export async function beforeAct(tab: ModelTab, call: Step & { readonly allowed: boolean }): Promise<BrowserReply | undefined> {
	const { ask, never } = await judged(tab, call);
	if (never !== undefined) {
		// after the call ends: a take while it runs would answer it as taken over
		setTimeout(() => void tab.lease.take(), 0);
		return { text: `Page ${tab.id}: nothing was typed into ${call.target}: ${never}. The person has the page now. Ask them to fill it in the Browser tab and to return control, then look again.`, error: "refused" };
	}
	if (ask !== undefined && !call.allowed) return { text: `Nothing was done: ${ask}, and a step that cannot be taken back is asked about first. The page changed since it was judged, and nobody was asked for this one: look again.`, error: "refused" };
	return undefined;
}
