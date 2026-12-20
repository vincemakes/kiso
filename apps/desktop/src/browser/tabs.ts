import { randomBytes } from "node:crypto";
import { session as sessions, shell, WebContentsView, type BaseWindow, type Event, type Rectangle, type Session, type WebContents } from "electron";
import type { Go, Owner, Rect, TabEvent } from "./calls.js";
import { checkEntry, decidePersonRequest, decideRequest, type PolicyContext } from "./policy.js";

/**
 * The sites' views in the window (plan-desktop-browser-2026-12-20, sections 4.2 and 4.3). Two kinds of partition, both in memory:
 * `kiso-person` for the person's page tab, which may open any site, and `kiso-agent-<session>` for the model's tabs, where every request
 * goes through policy.ts. A page the model made (an output, on its preview server) has a third, `kiso-output-<session>`: it reaches what
 * its sandboxed frame did, but never the person's sign-ins. A tab never moves between them. Site views get no preload. Tab ids are made
 * here and nowhere else.
 *
 * While one of kiso's menus or dialogs stands over a tab, kiso's page is lifted over every view (`lift`), and put back under the tabs
 * in front when it closes (the 12-16 spike: no flash, and the site goes on painting).
 *
 * A view that is not in front stays at its place under kiso's page and goes on painting: never `setVisible(false)`, which stops its
 * screenshots (notes-leader-2026-12/desktop-spike-result.md). That holds for the model's tabs. kiso's page is translucent over the
 * window's material, so a person's tab that is behind would show through it: it leaves the window's visible area instead, and comes
 * back to its place when it is in front again. Nobody screenshots a person's tab.
 */

export const PERSON_PARTITION = "kiso-person";
/** model tabs open at once, per session */
export const MODEL_TAB_LIMIT = 6;

interface Tab {
	readonly id: string;
	readonly owner: Owner;
	readonly view: WebContentsView;
	/** the session key of a model's tab or an output's; undefined for the person's */
	readonly agent: string | undefined;
	/** where it stands when in front, in the window's pixels */
	placed: Rectangle;
	behind: boolean;
}

interface Agent {
	readonly session: Session;
	readonly grants: Set<string>;
}

export type Refusal = { readonly error: string };

const sites = new WeakSet<Session>();
/** Whether a page is one of the sites' (main.ts guards every other one as kiso's own page). */
export const isSite = (page: WebContents): boolean => sites.has(page.session);

const http = (url: string): boolean => /^https?:\/\//i.test(url);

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

	constructor(window: BaseWindow, page: WebContentsView, kisoPorts: () => ReadonlySet<number>, emit: (event: TabEvent) => void) {
		this.#window = window;
		this.#page = page;
		this.#kisoPorts = kisoPorts;
		this.#emit = emit;
	}

	owner(id: string): Owner | undefined {
		return this.#tabs.get(id)?.owner;
	}

	/** The model tab's page, for the debugger; undefined for an unknown id or a person's tab. */
	modelPage(id: string): WebContents | undefined {
		const tab = this.#tabs.get(id);
		return tab?.owner === "model" ? tab.view.webContents : undefined;
	}

	#personSession(): Session {
		if (this.#person !== undefined) return this.#person;
		const session = (this.#person = sessions.fromPartition(PERSON_PARTITION));
		closeDoors(session);
		session.webRequest.onBeforeRequest((details, answer) => answer({ cancel: !decidePersonRequest(details, this.#kisoPorts()).allow }));
		return session;
	}

	/** The outputs' partition of a kiso session: the person's reach, none of the person's storage. */
	#output(key: string): Session {
		const known = this.#outputs.get(key);
		if (known !== undefined) return known;
		const session = sessions.fromPartition(`kiso-output-${key}`);
		closeDoors(session);
		session.webRequest.onBeforeRequest((details, answer) => answer({ cancel: !decidePersonRequest(details, this.#kisoPorts()).allow }));
		this.#outputs.set(key, session);
		return session;
	}

	/** The model's partition for a kiso session, made once; its storage is cleared when its last tab closes. */
	#agent(key: string): Agent {
		const known = this.#agents.get(key);
		if (known !== undefined) return known;
		const session = sessions.fromPartition(`kiso-agent-${key}`);
		closeDoors(session);
		const agent: Agent = { session, grants: new Set() };
		const context = (): PolicyContext => ({ grants: agent.grants, kisoPorts: this.#kisoPorts() });
		// no filter: every request of the partition, each redirect hop asking again
		session.webRequest.onBeforeRequest((details, answer) => answer({ cancel: !decideRequest(details, context()).allow }));
		this.#agents.set(key, agent);
		return agent;
	}

	/** Exact origins the model's tabs of a session may load (policy.ts `originKey`). The source of grants is main's (owner.ts). */
	grant(key: string, origins: readonly string[]): void {
		for (const origin of origins) this.#agent(safeKey(key)).grants.add(origin);
	}

	#add(owner: Owner, session: Session, agent: string | undefined): Tab {
		const view = new WebContentsView({ webPreferences: { session, sandbox: true, contextIsolation: true, nodeIntegration: false, nodeIntegrationInSubFrames: false, webviewTag: false, safeDialogs: true, navigateOnDragDrop: false, spellcheck: false } });
		const { width, height } = this.#window.getContentBounds();
		const tab: Tab = { id: `t${randomBytes(8).toString("hex")}`, owner, view, agent, placed: { x: 0, y: 0, width, height }, behind: true };
		this.#tabs.set(tab.id, tab);
		const page = view.webContents;
		const told = (url: string, title: string): void => this.#emit({ type: "navigated", tab: tab.id, url, title, canBack: page.navigationHistory.canGoBack(), canForward: page.navigationHistory.canGoForward() });
		page.on("will-attach-webview", (event) => event.preventDefault());
		page.on("render-process-gone", (_event, { reason }) => this.close(tab.id, reason === "clean-exit" ? "ended" : "crashed"));
		page.on("did-navigate", (_event, url) => told(url, page.getTitle()));
		page.on("did-navigate-in-page", (_event, url, isMainFrame) => isMainFrame && told(url, page.getTitle()));
		page.on("page-title-updated", (_event, title) => told(page.getURL(), title));
		page.on("did-start-loading", () => this.#emit({ type: "loading", tab: tab.id, loading: true }));
		page.on("did-stop-loading", () => this.#emit({ type: "loading", tab: tab.id, loading: false }));
		page.on("did-fail-load", (_event, code, reason, url, isMainFrame) => isMainFrame && code !== -3 && this.#emit({ type: "failed", tab: tab.id, url, reason }));
		// under kiso's page until it is put in front: a model's tab at a size that paints, a person's out of sight
		this.#window.contentView.addChildView(view, 0);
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
	 * for is another such tab, under the same rules. The debugger is attached here, so that a file chooser is refused rather than shown.
	 */
	async openModel(key: string, url: string): Promise<{ tab: string } | Refusal> {
		const agent = this.#agent((key = safeKey(key)));
		const entry = checkEntry(url, { grants: agent.grants, kisoPorts: this.#kisoPorts() });
		if (!entry.allow) return { error: entry.reason };
		if ([...this.#tabs.values()].filter((t) => t.agent === key).length >= MODEL_TAB_LIMIT) return { error: `at most ${MODEL_TAB_LIMIT} tabs` };
		const tab = this.#add("model", agent.session, key);
		const page = tab.view.webContents;
		const check = (event: { preventDefault: () => void; url: string }): void => void (!checkEntry(event.url, { grants: agent.grants, kisoPorts: this.#kisoPorts() }).allow && event.preventDefault());
		page.on("will-frame-navigate", check);
		page.on("will-redirect", check);
		page.setWindowOpenHandler(({ url: next }) => (void this.openModel(key, next), { action: "deny" }));
		try {
			// the debugger's page domain answers only once there is a document
			await page.loadURL("about:blank");
			page.debugger.attach("1.3");
			page.debugger.on("message", (_event, method) => method === "Page.fileChooserOpened" && this.#emit({ type: "failed", tab: tab.id, url: page.getURL(), reason: "a file chooser was refused" }));
			await page.debugger.sendCommand("Page.enable");
			await page.debugger.sendCommand("Page.setInterceptFileChooserDialog", { enabled: true });
		} catch {
			this.close(tab.id, "no debugger");
			return { error: "the debugger could not attach" };
		}
		await page.loadURL(url).catch(() => undefined);
		return { tab: tab.id };
	}

	navigate(id: string, url: string): void {
		const tab = this.#tabs.get(id);
		if (tab !== undefined && (tab.owner === "person" ? http(url) : checkEntry(url, { grants: this.#agent(tab.agent ?? "").grants, kisoPorts: this.#kisoPorts() }).allow)) void tab.view.webContents.loadURL(url).catch(() => undefined);
	}

	/** Where the tab stands, in kiso's page's own pixels: its zoom is applied here, and the place is kept inside the window. */
	bounds(id: string, rect: Rect): void {
		const tab = this.#tabs.get(id);
		if (tab === undefined) return;
		const zoom = this.#page.webContents.getZoomFactor();
		const { width, height } = this.#window.getContentBounds();
		const x = Math.max(0, Math.round(rect.x * zoom));
		const y = Math.max(0, Math.round(rect.y * zoom));
		// the card's corners, at the page's zoom
		if (tab.owner !== "model") tab.view.setBorderRadius(Math.round(12 * zoom));
		tab.placed = { x, y, width: Math.max(0, Math.min(width - x, Math.round(rect.width * zoom))), height: Math.max(0, Math.min(height - y, Math.round(rect.height * zoom))) };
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

	/** At its place; a person's tab that is behind just past the window's right edge, at its own size. */
	#place(tab: Tab): void {
		const out = tab.owner !== "model" && tab.behind;
		tab.view.setBounds(out ? { ...tab.placed, x: this.#window.getContentBounds().width } : tab.placed);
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
		this.#window.contentView.addChildView(tab.view, 0);
		this.#place(tab);
	}

	/** Gone: the debugger detached, the view out of the window, its page destroyed. A session's last model tab takes its storage with it. */
	close(id: string, reason = "closed"): void {
		const tab = this.#tabs.get(id);
		if (tab === undefined) return;
		this.#tabs.delete(id);
		const page = tab.view.webContents;
		this.#window.contentView.removeChildView(tab.view);
		if (!page.isDestroyed()) {
			if (page.debugger.isAttached()) page.debugger.detach();
			page.close();
		}
		if (tab.agent !== undefined && ![...this.#tabs.values()].some((t) => t.agent === tab.agent && t.owner === tab.owner)) {
			const session = tab.owner === "output" ? this.#output(tab.agent) : this.#agent(tab.agent).session;
			void session.clearStorageData().then(() => session.clearCache(), () => undefined);
		}
		this.#emit({ type: "closed", tab: id, reason });
	}

	/** Every tab of some owners, as when kiso's page loads again and its tabs are no longer anyone's. */
	closeAll(owners: readonly Owner[], reason: string): void {
		for (const tab of [...this.#tabs.values()]) if (owners.includes(tab.owner)) this.close(tab.id, reason);
		this.#lifted = false;
	}
}

/** A partition's name from a kiso session id: its letters, digits, `-` and `_`, and never empty. */
export const safeKey = (key: string): string => key.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 64) || "none";
