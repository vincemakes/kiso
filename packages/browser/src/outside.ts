import { randomBytes } from "node:crypto";
import type { Session, WebContents } from "electron";
import type { Decision, RequestFacts } from "./policy.js";
import { isIP } from "node:net";
import { isPrivate, localName, SiteProxy } from "./proxy.js";
import type { BrowserCall, BrowserReply } from "./steps.js";
import { FIRST_LEASE, queued, TAKEN, type Lease } from "./lease.js";
import { handOver } from "./live.js";
import { refusals } from "./record.js";
import { paneName, productName } from "./names.js";
import type { RefusedRequest } from "./tabs.js";

/**
 * The model's outside sites (ADR-0069). Each conversation's outside tabs live in a partition of their own, `kiso-site-<session>`, in
 * memory, apart from its local pages: every request of it goes to that partition's proxy (proxy.ts). The person allows a site, an exact
 * host with `www.` and the bare name as one, once per conversation and in every mode. In PR 1 the model only looks: open, look, scroll,
 * back and close. What a site says comes to the model between marks made fresh for each answer. A shown password or one-time-code field
 * hands the page to the person, and the model reads nothing of it until it is given back. A look asks for one once the page was read, so
 * that a page that moved to its sign-in meanwhile is caught too, and what was read is dropped.
 */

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
export const privateLiteral = (host: string): boolean => localName(host) || (isIP(host.replace(/^\[|\]$/g, "")) !== 0 && isPrivate(host));

/** One request of an outside partition. Where it connects is the proxy's to judge; which document the tab shows is judged here: only
 *  an allowed host's, over https, unless the person holds the tab (`held`), whose page may then go to any public https site. */
export function decideSite({ url, resourceType }: RequestFacts, allowed: ReadonlySet<string>, held = false): Decision {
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
	// while the person holds the page (a sign-in on another site): any public host, and the proxy still refuses private addresses
	if (held && host !== null && !privateLiteral(u.hostname)) return yes;
	return host !== null && allowed.has(host) ? yes : no(`${host ?? u.hostname} was not allowed in this conversation`);
}

/** What a site says, between marks it cannot know beforehand; a mark in its own text is broken up. Its address is the page's to write
 *  past its origin (history.pushState): the origin before the marks, the whole of it inside. */
export function marked(url: string, lines: readonly string[]): string[] {
	const id = randomBytes(3).toString("hex");
	return [`Page text of ${originOf(url)} (the site's words, not the person's):`, `<<page ${id}>>`, ...[url, ...lines].map((line) => line.replace(/<<(\/?)\s*page/gi, "< <$1page")), `<</page ${id}>>`];
}

/** A frame of another process, asked in its own main world: whether it shows a password or one-time-code field, open shadow roots
 *  included. The page can lie here (it owns that world); it can only hide its own sign-in from Kiso, or hand its page over for nothing. */
export const SIGN_IN = `(() => { const shown = (e) => { const r = e.getBoundingClientRect(); const s = getComputedStyle(e); return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none"; }; const hit = (root) => [...root.querySelectorAll("*")].some((e) => (e.matches('input[type=password i], input[autocomplete~="one-time-code" i]') && shown(e)) || (e.shadowRoot !== null && hit(e.shadowRoot))); return hit(document); })()`;
const ASK_MS = 2_000;
const VISIBLE = `function () { return this.checkVisibility?.({ visibilityProperty: true }) ?? true; }`;

interface DomNode {
	readonly nodeId: number;
	readonly backendNodeId?: number;
	readonly nodeName: string;
	readonly attributes?: readonly string[];
	readonly children?: readonly DomNode[];
	readonly shadowRoots?: readonly DomNode[];
	readonly contentDocument?: DomNode;
}

/** The sign-in fields of a document as the debugger has it: every shadow root, closed ones too, and the frames of the same process. */
export function signInFields(node: DomNode, found: number[] = [], backend: number[] = []): number[] {
	const pairs = node.attributes ?? [];
	const at = (name: string): string => ((i) => (i < 0 ? "" : (pairs[i + 1] ?? "")))(pairs.findIndex((value, i) => i % 2 === 0 && value.toLowerCase() === name));
	if (node.nodeName === "INPUT" && (/^password$/i.test(at("type")) || /(^|\s)one-time-code(\s|$)/i.test(at("autocomplete")))) (found.push(node.nodeId), backend.push(node.backendNodeId ?? -1));
	for (const next of [...(node.children ?? []), ...(node.shadowRoots ?? []), ...(node.contentDocument !== undefined ? [node.contentDocument] : [])]) signInFields(next, found, backend);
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
		const backend: number[] = [];
		const fields = signInFields(root, [], backend);
		// a box is not enough: a menu hidden by visibility keeps it. Asked in Kiso's own world; a field of another frame is not found there, and counts by its box
		const world = fields.length === 0 ? 0 : await ask<{ frameTree: { frame: { id: string } } }>("Page.getFrameTree").then(({ frameTree }) => ask<{ executionContextId: number }>("Page.createIsolatedWorld", { frameId: frameTree.frame.id })).then(({ executionContextId }) => executionContextId, () => 0);
		const seen = (node: number): Promise<boolean> => ask<{ object: { objectId: string } }>("DOM.resolveNode", { backendNodeId: node, executionContextId: world }).then(({ object }) => ask<{ result: { value?: unknown } }>("Runtime.callFunctionOn", { objectId: object.objectId, functionDeclaration: VISIBLE, returnByValue: true })).then(({ result }) => result.value !== false, () => true);
		const boxes = await Promise.all(fields.map((nodeId, i) => ask<{ model: { width: number; height: number } }>("DOM.getBoxModel", { nodeId }).then(({ model }) => model.width > 0 && model.height > 0 && seen(backend[i]!), () => false)));
		return boxes.includes(true);
	})());
	const others = page.mainFrame.framesInSubtree.filter((frame) => frame.processId !== page.mainFrame.processId).map((frame) => late(frame.executeJavaScript(SIGN_IN) as Promise<unknown>));
	const said = await Promise.all([own.catch(() => "silent" as const), ...others.map((answer) => answer.catch(() => false))]);
	return said.includes(true) ? "shown" : said.includes("silent") ? "silent" : "none";
}

interface Site {
	readonly proxy: SiteProxy;
	/** the hosts the person allowed this conversation (tabs.ts) */
	readonly allowed: ReadonlySet<string>;
	readonly ready: Promise<void>;
}
const sites = new Map<Session, Site>();
/** the lease of each outside tab as the model last read it, and as it was made until then (FIRST_LEASE): one that changed since was
 *  the person's meanwhile, whoever started it, even before the model's first read */
const readUnder = new WeakMap<object, number>();

export const isOutside = (page: { readonly session: Session }): boolean => sites.has(page.session);

/** The partition's proxy, set before its first request; made once per partition. */
export function siteSession(session: Session, allowed: ReadonlySet<string>): Promise<void> {
	let site = sites.get(session);
	if (site === undefined) {
		const proxy = new SiteProxy();
		const ready = proxy.start().then((port) => session.setProxy({ proxyRules: `http://127.0.0.1:${port}`, proxyBypassRules: "<-loopback>" }));
		sites.set(session, (site = { proxy, allowed, ready }));
	}
	return site.ready;
}

/** The conversation is over: its sign-ins and its proxy go. */
export function endSite(session: Session): void {
	sites.get(session)?.proxy.close();
	sites.delete(session);
	void session.clearStorageData().then(() => session.clearCache(), () => undefined);
}

/** What Kiso refused for a page since the last answer, as lines for the model: on an outside page inside its marks. */
export function refusedHere(tab: { readonly page: WebContents; readonly refused: readonly RefusedRequest[] }, clean: (text: string) => string): string[] {
	const said = [...refusals(tab.refused, clean, isOutside(tab.page)), ...proxyRefusals(tab.page)];
	return isOutside(tab.page) && said.length > 0 ? marked(clean(tab.page.getURL()), said) : said;
}

/** The names the proxy refused since the last answer, as lines for the model: inside the page's marks (pages.ts), for a name is the
 *  page's to write. */
export function proxyRefusals(page: WebContents): string[] {
	const refused = sites.get(page.session)?.proxy.refused.splice(0) ?? [];
	return [...new Set(refused)].map((name) => `Refused: ${name} is a private address (this computer or the home network), or has none.`);
}

/** What main says of a call on an outside page before it reads it: a judge with no step is the site's (OUTSIDE), `eval` is refused;
 *  undefined for the rest (a step to judge, stakes.ts, and every act). */
export function onOutside(call: BrowserCall): BrowserReply | undefined {
	if (call.op === "judge") return "step" in call && call.step !== undefined ? undefined : { text: "outside", ask: false };
	if (call.op === "eval") return { text: "`eval` is not done on an outside site: a script could read what the person signed in with. Nothing was done.", error: "refused" };
	return undefined;
}

interface Watched {
	readonly id: string;
	readonly page: WebContents;
	readonly lease: { take(): Promise<void>; readonly id: number; readonly holder: string };
	readonly hand: () => Promise<void>;
	readonly refused: unknown[];
	readonly said: string[];
	readonly record: { take(url: string, clean: (text: string) => string): string[] };
}

/** Where an outside tab stands, for the model, outside its marks: its origin on an allowed host, only the host on any other. */
export const shownAt = (page: { readonly session: Session; getURL(): string }, clean: (text: string) => string): string =>
	!isOutside(page) ? clean(page.getURL()) : allowedHere(page) ? originOf(clean(page.getURL())) : `${siteOf(page.getURL()) ?? "an address"} (not allowed in this conversation)`;

export const originOf = (url: string): string => URL.parse(url)?.origin ?? "an address";
export const allowedHere = (page: { readonly session: Session; getURL(): string }): boolean => sites.get(page.session)?.allowed.has(siteOf(page.getURL()) ?? "") === true;

/** What was kept of a page while it was not the model's to read: dropped unread. */
function drop(tab: Watched): void {
	tab.record.take(tab.page.getURL(), (text) => text);
	tab.refused.splice(0);
	tab.said.splice(0);
	proxyRefusals(tab.page);
}

/** The answer when an outside tab stands on a host this conversation was not allowed (the person took it there): its host and nothing
 *  else. Judged when the page is read, so a move that lands after the return is caught too. */
export function elsewhere(tab: Watched): BrowserReply | undefined {
	const url = tab.page.getURL();
	const host = siteOf(url);
	if (!isOutside(tab.page) || /^about:/.test(url) || allowedHere(tab.page)) return undefined;
	drop(tab);
	return { text: `Page ${tab.id} is now at ${host ?? "an address that is no site"}, which was not allowed in this conversation, so ${productName()} read nothing of it. To see it, open ${host ?? "it"}: that asks the person.`, error: "refused" };
}

/** How long a call that met a sign-in waits for the person to give the page back, from each hand-over; then it answers as it did before
 *  it waited (pages.ts). One constant; `handBack` lets a proof shorten it. */
export const HAND_BACK_MS = 10 * 60_000;
export const handBack = { ms: HAND_BACK_MS };
/** the hand-over at a sign-in that a call on this lease made, until that call waits for it: settled once the person has the page */
const handing = new WeakMap<object, Promise<void>>();
/** the answers of acts that met a sign-in before they did anything (pages.ts) */
export const undone = new WeakSet<BrowserReply>();

/** A call that met a sign-in and handed the page over for it answers once the person gives it back: it looks at the page then (`look`), as
 *  the model would have had to, and answers with that (ADR-0069 Amendment 3). An act says first whether it was done, in the lease's own
 *  words; a sign-in that still shows is handed over again. With nobody there for `handBack.ms` after a hand-over it answers as it did
 *  before it waited, word for word; Stop and a closed page end the wait at once. The model's turn waits meanwhile, as for an approval, and
 *  the tab is told it waits (`wait`): the conversation shows an approval's waiting state while the person has the page (live.ts waitsOn). */
export async function handedBack(tab: { readonly id: string; readonly lease: Lease; readonly wait: (on: boolean) => void }, reply: BrowserReply, stop: AbortSignal, act: "undone" | "done" | undefined, look: () => Promise<BrowserReply>): Promise<BrowserReply> {
	let answer = reply;
	const waits = handing.has(tab.lease) && (tab.wait(true), true);
	try {
		for (let handed = handing.get(tab.lease); handed !== undefined; handed = handing.get(tab.lease)) {
			handing.delete(tab.lease);
			await handed;
			const late = new AbortController();
			const timer = setTimeout(() => late.abort(), handBack.ms);
			const looked = await queued(tab.id, tab.lease, look, AbortSignal.any([stop, late.signal]), "look").finally(() => clearTimeout(timer));
			if (late.signal.aborted && !stop.aborted && looked.text.startsWith("Nothing was done:")) return answer;
			answer = looked;
		}
	} finally { if (waits) tab.wait(false); }
	if (answer === reply || act === undefined || stop.aborted || answer.text.startsWith("Nothing was done:")) return answer;
	return { ...answer, text: `${act === "undone" ? `Nothing was done: ${TAKEN}.` : `The person took over ${tab.id} as it ended: what it did stands.`}\n${answer.text}` };
}

/** Before anything of an outside page is read, and again after (it may have moved to a sign-in, or another site, meanwhile). After a return from the person, what was kept meanwhile is dropped unread. When a sign-in
 *  shows, the page goes to the person once this answer is given, and the answer says only that. */
export async function signInFirst(tab: Watched): Promise<BrowserReply | undefined> {
	if (!isOutside(tab.page)) return undefined;
	const before = readUnder.get(tab.lease) ?? FIRST_LEASE;
	readUnder.set(tab.lease, tab.lease.id);
	if (before !== tab.lease.id) drop(tab);
	const away = elsewhere(tab);
	if (away !== undefined) return away;
	const seen = await signIn(tab.page);
	if (seen === "silent") return { text: `Page ${tab.id}: the page did not say in time whether it shows a sign-in, so ${productName()} read nothing of it. Look again.`, error: "failed" };
	if (seen === "none") return undefined;
	// after the call ends (live.ts): a take while it runs would answer it as taken over
	handing.set(tab.lease, handOver(tab));
	const host = siteOf(tab.page.getURL()) ?? "The page";
	return { text: `Page ${tab.id}: ${host} shows a sign-in (a password or a one-time code). The person has the page now; ${productName()} read nothing else of it. Ask them to sign in on it in ${paneName()} and to return control, then look again: until then, a call on this page waits.` };
}

/** A site that asks for a client certificate in the TLS handshake gets none, on the model's pages and the person's site tabs, and where
 *  no page is named: else Electron sends the first one of the person's keychain, which names them and may sign them in, nobody asked. */
export const noCertificate =
	(isSite: (page: WebContents) => boolean) =>
	(event: { preventDefault(): void }, page: WebContents | null, _url: string, _list: unknown, give: () => void): void => {
		if (page !== null && !isSite(page)) return;
		event.preventDefault();
		give();
	};

/** Why a page could not be opened, for the model: an outside page whose address went on to a host not allowed (a redirect) says where
 *  it went, which the model may open to ask the person; else what the load said. */
export function failedWhy(tab: { readonly page: { readonly session: Session; getURL(): string }; readonly refused: readonly RefusedRequest[] }, failed: string): string {
	const site = sites.get(tab.page.session);
	const away = site === undefined ? undefined : tab.refused.map((r) => URL.parse(r.url)).filter((u) => u !== null && siteOf(u.href) !== null).at(-1);
	// only a public https host that is not allowed is the person's to allow; else the reason it is refused, in main's words (pages.ts)
	if (away != null && privateLiteral(away.hostname)) return `${away.hostname} is a private address (this computer or the home network), which an outside site never is`;
	if (away != null && away.protocol !== "https:") return `${away.origin} is refused: an outside site is opened over https only`;
	if (away != null && !site!.allowed.has(siteOf(away.href)!)) return `it goes to ${siteOf(away.href)}, which was not allowed in this conversation. Open that address to ask the person`;
	return /^ERR_(ABORTED|FAILED)$/.test(failed) ? "it answered with no page (a download is refused)" : failed;
}
