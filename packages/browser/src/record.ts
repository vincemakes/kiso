import { originKey } from "./policy.js";
import { productName } from "./names.js";
import { cutTo, HIDDEN, kept, lined, keptAddress, secretName, type Clean } from "./redact.js";
import type { RefusedRequest } from "./tabs.js";

/**
 * What a model's page logged and asked for since it was last looked at, from its debugger. It only listens: what a page may load is
 * decided in one place, tabs.ts, and what was refused there is said from there. Pure (scripts/checks/record.mjs).
 *
 * Texts are kept as they came, or not at all when they are too long, and cleaned and cut when they are read: the values to take out are
 * known only then.
 */

export const MAX_LOGGED = 50;
export const MAX_REQUESTS = 100;
const MAX_LOG_BYTES = 2_048;
const MAX_URL_BYTES = 300;
const SHOWN_REFUSALS = 10;

interface Logged {
	readonly at: number;
	readonly level: string;
	readonly text: string;
	times: number;
	/** which of all its messages came last */
	last: number;
}
interface Request {
	readonly at: number;
	/** the debugger's clock, in seconds */
	readonly from: number;
	readonly method: string;
	readonly url: string;
	readonly type: string;
	status?: number;
	ms?: number;
	size?: number;
	failed?: string;
	canceled?: boolean;
	done?: boolean;
}

interface Remote {
	readonly type: string;
	readonly value?: unknown;
	readonly unserializableValue?: string;
	readonly description?: string;
	readonly preview?: { readonly subtype?: string; readonly overflow?: boolean; readonly properties?: readonly { readonly name: string; readonly type: string; readonly value?: string }[] };
}
interface Thrown {
	readonly text: string;
	readonly url?: string;
	readonly lineNumber?: number;
	readonly exception?: Remote;
}
/** The fields read here, of every message that is. */
interface Params {
	readonly requestId: string;
	readonly timestamp: number;
	readonly type?: string;
	readonly url?: string;
	readonly request?: { readonly url: string; readonly method: string };
	readonly response?: { readonly status: number };
	readonly redirectResponse?: { readonly status: number };
	readonly encodedDataLength?: number;
	readonly errorText?: string;
	readonly errorMessage?: string;
	readonly blockedReason?: string;
	readonly canceled?: boolean;
	readonly args?: readonly Remote[];
	readonly exceptionDetails?: Thrown;
	readonly entry?: { readonly source: string; readonly level: string; readonly text: string; readonly url?: string; readonly lineNumber?: number };
}

const place = (url: string | undefined, line: number | undefined): string => (url === undefined || url === "" ? "" : ` (at ${url}${line === undefined ? "" : `:${line + 1}`})`);

/** A logged value in words. The debugger cuts what is long inside an object by itself: such a piece could be half a token, so it is not shown. */
function said(value: Remote): string {
	const { preview } = value;
	if (value.type !== "object" || preview?.properties === undefined || preview.subtype === "error") return String(value.value ?? value.unserializableValue ?? value.description ?? value.type);
	const list = preview.subtype === "array";
	const parts = preview.properties.map((p) => {
		const shown = secretName(p.name) ? HIDDEN : p.value?.includes("…") === true ? "(a long text)" : p.type === "string" ? JSON.stringify(p.value) : (p.value ?? p.type);
		return list ? shown : `${p.name}: ${shown}`;
	});
	return `${list ? "[" : "{"}${[...parts, ...(preview.overflow === true ? ["…"] : [])].join(", ")}${list ? "]" : "}"}`;
}

/** What a script threw, with where, when its own words do not say it. */
export function thrown({ text, url, lineNumber, exception }: Thrown): string {
	const what = exception === undefined ? text : said(exception);
	return `${what}${/\n\s+at /.test(what) ? "" : place(url, lineNumber)}`;
}

export class PageRecord {
	/** what its secret fields held whenever it was read: to be taken out of its words */
	readonly secrets = new Set<string>();
	#logged: Logged[] = [];
	#logsLeft = 0;
	#count = 0;
	readonly #requests = new Map<string, Request>();
	#requestsLeft = 0;
	#hops = 0;

	/** A message of the debugger's: whatever is none of the record's is passed over. */
	heard(method: string, params: unknown): void {
		const p = params as Params;
		const request = this.#requests.get(p.requestId);
		if (method === "Runtime.consoleAPICalled") {
			if (p.type === "error" || p.type === "warning" || p.type === "assert") this.#log(p.type === "warning" ? "warning" : "error", `${p.type === "assert" ? "Assertion failed: " : ""}${(p.args ?? []).map(said).join(" ")}`);
		} else if (method === "Runtime.exceptionThrown") this.#log("error", `Uncaught ${thrown(p.exceptionDetails!)}`);
		else if (method === "Log.entryAdded") {
			// a failed request is in the requests
			const { source, level, text, url, lineNumber } = p.entry!;
			if (source !== "network" && (level === "error" || level === "warning")) this.#log(level, `${text}${place(url, lineNumber)}`);
		} else if (method === "Network.requestWillBeSent") {
			if (request !== undefined && p.redirectResponse !== undefined) {
				// each hop of a redirect is a request of its own
				this.#requests.delete(p.requestId);
				this.#requests.set(`${p.requestId} ${this.#hops++}`, { ...request, status: p.redirectResponse.status, ms: (p.timestamp - request.from) * 1_000, done: true });
			}
			if (/^https?:/i.test(p.request!.url)) this.#ask(p.requestId, { at: Date.now(), from: p.timestamp, method: p.request!.method, url: p.request!.url, type: p.type ?? "Other" });
		} else if (method === "Network.webSocketCreated") this.#ask(p.requestId, { at: Date.now(), from: 0, method: "GET", url: p.url!, type: "WebSocket" });
		else if (request === undefined) return;
		else if (method === "Network.responseReceived") request.status = p.response!.status;
		else if (method === "Network.webSocketHandshakeResponseReceived") Object.assign(request, { status: p.response!.status, done: true });
		else if (method === "Network.webSocketFrameError") this.#failed(p.requestId, request, p.errorMessage ?? "failed");
		else if (method === "Network.webSocketClosed") request.done = true;
		else if (method === "Network.loadingFinished") Object.assign(request, { ms: (p.timestamp - request.from) * 1_000, size: p.encodedDataLength, done: true });
		else if (method === "Network.loadingFailed") {
			request.ms = (p.timestamp - request.from) * 1_000;
			request.canceled = p.canceled === true;
			this.#failed(p.requestId, request, p.canceled === true ? "canceled by the page" : `${p.errorText ?? "failed"}${p.blockedReason === undefined ? "" : ` (${p.blockedReason})`}`);
		}
	}

	/** Whether a request asked for since then (`Date.now()`) has had no answer yet: an act's own are waited for (acts.ts). */
	waiting(since: number): boolean {
		return [...this.#requests.values()].some((r) => r.at >= since && r.done !== true && r.failed === undefined);
	}

	/** How many times it logged, for `logsSince`. */
	get count(): number {
		return this.#count;
	}

	/** What it logged after that many, without counting it as read. */
	logsSince(count: number, clean: Clean): string[] {
		return this.#logged.filter((l) => l.last > count).map((l) => line(l, clean));
	}

	/** Everything since the last time, in words, what failed first; it is not said again. A request with no answer yet stays. On an
	 *  outside page (`siteOf` given) the rest are listed only when to the page's own site, not a GET, or with no answer yet: others
	 *  (trackers, a CDN) are counted, once. */
	take(page: string, clean: Clean, siteOf?: (url: string) => string | null): string[] {
		const all = [...this.#requests.values()];
		const bad = all.filter((r) => (r.failed !== undefined && r.canceled !== true) || (r.status ?? 0) >= 400);
		const others = all.filter((r) => !bad.includes(r)), site = siteOf?.(page);
		const rest = siteOf === undefined ? others : others.filter((r) => siteOf(r.url) === site || r.method !== "GET" || (r.status === undefined && r.failed === undefined));
		this.#requestsLeft += others.length - rest.length;
		for (const [id, r] of this.#requests) if (!rest.includes(r) && others.includes(r)) this.#requests.delete(id);
		const more = (n: number): string[] => (n > 0 ? [`- and ${n} more, left out`] : []);
		const out = [
			...(this.#logged.length > 0 ? ["Errors and warnings of the page:", ...this.#logged.map((l) => line(l, clean)), ...more(this.#logsLeft)] : []),
			...(bad.length > 0 ? ["Requests that failed:", ...bad.map((r) => `- ${clock(r.at)} ${asked(r, page, clean)}`)] : []),
			...(rest.length + this.#requestsLeft > 0 ? ["Other requests:", ...rest.map((r) => `- ${asked(r, page, clean)}`), ...more(this.#requestsLeft)] : []),
		];
		this.#logged = [];
		this.#logsLeft = this.#requestsLeft = 0;
		for (const [id, r] of this.#requests) if (r.done === true || r.failed !== undefined) this.#requests.delete(id);
		return out;
	}

	#log(level: string, whole: string): void {
		const text = kept(whole);
		// Electron's own to its developers, in an app that is not packaged; not the page's
		if (/^(%c)?Electron Security Warning/.test(text)) return;
		const last = ++this.#count;
		const same = this.#logged.find((l) => l.text === text && l.level === level);
		if (same !== undefined) Object.assign(same, { last, times: same.times + 1 });
		else if (this.#logged.length < MAX_LOGGED) this.#logged.push({ at: Date.now(), level, text, times: 1, last });
		else this.#logsLeft++;
	}

	/** The newest are kept, and what failed before what did not. */
	#ask(id: string, request: Request): void {
		this.#requests.set(id, { ...request, url: keptAddress(request.url) });
		if (this.#requests.size <= MAX_REQUESTS) return;
		const least = [...this.#requests].find(([, r]) => r.done === true && (r.status ?? 0) < 400) ?? [...this.#requests][0]!;
		this.#requests.delete(least[0]);
		this.#requestsLeft++;
	}

	/** One that Kiso refused is said with the refusals (pages.ts). */
	#failed(id: string, request: Request, why: string): void {
		if (why.includes("ERR_BLOCKED_BY_CLIENT")) this.#requests.delete(id);
		else request.failed = why;
	}
}

const clock = (at: number): string => new Date(at).toTimeString().slice(0, 8);
const line = ({ at, level, text, times }: Logged, clean: Clean): string => `- ${clock(at)} ${level}: ${lined(cutTo(clean(text), MAX_LOG_BYTES))}${times > 1 ? ` (${times} times)` : ""}`;

/** An address of the page's own server without the server. */
function asked({ method, url, type, status, ms, size, failed }: Request, page: string, clean: Clean): string {
	const own = URL.canParse(page) && URL.canParse(url) && new URL(page).origin === new URL(url).origin;
	const shown = cutTo(clean(own ? url.slice(new URL(url).origin.length) : url), MAX_URL_BYTES);
	const facts = [type, ...(status !== undefined ? [String(status)] : []), ...(failed !== undefined ? [clean(failed)] : status === undefined ? ["no answer yet"] : []), ...(ms !== undefined ? [`${Math.round(ms)} ms`] : []), ...(size !== undefined ? [`${size} bytes`] : [])];
	return `${method} ${shown} ${facts.join(", ")}`;
}

/** What Kiso did not let the page load, in words. An address loses its query, which can hold a secret; an outside page's (`outside`)
 *  its path too, which the page writes. */
export function refusals(refused: readonly RefusedRequest[], clean: Clean, outside = false): string[] {
	const kinds = new Map<string, string[]>();
	for (const { url, at } of refused) {
		const u = URL.canParse(url) ? new URL(url) : null;
		const kind = u !== null && originKey(url) === null && /^(https?|wss?):$/.test(u.protocol) ? "outside this computer" : u !== null && originKey(url) !== null ? "on this computer, but not a server this conversation started" : "of a kind that is not opened";
		const what = u === null ? (outside ? "(no address)" : cutTo(clean(url), 200)) : /^(https?|wss?):$/.test(u.protocol) ? cutTo(clean(`${u.origin === "null" ? `${u.protocol}//${u.host}` : u.origin}${outside ? "" : u.pathname}`), 300) : `${u.protocol}…`;
		kinds.set(kind, [...(kinds.get(kind) ?? []), `${clock(at)} ${what}`]);
	}
	if (kinds.size === 0) return [];
	return [`The page is incomplete: ${productName()} refused these addresses. That is ${productName()}'s limit, not a fault of the project.`, ...[...kinds].flatMap(([kind, urls]) => [`${kind}:`, ...urls.slice(0, SHOWN_REFUSALS).map((u) => `- ${u}`), ...(urls.length > SHOWN_REFUSALS ? [`- and ${urls.length - SHOWN_REFUSALS} more`] : [])])];
}
