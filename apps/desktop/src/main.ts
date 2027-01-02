import { url as debugging } from "node:inspector";
import { join } from "node:path";
import { app, dialog, nativeTheme, powerMonitor, session, type MessageBoxOptions } from "electron";
import { showAbout } from "./about.js";
import { openBridge, tell } from "./browser/bridge.js";
import { waitsOn } from "./browser/live.js";
import { noCertificate } from "./browser/outside.js";
import { ModelPages } from "./browser/pages.js";
import { BrowserTabs, isSite } from "./browser/tabs.js";
import { guide } from "./computer/guide.js";
import { helperHome, kisoApp, startHelper } from "./computer/helper.js";
import { choose, chosen, iconOf } from "./computer/apps.js";
import { holds } from "./computer/hold.js";
import { answerOf, ComputerUse } from "./computer/use.js";
import { guardPage, guardSession } from "./guard.js";
import { HostProcess } from "./host.js";
import { setMenus } from "./menu.js";
import { hostEnv } from "./shell-env.js";
import { Terminals, termScheme } from "./terminal/view.js";
import { createWindow, type AppWindow } from "./window.js";

/**
 * kiso's desktop app: a window, menus and notifications around the web app's host (apps/web), which runs in a process of its own
 * (host.ts) over the same kiso home as the terminal and `kiso web`. `KISO_DESKTOP_PORT` names another port than 4377.
 */

// ADR-0070: a packaged Kiso started with a switch that would let another program drive its page or start its processes ends at once. Only
// the proofs' copy has a debugger on main (a fuse its re-signing turned back on), and only it may be started with them
const BORROWING = ["remote-debugging-port", "remote-debugging-pipe", "renderer-cmd-prefix", "utility-cmd-prefix", "gpu-launcher", "browser-subprocess-path", "ppapi-plugin-launcher", "no-sandbox", "disable-web-security"];
if (app.isPackaged && debugging() === undefined && BORROWING.some((name) => app.commandLine.hasSwitch(name))) app.exit(1);
// every page is sandboxed, whatever its window asks for
app.enableSandbox();
// the cookie store's key: without this macOS may ask for the person's keychain password. Cookies are not encrypted on disk by default either way
app.commandLine.appendSwitch("use-mock-keychain");
app.setName("Kiso");
termScheme();

let shown: AppWindow | undefined;
let origin: string | undefined;
let quit: "no" | "asking" | "stopping" | "done" = "no";
/** the computer is going down, or a signal said so: nobody is there to answer a question */
let unasked = false;
/** the page has been read from this host */
let loaded = false;
/** no empty window behind the question why the host did not start */
let firstShown = (): void => undefined;
let pageCrashes: number[] = [];

/** The model's pages, on unless the app is started with KISO_DESKTOP_BROWSER=0: then no conversation has the tool and nothing here answers one. */
const modelBrowser = process.env["KISO_DESKTOP_BROWSER"] !== "0";
let pages: ModelPages | undefined;
/** The model's `computer` tool, with KISO_DESKTOP_COMPUTER=1 (ADR-0073); without it nothing here is made and nothing answers one. */
const modelComputer = process.env["KISO_DESKTOP_COMPUTER"] === "1" || chosen();
let computer: ComputerUse | undefined;
let terms: Terminals | undefined;
/** the login shell's environment, read once: the host's, and each terminal's before its own changes */
let loginEnv: ReturnType<typeof hostEnv> | undefined;
const shellEnv = (): ReturnType<typeof hostEnv> => (loginEnv ??= hostEnv());

/** A question, as a sheet on the window when it can be seen. The first button is the default. */
async function ask(options: MessageBoxOptions): Promise<number> {
	const box = { defaultId: 0, cancelId: 0, ...options };
	const { response } = shown?.window.isVisible() === true ? await dialog.showMessageBox(shown.window, box) : await dialog.showMessageBox(box);
	return response;
}

async function pickFolder(): Promise<string | null> {
	if (shown === undefined) return null;
	shown.show();
	const picked = await dialog.showOpenDialog(shown.window, { properties: ["openDirectory", "createDirectory"], buttonLabel: "Open" });
	return picked.canceled ? null : (picked.filePaths[0] ?? null);
}

const kisoPorts = (): ReadonlySet<number> => new Set(origin === undefined ? [] : [Number(new URL(origin).port)]);

const host = new HostProcess({
	ready: (at) => {
		const moved = origin !== undefined && origin !== at;
		origin = at;
		// after a restart the page reconnects by itself
		if (!loaded || moved) void openPage();
	},
	failed: (why) => void hostFailed(why),
	pickFolder,
	tools: (message, reply) => {
		if (message.type === "computer") void answerOf(computer, message.work, message.call).then(reply);
		else if (message.type === "computer-stop") computer?.stop(message.work);
		else if (message.type === "computer-end") computer?.end(message.work);
		else if (message.type === "browser") void pages?.answer(message.work, message.call, message.commands, message.full, message.id).then(reply);
		else if (message.type === "cancel") pages?.cancel(message.id);
		else if (message.type === "commands") pages?.commands(message.work, message.commands, message.full);
		else pages?.end(message.work);
	},
	ended: () => pages?.endAll(),
}, modelBrowser, modelComputer);

async function hostFailed(why: string): Promise<void> {
	firstShown();
	const again = (await ask({ type: "error", message: "Kiso could not start", detail: `${why}\n\nMore may be in Library/Logs/Kiso/host.log.`, buttons: ["Try Again", "Quit"] })) === 0;
	if (again) return void (await host.start());
	unasked = true;
	app.quit();
}

/** The page at the host's address. Its cookie signs it in while the host still knows it; a one-time code does when not (each code
 *  adds a device to the list in Settings, so not at every launch). */
async function openPage(): Promise<void> {
	if (shown === undefined || origin === undefined) return;
	const page = shown.view.webContents;
	const cookie = (await session.defaultSession.cookies.get({ url: origin })).map((c) => `${c.name}=${c.value}`).join("; ");
	const known = await fetch(`${origin}/auth/status`, { headers: { cookie } }).then((r) => r.json() as Promise<{ signedIn?: boolean }>, () => ({ signedIn: false }));
	const code = known.signedIn === true ? undefined : await host.code();
	// another query each time: the same address with a new fragment would not be read again
	await page.loadURL(`${origin}/?${Date.now()}${code === undefined ? "" : `#c=${code}`}`).then(() => (loaded = true), () => undefined);
	// notifications are on from the first launch; the switch in Settings is the person's from then on
	await page.executeJavaScript(`localStorage.getItem("kiso.desktop") ?? (localStorage.setItem("kiso.desktop", "1"), localStorage.setItem("kiso.notify", "1")); 0`).catch(() => undefined);
}

/** The window, its material and the dialogs follow the page's theme: a choice made in Settings is a cookie (apps/web/src/renderer/state/theme.ts),
 *  read here before there is a window, so that none opens in the wrong one. */
async function followTheme(): Promise<void> {
	const { cookies } = session.defaultSession;
	const use = (value?: string): void => void (nativeTheme.themeSource = value === "light" || value === "dark" ? value : "system");
	use((await cookies.get({ name: "kiso-theme", domain: "127.0.0.1" }))[0]?.value);
	cookies.on("changed", (_event, { name, domain, value }, _cause, removed) => void (name === "kiso-theme" && domain === "127.0.0.1" && !removed && use(value)));
}

/** A key of the page, pressed from a menu: the page says what it does. */
function press(act: string): void {
	shown?.show();
	void shown?.view.webContents.executeJavaScript(`document.querySelector('[data-act="${act}"]')?.click(); 0`, true).catch(() => undefined);
}

/** File, Open Folder: the page's own key for it (Cmd-K), which asks the host, which asks for the dialog above. */
function openFolder(): void {
	void shown?.view.webContents.executeJavaScript(`dispatchEvent(new KeyboardEvent("keydown", { key: "k", metaKey: true })); 0`, true).catch(() => undefined);
}

async function leave(): Promise<void> {
	// a signal or a shutdown does not wait for the question to be answered
	if (quit === "stopping" || quit === "done" || (quit === "asking" && !unasked)) return;
	if (!unasked) {
		quit = "asking";
		const running = await host.running();
		const shells = terms?.running() ?? [];
		const stay = (running > 0 || shells.length > 0) && (await askToQuit(running, shells)) === 0;
		if (quit !== "asking") return;
		if (stay) return void (quit = "no");
	}
	quit = "stopping";
	shown?.window.hide();
	pages?.stop();
	await Promise.all([host.stop(), terms?.endAll()]);
	quit = "done";
	app.quit();
}

/** One question for all of it: the runs, and what runs in the terminals, by name (ADR-0068, 3.3). An idle shell is not named. */
function askToQuit(running: number, shells: readonly string[]): Promise<number> {
	shown?.show();
	const runs = running === 0 ? "" : running === 1 ? "A run is still going" : `${running} runs are still going`;
	const inTerms = shells.length === 0 ? "" : `${shells.length === 1 ? "A terminal is" : `${shells.length} terminals are`} running ${shells.join(", ")}`;
	const message = runs === "" ? inTerms : inTerms === "" ? runs : `${runs}, and ${inTerms.charAt(0).toLowerCase()}${inTerms.slice(1)}`;
	const detail = `Quitting stops ${running + shells.length === 1 ? "it" : "them"}.${running > 0 ? " You can carry on in the conversation later. Background tasks keep going." : ""}`;
	return ask({ message, detail, buttons: ["Keep Working", "Quit"] });
}

async function main(): Promise<void> {
	await app.whenReady();
	await followTheme();
	guardSession(session.defaultSession, () => origin);
	// beside the app (beside.ts): the page draws its strip; back, every bar under an app is back at once
	const { window, view, show, zoom, side } = (shown = createWindow(() => quit === "done", (on, why) => (tell(shown!.view.webContents)({ type: "beside", on, ...(why !== undefined ? { why } : {}) }), on || void held.strip("", ""))));
	const page = view.webContents;
	setMenus({
		about: showAbout,
		newConversation: () => press("new"),
		settings: () => press("settings"),
		sidebar: () => press("sidebar"),
		openFolder,
		// ⌘W in a terminal closes its tab, never the window
		close: () => {
			const term = terms?.focused();
			if (term === undefined) window.close();
			else void terms?.close(term);
		},
		reload: () => void openPage(),
		zoom,
		beside: () => (side.on || held.holding()) && side.toggle(),
	});
	page.on("page-title-updated", (_event, title) => window.setTitle(title));
	// the page tab's real view, on unless KISO_DESKTOP_VIEW=0; kiso's own host is refused to every site tab
	const [told, signIns] /* kiso's page; the host, of a conversation waiting for a sign-in (ADR-0069 Amendment 3) */ = [tell(page), waitsOn((work, on) => host.waits(work, on))];
	const tabs = new BrowserTabs(window, view, kisoPorts, (event) => (told(event), signIns(event)), (event) => pages?.heard(event));
	if (modelBrowser) pages = new ModelPages(tabs, kisoPorts, () => host.pid());
	const icon = join(helperHome(), "Contents/Resources/icon.icns");
	const held = holds(tell(page), (work) => computer?.stop(work), modelComputer, iconOf, () => chosen() || process.env["KISO_DESKTOP_COMPUTER"] === "1", () => Number(window.getMediaSourceId().split(":")[1]) || undefined);
	if (modelComputer) computer = new ComputerUse({ connect: () => startHelper(kisoApp(process.execPath)).then(held.link), permit: (connect) => guide({ connect, app: helperHome(), icon }).then((o) => o === "done"), tell: held.tell, taken: held.taken, languages: () => app.getPreferredSystemLanguages(), present: () => powerMonitor.getSystemIdleState(120) === "active" && window.isVisible() });
	// the terminals keep their shells while the page loads again, and it claims them (terminal/view.ts)
	terms = new Terminals(window, view, tell(page), shellEnv);
	openBridge(tabs, terms, page, () => origin, process.env["KISO_DESKTOP_VIEW"] !== "0", computer && { revoke: (w, b) => computer?.revoke(w, b), choose: (w, c, l) => computer?.choose(w, c, l) ?? false, show: held.show, setup: () => void computer?.setup(), press: held.press, strip: held.strip, beside: () => side.toggle() }, { settings: () => held.settings(() => computer?.grants()), turn: async (on) => (choose(on), held.settings(() => computer?.grants())) });
	// a page loaded again no longer knows its tabs
	page.on("did-start-navigation", ({ isMainFrame, isSameDocument }) => isMainFrame && !isSameDocument && (tabs.closeAll(["person", "output"], "the page loaded again"), terms?.detach()));
	page.on("did-finish-load", () => (terms?.loaded(), void held.strip("", ""), side.on && tell(page)({ type: "beside", on: true })));
	page.on("render-process-gone", (_event, { reason }) => {
		tabs.closeAll(["person", "output"], "the page closed");
		terms?.detach();
		if (reason === "clean-exit" || quit !== "no") return;
		pageCrashes = [...pageCrashes.filter((at) => Date.now() - at < 60_000), Date.now()];
		if (pageCrashes.length < 4) return void openPage();
		pageCrashes = [];
		void ask({ type: "error", message: "The page keeps closing", detail: "Runs go on in the background.", buttons: ["Load Again", "Quit"] }).then((answer) => (answer === 0 ? void openPage() : app.quit()));
	});
	// the window comes with its page in it; a slow start (a login shell that takes its time) shows it empty rather than nothing
	const late = setTimeout(show, 1_500);
	page.once("did-finish-load", () => (clearTimeout(late), show()));
	firstShown = () => clearTimeout(late);

	app.on("activate", show);
	app.on("second-instance", show);
	// a click on a notification brings the app forward, and its window may be hidden
	app.on("did-become-active", () => loaded && quit === "no" && !window.isVisible() && show());
	for (const signal of ["SIGTERM", "SIGINT"] as const) process.on(signal, () => ((unasked = true), app.quit()));
	powerMonitor.on("shutdown", () => (unasked = true));
	powerMonitor.on("suspend", () => held.forget());

	await host.start(await shellEnv());
}

// the sites' views have guards of their own (browser/tabs.ts); every other page is kiso's
app.on("web-contents-created", (_event, page) => isSite(page) || guardPage(page, () => origin));
app.on("select-client-certificate", noCertificate(isSite));
app.on("before-quit", (event) => {
	if (quit === "done") return;
	event.preventDefault();
	void leave();
});
app.on("window-all-closed", () => undefined);

// not awaited: the app is ready only once this file has been read
if (app.requestSingleInstanceLock()) void main();
else app.exit(0);
