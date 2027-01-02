import { createHash } from "node:crypto";
import { productName } from "./names.js";

/**
 * What a model's tab may load (plan-desktop-browser-2026-12-20, section 4.3). Pure: no Electron here, so every rule is tested without it
 * (scripts/checks/policy.mjs). tabs.ts asks `decideRequest` for every request of a model's partition, each redirect hop included,
 * and `checkEntry` for an address a page or a tool names before it is opened.
 *
 * Only the literal loopback names are hosts: nothing is looked up, so no name can be rebound into a grant. A grant is an exact origin.
 * A WebSocket is judged as the http origin of the same server (ws: as http:, wss: as https:): it is the same server and the same grant.
 */

/** The names that are this computer without asking anyone. `URL` writes IPv6 in brackets and folds 127.1 and the like to 127.0.0.1. */
const LOOPBACK: ReadonlySet<string> = new Set(["127.0.0.1", "localhost", "[::1]"]);
/** Resource types whose `data:` addresses an allowed page may use: pictures, fonts and media, never a document or a script. */
const DATA_TYPES: ReadonlySet<string> = new Set(["image", "font", "media"]);
const SERVER = new Map([
	["http:", "http:"],
	["https:", "https:"],
	["ws:", "http:"],
	["wss:", "https:"],
]);

export interface PolicyContext {
	/** origins as `scheme://host:port`, written by `originKey` */
	readonly grants: ReadonlySet<string>;
	/** the ports kiso's own hosts listen on: refused under every name, ahead of any grant */
	readonly kisoPorts: ReadonlySet<number>;
}

export interface RequestFacts {
	readonly url: string;
	/** Electron's resourceType: mainFrame, subFrame, script, image, font, media, xhr, webSocket, ... */
	readonly resourceType: string;
}

export type Decision = { readonly allow: true } | { readonly allow: false; readonly reason: string };

const yes: Decision = { allow: true };
const no = (reason: string): Decision => ({ allow: false, reason });

const parse = (url: string): URL | null => {
	try {
		return new URL(url);
	} catch {
		return null;
	}
};

const defaultPort = (scheme: string): number => (scheme === "https:" ? 443 : 80);

/** `http://127.0.0.1:5173`, always with its port; null when the address is not a server on a loopback name. */
export function originKey(url: string): string | null {
	const u = parse(url);
	const scheme = u === null ? undefined : SERVER.get(u.protocol);
	if (u === null || scheme === undefined || !LOOPBACK.has(u.hostname)) return null;
	return `${scheme}//${u.hostname}:${u.port === "" ? defaultPort(scheme) : Number(u.port)}`;
}

/** A server address: on a loopback name, not kiso's own, and granted. */
function server(u: URL, context: PolicyContext): Decision {
	const scheme = SERVER.get(u.protocol);
	if (scheme === undefined) return no(`the scheme ${u.protocol} is refused`);
	if (u.username !== "" || u.password !== "") return no("an address with a user name or password is refused");
	if (!LOOPBACK.has(u.hostname)) return no(`${u.hostname} is not a literal loopback name`);
	const port = u.port === "" ? defaultPort(scheme) : Number(u.port);
	if (context.kisoPorts.has(port)) return no(`${productName().toLowerCase()}'s own host is refused`);
	const key = `${scheme}//${u.hostname}:${port}`;
	return context.grants.has(key) ? yes : no(`${key} is not granted`);
}

/** One request of a model's tab: a navigation, a frame, a script, a picture, a fetch, a WebSocket, or one hop of a redirect. */
export function decideRequest(request: RequestFacts, context: PolicyContext): Decision {
	const u = parse(request.url);
	if (u === null) return no("not an address");
	const document = request.resourceType === "mainFrame" || request.resourceType === "subFrame";
	switch (u.protocol) {
		case "about:":
			return u.href === "about:blank" ? yes : no(`${u.href} is refused`);
		case "data:":
			return !document && DATA_TYPES.has(request.resourceType) ? yes : no(`data: is refused for ${request.resourceType}`);
		case "blob:": {
			// blob:http://127.0.0.1:5173/<uuid>: made by the page of that origin
			const inner = parse(u.pathname);
			return inner === null ? no("a blob of no origin is refused") : server(inner, context).allow ? yes : no(`a blob of ${inner.origin} is refused`);
		}
		default:
			return server(u, context);
	}
}

/**
 * One request of the person's tab, who may open any site: everything but kiso's own host, which is refused by its port under any name
 * (a loopback name, 0.0.0.0, or a public name that resolves to this computer), and schemes a site has no business with.
 */
export function decidePersonRequest(request: RequestFacts, kisoPorts: ReadonlySet<number>): Decision {
	const u = parse(request.url);
	if (u === null) return no("not an address");
	if (u.protocol === "about:" || u.protocol === "data:" || u.protocol === "blob:") return yes;
	const scheme = SERVER.get(u.protocol);
	if (scheme === undefined) return no(`the scheme ${u.protocol} is refused`);
	return kisoPorts.has(u.port === "" ? defaultPort(scheme) : Number(u.port)) ? no(`${productName().toLowerCase()}'s own host is refused`) : yes;
}

/** An address a page or a tool names before it is opened, as a main frame: the same rules, and `javascript:` never reaches a request. */
export function checkEntry(url: string, context: PolicyContext): Decision {
	return decideRequest({ url, resourceType: "mainFrame" }, context);
}

/** A partition's name from a kiso session id: the id itself when it is short and plain, else a hash of all of it, after a mark that no
 *  plain id has. So two ids never share a store. */
export const safeKey = (key: string): string => (/^[A-Za-z0-9_-]{1,64}$/.test(key) ? key : `~${createHash("sha256").update(key).digest("hex")}`);
