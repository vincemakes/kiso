import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { appendFileSync, readFileSync, unwatchFile, watchFile } from "node:fs";
import { basename, dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { AddressInfo } from "node:net";
import { canonicalPath, claimProjectDir, projectDirFor, sessionFolders } from "@vincemakes/kiso-code/config";
import { kisoHome, readEnvironment, type SessionStore } from "@vincemakes/kiso-runtime";
import { protectedFiles } from "./agent.js";
import { chainIn, holdsHeld, notifyParent, readable } from "./message-tool.js";
import { elsewhere, chainBudget, type SessionsHost } from "./sessions-tool.js";
import { beginWork, type WorkStart } from "./start-session-tool.js";
import type { SessionService } from "@vincemakes/kiso-server";
import type { Settings } from "./settings.js";
import { Auth } from "./auth.js";
import { cameFrom, type Remote } from "./remote.js";
import { ApprovalWatch, type Notice, type Presence } from "./approvals.js";
import { phoneDoor, Phones, readBody } from "./phones.js";
import { deskApi, type DeskContext } from "./desk-api.js";
import { Refusal } from "./files.js";
import { History } from "./history.js";
import { pickFolder, type PickFolder } from "./pick-folder.js";
import { Previews } from "./preview.js";
import { browserWork, type BrowserFor } from "./browser-work.js";
import { PrStates, prOfEvents, prsOfWork } from "./prs.js";
import { createSpace, type Space } from "./space.js";
import type { TaskHub } from "./tasks.js";
import type { WorkRow } from "../shared/history.js";
import { AskBridge } from "./ask-bridge.js";
import { UpdateWatch } from "./update-check.js";
import { sweepBuried } from "./works.js";

/**
 * The loopback host (and, named by the person, one remote address a proxy on this machine passes on: remote.ts): the hosted-session service behind HTTP + SSE on
 * 127.0.0.1, Host and Origin checks on every request, and two ways in: the
 * page's session cookie (auth.ts) and, for scripts on this machine, a
 * per-launch bearer token the page never sees; plus the page that prints the stream. The transport (routes, framing,
 * Last-Event-ID, keepalive, status codes) is packages/server/http.ts; what
 * this file adds is the three things that file leaves to the host — the
 * listener, the guard, and the product's frames (space.ts) — and the
 * Works of every project folder: the folder in use is served at `/v1/...`,
 * any other folder at `/w/<key>/v1/...`, and `/desk/history` lists them all.
 */

/** The release in this package's folder now: an upgrade replaces it under a running host, which goes on as the one it read when it was loaded. */
const versionOnDisk = (): string | null => {
	try {
		const { version } = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as { version?: unknown };
		return typeof version === "string" ? version : null;
	} catch {
		return null; // half way through an install
	}
};
const VERSION = versionOnDisk();

export interface HostOptions {
	/** The kiso home: `projects/<enc>/` under it holds the sessions, as for the terminal (default: `kisoHome()`). */
	readonly home?: string;
	/** The folder a new task starts in. */
	readonly workspace: string;
	/** The model, the sign-in, the effort and the tier: read when a Work opens (settings.ts). */
	readonly settings: Settings;
	/** Also told of each notice (an approval waits, a run ended, while the person is elsewhere); the page reads them from `/desk/notices`. */
	readonly notify?: (notice: Notice) => void;
	/** files the proofs read: each request the host, or a preview server, received */
	readonly requestLog?: string | undefined;
	readonly previewLog?: string | undefined;
	/** 0: the system picks (the proofs); the command passes its fixed port. */
	readonly port?: number;
	readonly token?: string;
	/** The one remote address and the login that may use it (ADR-0066); none: this computer only. */
	readonly remote?: Remote | undefined;
	/** The app's own folder dialog (apps/desktop); none: the system's, through a program (pick-folder.ts). */
	readonly pickFolder?: PickFolder;
	/** the desktop app's browser tool, made for each Work; absent, no Work has one */
	readonly browser?: BrowserFor;
	/** Project thinking text on the wire (default true: the page shows it). */
	readonly exposeThinking?: boolean;
	/** "default": the server's sanitizer; "web": ours. */
	readonly sanitizer?: "default" | "web";
	readonly keepaliveMs?: number;
	readonly toolLimits?: { readonly minForegroundMs?: number; readonly maxForegroundMs?: number };
	/** After a run, ask the Work's model for the line the person may send next (default true; the proofs turn it off). */
	readonly followUps?: boolean;
	/** a task's end wakes an idle Work (ADR-0058 §8); off: the notice waits for the person's next line */
	readonly taskWake?: boolean;
	/** Title a Work from its first message with its own model (default true; the proofs turn it off). */
	readonly titles?: boolean;
	/** ADR-0062 § 10c: Works carry ask_user (default on) */
	readonly ask?: boolean;
	/** ADR-0062: every Work this host opens has the sessions extension (env.ts: on unless KISO_WEB_SESSIONS=off) */
	readonly sessions?: boolean;
}

export interface Host {
	readonly origin: string;
	readonly port: number;
	readonly token: string;
	/** A one-time connect code for the browser's address (`#c=<code>`), good for two minutes. */
	readonly connectCode: () => string;
	/** The address that signs one device in at the remote address, once, within two minutes; null with no remote address. */
	readonly pairLink: () => string | null;
	/** How many Works, in any folder, have a run going: what the app asks before it quits. */
	readonly running: () => number;
	/** Stop them, as the page's Stop does; one that waits for the person is left as it is. `close` alone leaves a command a run was in going. */
	readonly stopRuns: () => Promise<void>; readonly browserWaits: (work: string, on: boolean) => void; // the latter: the desktop app says a Work waits for a sign-in, or no longer
	/** The service, store and tasks of the folder in use. */
	readonly service: SessionService;
	readonly store: SessionStore;
	readonly tasks: TaskHub;
	/** The folder in use: its key in the routes and its path. */
	readonly current: { readonly key: string; readonly workspace: string };
	/** Orderly exit: drain, stop listening, close the stores. */
	readonly close: (graceMs?: number) => Promise<void>;
}

export async function startHost(options: HostOptions): Promise<Host> {
	const token = options.token ?? randomBytes(32).toString("hex");
	const home = options.home ?? kisoHome();
	const spaces = new Map<string, Space>();
	options.settings.onModel = () => Promise.all([...spaces.values()].map((space) => space.modelFound()));
	// ADR-0062 § 10c: ask_user's questions, waiting for the page (KISO_WEB_ASK=off leaves the tool out)
	const asks = new AskBridge();
	const spaceOptions = (key: string, workspace: string, dir: string, prefix: string): Parameters<typeof createSpace>[0] => ({
		key,
		workspace,
		dir,
		prefix,
		model: (ctx) => options.settings.model(ctx),
		buried: (sessionId) => options.settings.buried(key, sessionId),
		tierOf: (sessionId) => options.settings.tierOf(sessionId),
		secretEnvNames: options.settings.secretEnvNames(),
		exposeThinking: options.exposeThinking ?? true,
		sanitizer: options.sanitizer ?? "web",
		...(options.keepaliveMs !== undefined ? { keepaliveMs: options.keepaliveMs } : {}),
		...(options.toolLimits !== undefined ? { toolLimits: options.toolLimits } : {}),
		followUps: options.followUps ?? true,
		...(options.ask !== false ? { ask: asks } : {}),
		taskWake: options.taskWake ?? true,
		titles: options.titles ?? true,
		...(options.sessions === true ? { sessions: sessionsHost } : {}),
		...(options.browser !== undefined ? { browser: (id, tasks) => options.browser!(browserWork(`${key}/${id}`, id, workspace, () => options.settings.tierOf(id), tasks, previews)) } : {}),
		// a run settled (however short; the watch's one-second look can miss it): out of sight, its Work is unread; the PR its own
		// `gh pr create` printed becomes the Work's (an earlier run's never replaces a later link)
		onSettled: (sessionId, runId, store) => {
			// ADR-0062 § 9: forks asked for in this run start now, cut at its end
			for (const start of forksAfter.get(`${key}/${sessionId}`) ?? []) void beginWork(spaces.get(key)!, options.settings, key, sessionId, start).catch(() => undefined);
			forksAfter.delete(`${key}/${sessionId}`);
			// ADR-0062 § 7: a Work another started reports back to it
			if (options.sessions === true) void notifyParent(store, key, sessionId, runId, spaces.get(key)?.tasks.managerFor(sessionId).list().some((t) => t.state.kind === "running") ?? false, sessionsHost).catch(() => undefined);
			if (watch.away(key, sessionId)) unread(sessionId, true);
			const pr = prOfEvents(store.load(sessionId).filter((r) => r.runId === runId).map((r) => r.event as Parameters<typeof prOfEvents>[0][number]));
			if (pr !== null && options.settings.marksOf(sessionId).pr?.url !== pr.url) options.settings.setPr(sessionId, pr);
		},
	});

	// ADR-0062: what the sessions tools ask of the host (closures: `history` and `spaceFor` below exist by the time a Work opens)
	const sessionsHost: SessionsHost = {
		// this folder read afresh (a Work made a moment ago is listed), and a scan still reading folders waited for, 3 s at most
		list: async () => { for (let i = 0; ; i++) { const r = await history.snapshot({ key: current.key, dir: currentDir }, current.key); if (!r.scanning || i >= 30) return { ...r, works: r.works.filter((w) => w.unreadable === undefined) }; await new Promise((ok) => setTimeout(ok, 100)); } },
		dirOf: (k) => join(dirname(currentDir), k),
		deliver: async (k, id) => (await spaceFor(k)?.poke(id)) ?? "waiting",
		mayRead: (self, path) => ((space) => space !== null && readable(path, [space.workspace, ...readEnvironment(space.dir, self.sessionId).added], protectedFiles()))(spaceFor(self.key)),
		cwdOf: (k) => spaceFor(k)?.workspace,
		chainOf: (k, id) => ((space) => (space === null ? `${k}/${id}#0` : chainIn(space.store, k, id)))(spaceFor(k)),
		tierOf: (id) => options.settings.tierOf(id),
		mayWake: (rootId) => budget.take(rootId),
		wouldWake: (rootId) => budget.left(rootId),
		eventsOf: (k, id) => spaceFor(k)?.store.load(id).map((r) => r.event) ?? [],
		// a fork is cut at the end of the parent's run, so it waits for that run to settle (onSettled below)
		startWork: async (k, parent, start) => void (start.fork ? forksAfter.set(`${k}/${parent}`, [...(forksAfter.get(`${k}/${parent}`) ?? []), start]) : await beginWork(spaceFor(k)!, options.settings, k, parent, start)),
	};
	const forksAfter = new Map<string, WorkStart[]>();
	const budget = chainBudget(home);
	// the folder in use: its directory is claimed (named after its path) the way the terminal claims it
	const workspace = canonicalPath(options.workspace);
	const currentDir = projectDirFor(home, workspace);
	claimProjectDir(currentDir, workspace);
	sweepBuried(currentDir, basename(currentDir), options.settings); // a delete a kill cut short is finished before the folder is read
	const current = createSpace(spaceOptions(basename(currentDir), workspace, currentDir, "/v1/sessions"));
	spaces.set(current.key, current);
	/** Another folder's space, made on first use; only a folder the listing names (a key is never a path). */
	const spaceFor = (key: string): Space | null => {
		const held = spaces.get(key);
		if (held !== undefined) return held;
		const folder = sessionFolders(home).find((f) => f.kind === "project" && f.workspace !== null && basename(f.dir) === key);
		if (folder === undefined || folder.workspace === null) return null;
		sweepBuried(folder.dir, key, options.settings);
		const space = createSpace(spaceOptions(key, folder.workspace, folder.dir, `/w/${key}/v1/sessions`));
		spaces.set(key, space);
		return space;
	};

	const [prStates, signIns] = [new PrStates(), new Set<string>()]; // signIns: `${key}/${sessionId}`, a Work waiting for a sign-in (browserWaits)
	const history = new History(home, async (key, sessionId): Promise<Pick<WorkRow, "state" | "elsewhere">> => {
		const space = spaces.get(key);
		const held = space !== undefined && holdsHeld(space.dir, sessionId); // ADR-0062 § 8: a held message waits on the person
		if (space?.service.isRunning(sessionId) === true) return { state: held || asks.waiting(sessionId) || signIns.has(`${key}/${sessionId}`) || space.stallHeld(sessionId) || (await space.service.pendingApprovals(sessionId)).length > 0 ? "waiting" : "running" };
		const other = held ? "idle" : elsewhere(join(dirname(currentDir), key), sessionId); // kiso web beside the app, or a terminal
		return other === "idle" ? { state: held ? "waiting" : "idle" } : { state: other, elsewhere: true };
	}, (id, made) => {
		const marks = options.settings.marksOf(id);
		return marks.pr === undefined ? marks : { ...marks, prs: prStates.rowOf(prsOfWork(marks.pr, options.settings.prLinksOf(id), made)) };
	});

	const rendererDir = fileURLToPath(new URL("../../out/renderer/", import.meta.url));
	// the page's entry script, named by its build: at start and on disk now, so a page can tell it is another build of the same release
	const entry = (): string | null => { try { return /src="(\/assets\/[^"]+\.js)"/.exec(readFileSync(join(rendererDir, "index.html"), "utf8"))?.[1] ?? null; } catch { return null; } };
	const started = entry();
	const tokenBytes = Buffer.from(token);
	let auth: Auth | undefined, phones: Phones | undefined;
	const phoneDev = process.env["KISO_WEB_PHONE_DEV"] === "1"; // ADR-0074 § 2: the phone doors at this computer's address too, for the Simulator only

	const remote = options.remote;
	const away = (req: IncomingMessage): boolean => remote !== undefined && req.headers.host === remote.host;
	const pairLink = (): string | null => (remote === undefined ? null : `${remote.origin}/#c=${auth!.code(remote.origin)}`);
	let presence: Presence | null = null;
	const previews = new Previews(options.previewLog);
	const requestLog = options.requestLog;
	// written only when it changes: the person in front of a Work clears it every second
	const unread = (sessionId: string, on: boolean): void => void ((options.settings.marksOf(sessionId).unread === true) !== on && options.settings.mark(sessionId, "unread", on));
	const tell = (n: Notice): void => (options.notify?.(n), void phones!.tell(n, spaces.get(n.key)));
	const watch = new ApprovalWatch(() => spaces.values(), tell, () => presence, unread, (a) => void phones!.answered(a));
	watch.start();
	// the check for a newer kiso web (update-check.ts): at start, daily, and on a page's open or focus at most hourly; never in front of the first page
	const updates = new UpdateWatch({ home, version: VERSION ?? "0.0.0", installed: versionOnDisk, build: () => ({ started, now: entry() }), choices: options.settings.updateChoices(), faux: process.env["KISO_WEB_FAUX"] !== undefined });
	updates.start();
	const desk: DeskContext = { home, settings: options.settings, current, history, spaceFor, setPresence: (p) => (presence = p), notices: (seq) => watch.since(seq), previews, pickFolder: options.pickFolder ?? pickFolder, asks, updates, prStates, devices: { list: (req) => [...phones!.list(sessionOf(req)), ...auth!.list(req)], revoke: async (id) => (await auth!.revoke(id)) || phones!.drop(id) }, ...(remote === undefined ? {} : { remote: { away, pair: () => pairLink()! } }), ...(remote === undefined && !phoneDev ? {} : { phonePair: () => `KISO-PAIR-1 ${Buffer.from(JSON.stringify({ u: remote?.origin ?? `http://127.0.0.1:${port}`, c: auth!.code(remote?.origin) })).toString("base64url")}` }) };

	let origins: ReadonlySet<string> = new Set();
	let hosts: ReadonlySet<string> = new Set();

	const refuse = (res: ServerResponse, status: number, message: string): void => {
		res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
		res.end(JSON.stringify({ code: "forbidden", message }));
	};
	const answer = (res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void => {
		res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers });
		res.end(JSON.stringify(body));
	};
	/** The page's cookie, sent from the page itself: a request another page made (another port of 127.0.0.1 is the same site) says so in Sec-Fetch-Site. */
	const sessionOf = (req: IncomingMessage): string | null => {
		const site = req.headers["sec-fetch-site"];
		if (site !== undefined && site !== "same-origin" && site !== "none") return null;
		return auth?.signedIn(req) ?? null;
	};
	/** What each signed-in browser has open, by its session. A sign-in is checked when a request starts; a stream lives on for hours, so
	 *  what belongs to a session no longer kept (revoked here or by the command, or too old) is cut (finding RS-1). */
	const opened = new Map<ServerResponse, string>();
	const cutRevoked = (): void => {
		for (const [res, session] of opened) if (!auth!.holds(session)) (opened.delete(res), res.destroy());
	};
	/** The sign-in doors: status (open; it also tells another `kiso-web` that this port is ours), connect (the page trades its code), code (scripts, by token). */
	const authRoute = async (req: IncomingMessage, res: ServerResponse, path: string): Promise<void> => {
		if (path === "/auth/status" && req.method === "GET") return answer(res, 200, { app: "kiso-web", signedIn: sessionOf(req) !== null });
		if (path === "/auth/connect" && req.method === "POST") {
			// only our own page may trade a code: a browser always names the origin of a POST
			if (away(req) ? req.headers.origin !== remote!.origin : !origins.has(req.headers.origin ?? "")) return refuse(res, 403, "Origin not allowed");
			let text = "";
			for await (const chunk of req) if ((text += chunk).length > 1024) return refuse(res, 413, "too large");
			let code: unknown;
			try {
				code = (JSON.parse(text) as { code?: unknown }).code;
			} catch {
				code = undefined;
			}
			let cookie: string | null;
			try {
				cookie = await auth!.connect(code, req);
			} catch (error) {
				// the page only knows it is not signed in: the terminal says why
				if (error instanceof Refusal && error.status === 429) return refuse(res, 429, error.message);
				const why = error instanceof Error ? error.message : String(error);
				process.stderr.write(`kiso-web: sign-in failed: ${why}\n`);
				return refuse(res, 503, why);
			}
			return cookie === null ? refuse(res, 401, "the connect code is unknown, used or expired: run kiso web") : answer(res, 200, { ok: true }, { "set-cookie": cookie });
		}
		if (phoneDoor(path) && req.method === "POST" && (away(req) || phoneDev)) {
			if (away(req) ? req.headers.origin !== remote!.origin : !origins.has(req.headers.origin ?? "")) return refuse(res, 403, "Origin not allowed");
			return ((reply) => answer(res, reply.status, reply.body, reply.cookie === undefined ? {} : { "set-cookie": reply.cookie }))(await phones!.door(path, await readBody(req), auth!.at(req)));
		}
		if (path === "/auth/code" && req.method === "POST") return bearerOk(req) ? answer(res, 200, { code: auth!.code() }) : refuse(res, 401, "missing or wrong token");
		res.writeHead(404);
		res.end();
	};
	const bearerOk = (req: IncomingMessage): boolean => {
		const header = req.headers.authorization ?? "";
		if (!header.startsWith("Bearer ")) return false;
		const given = Buffer.from(header.slice(7));
		return given.length === tokenBytes.length && timingSafeEqual(given, tokenBytes);
	};
	const TYPES: Readonly<Record<string, string>> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".png": "image/png", ".webmanifest": "application/manifest+json" };
	/** A file of the bundled renderer, by URL path; nothing outside its folder is served. */
	const serveStatic = (res: ServerResponse, pathname: string, local: string): void => {
		const full = resolve(rendererDir, pathname === "/" ? "index.html" : `.${pathname}`);
		const type = TYPES[extname(full)];
		try {
			if (type === undefined || !full.startsWith(rendererDir)) throw new Error("not served");
			const body = readFileSync(full);
			// the page runs its own bundle and talks to its own origin, nothing else
			res.writeHead(200, {
				"content-type": type,
				"cache-control": "no-store",
				"x-content-type-options": "nosniff",
				"content-security-policy": `default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data: https:; media-src ${local}; manifest-src 'self'; frame-src ${local}; base-uri 'none'; form-action 'none'`,
			});
			res.end(body);
		} catch {
			res.writeHead(404);
			res.end();
		}
	};

	const server: Server = createServer((req, res) => {
		void (async () => {
			const from = remote === undefined ? "here" : cameFrom(remote, req.headers);
			if (typeof from === "object") return refuse(res, 403, from.refused);
			const here = from === "here";
			// DNS rebinding: a name that resolves to 127.0.0.1 but is not ours
			if (here && !hosts.has(req.headers.host ?? "")) return refuse(res, 403, "unknown Host");
			// the proofs read which requests reached the host, and from where
			if (requestLog !== undefined) appendFileSync(requestLog, `${req.method} ${req.url} site=${req.headers["sec-fetch-site"] ?? "-"} origin=${req.headers.origin ?? "-"} cookie=${(req.headers.cookie ?? "").includes("kiso_web_") ? "yes" : "no"}\n`);
			const url = new URL(req.url ?? "/", "http://localhost");
			const origin = req.headers.origin;
			if (here && origin !== undefined && !origins.has(origin)) return refuse(res, 403, "Origin not allowed");
			if (url.pathname.startsWith("/auth/")) return authRoute(req, res, url.pathname);
			const other = /^\/w\/([A-Za-z0-9._-]+)\/v1\//.exec(url.pathname);
			if (!url.pathname.startsWith("/v1/") && other === null && !url.pathname.startsWith("/desk/")) {
				if (req.method !== "GET") {
					res.writeHead(405);
					return void res.end();
				}
				return serveStatic(res, url.pathname, here ? "http://localhost:* http://127.0.0.1:*" : "'none'"); // the previews are this computer's
			}
			if (!bearerOk(req)) {
				const session = sessionOf(req);
				if (session === null) return refuse(res, 401, "not signed in: run kiso web");
				opened.set(res, session);
				res.once("close", () => opened.delete(res));
			}
			if (url.pathname.startsWith("/desk/device-") && req.method === "POST") {
				const session = sessionOf(req), reply = session === null ? { status: 401, body: {} } : await phones!.desk(url.pathname, await readBody(req), session, (key) => (key === current.key ? current : spaceFor(key)));
				return answer(res, reply.status, reply.body);
			}
			if (url.pathname.startsWith("/desk/")) {
				const answer = await deskApi(desk, req, url);
				if (Buffer.isBuffer(answer.body) || answer.body === null) {
					res.writeHead(answer.status, answer.headers);
					return void res.end(answer.body ?? undefined);
				}
				res.writeHead(answer.status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
				// a revoke takes hold once it is answered: the browser may have signed itself out
				return void res.end(JSON.stringify(answer.body), url.pathname === "/desk/devices" ? cutRevoked : undefined);
			}
			const space = other === null ? current : spaceFor(other[1]!);
			// a deleted Work's id answers 404 before the session layer sees it: nothing opens it, writes its lock or its meta
			const id = /\/v1\/sessions\/([^/?]+)/.exec(url.pathname)?.[1];
			if (space !== null && id !== undefined && options.settings.buried(space.key, decodeURIComponent(id))) return refuse(res, 404, "this Work was deleted");
			if (space === null || !(await space.handler.handle(req, res))) {
				res.writeHead(404);
				res.end();
			}
		})().catch(() => {
			if (!res.headersSent) res.writeHead(500);
			res.end();
		});
	});

	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(options.port ?? 0, "127.0.0.1", resolve);
	});
	const port = (server.address() as AddressInfo).port;
	origins = new Set([`http://127.0.0.1:${port}`, `http://localhost:${port}`]);
	hosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
	auth = new Auth(home, port, remote);
	phones = new Phones(home, auth, VERSION);

	watchFile(join(kisoHome(), "auth.json"), { interval: 1000 }, () => [...spaces.values()].forEach((space) => [...space.opened()].forEach((id) => void space.reopen(id).catch(() => {})))); // a key stored meanwhile reaches open Works (a running one once it settles)
	const cutting = setInterval(() => opened.size > 0 && cutRevoked(), 1_000);
	cutting.unref();
	const going = (): readonly { readonly service: SessionService; readonly id: string }[] => [...spaces.values()].flatMap(({ service, opened }) => [...opened()].filter((id) => service.isRunning(id)).map((id) => ({ service, id })));
	const stopRuns = async (): Promise<void> => void (await Promise.all(going().map(async ({ service, id }) => ((stop) => stop.kind === "stopped" && stop.settled)(await service.abort(id)))));
	let closed = false;
	const close = async (graceMs = 5_000): Promise<void> => {
		if (closed) return;
		closed = true;
		// the order that keeps every run resumable (packages/server README): drain, stop the listener, close the stores
		await Promise.all([...spaces.values()].map((space) => space.drain(graceMs)));
		server.closeAllConnections();
		await new Promise<void>((resolve) => server.close(() => resolve()));
		watch.stop(), updates.stop(), clearInterval(cutting), unwatchFile(join(kisoHome(), "auth.json"));
		previews.closeAll();
		history.close();
		for (const space of spaces.values()) await space.close();
	};

	return { origin: `http://127.0.0.1:${port}`, port, token, connectCode: () => auth!.code(), pairLink, running: () => going().length, stopRuns, browserWaits: (work, on) => void (on ? signIns.add(work) : signIns.delete(work)), service: current.service, store: current.store, tasks: current.tasks, current: { key: current.key, workspace }, close };
}
