import { randomBytes } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { app, dialog, ipcMain, protocol, session, WebContentsView, type BaseWindow, type WebContents } from "electron";
import type { Rect, TabEvent } from "../browser/calls.js";
import { termEnv, type Env } from "./env.js";
import { Pty } from "./pty.js";

/**
 * The window's terminals (ADR-0068): each a shell in a pty (pty.ts) drawn by xterm in a view of its own, which holds the app's own page
 * (page.html, served at kiso-term://app/ with xterm's files and nothing else) in a partition with no network and no permission. Kiso's page places a terminal as it does a site tab (bridge.ts), and
 * never types into it or reads it. A terminal's page reaches main on one channel, where it is known by its sender, and only that
 * terminal's pty hears it. Main keeps the shells while kiso's page loads again: the page claims them, and one not claimed within 10 s
 * of the page's load ends.
 */
export const TERM_LIMIT = 8;
const CLAIM_MS = 10_000;
export const TERM_CHANNEL = "kiso:term";
export const TERM_OUT = "kiso:term-out";
export const TERM_THEME = "kiso:term-theme";
/** the panel's own colours, as kiso's page reads them from its tokens: the terminal is drawn in them */
export type Theme = { readonly dark: boolean; readonly ground: string; readonly ink: string; readonly mute: string; readonly line: string };
const PARTITION = "kiso-terminal";
const SCHEME = "kiso-term";
const here = import.meta.dirname;
const xterm = (file: string): string => join(here, "../../node_modules/@xterm", file);
/** what the terminal's page may load: its own files and xterm's */
const SERVED: Readonly<Record<string, readonly [string, string]>> = {
	"/page.html": [join(here, "page.html"), "text/html"],
	"/page.js": [join(here, "page.js"), "text/javascript"],
	"/paste.js": [join(here, "paste.js"), "text/javascript"],
	"/xterm.js": [xterm("xterm/lib/xterm.mjs"), "text/javascript"],
	"/fit.js": [xterm("addon-fit/lib/addon-fit.mjs"), "text/javascript"],
	"/links.js": [xterm("addon-web-links/lib/addon-web-links.mjs"), "text/javascript"],
	"/xterm.css": [xterm("xterm/css/xterm.css"), "text/css"],
};
/** before the app is ready (main.ts): the page's scheme is a standard, secure one, so its module scripts load */
export const termScheme = (): void => protocol.registerSchemesAsPrivileged([{ scheme: SCHEME, privileges: { standard: true, secure: true } }]);

interface Term {
	readonly id: string;
	readonly work: string;
	/** started at the page's first size (pty.ts) */
	pty: Pty | null;
	readonly start: (cols: number, rows: number) => Pty;
	readonly view: WebContentsView;
	placed: Rect;
	behind: boolean;
	running: string;
	claimed: boolean;
}

const whole = (n: unknown, max: number): n is number => typeof n === "number" && Number.isInteger(n) && n >= 0 && n <= max;
/** http or https, without a name or password in it */
function linkOf(text: unknown): string | null {
	try {
		const url = new URL(String(text));
		return (url.protocol === "http:" || url.protocol === "https:") && url.username === "" && url.password === "" ? url.href : null;
	} catch {
		return null;
	}
}
const KEYS: Readonly<Record<string, string>> = { changes: "D", page: "B", files: "F" };

export class Terminals {
	readonly #terms = new Map<string, Term>();
	readonly #window: BaseWindow;
	readonly #page: WebContentsView;
	readonly #emit: (event: TabEvent) => void;
	readonly #env: () => Promise<Env>;
	#lifted = false;
	#theme: Theme | null = null;
	#claim: NodeJS.Timeout | undefined;
	#watch: NodeJS.Timeout | undefined;

	constructor(window: BaseWindow, page: WebContentsView, emit: (event: TabEvent) => void, env: () => Promise<Env>) {
		this.#window = window;
		this.#page = page;
		this.#emit = emit;
		this.#env = env;
		const own = session.fromPartition(PARTITION);
		own.setPermissionRequestHandler((_page, _permission, answer) => answer(false));
		own.setPermissionCheckHandler(() => false);
		own.protocol.handle(SCHEME, (request) => {
			const url = new URL(request.url);
			const file = url.host === "app" ? SERVED[url.pathname] : undefined;
			return file === undefined ? new Response(null, { status: 404 }) : new Response(readFileSync(file[0]), { headers: { "content-type": file[1] } });
		});
		own.webRequest.onBeforeRequest((details, answer) => answer({ cancel: !details.url.startsWith(`${SCHEME}://app/`) }));
		ipcMain.on(TERM_CHANNEL, (event, id: unknown, message: unknown) => this.#heard(event.sender, event.senderFrame, id, message));
	}

	owner = (id: string): "terminal" | undefined => (this.#terms.has(id) ? "terminal" : undefined);

	async open(cwd: string, work: string): Promise<{ tab: string } | { error: string }> {
		if (this.#terms.size >= TERM_LIMIT) return { error: "Eight terminals are open in this window." };
		const folder = ((): string => {
			try {
				return statSync(cwd).isDirectory() ? cwd : homedir();
			} catch {
				return homedir();
			}
		})();
		const id = `t${randomBytes(8).toString("hex")}`;
		const view = new WebContentsView({ webPreferences: { preload: join(here, "preload.cjs"), sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false, partition: PARTITION } });
		const page = view.webContents;
		const env = termEnv(await this.#env(), folder, app.getVersion());
		const start = (cols: number, rows: number): Pty => new Pty(folder, env, cols, rows, (data) => void (!page.isDestroyed() && page.send(TERM_OUT, data)), () => void this.close(id, false, "ended"));
		this.#terms.set(id, { id, work, pty: null, start, view, placed: { x: 0, y: 0, width: 0, height: 0 }, behind: true, running: "", claimed: true });
		page.on("did-finish-load", () => {
			if (this.#theme !== null) page.send(TERM_THEME, this.#theme);
			// the shell starts whatever the view's place: a page whose first size did not come starts it at 80 by 24, sized when it does
			setTimeout(() => {
				const term = this.#terms.get(id);
				if (term === undefined || term.pty !== null) return;
				process.stderr.write(`kiso: terminal ${id} had no size from its page a second after it loaded; started at 80x24\n`);
				this.#start(term, 80, 24);
			}, 1_000);
		});
		page.on("render-process-gone", () => void this.close(id, false, "crashed"));
		page.on("will-navigate", (event) => event.preventDefault());
		page.setWindowOpenHandler(() => ({ action: "deny" }));
		this.#window.contentView.addChildView(view, 0);
		void page.loadURL(`${SCHEME}://app/page.html?id=${id}`).catch(() => undefined);
		this.#watch ??= setInterval(() => this.#watching(), 1_000);
		return { tab: id };
	}

	/** Where it stands, in kiso's page's own pixels, as a site tab does (tabs.ts). */
	bounds(id: string, rect: Rect): void {
		const term = this.#terms.get(id);
		if (term === undefined) return;
		const zoom = this.#page.webContents.getZoomFactor();
		const { width, height } = this.#window.getContentBounds();
		// inside the hole, never over the card's ring around it: in at the start, in at the end
		const x = Math.max(0, Math.ceil(rect.x * zoom - 0.01));
		const y = Math.max(0, Math.ceil(rect.y * zoom - 0.01));
		term.view.setBorderRadius(Math.round(12 * zoom));
		term.placed = { x, y, width: Math.max(0, Math.min(width, Math.floor((rect.x + rect.width) * zoom + 0.01)) - x), height: Math.max(0, Math.min(height, Math.floor((rect.y + rect.height) * zoom + 0.01)) - y) };
		this.#place(term);
	}

	#place(term: Term): void {
		term.view.setBounds(term.behind ? { ...term.placed, x: this.#window.getContentBounds().width } : term.placed);
	}

	/** Over kiso's page, with the focus: its tab came to the front. */
	front(id: string): void {
		const term = this.#terms.get(id);
		if (term === undefined) return;
		term.behind = false;
		this.#place(term);
		this.#window.contentView.addChildView(term.view);
		if (this.#lifted) this.#window.contentView.addChildView(this.#page);
		else term.view.webContents.focus();
	}

	back(id: string): void {
		const term = this.#terms.get(id);
		if (term === undefined) return;
		term.behind = true;
		this.#window.contentView.addChildView(term.view, 0);
		this.#place(term);
	}

	/** kiso's page over every view (tabs.ts lifts it), or under the terminals in front again */
	lift(on: boolean): void {
		if (on === this.#lifted) return;
		this.#lifted = on;
		if (!on) for (const term of this.#terms.values()) if (!term.behind) this.#window.contentView.addChildView(term.view);
	}

	/** A shell that cannot start (no such $SHELL, no pty left, the helper not executable) closes its terminal, and its tab says why. */
	#start(term: Term, cols: number, rows: number): void {
		try {
			term.pty = term.start(cols, rows);
		} catch (error) {
			void this.close(term.id, false, `failed: ${error instanceof Error ? error.message : String(error)}`.slice(0, 300));
		}
	}

	/** The tab goes: asked first when something runs in it. `reason` is said to kiso's page, which drops its tab. */
	async close(id: string, ask = true, reason = "closed"): Promise<{ closed: boolean }> {
		const term = this.#terms.get(id);
		if (term === undefined) return { closed: true };
		const running = term.pty?.running ?? null;
		if (ask && running !== null) {
			const { response } = await dialog.showMessageBox(this.#window, { message: `${running} is running in this terminal`, detail: "Closing the terminal ends it.", buttons: ["Keep It", "Close"], defaultId: 0, cancelId: 0 });
			if (response === 0) return { closed: false };
		}
		if (!this.#terms.delete(id)) return { closed: true };
		this.#gone(term);
		void term.pty?.end();
		this.#emit({ type: "closed", tab: id, reason });
		return { closed: true };
	}

	#gone(term: Term): void {
		this.#window.contentView.removeChildView(term.view);
		if (!term.view.webContents.isDestroyed()) term.view.webContents.close();
		if (this.#terms.size === 0) (clearInterval(this.#watch), (this.#watch = undefined));
	}

	/** What runs in each terminal, for the question before quitting: an idle shell is not named. */
	running = (): readonly string[] => [...this.#terms.values()].flatMap((t) => t.pty?.running ?? []);

	/** Every terminal ends: the app quits, or the computer goes down. */
	async endAll(): Promise<void> {
		const all = [...this.#terms.values()];
		this.#terms.clear();
		all.forEach((t) => this.#gone(t));
		await Promise.all(all.map((t) => t.pty?.end()));
	}

	/** kiso's page loads again: its tabs are gone, and the shells wait to be claimed. */
	detach(): void {
		clearTimeout(this.#claim);
		for (const term of this.#terms.values()) (term.claimed = false), this.back(term.id);
	}

	/** It has loaded: what it does not claim within 10 s ends. A page that never loads claims nothing, and the shells end with the app. */
	loaded(): void {
		clearTimeout(this.#claim);
		this.#claim = setTimeout(() => [...this.#terms.values()].forEach((t) => t.claimed || void this.close(t.id, false, "not claimed")), CLAIM_MS);
	}

	/** The living terminals, claimed by kiso's page: each conversation gives its own a tab again. */
	list(): { terms: { tab: string; work: string; running: string }[] } {
		return { terms: [...this.#terms.values()].map((t) => ((t.claimed = true), { tab: t.id, work: t.work, running: t.running })) };
	}

	/** Kiso's light or dark, in the panel's colours: every terminal now, and each new one when its page has loaded. */
	theme(theme: Theme): void {
		this.#theme = theme;
		for (const term of this.#terms.values()) if (!term.view.webContents.isDestroyed()) term.view.webContents.send(TERM_THEME, theme);
	}

	/** the terminal that has the focus, for ⌘W */
	focused = (): string | undefined => [...this.#terms.values()].find((t) => t.view.webContents.isFocused())?.id;

	#watching(): void {
		for (const term of this.#terms.values()) {
			const running = term.pty?.running ?? "";
			if (running !== term.running) (term.running = running), this.#emit({ type: "term", tab: term.id, running });
		}
	}

	/** A terminal's page, known by its sender: what it typed, its size, what it drew, a link, or one of Kiso's keys. */
	#heard(sender: WebContents, frame: unknown, id: unknown, message: unknown): void {
		const term = typeof id === "string" ? this.#terms.get(id) : undefined;
		if (term === undefined || sender !== term.view.webContents || frame !== sender.mainFrame || typeof message !== "object" || message === null) return;
		const m = message as Record<string, unknown>;
		if (m["op"] === "write" && typeof m["data"] === "string" && m["data"].length <= 1 << 20) term.pty?.write(m["data"]);
		else if (m["op"] === "resize" && whole(m["cols"], 2_000) && whole(m["rows"], 1_000) && m["cols"] > 0 && m["rows"] > 0) term.pty === null ? this.#start(term, m["cols"], m["rows"]) : term.pty.resize(m["cols"], m["rows"]);
		else if (m["op"] === "drawn" && whole(m["bytes"], 1 << 30)) term.pty?.drawn(m["bytes"]);
		else if (m["op"] === "link") {
			const url = linkOf(m["url"]);
			if (url !== null) this.#emit({ type: "term-link", tab: term.id, url });
		} else if (m["op"] === "key" && m["key"] === "close") void this.close(term.id);
		else if (m["op"] === "key" && typeof m["key"] === "string" && (m["key"] === "composer" || Object.hasOwn(KEYS, m["key"]))) {
			const page = this.#page.webContents;
			page.focus();
			const letter = KEYS[m["key"]];
			void page.executeJavaScript(letter === undefined ? `document.querySelector('[data-kind="composer"] textarea')?.focus(); 0` : `dispatchEvent(new KeyboardEvent("keydown", { key: "${letter}", metaKey: true, shiftKey: true })); 0`, true).catch(() => undefined);
		}
	}
}
