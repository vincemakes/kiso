import { appendFileSync, createReadStream, readFileSync, realpathSync, statSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { createServer, request, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { connect, type AddressInfo } from "node:net";
import { basename, dirname, extname, join, sep } from "node:path";
import { Refusal, resolveInside } from "./files.js";
import type { Space } from "./space.js";
import type { ViewerReply } from "../shared/files.js";

/**
 * Page previews. A page the model wrote is untrusted: it must reach neither the host (which can run commands) nor the folder's
 * other files, nor services on this machine. So each preview gets its own server, on a random port under the OTHER loopback name
 * than the page's (the page on 127.0.0.1: the preview on localhost), so the browser never sends it the kiso cookie and it is
 * another origin. Its root is the entry file's own directory. It refuses anything outside it, every dot-file and dot-directory,
 * key-like names and node_modules; GET and HEAD only, no listings. Every response carries a CSP sandbox (an opaque origin that
 * may run scripts, and submit a form to its own server only: a page's form handler runs, as in the model's browser) that lets the
 * page load https and its own files and reach no http address. It closes ten minutes after its
 * last request, or when its last view closes. The panel frames a page with sandbox="allow-scripts" only, and a pdf with no frame sandbox:
 * Chromium's viewer refuses one, and this header keeps it in an opaque origin all the same.
 *
 * A thumbnail is drawn without a click, so it has a server of its own per folder whose answers allow no script and no https:
 * nothing the page holds can be sent anywhere. The policy is the server's, so no address the page loads can drop it. A policy
 * does not stop the browser opening a connection for a resource hint or a frame, so those tags are renamed in what it serves.
 */

const IDLE_MS = 10 * 60_000;
const KEYLIKE = /\.(pem|key|p12|pfx|crt|cer|der|asc|gpg|kdbx|keystore|jks)$|^id_|^credentials|^secrets?(\.|$)/i;
const TYPES: Readonly<Record<string, string>> = {
	".html": "text/html; charset=utf-8", ".htm": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
	".css": "text/css; charset=utf-8", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
	".gif": "image/gif", ".webp": "image/webp", ".ico": "image/x-icon", ".woff": "font/woff", ".woff2": "font/woff2", ".ttf": "font/ttf", ".wasm": "application/wasm",
	".pdf": "application/pdf", ".mp4": "video/mp4", ".webm": "video/webm", ".mov": "video/quicktime", ".mp3": "audio/mpeg", ".wav": "audio/wav", ".flac": "audio/flac",
	".txt": "text/plain; charset=utf-8", ".md": "text/plain; charset=utf-8", ".csv": "text/plain; charset=utf-8",
};

interface Preview {
	readonly root: string;
	readonly name: string;
	readonly server: Server;
	port: number;
	timer: NodeJS.Timeout | null;
	/** the views open on it: two tabs may show files of one folder */
	users: number;
}

// a tag is only ever made from its name after "<", and no script runs here, so renaming each one is complete; the one link kept
// is a plain stylesheet of the folder's own
const OPENS = /<(?!link\s+rel=["']stylesheet["']\s+href=["'](?!\/\/)[\w./-]+["']\s*\/?>)(?=(?:link|iframe|frame|object|embed|fencedframe|portal)(?![\w-]))/gi;

/** A page as its thumbnail gets it. A UTF-16 page would hide its tags from this, so it gets nothing. */
function quiet(page: Buffer): Buffer {
	const bom = page.length > 1 && ((page[0] === 0xff && page[1] === 0xfe) || (page[0] === 0xfe && page[1] === 0xff));
	return bom ? Buffer.alloc(0) : Buffer.from(page.toString("latin1").replace(OPENS, "<x-"), "latin1");
}

/** Why a path inside the root is refused, or null. */
export function refusedName(rel: string): string | null {
	const parts = rel.split("/").filter((p) => p !== "");
	if (parts.some((p) => p.startsWith("."))) return "dot-file";
	if (parts.includes("node_modules")) return "node_modules";
	if (KEYLIKE.test(parts.at(-1) ?? "")) return "key-like name";
	return null;
}

/** Whether the dev server at `address` lets the page frame it: one HEAD, to this computer only, that follows nothing. */
export function framable(address: string): Promise<boolean> {
	const url = URL.canParse(address) ? new URL(address) : null;
	if (url === null || url.protocol !== "http:" || !["localhost", "127.0.0.1"].includes(url.hostname)) return Promise.resolve(false);
	return new Promise((resolve) => {
		const req = request(url, { method: "HEAD", timeout: 2000 }, (res) => {
			res.resume();
			const ancestors = /frame-ancestors(?![^;,]*\s\*)/i.test(String(res.headers["content-security-policy"] ?? ""));
			resolve(res.statusCode! < 300 && res.headers["x-frame-options"] === undefined && !ancestors);
		});
		req.on("timeout", () => req.destroy(new Error("timeout")));
		req.on("error", () => resolve(false));
		req.end();
	});
}

/** Whether anything still listens at an address on this computer, asked before the person's tab goes there. */
export function answers(address: string): Promise<boolean> {
	const url = URL.canParse(address) ? new URL(address) : null;
	if (url === null || !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) return Promise.resolve(false);
	return new Promise((resolve) => {
		const socket = connect({ host: url.hostname.replace(/^\[|\]$/g, ""), port: Number(url.port || (url.protocol === "https:" ? 443 : 80)), timeout: 2000 });
		const end = (is: boolean) => (): void => (socket.destroy(), resolve(is));
		socket.once("connect", end(true)).once("error", end(false)).once("timeout", end(false));
	});
}

/** The policy a model's page runs under, in a preview and in Kiso for iPhone's viewer alike: an opaque origin, its own folder's files. */
const PAGE = "sandbox allow-scripts allow-forms; default-src 'self' 'unsafe-inline' https: data: blob:; connect-src 'self' https:; form-action 'self'";

/** Serve `rel` of `root` (a path inside it, decoded): the refusals and ranges every preview has, the desktop's servers and a phone's
 *  viewer alike. `quieted`: a thumbnail's page, its opening tags renamed. */
function serveFile(req: IncomingMessage, res: ServerResponse, root: string, rel: string, headers: Readonly<Record<string, string>>, log: string | undefined, quieted: boolean): void {
	const end = (status: number, why: string): void => {
		if (log !== undefined) appendFileSync(log, `${req.method} ${req.url} ${status} ${why}\n`);
		res.writeHead(status, headers);
		res.end();
	};
	if (req.method !== "GET" && req.method !== "HEAD") return end(405, "GET and HEAD only");
	if (rel.split("/").every((p) => p === "")) return end(404, "no listing");
	const why = refusedName(rel);
	if (why !== null) return end(403, why);
	let real: string;
	try {
		real = realpathSync(join(root, rel));
	} catch {
		return end(404, "no such file");
	}
	// a link may lead out of the root, or into a dot-directory inside it
	if (!real.startsWith(root + sep)) return end(403, "outside the root");
	const inner = refusedName(real.slice(root.length + 1));
	if (inner !== null) return end(403, inner);
	const stat = statSync(real);
	if (!stat.isFile()) return end(404, "no listing");
	const type = TYPES[extname(real).toLowerCase()] ?? "application/octet-stream";
	if (quieted && type.startsWith("text/html")) {
		const body = quiet(readFileSync(real));
		if (log !== undefined) appendFileSync(log, `${req.method} ${req.url} 200 served\n`);
		res.writeHead(200, { ...headers, "content-type": type, "content-length": String(body.length) });
		return void res.end(req.method === "HEAD" ? undefined : body);
	}
	// a range, for media (Safari plays video only by ranges)
	const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? "");
	const first = range === null ? 0 : range[1] === "" ? Math.max(0, stat.size - Number(range[2])) : Number(range[1]);
	const last = range === null || range[2] === "" || range[1] === "" ? stat.size - 1 : Math.min(stat.size - 1, Number(range[2]));
	if (log !== undefined) appendFileSync(log, `${req.method} ${req.url} ${range === null ? 200 : 206} served\n`);
	res.writeHead(range === null ? 200 : 206, { ...headers, "content-type": type, "content-length": String(Math.max(0, last - first + 1)), "accept-ranges": "bytes", ...(range === null ? {} : { "content-range": `bytes ${first}-${last}/${stat.size}` }) });
	if (req.method === "HEAD" || last < first) return void res.end();
	createReadStream(real, { start: first, end: last }).pipe(res);
}

const VIEWED: Readonly<Record<string, ViewerReply["kind"]>> = { ".html": "page", ".htm": "page", ".pdf": "pdf", ".mp4": "video", ".mov": "video", ".m4v": "video", ".mp3": "audio", ".wav": "audio", ".m4a": "audio", ".flac": "audio" };

/** A phone's viewer ticket (ADR-0074 § 9): one previewed folder, for the device session that asked, until ten minutes unused. */
interface Ticket {
	readonly root: string;
	readonly owner: string;
	at: number;
}

export class Previews {
	readonly #tickets = new Map<string, Ticket>();
	readonly #open = new Map<string, Preview>();
	/** a file each request is written to, with its answer (the proofs read it) */
	readonly #log: string | undefined;

	constructor(log?: string) {
		this.#log = log;
	}

	/** The address of `entry` (a file's real path) on its directory's preview server, started if there is none. `ancestor`: the page's origin, the one that may frame it; `thumb`: for a thumbnail. */
	async open(entry: string, pageHost: string, ancestor: string, thumb = false): Promise<string> {
		const name = pageHost.startsWith("localhost") ? "127.0.0.1" : "localhost";
		const root = dirname(entry);
		const key = `${name} ${ancestor} ${thumb} ${root}`;
		const preview = this.#open.get(key) ?? (await this.#start(key, root, name, ancestor, thumb));
		this.#touch(key, preview);
		preview.users += 1;
		return `http://${name}:${preview.port}/${encodeURIComponent(basename(entry))}`;
	}

	/** `POST /desk/device-viewer {key, path}` (phones.ts: a paired phone's session only): a ticket for the folder of `path`, a page, a
	 *  PDF or a video inside the Work's folder, for the device session `owner` alone. */
	ticket(space: Space | null, path: string, owner: string): { readonly status: number; readonly body: ViewerReply | { readonly error: string } } {
		let entry: string;
		try {
			entry = resolveInside(realpathSync(space?.workspace ?? ""), path, true);
		} catch (e) {
			return { status: e instanceof Refusal ? e.status : 404, body: { error: e instanceof Refusal ? e.message : "no such file" } };
		}
		const kind = VIEWED[extname(entry).toLowerCase()];
		const unplayable = /^\.(webm|ogg)$/i.test(extname(entry)) ? `iPhone cannot play a ${extname(entry).toLowerCase()} file` : null; // the panel plays them
		if (kind === undefined || !statSync(entry).isFile()) return { status: 400, body: { error: unplayable ?? "not a page, a PDF, a video or a sound" } };
		const now = Date.now();
		for (const [id, t] of this.#tickets) if (now - t.at > IDLE_MS) this.#tickets.delete(id);
		const ticket = randomBytes(16).toString("base64url");
		this.#tickets.set(ticket, { root: dirname(entry), owner, at: now });
		return { status: 200, body: { ticket, name: basename(entry), kind } };
	}

	/** `GET /desk/viewer/<ticket>/<rel>`: a file of the ticket's folder, to the session it was made for; anything else is a plain 404. */
	view(req: IncomingMessage, res: ServerResponse, pathname: string, owner: string | null): void {
		const [id = "", ...rest] = pathname.slice("/desk/viewer/".length).split("/");
		const t = this.#tickets.get(id);
		const headers = { "content-security-policy": `${PAGE}; frame-ancestors 'none'`, "x-content-type-options": "nosniff", "cache-control": "no-store", "referrer-policy": "no-referrer" };
		let rel: string | null = null;
		try {
			rel = decodeURIComponent(rest.join("/"));
		} catch {
			// a plain 404 below
		}
		if (t === undefined || rel === null || t.owner !== owner || Date.now() - t.at > IDLE_MS) return void (res.writeHead(404, headers), res.end());
		t.at = Date.now();
		serveFile(req, res, t.root, rel, headers, this.#log, false);
	}

	/** A view of `url` closed; the last one closes its preview. */
	close(url: string): void {
		for (const [key, p] of this.#open) if (url.startsWith(`http://${p.name}:${p.port}/`) && --p.users <= 0) this.#stop(key, p);
	}

	closeAll(): void {
		for (const [key, p] of this.#open) this.#stop(key, p);
	}

	#stop(key: string, p: Preview): void {
		if (p.timer !== null) clearTimeout(p.timer);
		this.#open.delete(key);
		p.server.closeAllConnections();
		p.server.close();
	}

	#touch(key: string, p: Preview): void {
		if (p.timer !== null) clearTimeout(p.timer);
		p.timer = setTimeout(() => this.#stop(key, p), IDLE_MS);
		p.timer.unref();
	}

	async #start(key: string, root: string, name: string, ancestor: string, thumb: boolean): Promise<Preview> {
		const policy = thumb ? "sandbox; default-src 'self' 'unsafe-inline' data: blob:; connect-src 'self' data: blob:; form-action 'self'" : PAGE;
		const headers = {
			"content-security-policy": `${policy}; frame-ancestors ${ancestor}`,
			...(thumb ? { "x-dns-prefetch-control": "off" } : {}),
			"x-content-type-options": "nosniff",
			"access-control-allow-origin": "*",
			"cache-control": "no-store",
			"referrer-policy": "no-referrer",
		};
		const server = createServer((req, res) => {
			this.#touch(key, preview);
			if (req.headers.host !== `${name}:${preview.port}`) {
				if (this.#log !== undefined) appendFileSync(this.#log, `${req.method} ${req.url} 403 unknown Host\n`);
				return void (res.writeHead(403, headers), res.end());
			}
			let rel: string;
			try {
				rel = decodeURIComponent(new URL(req.url ?? "/", "http://x").pathname);
			} catch {
				return void (res.writeHead(400, headers), res.end());
			}
			serveFile(req, res, root, rel, headers, this.#log, thumb);
		});
		const preview: Preview = { root, name, server, port: 0, timer: null, users: 0 };
		await new Promise<void>((resolve, reject) => {
			server.once("error", reject);
			server.listen(0, name, resolve);
		});
		preview.port = (server.address() as AddressInfo).port;
		this.#open.set(key, preview);
		return preview;
	}
}
