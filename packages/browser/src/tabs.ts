import { randomBytes } from "node:crypto";
import { BaseWindow, session as sessions, shell, WebContentsView, type Event, type Rectangle, type Session, type WebContents } from "electron";
import type { Go, Owner, Rect, TabEvent } from "./events.js";
import { decidePersonRequest, decideRequest, safeKey, type Decision, type RequestFacts } from "./policy.js";
import { Lease } from "./lease.js";
import { liven, place, type Live } from "./live.js";
import { PageRecord } from "./record.js";
import { kept, keptAddress } from "./redact.js";
import { after, loaded } from "./script.js";
import { decideSite, endSite, isOutside, siteOf, siteSession } from "./outside.js";
import { partitionNames } from "./names.js";

/**
 * The sites' views in the window (plan-desktop-browser-2026-12-20, sections 4.2 and 4.3). Two kinds of partition, both in memory:
 * `kiso-person` for the person's page tab, which may open any site, and `kiso-agent-<session>` for the model's tabs, where every request
 * goes through policy.ts; its outside sites have `kiso-site-<session>` (outside.ts), which keeps its sign-ins until the session ends. A page the model made (an output, on its preview server) has a third, `kiso-output-<session>`: it reaches what
 * its sandboxed frame did, but never the person's sign-ins. A tab never moves between them. Site views get no preload. Tab ids are made
 * here and nowhere else. While one of kiso's menus or dialogs stands over a tab, kiso's page is lifted over every view (`lift`), and put
 * back under the tabs in front when it closes (the 12-16 spike: no flash, and the site goes on painting).
 *
 * kiso's page is translucent, so a tab behind it would show through: a person's tab that is behind leaves the window's visible area. A
 * model's tab has to go on painting, which it does not do out there, so it stands in a window of its own that is never shown, and comes
 * into the person's only while its tab is in front (live.ts). Its page is told that it is visible and in focus.
 */

/** model tabs open at once, per session */
export const MODEL_TAB_LIMIT = 6;
/** and over all of them (pages.ts makes room) */
export const ALL_MODEL_TABS = 12;
/** what a model's tab is as wide as until it is told otherwise, and as high as always */
export const MODEL_SIZE = { width: 1280, height: 800 } as const;
/** a page that has not loaded by then is looked at as it is */
const LOAD_MS = 10_000;
const REFUSED_KEPT = 100;

/** Its place, size, lease and the rest of what a model's tab shows live are Live's (live.ts); `placed` is in the window's pixels. */
export interface Tab extends Live {
	readonly owner: Owner;
	/** the session key of a model's tab or an output's; undefined for the person's */
	readonly agent: string | undefined;
	/** what this document was refused, by the one listener that judges its requests */
	readonly refused: RefusedRequest[];
	/** what the page did that only words tell, since it was last read: what it asked of the person and nobody was shown, a new tab, a download */
	readonly said: string[];
	/** the document's HTTP status */
	status: number;
	/** what a model's page logged and asked for since it was last read */
	readonly record: PageRecord;
	/** the calls that work on it now, and when the last one ended: a page in use is not closed to make room */
	readonly use: { calls: number; at: number };
}

export interface RefusedRequest {
	readonly url: string;
	readonly at: number;
}
/** What a model's tab is, for browser/pages.ts. */
export type ModelTab = Pick<Tab, "id" | "refused" | "said" | "status" | "size" | "record" | "use" | "lease" | "point" | "told" | "say" | "hand" | "wait"> & { readonly page: WebContents };

/** `site`: an outside partition (outside.ts), whose grants are hosts; a tab of it that the person holds may go to any public https site */
interface Agent {
	readonly session: Session;
	readonly grants: Set<string>;
	readonly site: boolean;
}

export type Refusal = { readonly error: string };

const sites = new WeakSet<Session>();
/** Whether a page is one of the sites' (main.ts guards every other one as kiso's own page). */
export const isSite = (page: WebContents): boolean => sites.has(page.session);

const http = (url: string): boolean => /^https?:\/\//i.test(url);
/** a sentence for the model at the page's next read; a few at most */
const note = (tab: Pick<Tab, "said"> | undefined, what: string): void => void (tab !== undefined && tab.said.length < 20 && tab.said.push(what));

/** Nothing of the system's: no permission, no device, no download. Both partitions. */
function closeDoors(session: Session): void {
	sites.add(session);
	session.setPermissionCheckHandler(() => false);
	session.setPermissionRequestHandler((_page, _permission, answer) => answer(false));
	session.setDevicePermissionHandler(() => false);
	session.on("will-download", (event) => event.preventDefault());
	for (const ask of ["select-hid-device", "select-serial-port", "select-usb-device"] as const) session.on(ask as "select-hid-device", (event: Event) => event.preventDefault());
}

export class BrowserTabs {
	readonly #tabs = new Map<string, Tab>();
	readonly #agents = new Map<string, Agent>();
	readonly #window: BaseWindow;
	/** kiso's own page: site views go above it when in front, under it when not */
	readonly #page: WebContentsView;
	readonly #kisoPorts: () => ReadonlySet<number>;
	readonly #emit: (event: TabEvent) => void;
	#person: Session | undefined;
	readonly #outputs = new Map<string, Session>();
	#lifted = false;
	/** where the model's tabs stand, made with the first of them */
	#unseen: BaseWindow | undefined;
	/** what happens to a model's tab: kiso's page hears none of it */
	readonly #heard: (event: TabEvent) => void;

	constructor(window: BaseWindow, page: WebContentsView, kisoPorts: () => ReadonlySet<number>, emit: (event: TabEvent) => void, heard: (event: TabEvent) => void = () => undefined) {
		this.#heard = heard;
		this.#window = window;
		this.#page = page;
		this.#kisoPorts = kisoPorts;
		this.#emit = emit;
	}

	owner = (id: string): Owner | undefined => this.#tabs.get(id)?.owner;
	get = (id: string): Tab | undefined => this.#tabs.get(id);

	/** A session's model tabs, the oldest first. */
	modelTabs(key: string): ModelTab[] {
		return [...this.#tabs.values()].filter((t) => t.owner === "model" && t.agent === safeKey(key)).map((t) => ({ ...t, page: t.view.webContents }));
	}

	#personSession(): Session {
		if (this.#person !== undefined) return this.#person;
		const session = (this.#person = sessions.fromPartition(partitionNames().person));
		closeDoors(session);
		session.webRequest.onBeforeRequest((details, answer) => answer({ cancel: !decidePersonRequest(details, this.#kisoPorts()).allow }));
		return session;
	}

	/** The outputs' partition of a kiso session: the person's reach, none of the person's storage. */
	#output(key: string): Session {
		const known = this.#outputs.get(key);
		if (known !== undefined) return known;
		const session = sessions.fromPartition(`${partitionNames().output}${key}`);
		closeDoors(session);
		session.webRequest.onBeforeRequest((details, answer) => answer({ cancel: !decidePersonRequest(details, this.#kisoPorts()).allow }));
		this.#outputs.set(key, session);
		return session;
	}

	/** The model's partition for a kiso session, made once; its storage is cleared when its last tab closes. */
	#agent(key: string, site = false): Agent {
		const known = this.#agents.get(site ? `${partitionNames().site}${key}` : key);
		if (known !== undefined) return known;
		const session = sessions.fromPartition(site ? `${partitionNames().site}${key}` : `${partitionNames().agent}${key}`);
		closeDoors(session);
		const agent: Agent = { session, grants: new Set(), site };
		// no filter: every request of the partition, each redirect hop asking again
		session.webRequest.onBeforeRequest((details, answer) => {
			const tab = [...this.#tabs.values()].find((t) => t.owner === "model" && t.view.webContents.id === details.webContentsId);
			const decision = this.#decide(agent, details, tab);
			if (details.resourceType === "mainFrame" && decision.allow) tab?.refused.splice(0);
			if (!decision.allow && tab !== undefined && tab.refused.length < REFUSED_KEPT) tab.refused.push({ url: keptAddress(details.url), at: Date.now() });
			answer({ cancel: !decision.allow });
		});
		// refused, as in every partition (closeDoors); the page that tried hears of it
		session.on("will-download", (_event, item, from) => note([...this.#tabs.values()].find((t) => t.view.webContents === from), `It tried to download ${kept(item.getFilename())}, which is refused`));
		this.#agents.set(site ? `${partitionNames().site}${key}` : key, agent);
		return agent;
	}

	#decide = (agent: Agent, request: RequestFacts, tab?: Tab): Decision => (agent.site ? decideSite(request, agent.grants, tab?.lease.holder === "human") : decideRequest(request, { grants: agent.grants, kisoPorts: this.#kisoPorts() }));

	/** A host the person allowed for a session's outside tabs (outside.ts); and the end of all of them, with their sign-ins. */
	sites = (key: string): Set<string> => this.#agent(safeKey(key), true).grants;
	endSites(key: string): void {
		const agent = this.#agents.get(`${partitionNames().site}${safeKey(key)}`);
		if (agent !== undefined) (this.#agents.delete(`${partitionNames().site}${safeKey(key)}`), endSite(agent.session));
	}

	/** The exact origins the model's tabs of a session may load from now on, and no other (policy.ts `originKey`). The source of grants is
	 *  main's (pages.ts). */
	grant(key: string, origins: Iterable<string>): void {
		const { grants } = this.#agent(safeKey(key));
		grants.clear();
		for (const origin of origins) grants.add(origin);
	}

	#add(owner: Owner, session: Session, agent: string | undefined): Tab {
		// a message of the model's page would else open on the person's screen before the debugger answers it; the person's own pages show theirs
		const view = new WebContentsView({ webPreferences: { session, sandbox: true, contextIsolation: true, nodeIntegration: false, nodeIntegrationInSubFrames: false, webviewTag: false, safeDialogs: true, disableDialogs: owner === "model", navigateOnDragDrop: false, spellcheck: false } });
		const { width, height } = owner === "model" ? MODEL_SIZE : this.#window.getContentBounds();
		const tab: Tab = { id: `t${randomBytes(8).toString("hex")}`, owner, view, agent, placed: { x: 0, y: 0, width, height }, behind: true, refused: [], said: [], size: { width: MODEL_SIZE.width, scale: 1 }, status: 0, record: new PageRecord(), use: { calls: 0, at: Date.now() }, lease: new Lease(), work: "", steps: 0, pointer: null, named: [], handed: 0, say: () => undefined, hand: async () => undefined, waits: false, wait: () => undefined, point: () => undefined, told: () => undefined };
		this.#tabs.set(tab.id, tab);
		const page = view.webContents;
		const tell = owner === "model" ? this.#heard : this.#emit;
		const told = (url: string, title: string): void => tell({ type: "navigated", tab: tab.id, url, title, canBack: page.navigationHistory.canGoBack(), canForward: page.navigationHistory.canGoForward() });
		page.on("will-attach-webview", (event) => event.preventDefault());
		page.on("render-process-gone", (_event, { reason }) => this.close(tab.id, reason === "clean-exit" ? "ended" : "crashed"));
		page.on("did-navigate", (_event, url, status) => ((tab.status = status), told(url, page.getTitle())));
		page.on("did-navigate-in-page", (_event, url, isMainFrame) => isMainFrame && told(url, page.getTitle()));
		page.on("page-title-updated", (_event, title) => told(page.getURL(), title));
		page.on("did-start-loading", () => tell({ type: "loading", tab: tab.id, loading: true }));
		page.on("did-stop-loading", () => tell({ type: "loading", tab: tab.id, loading: false }));
		page.on("did-fail-load", (_event, code, reason, url, isMainFrame) => isMainFrame && code !== -3 && tell({ type: "failed", tab: tab.id, url, reason }));
		// the model's never in the person's window; the others under kiso's page and out of sight until they are put in front
		if (owner === "model") {
			this.#unseen ??= new BaseWindow({ ...MODEL_SIZE, show: false, focusable: false });
			this.#unseen.excludedFromShownWindowsMenu = true;
		}
		(owner === "model" ? this.#unseen! : this.#window).contentView.addChildView(view, 0);
		this.#place(tab);
		return tab;
	}

	/** The person's page tab: any http(s) site, in the person's partition. A new window it asks for opens in the same tab. */
	openPerson(url: string): { tab: string } | Refusal {
		if (!http(url)) return { error: "only http and https" };
		const tab = this.#add("person", this.#personSession(), undefined);
		const page = tab.view.webContents;
		const stay = (event: { preventDefault: () => void; url: string }): void => void (!http(event.url) && event.preventDefault());
		page.on("will-frame-navigate", stay);
		page.on("will-redirect", stay);
		page.setWindowOpenHandler(({ url: next }) => (http(next) && void page.loadURL(next).catch(() => undefined), { action: "deny" }));
		void page.loadURL(url).catch(() => undefined);
		return { tab: tab.id };
	}

	/**
	 * A page the model made, on its preview server, in its session's outputs' partition. It stays on that server's origin, as its frame
	 * did: a navigation elsewhere is refused, and so is a new window.
	 */
	openOutput(key: string, url: string): { tab: string } | Refusal {
		const origin = new URL(url).origin;
		const tab = this.#add("output", this.#output((key = safeKey(key))), key);
		const page = tab.view.webContents;
		const stay = (event: { preventDefault: () => void; url: string; isMainFrame: boolean }): void => {
			if (!event.isMainFrame || /^about:/.test(event.url) || URL.parse(event.url)?.origin === origin) return;
			event.preventDefault();
			this.#emit({ type: "failed", tab: tab.id, url: event.url, reason: "an output stays on its own page" });
		};
		page.on("will-frame-navigate", stay);
		page.on("will-redirect", stay);
		page.setWindowOpenHandler(() => ({ action: "deny" }));
		void page.loadURL(url).catch(() => undefined);
		return { tab: tab.id };
	}

	/**
	 * A model's tab in its session's partition, at an address the policy allows; at most MODEL_TAB_LIMIT of them. A new window it asks
	 * for is another such tab, in the same partition and under its rules (`site`): an outside page's never local, a local page's never outside; one refused is said to the page that asked (`opener`), as one opened is. The debugger is attached here, so that a file chooser or a message of the page's is
	 * refused rather than shown. It answers when the page has loaded, or as it is after LOAD_MS; `failed` says why nothing came. The page is in
	 * use from its first moment, and it is the caller who ends that (`use.calls`).
	 */
	async openModel(key: string, url: string, width: number = MODEL_SIZE.width, site = siteOf(url) !== null, opener?: Tab): Promise<{ readonly tab: string; readonly failed?: string } | Refusal> {
		const work = key;
		const agent = this.#agent((key = safeKey(key)), site);
		const [entry, refused] = [this.#decide(agent, { url, resourceType: "mainFrame" }), (why: string): Refusal => (note(opener, `It asked for a new tab, which was refused: ${why}`), { error: why })];
		if (!entry.allow) return refused(entry.reason);
		if (agent.site) await siteSession(agent.session, agent.grants);
		if ([...this.#tabs.values()].filter((t) => t.agent === key).length >= MODEL_TAB_LIMIT) return refused(`at most ${MODEL_TAB_LIMIT} tabs`);
		if ([...this.#tabs.values()].filter((t) => t.owner === "model").length >= ALL_MODEL_TABS) return refused(`at most ${ALL_MODEL_TABS} tabs in all`);
		const tab = this.#add("model", agent.session, key);
		note(opener, `It opened page ${tab.id} in a new tab`);
		tab.use.calls++;
		tab.size.width = width;
		const page = tab.view.webContents;
		// a page's own peer connections pass no request to judge: none leaves over UDP
		page.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
		const check = (event: { preventDefault: () => void; url: string; isMainFrame: boolean }): void => void (!this.#decide(agent, { url: event.url, resourceType: event.isMainFrame ? "mainFrame" : "subFrame" }, tab).allow && (event.preventDefault(), tab.refused.length < REFUSED_KEPT && tab.refused.push({ url: keptAddress(event.url), at: Date.now() })));
		page.on("will-frame-navigate", check);
		page.on("will-redirect", check);
		page.setWindowOpenHandler(({ url: next }) => (void this.openModel(key, next, undefined, agent.site, tab).then((made) => "tab" in made && this.#tabs.has(made.tab) && this.#tabs.get(made.tab)!.use.calls--), { action: "deny" }));
		try {
			// the debugger's page domain answers only once there is a document
			await page.loadURL("about:blank");
			page.debugger.attach("1.3");
			// DevTools or a crash: what was sent is uncertain, and no snapshot of it holds
			page.debugger.on("detach", () => this.close(tab.id, "no debugger"));
			page.debugger.on("message", (_event, method, params: { type?: string; message?: string }) => {
				tab.record.heard(method, params);
				if (method === "Page.fileChooserOpened") note(tab, "Not shown to anyone: a file chooser was refused");
				if (method !== "Page.javascriptDialogOpening") return;
				// leaving a page is always allowed; every other question is answered with Cancel
				if (params.type !== "beforeunload") note(tab, `Not shown to anyone: the page showed a message (${params.type}), answered with Cancel: ${kept(String(params.message))}`);
				void page.debugger.sendCommand("Page.handleJavaScriptDialog", { accept: params.type === "beforeunload" }).catch(() => undefined);
			});
			// the network's is listened to and not asked to stop anything: the one listener above judges (section 7 of the design)
			for (const domain of ["Page", "Runtime", "Log", "Network"]) await page.debugger.sendCommand(`${domain}.enable`);
			await page.debugger.sendCommand("Emulation.setFocusEmulationEnabled", { enabled: true });
			await page.debugger.sendCommand("Emulation.setDeviceMetricsOverride", { ...MODEL_SIZE, width, deviceScaleFactor: 1, mobile: false });
			await page.debugger.sendCommand("Page.setInterceptFileChooserDialog", { enabled: true });
			liven(tab, work, this.#emit);
		} catch {
			this.close(tab.id, "no debugger");
			return { error: "the debugger could not attach" };
		}
		const end = Date.now() + LOAD_MS;
		const failed = await Promise.race([page.loadURL(url).then(() => undefined, (error: { code?: string }) => error.code ?? "ERR_FAILED"), after(LOAD_MS)]);
		// a page that goes elsewhere while it loads ends the first load, not the opening
		if (failed === "ERR_ABORTED") await loaded(page, end - Date.now());
		// the blank page the debugger needed is not a page to go back to
		if (!page.isDestroyed()) page.navigationHistory.clear();
		const empty = page.isDestroyed() || /^(about:blank)?$/.test(page.getURL());
		if (empty || (failed !== undefined && failed !== "ERR_ABORTED")) return { tab: tab.id, failed: failed ?? `no answer in ${LOAD_MS / 1_000} seconds` };
		return { tab: tab.id };
	}

	navigate(id: string, url: string): void {
		const tab = this.#tabs.get(id);
		if (tab !== undefined && (tab.owner === "person" ? http(url) : this.#decide(this.#agent(tab.agent ?? "", isOutside(tab.view.webContents)), { url, resourceType: "mainFrame" }).allow)) void tab.view.webContents.loadURL(url).catch(() => undefined);
	}

	/** Where the tab stands, in kiso's page's own pixels: its zoom is applied here, and the place is kept inside the window. */
	bounds(id: string, rect: Rect): void {
		const tab = this.#tabs.get(id);
		if (tab === undefined) return;
		const zoom = this.#page.webContents.getZoomFactor();
		const { width, height } = this.#window.getContentBounds();
		// inside the hole, never over the card's ring around it: in at the start, in at the end
		const x = Math.max(0, Math.ceil(rect.x * zoom - 0.01));
		const y = Math.max(0, Math.ceil(rect.y * zoom - 0.01));
		// the card's corners, at the page's zoom
		tab.view.setBorderRadius(Math.round(12 * zoom));
		tab.placed = { x, y, width: Math.max(0, Math.min(width, Math.floor((rect.x + rect.width) * zoom + 0.01)) - x), height: Math.max(0, Math.min(height, Math.floor((rect.y + rect.height) * zoom + 0.01)) - y) };
		this.#place(tab);
	}

	go(id: string, to: Go): void {
		const page = this.#tabs.get(id)?.view.webContents;
		if (page === undefined) return;
		if (to === "back") page.navigationHistory.goBack();
		else if (to === "forward") page.navigationHistory.goForward();
		else if (to === "reload") page.reload();
		else page.stop();
	}

	/** The person's tab in their own browser: the address main knows, never one the page sends. */
	outside(id: string): void {
		const tab = this.#tabs.get(id);
		const url = tab?.view.webContents.getURL() ?? "";
		if (tab?.owner === "person" && http(url)) void shell.openExternal(url);
	}

	/** kiso's page over every view (a menu of its own stands over a tab), or under the tabs in front again. */
	lift(on: boolean): void {
		if (on === this.#lifted) return;
		this.#lifted = on;
		if (on) this.#window.contentView.addChildView(this.#page);
		else for (const tab of this.#tabs.values()) if (!tab.behind) this.#window.contentView.addChildView(tab.view);
	}

	/** At its place; a person's tab that is behind just past the window's right edge, at its own size; a model's in its own window. */
	#place(tab: Tab): void {
		if (tab.owner === "model") return place(tab, this.#window, this.#unseen!, MODEL_SIZE);
		tab.view.setBounds(tab.behind ? { ...tab.placed, x: this.#window.getContentBounds().width } : tab.placed);
	}

	/** Kiso's page started listening: it hears of every page of the model's again, as it is now. */
	models = (): void => [...this.#tabs.values()].forEach((t) => t.owner === "model" && t.told());

	/** The person takes a model's page, or gives it back (lease.ts); kiso's page hears it from the lease. */
	take(id: string, give: boolean): void {
		const lease = this.#tabs.get(id)?.lease;
		if (give) lease?.give();
		else void lease?.take();
	}

	/** Over kiso's page. */
	front(id: string): void {
		const tab = this.#tabs.get(id);
		if (tab === undefined) return;
		tab.behind = false;
		this.#place(tab);
		this.#window.contentView.addChildView(tab.view);
		if (this.#lifted) this.#window.contentView.addChildView(this.#page);
	}

	/** Under kiso's page, still painting; the other tabs keep their places. */
	back(id: string): void {
		const tab = this.#tabs.get(id);
		if (tab === undefined) return;
		tab.behind = true;
		if (tab.owner !== "model") this.#window.contentView.addChildView(tab.view, 0);
		this.#place(tab);
	}

	/** Gone: the debugger detached, the view out of the window, its page destroyed. A session's last model tab takes its storage with it. */
	close(id: string, reason = "closed"): void {
		const tab = this.#tabs.get(id);
		if (tab === undefined) return;
		this.#tabs.delete(id);
		tab.lease.end(reason === "closed" ? "the page was closed" : `the page ${reason === "no debugger" ? "lost its debugger, and with it what was typed in it and where it stood" : reason === "crashed" ? "crashed, and with it what was typed in it and where it stood" : "was closed"}`);
		const page = tab.view.webContents;
		const store = page.session;
		(tab.owner === "model" && tab.behind ? this.#unseen! : this.#window).contentView.removeChildView(tab.view);
		if (!page.isDestroyed()) {
			if (page.debugger.isAttached()) page.debugger.detach();
			page.close();
		}
		if (tab.agent !== undefined && !isOutside({ session: store }) && ![...this.#tabs.values()].some((t) => t.view.webContents.session === store)) void store.clearStorageData().then(() => store.clearCache(), () => undefined);
		if (tab.owner === "model") this.#heard({ type: "closed", tab: id, reason });
		this.#emit({ type: "closed", tab: id, reason });
	}

	/** Every tab of some owners, as when kiso's page loads again and its tabs are no longer anyone's. */
	closeAll(owners: readonly Owner[], reason: string): void {
		for (const tab of [...this.#tabs.values()]) if (owners.includes(tab.owner)) this.close(tab.id, reason);
		// the page that showed a model's page no longer does
		for (const tab of this.#tabs.values()) if (tab.owner === "model" && !tab.behind) this.back(tab.id);
		this.#lifted = false;
	}
}
