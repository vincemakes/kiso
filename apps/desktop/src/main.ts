import { randomBytes } from "node:crypto";
import { app, dialog, nativeTheme, powerMonitor, session, type MessageBoxOptions } from "electron";
import { guardPage, guardSession } from "./guard.js";
import { HostProcess } from "./host.js";
import { setMenus } from "./menu.js";
import { hostEnv } from "./shell-env.js";
import { createWindow, type AppWindow } from "./window.js";

/**
 * kiso's desktop app: a window, menus and notifications around the web app's host (apps/web), which runs in a process of its own
 * (host.ts) over the same kiso home as the terminal and `kiso web`. `KISO_DESKTOP_PORT` names another port than 4318.
 */

// every page is sandboxed, whatever its window asks for
app.enableSandbox();
// the cookie store's key: without this macOS may ask for the person's keychain password. Cookies are not encrypted on disk by default either way
app.commandLine.appendSwitch("use-mock-keychain");
app.setName("Kiso");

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

const host = new HostProcess({
	ready: (at) => {
		const moved = origin !== undefined && origin !== at;
		origin = at;
		// after a restart the page reconnects by itself
		if (!loaded || moved) void openPage();
	},
	failed: (why) => void hostFailed(why),
	pickFolder,
});

async function hostFailed(why: string): Promise<void> {
	firstShown();
	const again = (await ask({ type: "error", message: "Kiso could not start", detail: `${why === "" ? "Its background process ended without saying why." : why}\n\nMore may be in Library/Logs/Kiso/host.log.`, buttons: ["Try Again", "Quit"] })) === 0;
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

/** A new conversation's id, in the page's own form (apps/web/src/renderer/state/works.ts). */
const newId = (): string => `${new Date().toISOString().slice(0, 19).replace(/:/g, "-")}-${randomBytes(2).toString("hex")}`;

/** File, Open Folder: the system's dialog, then a new conversation there, by the page's own request and its own entry for a notification's click. */
async function openFolder(): Promise<void> {
	const path = await pickFolder();
	if (path === null) return;
	const open = `fetch("/desk/folder", { method: "POST", body: ${JSON.stringify(JSON.stringify({ path }))} }).then((r) => r.ok && r.json()).then((r) => r && window.__kisoOpenWork?.({ key: r.key, sessionId: ${JSON.stringify(newId())} })); 0`;
	await shown?.view.webContents.executeJavaScript(open, true).catch(() => undefined);
}

/** A key of the page, pressed from a menu: the page says what it does. */
function press(act: string): void {
	shown?.show();
	void shown?.view.webContents.executeJavaScript(`document.querySelector('[data-act="${act}"]')?.click(); 0`, true).catch(() => undefined);
}

async function leave(): Promise<void> {
	// a signal or a shutdown does not wait for the question to be answered
	if (quit === "stopping" || quit === "done" || (quit === "asking" && !unasked)) return;
	if (!unasked) {
		quit = "asking";
		const running = await host.running();
		const stay = running > 0 && (await askToQuit(running)) === 0;
		if (quit !== "asking") return;
		if (stay) return void (quit = "no");
	}
	quit = "stopping";
	shown?.window.hide();
	await host.stop();
	quit = "done";
	app.quit();
}

function askToQuit(running: number): Promise<number> {
	shown?.show();
	const message = running === 1 ? "A run is still going" : `${running} runs are still going`;
	const detail = `Quitting stops ${running === 1 ? "it" : "them"}. You can carry on in the conversation later. Background tasks keep going.`;
	return ask({ message, detail, buttons: ["Keep Working", "Quit"] });
}

async function main(): Promise<void> {
	await app.whenReady();
	// the page has a light look only; so do the title bar and the dialogs around it
	nativeTheme.themeSource = "light";
	app.setAboutPanelOptions({ applicationName: "Kiso", applicationVersion: app.getVersion(), version: "", copyright: "MIT License" });
	guardSession(session.defaultSession, () => origin);
	const { window, view, show } = (shown = createWindow(() => quit === "done"));
	const page = view.webContents;
	setMenus({
		newConversation: () => press("new"),
		settings: () => press("settings"),
		sidebar: () => press("sidebar"),
		openFolder: () => void openFolder(),
		reload: () => void openPage(),
		zoom: (step) => page.setZoomLevel(step === 0 ? 0 : Math.max(-3, Math.min(4, page.getZoomLevel() + step * 0.5))),
	});
	page.on("page-title-updated", (_event, title) => window.setTitle(title));
	page.on("render-process-gone", (_event, { reason }) => {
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

	await host.start(await hostEnv());
}

app.on("web-contents-created", (_event, page) => guardPage(page, () => origin));
app.on("before-quit", (event) => {
	if (quit === "done") return;
	event.preventDefault();
	void leave();
});
app.on("window-all-closed", () => undefined);

// not awaited: the app is ready only once this file has been read
if (app.requestSingleInstanceLock()) void main();
else app.exit(0);
