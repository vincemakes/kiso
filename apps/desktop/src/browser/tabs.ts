import { randomBytes } from "node:crypto";
import { nativeTheme, session as sessions, View, WebContentsView, type BaseWindow, type Event, type Session, type WebContents } from "electron";
import type { Rect, TabEvent } from "./calls.js";
import { checkEntry, decideRequest, type PolicyContext } from "./policy.js";

/**
 * The sites' views in the window (plan-desktop-browser-2026-12-20, sections 4.2 and 4.3). Two kinds of partition, both in memory:
 * `kiso-person` for the person's page tab, which may open any site, and `kiso-agent-<session>` for the model's tabs, where every request
 * goes through policy.ts. A tab never moves between them. Site views get no preload. Tab ids are made here and nowhere else.
 *
 * A view that is not in front stays at its place under kiso's page and goes on painting: never `setVisible(false)`, which stops its
 * screenshots (notes-leader-2026-12/desktop-spike-result.md). kiso's page is translucent over the window's material, so a person's tab
 * that is behind has an opaque backstop between it and the page, the size of its place, in the window's ground colour (DESIGN.md).
 */

export const PERSON_PARTITION = "kiso-person";
/** model tabs open at once, per session */
export const MODEL_TAB_LIMIT = 6;

type Owner = "person" | "model";

interface Tab {
	readonly id: string;
	readonly owner: Owner;
	readonly view: WebContentsView;
	/** the model's session key; undefined for the person's */
	readonly agent: string | undefined;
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
	/** the person's tabs that are under kiso's page */
	readonly #behind = new Set<string>();
	readonly #stop = new View();

	constructor(window: BaseWindow, page: WebContentsView, kisoPorts: () => ReadonlySet<number>, emit: (event: TabEvent) => void) {
		this.#window = window;
		this.#page = page;
		this.#kisoPorts = kisoPorts;
		this.#emit = emit;
		nativeTheme.on("updated", () => this.#backstop());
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
		if (this.#person === undefined) closeDoors((this.#person = sessions.fromPartition(PERSON_PARTITION)));
		return this.#person;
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
		const tab: Tab = { id: `t${randomBytes(8).toString("hex")}`, owner, view, agent };
		this.#tabs.set(tab.id, tab);
		const page = view.webContents;
		page.on("will-attach-webview", (event) => event.preventDefault());
		page.on("render-process-gone", (_event, { reason }) => this.close(tab.id, reason === "clean-exit" ? "ended" : "crashed"));
		page.on("did-navigate", (_event, url) => this.#emit({ type: "navigated", tab: tab.id, url, title: page.getTitle() }));
		page.on("page-title-updated", (_event, title) => this.#emit({ type: "navigated", tab: tab.id, url: page.getURL(), title }));
		page.on("did-start-loading", () => this.#emit({ type: "loading", tab: tab.id, loading: true }));
		page.on("did-stop-loading", () => this.#emit({ type: "loading", tab: tab.id, loading: false }));
		page.on("did-fail-load", (_event, code, reason, url, isMainFrame) => isMainFrame && code !== -3 && this.#emit({ type: "failed", tab: tab.id, url, reason }));
		// under kiso's page until it is put in front, at a size that paints
		const { width, height } = this.#window.getContentBounds();
		view.setBounds({ x: 0, y: 0, width, height });
		this.#window.contentView.addChildView(view, 0);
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
		tab.view.setBounds({ x, y, width: Math.max(0, Math.min(width - x, Math.round(rect.width * zoom))), height: Math.max(0, Math.min(height - y, Math.round(rect.height * zoom))) });
	}

	/** Over kiso's page. */
	front(id: string): void {
		const tab = this.#tabs.get(id);
		if (tab === undefined) return;
		this.#window.contentView.addChildView(tab.view);
		this.#behind.delete(id);
		this.#backstop();
	}

	/** Under kiso's page, still painting; the other tabs keep their places. */
	back(id: string): void {
		const tab = this.#tabs.get(id);
		if (tab === undefined) return;
		this.#window.contentView.addChildView(tab.view, 0);
		if (tab.owner === "person") this.#behind.add(id);
		this.#backstop();
	}

	/** Under kiso's page and over every person's tab behind it, as large as they are together; none when none is behind. */
	#backstop(): void {
		const root = this.#window.contentView;
		const behind = [...this.#behind].flatMap((id) => this.#tabs.get(id)?.view.getBounds() ?? []).filter((b) => b.width > 0 && b.height > 0);
		if (behind.length === 0) return void (root.children.includes(this.#stop) && root.removeChildView(this.#stop));
		const x = Math.min(...behind.map((b) => b.x));
		const y = Math.min(...behind.map((b) => b.y));
		this.#stop.setBounds({ x, y, width: Math.max(...behind.map((b) => b.x + b.width)) - x, height: Math.max(...behind.map((b) => b.y + b.height)) - y });
		this.#stop.setBackgroundColor(nativeTheme.shouldUseDarkColors ? "#18191d" : "#e9ecf1");
		if (root.children.includes(this.#stop)) root.removeChildView(this.#stop);
		root.addChildView(this.#stop, root.children.indexOf(this.#page));
	}

	/** Gone: the debugger detached, the view out of the window, its page destroyed. A session's last model tab takes its storage with it. */
	close(id: string, reason = "closed"): void {
		const tab = this.#tabs.get(id);
		if (tab === undefined) return;
		this.#tabs.delete(id);
		const page = tab.view.webContents;
		this.#window.contentView.removeChildView(tab.view);
		if (this.#behind.delete(id)) this.#backstop();
		if (!page.isDestroyed()) {
			if (page.debugger.isAttached()) page.debugger.detach();
			page.close();
		}
		if (tab.agent !== undefined && ![...this.#tabs.values()].some((t) => t.agent === tab.agent)) {
			const { session } = this.#agent(tab.agent);
			void session.clearStorageData().then(() => session.clearCache(), () => undefined);
		}
		this.#emit({ type: "closed", tab: id, reason });
	}

	/** Every tab of an owner, as when kiso's page loads again and its tabs are no longer anyone's. */
	closeAll(owner: Owner, reason: string): void {
		for (const tab of [...this.#tabs.values()]) if (tab.owner === owner) this.close(tab.id, reason);
	}
}

/** A partition's name from a kiso session id: its letters, digits, `-` and `_`, and never empty. */
export const safeKey = (key: string): string => key.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 64) || "none";
