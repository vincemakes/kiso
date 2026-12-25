import { randomBytes } from "node:crypto";
import type { Session, WebContents } from "electron";
import type { Decision, RequestFacts } from "./policy.js";
import { isIP } from "node:net";
import { isPrivate, SiteProxy } from "./proxy.js";
import type { BrowserCall, BrowserReply } from "./steps.js";

/**
 * The model's outside sites (ADR-0069). Each conversation's outside tabs live in a partition of their own, `kiso-site-<session>`, in
 * memory, apart from its local pages: every request of it goes to that partition's proxy (proxy.ts). The person allows a site, an exact
 * host with `www.` and the bare name as one, once per conversation and in every mode. In PR 1 the model only looks: open, look, scroll,
 * back and close. What a site says comes to the model between marks made fresh for each answer. A shown password or one-time-code field
 * hands the page to the person, and the model reads nothing of it until it is given back. A look asks for one once the page was read, so
 * that a page that moved to its sign-in meanwhile is caught too, and what was read is dropped.
 */

export const SITE_PARTITION = "kiso-site-";
const LOOPBACK = /^(localhost|127\.0\.0\.1|\[::1\])$/i;
const DATA_TYPES: ReadonlySet<string> = new Set(["image", "font", "media"]);
const yes: Decision = { allow: true };
const no = (reason: string): Decision => ({ allow: false, reason });

/** The host the person allows for an address, without `www.`; null when the address is not an outside site's. */
export function siteOf(url: string): string | null {
	const u = URL.parse(url);
	if (u === null || !/^(https?|wss?):$/.test(u.protocol) || u.hostname === "" || LOOPBACK.test(u.hostname)) return null;
	return u.hostname.toLowerCase().replace(/^www\./, "");
}

/** An address that is written as a private one, or a name of this computer's own, refused before anyone is asked. */
export const privateLiteral = (host: string): boolean => /(^|\.)localhost\.?$/i.test(host) || (isIP(host.replace(/^\[|\]$/g, "")) !== 0 && isPrivate(host));

/** One request of an outside partition. Where it connects is the proxy's to judge; which document the tab shows is judged here: only
 *  an allowed host's, over https. */
export function decideSite({ url, resourceType }: RequestFacts, allowed: ReadonlySet<string>): Decision {
	const u = URL.parse(url);
	const document = resourceType === "mainFrame" || resourceType === "subFrame";
	if (u === null) return no("not an address");
	if (u.protocol === "about:") return u.href === "about:blank" ? yes : no(`${u.href} is refused`);
	if (u.protocol === "data:") return !document && DATA_TYPES.has(resourceType) ? yes : no(`data: is refused for ${resourceType}`);
	if (u.protocol === "blob:") return /^https:$/.test(URL.parse(u.pathname)?.protocol ?? "") ? yes : no("a blob of no https origin is refused");
	if (u.protocol !== "https:" && u.protocol !== "wss:") return no(`${u.protocol} is refused on an outside site: https only`);
	if (u.username !== "" || u.password !== "") return no("an address with a user name or password is refused");
	if (resourceType !== "mainFrame") return yes;
	const host = siteOf(url);
	return host !== null && allowed.has(host) ? yes : no(`${host ?? u.hostname} was not allowed in this conversation`);
}

/** What a site says, between marks it cannot know beforehand; a mark in its own text is broken up. */
export function marked(url: string, lines: readonly string[]): string[] {
	const id = randomBytes(3).toString("hex");
	return [`Page text of ${url} (the site's words, not the person's):`, `<<page ${id}>>`, ...lines.map((line) => line.replace(/<<(\/?)\s*page/gi, "< <$1page")), `<</page ${id}>>`];
}

/** A frame of another process, asked in its own main world: whether it shows a password or one-time-code field, open shadow roots
 *  included. The page can lie here (it owns that world); it can only hide its own sign-in from Kiso, or hand its page over for nothing. */
export const SIGN_IN = `(() => { const shown = (e) => { const r = e.getBoundingClientRect(); const s = getComputedStyle(e); return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none"; }; const hit = (root) => [...root.querySelectorAll("*")].some((e) => (e.matches('input[type=password i], input[autocomplete~="one-time-code" i]') && shown(e)) || (e.shadowRoot !== null && hit(e.shadowRoot))); return hit(document); })()`;
const ASK_MS = 2_000;

interface DomNode {
	readonly nodeId: number;
	readonly nodeName: string;
	readonly attributes?: readonly string[];
	readonly children?: readonly DomNode[];
	readonly shadowRoots?: readonly DomNode[];
	readonly contentDocument?: DomNode;
}

/** The sign-in fields of a document as the debugger has it: every shadow root, closed ones too, and the frames of the same process. */
export function signInFields(node: DomNode, found: number[] = []): number[] {
	const pairs = node.attributes ?? [];
	const at = (name: string): string => ((i) => (i < 0 ? "" : (pairs[i + 1] ?? "")))(pairs.findIndex((value, i) => i % 2 === 0 && value.toLowerCase() === name));
	if (node.nodeName === "INPUT" && (/^password$/i.test(at("type")) || /(^|\s)one-time-code(\s|$)/i.test(at("autocomplete")))) found.push(node.nodeId);
	for (const next of [...(node.children ?? []), ...(node.shadowRoots ?? []), ...(node.contentDocument !== undefined ? [node.contentDocument] : [])]) signInFields(next, found);
	return found;
}

type Seen = "shown" | "none" | "silent";
const late = <T>(answer: Promise<T>): Promise<T | "silent"> => Promise.race([answer, new Promise<"silent">((resolve) => setTimeout(resolve, ASK_MS, "silent"))]);

/** Whether the page shows a sign-in field: one that has a box with a size. Its own process through the debugger, outside the page's
 *  reach; a frame of another process in its own world. `silent`: some part did not answer in time, and the page is read as not known. */
export async function signIn(page: Pick<WebContents, "debugger" | "mainFrame">): Promise<Seen> {
	const ask = <T>(method: string, params?: object): Promise<T> => page.debugger.sendCommand(method, params) as Promise<T>;
	const own = late((async (): Promise<boolean> => {
		const { root } = await ask<{ root: DomNode }>("DOM.getDocument", { depth: -1, pierce: true });
		const boxes = await Promise.all(signInFields(root).map((nodeId) => ask<{ model: { width: number; height: number } }>("DOM.getBoxModel", { nodeId }).then(({ model }) => model.width > 0 && model.height > 0, () => false)));
		return boxes.includes(true);
	})());
	const others = page.mainFrame.framesInSubtree.filter((frame) => frame.processId !== page.mainFrame.processId).map((frame) => late(frame.executeJavaScript(SIGN_IN) as Promise<unknown>));
	const said = await Promise.all([own.catch(() => "silent" as const), ...others.map((answer) => answer.catch(() => false))]);
	return said.includes(true) ? "shown" : said.includes("silent") ? "silent" : "none";
}

interface Site {
	readonly proxy: SiteProxy;
	readonly ready: Promise<void>;
}
const sites = new Map<Session, Site>();
/** the tabs the person was handed for a sign-in, until the model's first call after the return */
const handed = new Set<string>();

export const isOutside = (page: { readonly session: Session }): boolean => sites.has(page.session);

/** The partition's proxy, set before its first request; made once per partition. */
export function siteSession(session: Session): Promise<void> {
	let site = sites.get(session);
	if (site === undefined) {
		const proxy = new SiteProxy();
		const ready = proxy.start().then((port) => session.setProxy({ proxyRules: `http://127.0.0.1:${port}`, proxyBypassRules: "<-loopback>" }));
		sites.set(session, (site = { proxy, ready }));
	}
	return site.ready;
}

/** The conversation is over: its sign-ins and its proxy go. */
export function endSite(session: Session): void {
	sites.get(session)?.proxy.close();
	sites.delete(session);
	void session.clearStorageData().then(() => session.clearCache(), () => undefined);
}

/** The names the proxy refused since the last answer, as lines for the model. */
export function proxyRefusals(page: WebContents): string[] {
	const refused = sites.get(page.session)?.proxy.refused.splice(0) ?? [];
	return [...new Set(refused)].map((name) => `Refused: ${name} is a private address (this computer or the home network), or has none.`);
}

/** What an outside page does not do in PR 1, or undefined: it is looked at, scrolled, gone back on and closed. */
export function lookOnly(call: BrowserCall): BrowserReply | undefined {
	if (call.op === "judge") return { text: "outside", ask: false };
	if (call.op === "eval" || (call.op === "act" && call.act !== "scroll" && call.act !== "back")) return { text: `\`${call.op === "act" ? call.act : "eval"}\` is not done on an outside site: Kiso only looks at them (open, look, scroll, back, close). Nothing was done.`, error: "refused" };
	return undefined;
}

interface Watched {
	readonly id: string;
	readonly page: WebContents;
	readonly lease: { take(): Promise<void> };
	readonly refused: unknown[];
	readonly said: string[];
	readonly record: { take(url: string, clean: (text: string) => string): string[] };
}

/** Before anything of an outside page is read, and again after (it may have moved to a sign-in meanwhile). After a return from the person, what was kept meanwhile is dropped unread. When a sign-in
 *  shows, the page goes to the person once this answer is given, and the answer says only that. */
export async function signInFirst(tab: Watched): Promise<BrowserReply | undefined> {
	if (!isOutside(tab.page)) return undefined;
	if (handed.delete(tab.id)) {
		tab.record.take(tab.page.getURL(), (text) => text);
		tab.refused.splice(0);
		tab.said.splice(0);
		proxyRefusals(tab.page);
	}
	const seen = await signIn(tab.page);
	if (seen === "silent") return { text: `Page ${tab.id}: the page did not say in time whether it shows a sign-in, so Kiso read nothing of it. Look again.`, error: "failed" };
	if (seen === "none") return undefined;
	handed.add(tab.id);
	// after the call ends: a take while it runs would answer it as taken over
	setTimeout(() => void tab.lease.take(), 0);
	const host = siteOf(tab.page.getURL()) ?? "The page";
	return { text: `Page ${tab.id}: ${host} shows a sign-in (a password or a one-time code). The person has the page now; Kiso read nothing else of it. Ask them to sign in on it in the Browser tab and to return control, then look again: until then, a call on this page waits.` };
}
