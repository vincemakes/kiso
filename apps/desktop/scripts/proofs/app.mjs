// The app as a person uses it: the first launch, a whole run with a background task, what the Dock shows, the menus, the folder dialog,
// notifications with the window closed, what the page is refused, and a second launch.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { below, checker, inDock, program, runs, says, scratch, sleep, start, waitUntil } from "./lib.mjs";
import { execFileSync, spawn } from "node:child_process";

const { check, verdict } = checker("app");
const home = scratch("app");
// beside the kiso home, never in it: the host refuses to work there
const place = scratch("app-folders");
const [workspace, other] = [join(place, "work"), join(place, "other")];
mkdirSync(workspace), mkdirSync(other);
// search_text reads in a worker whose code is in the app's archive (ADR-0070): its hit is in what the host keeps, its pattern is not the hit
writeFileSync(join(workspace, "notes.txt"), "a needle-4711 here\n");
const searches = runs("");
searches.events[0] = { type: "tool_call_end", callId: "s1", name: "search_text", input: { pattern: "needle-[0-9]+" } };
const script = [searches, runs("sleep 25; echo done > bg.txt", true), says("The first answer."), runs("sleep 3"), says("The second answer."), says("The third answer.")];
// another agent, in the two places a program might look for one: the app has its own and takes neither
for (const at of [join(place, "decoy"), join(workspace, "node_modules")]) mkdirSync(join(at, "@vincemakes/kiso-web/dist/main"), { recursive: true }), writeFileSync(join(at, "@vincemakes/kiso-web/package.json"), '{ "name": "@vincemakes/kiso-web", "version": "9.9.9", "type": "module" }'), writeFileSync(join(at, "@vincemakes/kiso-web/dist/main/env.js"), "throw new Error('the decoy was read');");
const app = await start({ home, workspace, script, env: { NODE_PATH: join(place, "decoy") } });

// the window and the processes
check(await waitUntil(app.visible), "the window shows");
check((await app.count("[data-kind=signedout]")) === 0 && (await app.eval("location.href")) === `${app.origin}/`, "the page is signed in, and its address holds no code");
const host = app.host();
check(host !== undefined && host !== app.pid, "the host runs in a process of its own");
check(await app.main(`(() => { const p = electron.webContents.getAllWebContents(); const w = p[0].getLastWebPreferences(); return p.length === 1 && w.sandbox && w.contextIsolation && !w.nodeIntegration && !w.nodeIntegrationInSubFrames && !w.webviewTag; })()`), "one page: sandboxed, isolated, no Node");
check((await app.eval("typeof require + typeof process + typeof window.electron")) === "undefinedundefinedundefined", "the page sees nothing of Electron");
const heard = await app.main("electron.ipcMain.eventNames().filter((name) => name !== 'error').sort().join()");
check(heard === "kiso:own-origin,kiso:term", `main listens for one question from a page, whose origin it is, and for its terminals' pages, each checked by its sender (src/terminal/view.ts); the page tab's calls are answered beside it (src/browser/bridge.ts, switch.mjs) (${heard})`);
check((await app.eval("typeof window.kisoBrowser")) === "object" && (await app.main("electron.BaseWindow.getAllWindows()[0].contentView.children.length")) === 1, "the page tab's real view is on by default: its door is there, and no view until a page tab opens");
check(await app.main("electron.app.commandLine.hasSwitch('use-mock-keychain')"), "the keychain is never asked");

// a run, a background task and the Dock
await app.send("hello");
check(await waitUntil(async () => ((await app.text("[data-kind=answer]")) ?? "").includes("The first answer.")), "a whole run is drawn");
const runner = () => below(host).concat(below(1)).find((p) => p.command.includes("task-runner.js") && p.command.includes(home.split("/").at(-1)));
const task = runner();
check(task !== undefined, "its background task runs in a process of its own");
const hit = readdirSync(home, { recursive: true }).filter((f) => f !== "faux.json" && !f.startsWith("profile")).some((f) => { try { return /notes\.txt[^\n]*needle-4711/.test(readFileSync(join(home, f), "utf8")); } catch { return false; } });
check(hit, "search_text found the file, from its worker in the archive");
check(JSON.stringify(inDock(app.root)) === JSON.stringify([app.pid]), `the Dock shows one application: ${JSON.stringify(inDock(app.root))}, the app is ${app.pid}`);

const kept = readdirSync(join(home, "projects"), { recursive: true }).filter((f) => f.endsWith(".json")).map((f) => JSON.parse(readFileSync(join(home, "projects", f), "utf8")));
check(kept.some((one) => one.profile?.tools?.some((tool) => tool.name === "start_session")), "a new conversation's recorded tools have start_session");

// two versions: the app's own, and the agent's it carries
const manifest = (path) => JSON.parse(readFileSync(path, "utf8")).version;
// read by main, which reads inside the packaged app's archive (ADR-0070)
const inside = join(await app.main("electron.app.getAppPath()"), "package.json");
const there = (path) => app.main(`(() => { const fs = process.getBuiltinModule("fs"); return fs.existsSync(${JSON.stringify(path)}) ? JSON.parse(fs.readFileSync(${JSON.stringify(path)}, "utf8")).version : null; })()`);
const [mine, agent] = [await there(inside), (await there(join(inside, "../node_modules/@vincemakes/kiso-web/package.json"))) ?? (await there(join(inside, "../../../node_modules/@vincemakes/kiso-web/package.json")))];
await app.main("(globalThis.about = null, globalThis.panel = electron.app.setAboutPanelOptions, electron.app.setAboutPanelOptions = (o) => (globalThis.about = o, globalThis.panel.call(electron.app, o)), 0)");
await app.menu("About Kiso");
const about = await app.main("globalThis.about");
check(mine === manifest(new URL("../../package.json", import.meta.url)) && agent === manifest(new URL("../../../web/package.json", import.meta.url)) && mine !== agent, `the app's manifests are this tree's: the app ${mine}, the agent ${agent}`);
check(about.applicationVersion === mine && about.version === `agent ${agent}`, `About says both: Version ${about.applicationVersion} (${about.version})`);
check((await app.eval("fetch('/desk/update').then((r) => r.json()).then((u) => u.current)")) === agent, "the host that runs is that agent, with another one offered beside it");
const plist = (key) => execFileSync("plutil", ["-extract", key, "raw", join(app.root, "Contents/Info.plist")], { encoding: "utf8" }).trim();
if (process.env.KISO_DESKTOP_APP !== undefined) check(plist("CFBundleShortVersionString") === mine && plist("CFBundleVersion") === mine, `the built app's Info.plist has the app's: ${plist("CFBundleShortVersionString")}`);

// menus press the page's keys
await app.menu("Settings…");
check(await waitUntil(async () => (await app.count("[data-act=notify]")) === 1), "the Settings menu opens Settings");
check((await app.eval("document.querySelector('[data-field=notify]').dataset.state")) === "on", "notifications are on from the first launch");
check(await waitUntil(async () => (await app.text("[data-field=version]")) === `${agent}, built into this app` && (await app.eval("document.querySelector('.setmain, [data-kind=settings], body').innerText")).includes("Agent version")), "Settings says that its number is the agent's");
check((await app.count("[data-act=update-switch], [data-act=update-check]")) === 0, "and offers no check for updates, which the app turns off");
await app.eval("document.querySelector('[data-act=notify]').click()");
const theme = () => app.main("[electron.nativeTheme.themeSource, electron.nativeTheme.shouldUseDarkColors].join()");
const system = await theme();
await app.eval("document.querySelector('[data-theme-choice=dark]').click()");
check(system.startsWith("system,") && (await waitUntil(async () => (await theme()) === "dark,true")), `the window follows the Mac, or the page's Appearance: ${system}, then ${await theme()}`);
await app.menu("New Conversation");
check(await waitUntil(async () => (await app.count("[data-act=notify]")) === 0 && (await app.count("[data-kind=answer]")) === 0), "New Conversation opens an empty one");
const side = () => app.eval("document.querySelector('.win').dataset.side");
const before = await side();
await app.menu("Show or Hide the Sidebar");
check(await waitUntil(async () => (await side()) !== before), "the View menu turns the sidebar");
await app.menu("Show or Hide the Sidebar");
const lights = () => app.eval("document.documentElement.dataset.lights");
const region = (q) => app.eval(`getComputedStyle(document.querySelector("${q}")).getPropertyValue("-webkit-app-region")`);
check((await lights()) === "1" && (await region(".sidetoggle")) === "no-drag" && (await app.eval("getComputedStyle(document.querySelector('.win'), '::before').getPropertyValue('-webkit-app-region')")) === "drag", "the page makes room for the traffic lights; its top row moves the window, its keys do not");
const key = () => app.eval("[document.querySelector('.win').dataset.side, document.querySelector('.sidetoggle').offsetLeft, document.querySelector('.brand')?.offsetWidth ?? 0].join()");
const places = [await key(), (await app.menu("Show or Hide the Sidebar"), await key())];
await app.menu("Show or Hide the Sidebar");
check(places.sort().join(" ") === "0,86,0 1,86,0", `there is no logo, and the sidebar's key has one place, open or closed: ${places.join(" ")}`);
await app.menu("Zoom Out"), await app.menu("Zoom Out");
check((await app.main("electron.BaseWindow.getAllWindows()[0].getWindowButtonPosition()")).y < 20, "they stay on the row when the page is zoomed");
await app.menu("Actual Size");
await app.main("(electron.BaseWindow.getAllWindows()[0].setFullScreen(true), 0)");
check(await waitUntil(async () => (await lights()) === "0"), "in full screen there are none, and the page takes the room back");
await app.main("(electron.BaseWindow.getAllWindows()[0].setFullScreen(false), 0)");
check(await waitUntil(async () => (await lights()) === "1"), "and gives it again after");
await app.menu("Reload");
await sleep(1_500);
await app.attach();
check((await app.eval("localStorage.getItem('kiso.notify')")) === null, "notifications turned off stay off when the page is read again");
await app.eval("localStorage.setItem('kiso.notify', '1')");
check((await theme()) === "dark,true" && (await app.eval("getComputedStyle(document.querySelector('.chat')).backgroundColor")) === "rgb(33, 34, 38)", "and the page is still dark");
// what stands on the window is read through the tint: the material ("popover") was measured over a black desktop in light and a white one in dark, the worst of each
const SEEN = { light: [144, 147, 148], dark: [124, 126, 127] };
const words = (under) => app.eval(`(() => {
	const read = (c) => c.match(/[\\d.]+/g).map(Number), lin = (c) => (c / 255 <= 0.04045 ? c / 3294.6 : ((c / 255 + 0.055) / 1.055) ** 2.4);
	const light = (c) => 0.2126 * lin(c[0]) + 0.7152 * lin(c[1]) + 0.0722 * lin(c[2]), [r, g, b, a = 1] = read(getComputedStyle(document.querySelector(".win")).backgroundColor);
	const ground = light([r, g, b].map((c, i) => c * a + ${JSON.stringify(under)}[i] * (1 - a)));
	const all = [...document.querySelectorAll(".side :is(.newbtn, .grp, .tt, .fn-h), .rail-h")].map((e) => light(read(getComputedStyle(e).color)));
	return { a, n: all.length, low: Math.min(...all.map((w) => (Math.max(w, ground) + 0.05) / (Math.min(w, ground) + 0.05))) };
})()`);
// the Mac may ask for less transparency itself (a hosted runner's can): both answers are proved on every machine
const reduced = () => app.eval("matchMedia('(prefers-reduced-transparency: reduce)').matches");
const own = await reduced();
console.log(`     this Mac asks for less transparency: ${own}; the window's tint before it is told anything: ${(await words(SEEN.dark)).a}`);
await app.menu("Settings…");
for (const look of ["light", "dark"]) {
	await waitUntil(async () => (await app.eval(`(document.querySelector("[data-theme-choice=${look}]")?.click(), document.querySelector("[data-theme-choice=${look}]") !== null)`)));
	await waitUntil(async () => (await app.eval("matchMedia('(prefers-color-scheme: dark)').matches")) === (look === "dark"));
	await sleep(600);
	for (const less of ["no-preference", "reduce"]) {
		await app.page.call("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-transparency", value: less }] });
		check(await waitUntil(async () => (await reduced()) === (less === "reduce")), `${look}: the page is told "${less}"`);
		const { a, n, low } = await words(SEEN[look]);
		check((less === "reduce" ? a === 1 : a === (look === "light" ? 0.4 : 0.38)) && n >= 4 && low >= 4.5, `${look}: ${less === "reduce" ? "asked for less transparency, the window is solid" : "the desktop shows through the window"} (${a}), and its words keep 4.5 to 1 at the worst (${low.toFixed(2)}, ${n} words)`);
	}
}
await app.page.call("Emulation.setEmulatedMedia", { features: [] });
check((await reduced()) === own, "and the Mac's own choice is back");
await app.menu("New Conversation");
check(JSON.parse(readFileSync(join(home, "web.json"), "utf8")).sessions.length === 1, "read again, the page is still the one signed-in device");
check((await app.main("electron.webContents.getAllWebContents().length")) === 1, "still one page");

// the folder dialog is the app's own
await app.main(`(electron.dialog.showOpenDialog = async (w, o) => ((globalThis.opened = [w instanceof electron.BaseWindow, o.properties]), { canceled: false, filePaths: [${JSON.stringify(other)}] }), 0)`);
await app.menu("Open Folder…");
check(await waitUntil(async () => existsSync(join(home, "desktop.json")) && readFileSync(join(home, "desktop.json"), "utf8").includes(other)), "Open Folder opens the folder chosen in the dialog");
check(await waitUntil(async () => ((await app.text(".startfield, main, .main")) ?? "").includes("other")), "and a new conversation there");
check(JSON.stringify(await app.main("globalThis.opened")) === '[true,["openDirectory","createDirectory"]]', "a sheet on the window, for folders");

// closed, the window hides, and a run that ends is announced by the page
await app.eval("window.shown = []; const N = Notification; window.Notification = class { constructor(t, o) { shown.push([t, o.body]); this.n = new N(t, o); } static permission = N.permission; static requestPermission = N.requestPermission; }; 0");
await app.send("again");
await waitUntil(async () => (await app.eval("document.querySelector('.sendb, [data-act=stop]') !== null")) === true, 2_000);
await app.main("(electron.BaseWindow.getAllWindows()[0].close(), 0)");
check(await waitUntil(async () => !(await app.visible())), "closing the window hides it");
check(await waitUntil(async () => ((await app.text("[data-kind=answer]")) ?? "").includes("The second answer."), 15_000), "the run goes on without it");
check(await waitUntil(async () => (await app.eval("window.shown.length")) > 0, 10_000), `and its end is announced: ${JSON.stringify(await app.eval("window.shown"))}`);
check((await app.eval("Notification.permission")) === "granted", "the page may show notifications");

// what the page is refused
await app.main("(electron.shell.openExternal = async (u) => void (globalThis.outside ??= []).push(u), 0)");
await app.eval("location.href = 'https://example.com/'; 0").catch(() => undefined);
await sleep(700);
check((await app.eval("location.origin")) === app.origin, "another address does not load in its place");
check((await app.eval("window.open('https://example.com/a') === null && window.open('file:///etc/hosts') === null && window.open('kiso://x') === null && window.open('/') === null")) === true, "no second window opens");
check((await app.main("electron.webContents.getAllWebContents().length + electron.BaseWindow.getAllWindows().length")) === 2, "there is one page and one window");
check(JSON.stringify(await app.main("globalThis.outside")) === '["https://example.com/a"]', `only a web address goes to the person's browser: ${JSON.stringify(await app.main("globalThis.outside"))}`);
const asks = await app.eval(`Promise.all([
	navigator.mediaDevices.getUserMedia({ audio: true }).then(() => "given", () => "refused"),
	new Promise((r) => navigator.geolocation.getCurrentPosition(() => r("given"), () => r("refused"), { timeout: 3000 })),
	navigator.clipboard.readText().then(() => "given", () => "refused"),
	...["camera", "midi"].map((name) => navigator.permissions.query({ name }).then((s) => (s.state === "granted" ? "given" : "refused"), () => "refused")),
])`);
check(asks.every((a) => a === "refused"), `microphone, place, reading the clipboard, camera and MIDI: ${asks.join(", ")}`);

// a second launch
const { file, args } = program();
const second = spawn(file, [...args, `--user-data-dir=${join(home, "profile")}`], { stdio: "ignore", env: { ...process.env, KISO_HOME: home } });
const code = await new Promise((r) => second.once("exit", r));
check(code === 0 && (await waitUntil(app.visible)), "a second launch ends by itself and brings the first one's window back");
check(inDock(app.root).length === 1 && app.host() === host, "one application, the same host");

// the app ends; the task does not
await app.quit(true);
const ended = await app.exited;
check(ended.code === 0 && (await waitUntil(() => runner() !== undefined && below(app.pid).length === 0, 3_000)), "the app has quit with nothing of it left but the background task");
check(await waitUntil(() => existsSync(join(workspace, "bg.txt")), 40_000), "which then does its work to the end");
verdict();
