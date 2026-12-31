import type { WebContents } from "electron";
import type { AxNode, DomSnapshot } from "./outline.js";
import { thrown } from "./record.js";
import { cleaner, secretField, type Clean } from "./redact.js";

/**
 * What is run inside a model's page, through its debugger: Kiso's own questions, in a world of their own where nothing the page changed
 * is met, and the model's `eval`, in the page's world, where it finds the page's own state.
 */

/** one question to the page; one that runs without end answers none */
export const ANSWER_MS = 4_000;
export const EVAL_MS = 5_000;
/** a longer value is not read: it is cleaned whole or not at all */
const MAX_READ = 1_000_000;

export class Busy extends Error {}
export const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
export const after = (ms: number): Promise<undefined> => new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));

/** Whether the page has stopped loading, waited for this long at most. */
export async function loaded(page: WebContents, ms: number): Promise<boolean> {
	for (const end = Date.now() + ms; !page.isDestroyed(); await after(50)) {
		if (!page.isLoading()) return true;
		if (Date.now() >= end) return false;
	}
	return false;
}
export const inTime = <T>(answer: Promise<T>, ms: number = ANSWER_MS): Promise<T> => Promise.race([answer, pause(ms).then(() => Promise.reject(new Busy()))]);

/** Kiso's own world in the page as it is now. Through the debugger, since Electron's own way waits until the page has loaded. */
export async function apart(page: WebContents): Promise<<T>(expression: string) => Promise<T>> {
	const { frameTree } = await inTime(page.debugger.sendCommand("Page.getFrameTree"));
	const { executionContextId: contextId } = await inTime(page.debugger.sendCommand("Page.createIsolatedWorld", { frameId: frameTree.frame.id }));
	return async <T>(expression: string): Promise<T> => (await inTime(page.debugger.sendCommand("Runtime.evaluate", { expression, contextId, returnByValue: true }))).result.value as T;
}

/** every field that holds something, in the page, its frames and its open shadow roots: [type, autocomplete, its names, value] */
export const READ_FIELDS = `(() => {
	const out = [];
	const read = (root) => {
		for (const e of root.querySelectorAll("*")) {
			if (e.shadowRoot) read(e.shadowRoot);
			if (e.tagName === "IFRAME" && e.contentDocument) read(e.contentDocument);
			if (/^(INPUT|TEXTAREA)$/.test(e.tagName) && e.value && !/^(checkbox|radio|submit|button|reset|image|range|color|file)$/.test(e.type))
				out.push([e.type, e.getAttribute("autocomplete") ?? "", [e.name, e.id, e.placeholder, e.getAttribute("aria-label"), ...[...(e.labels ?? [])].map((l) => l.textContent)].join(" "), e.value]);
		}
	};
	read(document);
	return out;
})()`;

/** The values of its password, one-time-code and card fields, and of those named like a secret. */
export const secretsOf = async (page: WebContents): Promise<string[]> => secretsIn(await (await apart(page))<[string, string, string, string][]>(READ_FIELDS));
/** The same, of the fields READ_FIELDS read. */
export const secretsIn = (fields: readonly (readonly [string, string, string, string])[]): string[] =>
	fields.filter(([type, filled, names]) => type === "password" || /password|one-time-code|\bcc-/i.test(filled) || secretField(names)).map(([, , , value]) => value).filter((value) => value.length <= MAX_READ);

/** The value of a script of the model's as JSON; or what came instead, in words, and whether it may still run. */
export type Evaluated = { readonly json: string } | { readonly said: string } | { readonly error: string };

const tooLong = (length: number): Evaluated => ({ said: `It ran. Its value is ${length} characters long, which is too much to be read: ask for less of it.` });

/** Once, and never again by itself: whatever went wrong, it may have taken effect. */
export async function evaluate(page: WebContents, expression: string): Promise<Evaluated> {
	const run = async (): Promise<Evaluated> => {
		const first = await page.debugger.sendCommand("Runtime.evaluate", { expression, replMode: true, awaitPromise: true, timeout: EVAL_MS, objectGroup: "eval" });
		if (first.exceptionDetails !== undefined) return { error: `It threw: ${thrown(first.exceptionDetails)}` };
		const { objectId, type, value, unserializableValue } = first.result;
		if (objectId === undefined) return type === "undefined" || unserializableValue !== undefined ? { said: unserializableValue ?? "undefined" } : value === undefined ? { said: type } : String(value).length > MAX_READ ? tooLong(String(value).length) : { json: JSON.stringify(value) };
		const functionDeclaration = `async function (v) { v = await v; const s = JSON.stringify(v); return s === undefined ? { none: typeof v } : s.length > ${MAX_READ} ? { long: s.length } : { json: s }; }`;
		const { result, exceptionDetails } = await page.debugger.sendCommand("Runtime.callFunctionOn", { objectId, functionDeclaration, arguments: [{ objectId }], awaitPromise: true, returnByValue: true });
		if (exceptionDetails !== undefined) return { error: `It ran, and its value could not be had: ${thrown(exceptionDetails)}` };
		const { json, long, none } = result.value as { json?: unknown; long?: unknown; none?: unknown };
		if (typeof json === "string") return { json };
		return long !== undefined ? tooLong(Number(long)) : { said: `${none === "undefined" ? "" : "It has no JSON value: "}${String(none)}` };
	};
	try {
		return await inTime(run(), EVAL_MS);
	} catch (error) {
		return { error: error instanceof Busy || /terminated/i.test((error as Error).message) ? `It did not end in ${EVAL_MS / 1_000} seconds.` : `The page gave no answer to it: ${(error as Error).message}.` };
	} finally {
		if (!page.isDestroyed()) void page.debugger.sendCommand("Runtime.releaseObjectGroup", { objectGroup: "eval" }).catch(() => undefined);
	}
}

/** The document now: the main frame and its loader. */
export async function docOf(page: WebContents): Promise<string> {
	const { frame } = (await inTime(page.debugger.sendCommand("Page.getFrameTree")) as { frameTree: { frame: { id: string; loaderId: string } } }).frameTree;
	return `${frame.id} ${frame.loaderId}`;
}

/** a page that is given no time to draw after it scrolled or changed its width is seen half done */
const SETTLE_MS = 300;
/** the model's view of a page: as high as always */
const HEIGHT = 800;

/** The page's width and height, and how much smaller it is drawn where the person sees it (live.ts): the model's picture and every
 *  position in the page stay the page's own. */
export const metrics = (page: WebContents, size: { readonly width: number; readonly scale: number }): Promise<unknown> =>
	inTime(page.debugger.sendCommand("Emulation.setDeviceMetricsOverride", { width: size.width, height: HEIGHT, deviceScaleFactor: 1, mobile: false, scale: size.scale }));

/** Its width, kept until another is given, and how far down it stands: where it is asked to, or where it stood. */
export async function frame(page: WebContents, size: { width: number; readonly scale: number }, view: { readonly width?: number; readonly scroll?: number }, resized: () => void = () => undefined): Promise<{ readonly top: number; readonly height: number }> {
	if ((view.width ?? size.width) !== size.width) (size.width = view.width!), resized();
	await metrics(page, size);
	// in a world of its own: what the page made of `scrollTo` is not asked
	const run = await apart(page);
	if (view.scroll !== undefined) await run(`scrollTo({ top: ${view.scroll}, behavior: "instant" })`);
	await pause(SETTLE_MS);
	return run(`({ top: Math.round(scrollY), height: Math.max(document.documentElement?.scrollHeight ?? 0, innerHeight) })`);
}

/** The picture and the outline of one document, and which document; `moved` when it was not one. */
export async function seen(page: WebContents, wanted: boolean): Promise<{ readonly nodes: readonly AxNode[]; readonly dom?: DomSnapshot; readonly picture?: Uint8Array; readonly moved: boolean; readonly doc: string }> {
	const ask = <T>(method: string, params?: object): Promise<T> => inTime(page.debugger.sendCommand(method, params) as Promise<T>);
	const before = await docOf(page);
	const shot = wanted ? await ask<{ data: string }>("Page.captureScreenshot", { format: "jpeg", quality: 70 }) : undefined;
	const { nodes } = await ask<{ nodes: AxNode[] }>("Accessibility.getFullAXTree");
	// what can be clicked that has no role (outline.ts `clickables`): 1 to 67 ms on pages of 50 to 15,685 nodes
	const dom = await ask<DomSnapshot>("DOMSnapshot.captureSnapshot", { computedStyles: ["cursor"] }).catch(() => undefined);
	const doc = await docOf(page);
	return { nodes, ...(dom !== undefined ? { dom } : {}), ...(shot !== undefined ? { picture: Buffer.from(shot.data, "base64") } : {}), moved: doc !== before, doc };
}

const KEPT_SECRETS = 200;
/** What takes a page's secrets out of its words, with what its fields hold now. */
export async function cleanOf({ page, record }: { readonly page: WebContents; readonly record: { readonly secrets: Set<string> } }): Promise<Clean> {
	for (const value of await secretsOf(page)) record.secrets.add(value);
	for (const value of record.secrets) if (record.secrets.size > KEPT_SECRETS) record.secrets.delete(value);
	return cleaner(record.secrets);
}
