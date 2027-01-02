// Shared by the proofs: the host (`kiso-web`), a headless Chrome on its page over the DevTools protocol, and the assertions.
import { deflateSync } from "node:zlib";
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createClient } from "@vincemakes/kiso-client";

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const scratch = (label) => mkdtempSync(join(tmpdir(), `kiso-web-${label}-`));

export async function waitUntil(pred, ms = 15_000, step = 100) {
	for (const end = Date.now() + ms; Date.now() < end; await sleep(step)) if (await pred()) return true;
	return false;
}

/** Assertions: each prints ok or FAIL; the exit code is the verdict. */
export function checker(name) {
	let failed = 0;
	const check = (ok, label) => {
		console.log(`${ok ? "ok  " : "FAIL"} ${label}`);
		if (!ok) failed += 1;
	};
	const verdict = () => {
		console.log(`RESULT ${name}: ${failed === 0 ? "PASS" : `FAIL (${failed})`}`);
		if (failed > 0) process.exitCode = 1;
	};
	return { check, verdict };
}

/** Spawn the host (`kiso-web --no-open`, port 0 unless KISO_WEB_PORT names one); resolves once it printed READY. The scripts' bearer
 *  token is the proof's own (the host never prints one). */
/** The hosts this proof started that are still running: ended, by pid, when the proof exits, throws or is stopped by a signal, so an
 *  interrupted proof leaves none behind. A host that exited (a proof kills one itself and launches its replacement) is dropped. */
const hosts = new Set();
const endHosts = () => { for (const child of hosts) if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM"); };
const endThenRaise = (signal) => function on() { endHosts(); process.off(signal, on); process.kill(process.pid, signal); };
process.on("exit", endHosts); // also after an uncaught error or rejection, which end the process through exit
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, endThenRaise(signal));

export function launch({ data, workspace, fauxScript, env = {}, args = [], pkg }) {
	const scriptPath = join(data, "faux.json");
	if (fauxScript !== undefined) writeFileSync(scriptPath, JSON.stringify(fauxScript));
	const token = env.KISO_WEB_TOKEN ?? randomBytes(16).toString("hex");
	// follow-ups and titles off unless a proof asks: either request would take the faux script's next turn
	const child = spawn(process.execPath, [pkg === undefined ? fileURLToPath(new URL("../../dist/main/headless.js", import.meta.url)) : join(pkg.dir, "dist/main/headless.js"), "--no-open", "--port", env.KISO_WEB_PORT ?? "0", ...args], {
		env: { ...process.env, KISO_HOME: data, KISO_WEB_DATA: data, KISO_WEB_WORKSPACE: workspace, ...(fauxScript !== undefined ? { KISO_WEB_FAUX: scriptPath } : {}), KISO_WEB_FOLLOWUP: "off", KISO_WEB_TASK_WAKE: "off", KISO_AUTO_TITLE: "off", KISO_NO_UPDATE_CHECK: "1", ...env, KISO_WEB_TOKEN: token },
		stdio: ["ignore", "pipe", "pipe"],
	});
	hosts.add(child);
	child.once("exit", () => hosts.delete(child));
	return new Promise((resolve, reject) => {
		let buf = "";
		let err = "";
		child.stderr.on("data", (d) => (err += d));
		child.stdout.on("data", (d) => {
			const m = /^READY (.*)$/m.exec((buf += d));
			if (m !== null) resolve({ child, token, said: () => err, ...JSON.parse(m[1]) });
		});
		child.once("exit", (code) => reject(new Error(`host exited ${code}: ${err}`)));
	});
}

/** The installed package in a folder of its own, so that a proof can upgrade it under a host that runs from it. */
export function installedCopy() {
	const at = (p) => fileURLToPath(new URL(`../../${p}`, import.meta.url));
	const dir = scratch("pkg");
	for (const p of ["dist", "out", "package.json"]) cpSync(at(p), join(dir, p), { recursive: true });
	symlinkSync(at("../../node_modules"), join(dir, "node_modules"));
	const json = join(dir, "package.json");
	const own = JSON.parse(readFileSync(json, "utf8"));
	const assets = join(dir, "out/renderer/assets");
	const script = join(assets, readdirSync(assets).find((f) => f.endsWith(".js")));
	const page = readFileSync(script, "utf8");
	return {
		dir,
		version: own.version,
		json,
		/** what `npm install -g` leaves: package.json, and the page built for that release */
		install: (version, pageOf = version) => (writeFileSync(json, JSON.stringify({ ...own, version })), writeFileSync(script, page.replaceAll(own.version, pageOf))),
	};
}

export const clientFor = (host) => createClient({ baseUrl: `${host.origin}/v1/sessions`, headers: () => ({ authorization: `Bearer ${host.token}` }) });

/** Chrome: KISO_WEB_CHROME, else the usual places on macOS and Linux. */
function chromePath() {
	if (process.env.KISO_WEB_CHROME) return process.env.KISO_WEB_CHROME;
	const mac = ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Chromium.app/Contents/MacOS/Chromium"].find((p) => existsSync(p));
	if (mac !== undefined) return mac;
	for (const name of ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser"]) try { return execFileSync("which", [name], { encoding: "utf8" }).trim(); } catch { /* next */ }
	throw new Error("no Chrome found: set KISO_WEB_CHROME");
}

const alive = (pid) => { try { return process.kill(pid, 0); } catch (e) { return e.code === "EPERM"; } };
const pidIn = (dir, name) => { try { return Number(readFileSync(join(dir, name), "utf8")) || 0; } catch { return 0; } };

/** What a SIGKILLed proof left: a kiso profile whose owner.pid is dead. Its Chrome is killed by its recorded pid, only while that pid
 *  is alive and runs on this exact profile; a profile with neither left alive is removed. Never a pattern kill. */
function sweep() {
	for (const dir of readdirSync(tmpdir()).filter((n) => n.startsWith("kiso-web-chrome-")).map((n) => join(tmpdir(), n))) {
		const [chrome, owner] = [pidIn(dir, "chrome.pid"), pidIn(dir, "owner.pid")];
		if (chrome === 0 || owner === 0 || alive(owner)) continue;
		if (!alive(chrome)) { rmSync(dir, { recursive: true, force: true }); continue; }
		let command = "";
		try { command = execFileSync("ps", ["-ww", "-o", "command=", "-p", String(chrome)], { encoding: "utf8" }); } catch { continue; }
		if (command.includes(`--user-data-dir=${dir} `)) process.kill(chrome, "SIGINT");
	}
}

/** A spawned Chrome dies with its proof: on exit, on a signal (re-raised) and on an uncaught error (exit 1, as Node's own). SIGINT, not
 *  SIGTERM: only a clean shutdown removes Chrome's 2 GB code-sign clone on macOS (SIGTERM leaves it). Returns the unbinding. */
function dieWith(child) {
	// once: a second SIGINT makes Chrome quit at once, leaving the clone
	const kill = () => child.signalCode === null && child.exitCode === null && !child.killed && child.kill("SIGINT");
	const unbind = () => { for (const [event, fn] of handlers) process.off(event, fn); };
	const raise = (signal) => () => (kill(), unbind(), process.kill(process.pid, signal));
	const fatal = (error) => (console.error(error), kill(), process.exit(1));
	const handlers = [["exit", kill], ["SIGINT", raise("SIGINT")], ["SIGTERM", raise("SIGTERM")], ["SIGHUP", raise("SIGHUP")], ["uncaughtException", fatal], ["unhandledRejection", fatal]];
	for (const [event, fn] of handlers) process.on(event, fn);
	return unbind;
}

/** A DevTools socket: `cdp(method, params)` resolves with the result. */
async function socket(url) {
	const ws = new WebSocket(url);
	await new Promise((r) => (ws.onopen = r));
	const pending = new Map();
	let id = 0;
	ws.onmessage = (m) => pending.get(JSON.parse(m.data).id)?.(JSON.parse(m.data));
	const cdp = (method, params) => new Promise((resolve) => (pending.set(++id, (msg) => resolve(msg.result)), ws.send(JSON.stringify({ id, method, params }))));
	return { ws, cdp };
}

/** A headless Chrome over the DevTools protocol. Under all.mjs (KISO_WEB_CHROME_PORT) the run's one Chrome, in a browser context of this
 *  proof's own (its cookies and storage, disposed with it); alone, a Chrome of its own with its own profile, which dies with the proof. */
// --use-mock-keychain: a fresh profile never asks the macOS keychain for its encryption key (one system prompt per proof run otherwise)
export async function startChrome() {
	let port = Number(process.env.KISO_WEB_CHROME_PORT ?? 0);
	let child;
	let unbind;
	let profile;
	if (port === 0) {
		sweep();
		profile = scratch("chrome");
		child = spawn(chromePath(), ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check", "--window-size=1100,760", "--disable-gpu", "--use-mock-keychain", ...(process.env.CI === "true" ? ["--no-sandbox"] : []), "about:blank"], { stdio: "ignore" });
		writeFileSync(join(profile, "owner.pid"), String(process.pid));
		writeFileSync(join(profile, "chrome.pid"), String(child.pid));
		unbind = dieWith(child);
		const portFile = join(profile, "DevToolsActivePort");
		if (!(await waitUntil(() => existsSync(portFile) && readFileSync(portFile, "utf8").includes("\n"), 30_000))) throw new Error("Chrome did not open its debugging port");
		port = Number(readFileSync(portFile, "utf8").split("\n")[0]);
	}
	const http = (path) => fetch(`http://127.0.0.1:${port}${path}`, { method: "PUT" }).then((r) => r.json());
	const browser = child === undefined ? await socket((await fetch(`http://127.0.0.1:${port}/json/version`).then((r) => r.json())).webSocketDebuggerUrl) : undefined;
	const context = browser && (await browser.cdp("Target.createBrowserContext", { disposeOnDetach: true })).browserContextId;
	/** A new tab on `url`, driven through its own socket; every step shown (Settings) unless `steps` is "off", as the proofs were written for it.
	 *  `kiso: false` for a tab that is not Kiso's page (a picture drawn in it): no wait for a sign-in that never comes. */
	const open = async (url, { steps = "on", kiso = true } = {}) => {
		const tab = browser ? (await browser.cdp("Target.createTarget", { url: "about:blank", browserContextId: context })).targetId : (await http("/json/new?about:blank")).id;
		const { ws, cdp } = await socket(`ws://127.0.0.1:${port}/devtools/page/${tab}`);
		await cdp("Network.setCookie", { name: "kiso-steps", value: steps, url }), await cdp("Page.navigate", { url });
		await cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "light" }] }); // whatever this machine is set to
		const evaluate = async (expression) => (await cdp("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true }))?.result?.value;
		/** A PNG of the tab, written outside the repository (KISO_WEB_SHOTS, else the temporary directory). */
		const shot = async (name) => {
			const dir = process.env.KISO_WEB_SHOTS ?? join(tmpdir(), "kiso-web-shots");
			mkdirSync(dir, { recursive: true });
			writeFileSync(join(dir, `${name}.png`), Buffer.from((await cdp("Page.captureScreenshot", { format: "png" })).data, "base64"));
		};
		const text = (q) => evaluate(`document.querySelector(${JSON.stringify(q)})?.textContent ?? null`);
		const count = (q) => evaluate(`document.querySelectorAll(${JSON.stringify(q)}).length`);
		const click = (q) => evaluate(`document.querySelector(${JSON.stringify(q)})?.click() ?? false`);
		const close = async () => (ws.close(), await http(`/json/close/${tab}`).catch(() => undefined));
		// a tab behind another draws nothing (no animation frames): bring it to the front to look at it
		const front = () => cdp("Page.bringToFront");
		// signed in and the Work opened, or signed out
		if (kiso) await waitUntil(() => evaluate("window.__kiso !== undefined || document.querySelector('[data-kind=signedout]') !== null").catch(() => false), 30_000);
		/** The same view in both themes; it ends in the light one. */
		const shotBoth = async (name) => {
			for (const value of ["dark", "light"]) (await cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value }] }), await sleep(200), await shot(`${name}-${value}`));
		};
		return { evaluate, shot, shotBoth, text, count, click, cdp, close, front };
	};
	const close = async () => {
		if (browser) return (await browser.cdp("Target.disposeBrowserContext", { browserContextId: context }), browser.ws.close());
		unbind();
		child.kill("SIGINT");
		await new Promise((r) => (child.exitCode !== null ? r() : child.once("exit", r)));
		rmSync(profile, { recursive: true, force: true });
	};
	return { open, close, port };
}

/** The address a host's page opens on: its one-time connect code, the session the page drives (KISO_WEB_SESSION) and an input it sends (KISO_WEB_AUTORUN). */
export const pageUrl = (host, { session, input } = {}) => {
	const params = new URLSearchParams(new URL(host.connect).hash.slice(1));
	if (session !== undefined) params.set("session", session);
	if (input !== undefined) params.set("input", input);
	return `${host.origin}/#${params.toString()}`;
};

/** The host on a faux script and one Chrome tab on its page, signed in by the connect code. `restart()` kills the host with SIGKILL
 *  (by pid) and starts another on the same port and token, as a person would run the command again; the tab stays. */
export async function launchApp({ data, workspace, fauxScript, env = {}, pkg, steps }) {
	const { KISO_WEB_SESSION: session, KISO_WEB_AUTORUN: input, ...hostEnv } = env;
	let host = await launch({ data, workspace, fauxScript, env: hostEnv, pkg });
	const chrome = await startChrome();
	const page = await chrome.open(pageUrl(host, { session, input }), { steps });
	const restart = async (extra = {}) => {
		process.kill(host.pid, "SIGKILL");
		await new Promise((r) => (host.child.exitCode !== null ? r() : host.child.once("exit", r)));
		host = await launch({ data, workspace, fauxScript, pkg, env: { ...hostEnv, ...extra, KISO_WEB_PORT: String(host.port), KISO_WEB_TOKEN: host.token } });
		return host;
	};
	const close = async () => {
		await page.close();
		await chrome.close();
		host.child.kill("SIGTERM");
		await new Promise((r) => (host.child.exitCode !== null || host.child.signalCode !== null ? r() : host.child.once("exit", r)));
	};
	return { ...page, closeTab: page.close, host: () => host, chrome, restart, close };
}

/** A real w×h PNG in bands of the given RGB colors, for the proofs that need a picture. */
export function png(w, h, colors) {
	const table = Array.from({ length: 256 }, (_, n) => {
		let c = n;
		for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
		return c >>> 0;
	});
	const crc = (buf) => (~buf.reduce((c, x) => table[(c ^ x) & 255] ^ (c >>> 8), ~0)) >>> 0;
	const chunk = (type, data) => {
		const body = Buffer.concat([Buffer.from(type), data]);
		const out = Buffer.alloc(body.length + 8);
		out.writeUInt32BE(data.length, 0);
		body.copy(out, 4);
		out.writeUInt32BE(crc(body), body.length + 4);
		return out;
	};
	const head = Buffer.alloc(13);
	head.writeUInt32BE(w, 0);
	head.writeUInt32BE(h, 4);
	head[8] = 8;
	head[9] = 2;
	const rows = Array.from({ length: h }, (_, y) => Buffer.from([0, ...Array.from({ length: w }, () => colors[Math.floor((y * colors.length) / h)]).flat()]));
	return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", head), chunk("IDAT", deflateSync(Buffer.concat(rows))), chunk("IEND", Buffer.alloc(0))]);
}

/** In the page: each chip's icon and text on one line (its text in one line box, the icon within it), as "path:ok" or "path:split". */
export const CHIP_LINES = `[...document.querySelectorAll('[data-chip]')].map((c) => { const t = [...c.childNodes].find((n) => n.nodeType === 3), r = document.createRange(); r.selectNodeContents(t); const lines = r.getClientRects(), i = c.querySelector('svg').getBoundingClientRect(); return c.dataset.chip + ':' + (lines.length === 1 && i.top >= lines[0].top - 4 && i.bottom <= lines[0].bottom + 4 ? 'ok' : 'split'); }).join()`;
