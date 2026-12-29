// Shared by the window proofs: the app as a person starts it, driven from outside. Main is read through its own debugger and the page
// through the DevTools protocol, so the app itself has no door for a proof. These open a real window: run them on a machine nobody is using.
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { checker, scratch, sleep, waitUntil } from "../../../web/scripts/proofs/lib.mjs";

export { checker, scratch, sleep, waitUntil };

const FRONT = (sel) => `document.querySelector('.tabpane:not([style*="none"]) ${sel}')`;
const fill = (app, field, text) => app.eval(`(() => { const el = ${FRONT(`[data-field=${field}]`)}; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ${JSON.stringify(text)}); el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
/** the "+" menu's entry of this kind (it opens a menu, not a start page) */
export const fromMenu = async (app, kind) => {
	await app.eval(`document.querySelector("[data-act=tab-new]").click()`);
	await waitUntil(() => app.eval(`document.querySelector("[data-menu=tab-new] [data-open=${kind}]") !== null`));
	await app.eval(`document.querySelector("[data-menu=tab-new] [data-open=${kind}]").click()`);
};
/** a site in a new page tab: the menu's Browser, the address typed in its empty bar */
export async function browse(app, url) {
	await fromMenu(app, "page");
	await waitUntil(() => app.eval(`${FRONT("[data-field=url]")}?.value === ""`));
	await fill(app, "url", url);
	await sleep(400);
	await app.eval(`${FRONT("[data-field=url]")}.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))`);
}
/** a file of the folder in the Files tab: the menu's Files, the file its filter finds */
export async function openFile(app, name) {
	await fromMenu(app, "files");
	await waitUntil(() => app.eval(`${FRONT("[data-field=files-filter]")} !== null`));
	await fill(app, "files-filter", name);
	await waitUntil(() => app.eval(`${FRONT(`[data-found="${name}"]`)} !== null`), 10_000);
	await app.eval(`${FRONT(`[data-found="${name}"]`)}.click()`);
}
const DESKTOP = fileURLToPath(new URL("../..", import.meta.url));
/** KISO_DESKTOP_APP: a packaged app (`.../Kiso.app`) to prove instead of this folder's build */
const PACKED = process.env.KISO_DESKTOP_APP;

export const alive = (pid) => { try { return process.kill(pid, 0); } catch { return false; } };
export const freePort = () => new Promise((resolve) => { const s = createServer().listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => resolve(port)); }); });

/** Every process below `pid`, with its command line. */
export function below(pid) {
	const rows = execFileSync("ps", ["-axww", "-o", "pid=,ppid=,command="], { encoding: "utf8" }).split("\n").map((l) => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(l)).filter(Boolean).map(([, p, pp, command]) => ({ pid: Number(p), ppid: Number(pp), command }));
	const out = [];
	for (let next = [pid]; next.length > 0; ) { const found = rows.filter((r) => next.includes(r.ppid)); out.push(...found); next = found.map((r) => r.pid); }
	return out;
}
export const hostOf = (pid) => below(pid).find((p) => p.command.includes("--utility-sub-type=node.mojom.NodeService"))?.pid;

/** What the Dock shows of the programs under `root` (pids of "Foreground" applications). */
export const inDock = (root) => execFileSync("lsappinfo", ["list"], { encoding: "utf8" }).split(/^\s*\d+\) /m).filter((b) => b.includes(root) && /type="Foreground"/.test(b)).map((b) => Number(/pid = (\d+)/.exec(b)?.[1]));

/** A debugger's socket: `call(method, params)`, `evaluate(expression)`. */
async function debug(url) {
	const ws = new WebSocket(url);
	await new Promise((ok, no) => ((ws.onopen = ok), (ws.onerror = () => no(new Error(`no debugger at ${url}`)))));
	const waiting = new Map();
	let id = 0;
	ws.onmessage = (m) => { const msg = JSON.parse(m.data); waiting.get(msg.id)?.(msg); waiting.delete(msg.id); };
	ws.onclose = () => waiting.forEach((done) => done({ result: {} }));
	const call = (method, params = {}) => new Promise((done) => (waiting.set(++id, done), ws.send(JSON.stringify({ id, method, params }))));
	const evaluate = async (expression) => {
		const { result } = await call("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true, userGesture: true });
		if (result?.exceptionDetails !== undefined) throw new Error(`${expression.slice(0, 120)}: ${result.exceptionDetails.exception?.description}`);
		return result?.result?.value;
	};
	return { call, evaluate, close: () => ws.close() };
}

const usage = { type: "usage", inputTokens: 10, outputTokens: 5, cacheRead: 0, cacheWrite: null, known: true };
export const says = (text) => ({ events: [{ type: "text_delta", text }, usage, { type: "stop", reason: "end_turn" }] });
export const runs = (command, background) => ({ events: [{ type: "tool_call_end", callId: `c${Math.random()}`, name: "shell", input: { command, ...(background ? { background: true } : {}) } }, usage, { type: "stop", reason: "tool_use" }] });

const started = new Set();
process.on("exit", () => started.forEach((child) => child.exitCode === null && child.signalCode === null && child.kill("SIGKILL")));

/** Where the app and its program are. `packed`: another packaged app than KISO_DESKTOP_APP, proved as it is (it has a debugger already). */
export const program = (packed) => (packed !== undefined ? { file: join(packed, "Contents/MacOS/Kiso"), args: [], root: packed } : PACKED === undefined ? { file: createRequire(import.meta.url)("electron"), args: [DESKTOP], root: join(DESKTOP, "node_modules/electron/dist") } : { file: join(proofCopy(PACKED), "Contents/MacOS/Kiso"), args: [], root: proofCopy(PACKED) });

/**
 * The packaged app's main has no debugger (ADR-0070), and these proofs read main through one: they prove a copy of it, the same bytes
 * but for that one fuse, signed again. Made once for each build and kept beside the system's temporary files. hardened.mjs proves the
 * app itself.
 */
export function proofCopy(app) {
	const seal = join(app, "Contents/_CodeSignature/CodeResources");
	const dir = join(tmpdir(), `kiso-proof-app-${createHash("sha256").update(`${app}\n${readFileSync(seal)}`).digest("hex").slice(0, 12)}`);
	const copy = join(dir, "Kiso.app");
	if (existsSync(join(dir, "made"))) return copy;
	rmSync(dir, { recursive: true, force: true });
	execFileSync("ditto", [app, copy]);
	const framework = join(copy, "Contents/Frameworks/Electron Framework.framework");
	const bin = readFileSync(join(framework, "Electron Framework"));
	bin[bin.indexOf("dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX") + 32 + 2 + 3] = "1".charCodeAt(0); // EnableNodeCliInspectArguments
	writeFileSync(realpathSync(join(framework, "Electron Framework")), bin);
	for (const code of [framework, copy]) execFileSync("codesign", ["--force", "--sign", "-", "--options", "runtime", "--preserve-metadata=entitlements,identifier,flags", code], { stdio: "ignore" });
	writeFileSync(join(dir, "made"), "");
	return copy;
}

/** Start the app on a home of its own, its browser as it is by default whatever this shell has set (`env` says otherwise). `main`: an expression run in the main process, with `electron` in scope. */
export async function start({ home, profile = join(home, "profile"), workspace, script, env = {}, args = [], page = true, packed }) {
	if (script !== undefined) writeFileSync(join(home, "faux.json"), JSON.stringify(script));
	const { file, args: own, root } = program(packed);
	const port = Number(env.KISO_DESKTOP_PORT ?? (await freePort()));
	const portFile = join(profile, "DevToolsActivePort");
	rmSync(portFile, { force: true }); // a profile started before holds that run's port
	const child = spawn(file, [...own, "--inspect=0", "--remote-debugging-port=0", `--user-data-dir=${profile}`, ...args], {
		env: { ...process.env, SHLVL: "1", KISO_HOME: home, KISO_WEB_WORKSPACE: workspace, KISO_WEB_MODE: "full-access", KISO_WEB_FOLLOWUP: "off", KISO_AUTO_TITLE: "off", ...(script !== undefined ? { KISO_WEB_FAUX: join(home, "faux.json") } : {}), KISO_DESKTOP_PORT: String(port), KISO_DESKTOP_VIEW: undefined, ...env },
		stdio: ["ignore", "pipe", "pipe"],
	});
	started.add(child);
	let said = "";
	child.stdout.on("data", (d) => (said += d));
	child.stderr.on("data", (d) => (said += d));
	const exited = new Promise((ok) => child.once("exit", (code, signal) => ok({ code, signal })));
	const url = /Debugger listening on (ws:\S+)/;
	if (!(await waitUntil(() => url.test(said), 60_000))) throw new Error(`the app did not start:\n${said}`);
	const inspector = await debug(url.exec(said)[1]);
	// main's debugger listens a little before Electron's own module is in place, and then whole. Only this question is asked again: it changes nothing
	const whole = `(() => { try { const { app, dialog } = process.getBuiltinModule("module").createRequire("/")("electron"); return typeof app?.quit === "function" && typeof dialog?.showMessageBox === "function"; } catch { return false; } })()`;
	let gone = false;
	void exited.then(() => (gone = true));
	const there = () => Promise.race([inspector.evaluate(whole).catch(() => false), exited.then(() => false), sleep(5_000).then(() => false)]);
	if (!(await waitUntil(async () => gone || (await there()), 30_000, 20)) || gone) throw new Error(`${gone ? "the app ended before its main process had Electron" : "the app's main process never had Electron"}:\n${said}`);
	const main = (expression) => inspector.evaluate(`(async () => { const electron = process.getBuiltinModule("module").createRequire("/")("electron"); return (${expression}); })()`);
	const app = { child, pid: child.pid, port, home, root, origin: `http://127.0.0.1:${port}`, main, exited, said: () => said, host: () => hostOf(child.pid) };
	app.visible = () => main("electron.BaseWindow.getAllWindows()[0]?.isVisible() ?? false");
	/** main's dialogs answer by themselves from now on; what they asked is kept */
	app.answer = async (choice, go = false) => (await main(`(globalThis.asked ??= [], electron.dialog.showMessageBox = async (...a) => (globalThis.asked.push(a.at(-1)), console.log("ASKED", JSON.stringify(a.at(-1))), { response: ${choice} }), 0)`), go && inspector.close());
	app.asked = () => main("globalThis.asked ?? []");
	app.menu = (label) => main(`(() => { const find = (items) => { for (const i of items) { if (i.label === ${JSON.stringify(label)} && i.visible) return i; const s = i.submenu && find(i.submenu.items); if (s) return s; } }; find(electron.Menu.getApplicationMenu().items).click(); return 0; })()`);
	/** the page's debugger, again after a reload */
	app.attach = async () => {
		// the file is there before the port is in it, and the port before it answers: both are "not yet"
		let at;
		if (!(await waitUntil(() => (at = existsSync(portFile) ? /^(\d+)\n/.exec(readFileSync(portFile, "utf8"))?.[1] : undefined) !== undefined, 30_000))) throw new Error(`no page:\n${said}`);
		const targets = () => fetch(`http://127.0.0.1:${at}/json`).then((r) => r.json(), (e) => { if (e.cause?.code !== "ECONNREFUSED") throw e; return []; });
		let target;
		if (!(await waitUntil(async () => (target = (await targets()).find((t) => t.type === "page" && t.url.startsWith(`${app.origin}/`))) !== undefined, 30_000))) throw new Error(`the page did not load:\n${said}`);
		app.page = await debug(target.webSocketDebuggerUrl);
		if (!(await waitUntil(() => app.page.evaluate("window.__kiso !== undefined || document.querySelector('[data-kind=signedout]') !== null").catch(() => false), 30_000))) throw new Error("the page did not open a session");
		app.eval = app.page.evaluate;
		app.text = (q) => app.eval(`document.querySelector(${JSON.stringify(q)})?.textContent ?? null`);
		app.count = (q) => app.eval(`document.querySelectorAll(${JSON.stringify(q)}).length`);
	};
	app.send = async (text) => {
		// an empty conversation draws its box only once the host has said it is home
		await waitUntil(() => app.eval(`document.querySelector("textarea") !== null`), 30_000);
		await app.eval(`(() => { const t = document.querySelector("textarea"); t.focus(); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(t, ${JSON.stringify(text)}); t.dispatchEvent(new Event("input", { bubbles: true })); })()`);
		await sleep(100);
		// Send is off while the page has been connecting for more than 2 s: a click then does nothing, so it is waited for
		await waitUntil(() => app.eval(`document.querySelector(".sendb")?.disabled === false`), 30_000);
		app.sentAt = await app.eval(`(() => { const b = document.querySelector(".sendb"), at = { box: document.querySelector("textarea")?.value, disabled: b?.disabled ?? null, link: window.__kiso.link().state.kind, loaded: window.__kiso.loaded() }; b?.click(); return at; })()`);
	};
	/** for a check that failed, "" when it did not: what the page shows of its line and its run, and what the host says of the Work */
	app.seen = async (ok) => (ok ? "" : ` ${JSON.stringify({ sentAt: app.sentAt, ...(await app.eval(`(async () => {
		const k = window.__kiso, b = document.querySelector(".sendb"), snap = k.state.snapshot;
		return { box: document.querySelector("textarea")?.value ?? null, disabled: b?.disabled ?? null, title: b?.title || null, link: k.link().state.kind, loaded: k.loaded(), held: k.view.held ?? null, note: document.querySelector(".cnote")?.textContent ?? null, message: k.message(),
			turns: k.state.turns.map((t) => [t.user, t.phase, t.outcome]), run: snap, host: snap === null ? null : await fetch("/v1/sessions/" + snap.sessionId + "/state").then(async (r) => [r.status, await r.json()], (e) => e.message) };
	})()`).catch((e) => ({ page: e.message }))) })}`);
	/** Quit, as from the menu. With `go`, main's debugger is let go of too: Node waits for it before it exits. */
	app.quit = async (go = false) => (await main("(setTimeout(() => electron.app.quit(), 200), 0)"), go && inspector.close());
	app.end = async () => { inspector.close(); if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM"); await exited; };
	if (page) await app.attach();
	return app;
}
