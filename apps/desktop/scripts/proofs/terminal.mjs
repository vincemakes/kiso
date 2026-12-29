// The real terminal (ADR-0068), in the app: the person's shell in a view of its own, where the Terminal tab's hole is. Its environment,
// its keys, a paste, a flood, an input method, wide characters, kiso's page loading again, ⌘W and ⌘J, the question before closing and
// before quitting, and what is left after: nothing of the terminal's own. Opens a window: run it on a machine nobody is using (CI's
// Desktop job, on this build and on the packed app).
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checker, fromMenu, scratch, says, sleep, start, waitUntil } from "./lib.mjs";

const { check, verdict } = checker("terminal");
const DECOY = "npm_decoy_auth_0123456789abcdef";
// zsh, the Mac's own: a runner's login shell is bash 3.2, which never asks for the bracketed paste
const app = await start({ home: scratch("terminal"), workspace: scratch("terminal-work"), script: [says("Seen.")], env: { SHELL: "/bin/zsh", "npm_config_//registry.npmjs.org/:_authToken": DECOY } });

/** With KISO_DESKTOP_SHOTS, the window light and dark into that folder: each view as it paints itself, laid over the window's ground */
const SHOTS = process.env.KISO_DESKTOP_SHOTS;
async function snap(name) {
	if (SHOTS === undefined) return;
	mkdirSync(SHOTS, { recursive: true });
	for (const theme of ["light", "dark"]) {
		await app.main(`(electron.nativeTheme.themeSource = "${theme}", 0)`);
		await sleep(900);
		const { size, parts } = await app.main(`(async () => { const w = electron.BaseWindow.getAllWindows()[0], [cw] = w.getContentSize(); const parts = []; for (const v of w.contentView.children) { const b = v.getBounds(); if (b.width > 0 && b.x < cw && v.getVisible?.() !== false) parts.push({ b, d: (await v.webContents.capturePage()).toDataURL() }); } return { size: w.getContentSize(), parts }; })()`);
		const png = await app.eval(`(async () => { const c = Object.assign(document.createElement("canvas"), { width: ${size[0]} * 2, height: ${size[1]} * 2 }); const g = c.getContext("2d"); g.scale(2, 2); g.fillStyle = ${theme === "dark" ? '"#202024"' : '"#eceef3"'}; g.fillRect(0, 0, ${size[0]}, ${size[1]}); for (const p of ${JSON.stringify(parts)}) { const i = new Image(); i.src = p.d; await i.decode(); g.save(); if (p.b.width < ${size[0]}) { g.beginPath(); g.roundRect(p.b.x, p.b.y, p.b.width, p.b.height, 12); g.clip(); } g.drawImage(i, p.b.x, p.b.y, p.b.width, p.b.height); g.restore(); } return c.toDataURL("image/png").split(",")[1]; })()`);
		writeFileSync(join(SHOTS, `terminal-${name}-${theme}.png`), Buffer.from(png, "base64"));
	}
	await app.main(`(electron.nativeTheme.themeSource = "system", 0)`);
	await sleep(400);
}
const TERMS = `electron.webContents.getAllWebContents().filter((w) => w.getURL().startsWith("kiso-term://app/"))`;
/** the terminal in front (its view on the window), else the last one opened */
const inTerm = (expr) => app.main(`(async () => { const win = electron.BaseWindow.getAllWindows()[0], cw = win?.getContentSize()[0] ?? 0, all = ${TERMS}; const on = new Set((win?.contentView.children ?? []).filter((v) => v.getBounds().width > 0 && v.getBounds().x < cw).map((v) => v.webContents?.id)); const w = all.find((t) => on.has(t.id)) ?? all.at(-1); return w === undefined ? null : (${expr}); })()`);
const screen = async () => (await inTerm(`w.executeJavaScript("document.querySelector('.xterm-rows')?.innerText ?? ''")`)) ?? "";
const typed = (text) => inTerm(`(w.focus(), w.insertText(${JSON.stringify(text)}), 0)`);
const key = (keyCode, modifiers = []) => inTerm(`(w.focus(), w.sendInputEvent({ type: "keyDown", keyCode: ${JSON.stringify(keyCode)}, modifiers: ${JSON.stringify(modifiers)} }), w.sendInputEvent({ type: "keyUp", keyCode: ${JSON.stringify(keyCode)}, modifiers: ${JSON.stringify(modifiers)} }), 0)`);
/**
 * A command, typed as a person does: Return only when it stands on the screen. A page that has just come to the front takes no text for a
 * moment, and on a slow runner the whole line was lost (2026-12-24 and 25). Its lines wrap, so it is looked for without spaces.
 */
const run = async (command) => {
	const flat = (text) => text.replace(/\s+/g, ""), sought = flat(command).slice(0, 24), count = async () => flat(await screen()).split(sought).length;
	const before = await count();
	for (let i = 0; i < 4; i++) {
		await typed(command);
		if (await waitUntil(async () => (await count()) > before, 2_500)) break;
		console.log(`OBSERVED ${JSON.stringify(sought)} typed and not taken, once more`);
		await key("U", ["control"]);
	}
	await key("Return");
};
const shows = (re, ms = 8_000) => waitUntil(async () => re.test(await screen()), ms);
const asked = () => inTerm(`w.executeJavaScript("(() => { const q = document.getElementById('q'); return q.hidden ? null : q.querySelector('p').textContent; })()")`);
const answer = (yes) => inTerm(`w.executeJavaScript("document.querySelector('#q [data-answer=${yes ? "yes" : "no"}]').click(), 0")`);
/** the screen's last lines, for a check that failed */
const tail = async (n = 6) => JSON.stringify((await screen()).split("\n").filter((l) => l.trim() !== "").slice(-n).join(" | "));
/** what is on a tty; ps ends with 1 when nothing is */
const onTty = (tty) => {
	try {
		return execFileSync("/bin/ps", ["-t", tty.replace("/dev/", ""), "-o", "pid=,command="], { encoding: "utf8" }).trim();
	} catch (e) {
		return String(e.stdout ?? "").trim();
	}
};

await app.send("hello");
check(await waitUntil(async () => (await app.count("[data-act=workbench]")) === 1, 30_000), "a conversation with its Workbench");
await app.eval(`document.querySelector("[data-act=workbench]").click()`);
await sleep(500);
await fromMenu(app, "term");
check(await waitUntil(async () => (await app.main(`${TERMS}.length`)) === 1, 15_000) && (await shows(/\S/, 15_000)), "the menu's Terminal opens a shell in a view of its own");
const prefs = await inTerm(`w.getLastWebPreferences()`);
check(prefs.sandbox && prefs.contextIsolation && !prefs.nodeIntegration, `its view is sandboxed and isolated, with no node (${JSON.stringify([prefs.sandbox, prefs.contextIsolation, prefs.nodeIntegration])})`);
check((await inTerm(`w.executeJavaScript("[typeof window.kisoTerm, typeof window.kisoBrowser, typeof require].join()")`)) === "object,undefined,undefined", "its page has its own door (the terminal's preload) and nothing else");
check((await inTerm(`w.executeJavaScript("fetch('https://example.com/').then(() => 'reached', () => 'refused')")`)) === "refused", "and no network");

// drawn in the panel's own colours, and in Kiso's own light or dark, not only the system's
const hex = (rgb) => `#${(rgb.match(/\d+/g) ?? []).slice(0, 3).map((c) => Number(c).toString(16).padStart(2, "0")).join("")}`;
const panel = async () => hex(await app.eval(`getComputedStyle(document.querySelector("[data-panel-body=term]")).backgroundColor`));
const ground = () => inTerm(`w.executeJavaScript("getComputedStyle(document.documentElement).getPropertyValue('--ground').trim()")`);
check(await waitUntil(async () => (await ground()) === (await panel())), `the terminal's ground is the panel's (${await ground()} / ${await panel()})`);
const was = await panel();
await app.eval(`(document.documentElement.dataset.theme = ${JSON.stringify(was === "#ffffff" ? "dark" : "light")}, 0)`);
check(await waitUntil(async () => (await panel()) !== was && (await ground()) === (await panel())), `Kiso's own theme reaches it (${await ground()} / ${await panel()})`);
await app.eval(`(delete document.documentElement.dataset.theme, 0)`);
await sleep(400);
// the card's thin edge shows around the view, as around Files: read from the window server, one device pixel outside the view
{
	const file = join(tmpdir(), `kiso-edge-${process.pid}.png`);
	const W = "electron.BaseWindow.getAllWindows()[0]";
	execFileSync("screencapture", ["-x", "-o", `-l${(await app.main(`${W}.getMediaSourceId()`)).split(":")[1]}`, file]);
	const edge = await inTerm(`(() => { const b = ${W}.contentView.children.find((v) => v.webContents?.id === w.id).getBounds(), i = electron.nativeImage.createFromPath(${JSON.stringify(file)}), s = i.getSize().width / ${W}.getContentBounds().width, px = i.toBitmap(), wd = i.getSize().width; const at = (x, y) => { const o = (y * wd + x) * 4; return px[o] + px[o + 1] + px[o + 2]; }; const mid = Math.round((b.y + b.height / 2) * s), cx = Math.round((b.x + b.width / 2) * s), left = Math.round(b.x * s), bottom = Math.round((b.y + b.height) * s); return { left: at(left - 1, mid) - at(left - Math.round(4 * s), mid), bottom: at(cx, bottom) - at(cx, bottom + Math.round(4 * s)) }; })()`);
	check(Math.abs(edge.left) >= 6 && Math.abs(edge.bottom) >= 6, `the card's edge shows around the terminal, at its left and below it (${JSON.stringify(edge)})`);
}
await snap("prompt");
// the sixteen colours and a listing, for the pictures
await run(`mkdir -p /tmp/kiso-shot-$$ && cd /tmp/kiso-shot-$$ && mkdir -p src docs && touch README.md run.sh && chmod +x run.sh && ln -sf README.md link && clear && for i in 0 1 2 3 4 5 6 7; do printf "\\033[3%dm colour %d \\033[9%dm bright %d\\033[0m\\n" $i $i $i $i; done; ls -lG; cd - >/dev/null`);
await shows(/bright 7/);
await sleep(300);
await snap("colours");

await run("echo M$((40+2))K; tty");
check(await shows(/M42K/), "what is typed runs in the shell");
const tty = /\/dev\/ttys\d+/.exec(await screen())?.[0] ?? "";
await run(`env | grep -cE '^(KISO_|ELECTRON_|npm_)'; env | grep -c ${DECOY.slice(0, 12)}; echo "T=$TERM_PROGRAM"`);
check(await shows(/\n0\s*\n0\s*\nT=Kiso/), "none of Kiso's, Electron's or npm's names in its environment, nor the decoy token");

// every key without ⌘ goes to the shell
await run("od -c");
await sleep(400);
for (const [k, m] of [["Escape"], ["Tab"], ["Up"], ["A", ["control"]]]) await key(k, m);
await key("Return");
await key("D", ["control"]);
check(await shows(/033\s+\\t\s+033\s+\[\s+A\s+001\s+\\n/), "Esc, Tab, ↑ and Ctrl-A reach the program as bytes");

// an input method: nothing while composing, one commit
await run("od -An -tx1");
await sleep(400);
await inTerm(`(async () => { w.debugger.attach("1.3"); for (const text of ["zhong", "zhongwen"]) await w.debugger.sendCommand("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length }); return 0; })()`);
await sleep(400);
const composing = await screen();
await inTerm(`(async () => { await w.debugger.sendCommand("Input.insertText", { text: "\\u4e2d\\u6587" }); w.debugger.detach(); return 0; })()`);
await key("Return");
await key("D", ["control"]);
check(!/7a\s+68\s+6f/.test(composing) && (await shows(/e4\s+b8\s+ad\s+e6\s+96\s+87\s+0a/)), `composed text is sent once, when it is committed, and nothing while composing (${JSON.stringify(composing.trim().split("\n").slice(-2).join(" | "))} then ${await tail()})`);
await run(`bash -c 'printf "\\344\\270\\255\\346\\226\\207abc"; IFS= read -rs -d R -p $(printf "\\033[6n") at; echo; echo "COL\${at#*;}"'`);
check(await shows(/COL8\b/), `two wide characters take two cells each: the cursor stands at column 8 (${await tail()})`);

// a paste with no bracket: control characters out, and asked
await run("cat -v");
await sleep(400);
await app.main(`(electron.clipboard.writeText("echo P1\\u001b[31m\\u0003\\necho P2\\n"), 0)`);
await inTerm(`(w.paste(), 0)`);
check(await waitUntil(async () => /Paste 2 lines\? Each runs as a command\. 2 control characters were taken out\./.test((await asked()) ?? "")) && (await snap("paste"), true), "a paste of two lines into a program that did not ask for the bracket asks first, saying what was taken out");
await answer(false);
await sleep(400);
check(!/P1/.test(await screen()), "Cancel writes nothing");
await inTerm(`(w.paste(), 0)`);
await waitUntil(async () => (await asked()) !== null);
await answer(true);
const afterCat = async () => (await screen()).split("cat -").at(-1) ?? "";
check((await shows(/echo P1\[31m\s*\necho P2\s*\necho P1\[31m\s*\necho P2/)) && !/\^\[|\^C/.test(await afterCat()), `Paste writes the lines without the control characters (${JSON.stringify(await afterCat())})`);
await key("C", ["control"]);
await sleep(1_000);
// at the shell's prompt the paste is bracketed: no question, nothing run
await app.main(`(electron.clipboard.writeText("echo B$((0+1))\\necho B$((0+2))"), 0)`);
await inTerm(`(w.paste(), 0)`);
await sleep(600);
check((await asked()) === null && (await shows(/echo B\$\(\(0\+2\)\)/)) && !/^B[12]$/m.test(await screen()), `at the prompt a paste is bracketed: not asked, and not run (${await asked()}, ${await tail()})`);
if ((await asked()) !== null) await answer(false);
await key("C", ["control"]);

// a flood: Ctrl-C answers within a second
await key("K", ["meta"]);
await run("yes");
await sleep(3_000);
await key("C", ["control"]);
const asked1 = Date.now();
// the prompt is back once the screen's last line is a prompt and no more y comes; what is typed while the program dies may be flushed
// by the tty, as in any terminal, so the command is typed after it
const prompt = async () => /[%$#]\s*$/.test((await screen()).split("\n").filter((l) => l.trim() !== "").at(-1) ?? "");
const back = await waitUntil(prompt, 5_000, 20);
const took = Date.now() - asked1;
await run("echo F$((1+1))");
check(back && (await shows(/^F2$/m, 5_000)), `after 3 s of yes, Ctrl-C brings the prompt back, and it answers (${took} ms, ${await tail(3)})`);
check(took < 1_000, `within a second (${took} ms)`);
check((await app.main(`process.memoryUsage().rss`)) < 1.5e9, "and main did not fill its memory");

// ⌘K clears; ⌘J goes back to the composer
await key("K", ["meta"]);
check(await waitUntil(async () => !/F2|yes/.test(await screen())), "⌘K clears the screen and what scrolled away");
await key("J", ["meta"]);
check(await waitUntil(() => app.eval(`document.activeElement?.closest("[data-kind=composer]") !== null`)), "⌘J in the terminal goes back to the composer");

// kiso's page loads again: the same shell comes back in its tab
await run("export KEEP=k$((100+23))");
const work = await app.eval(`window.__kiso.state.snapshot?.sessionId`);
await app.main("(electron.webContents.getAllWebContents().find((w) => w.session === electron.session.defaultSession).reload(), 0)");
await app.attach();
await waitUntil(async () => (await app.count(`[data-work="${work}"]`)) > 0, 15_000);
await app.eval(`document.querySelector('[data-work="${work}"]')?.click()`);
await waitUntil(async () => (await app.count("[data-act=workbench]")) === 1, 15_000);
await app.eval(`document.querySelector("[data-act=workbench]")?.click()`);
check(await waitUntil(async () => (await app.count(".ptab[data-what=term]")) === 1, 15_000), `after a reload of kiso's page the conversation's terminal has its tab again (${await app.eval(`JSON.stringify([location.pathname + location.search, document.querySelectorAll("[data-act=workbench]").length, [...document.querySelectorAll(".ptab")].map((t) => t.dataset.what), window.__kiso?.state.snapshot?.sessionId ?? null])`)}, ${JSON.stringify(await app.main(`${TERMS}.map((w) => w.getURL())`))})`);
await app.eval(`document.querySelector(".ptab[data-what=term]")?.click()`);
await run("echo KEEP=$KEEP");
check((await shows(/KEEP=k123/)) && (await app.main(`${TERMS}.length`)) === 1, `with the same shell (${await app.main(`${TERMS}.length`)} terminals, ${await tail(9)})`);

// links open on a press with ⌘ only; an OSC 8 link whose words are not its address asks first
const cell = (words) => inTerm(`w.executeJavaScript(${JSON.stringify(`(() => { for (const row of [...document.querySelectorAll(".xterm-rows > div")].reverse()) { const walk = document.createTreeWalker(row, NodeFilter.SHOW_TEXT); let n; while ((n = walk.nextNode())) { const i = n.textContent.indexOf(${JSON.stringify(words)}); if (i >= 0) { const r = document.createRange(); r.setStart(n, i); r.setEnd(n, i + 1); const b = r.getBoundingClientRect(); return { x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height / 2) }; } } } return null; })()`)})`);
const press = async (at, modifiers = []) => {
	for (const type of ["mouseMove", "mouseMove", "mouseDown", "mouseUp"]) await inTerm(`(w.sendInputEvent({ type: ${JSON.stringify(type)}, x: ${at.x}, y: ${at.y}, button: "left", clickCount: 1, modifiers: ${JSON.stringify(modifiers)} }), 0)`), await sleep(120);
};
const pages = () => app.count(".ptab[data-what=page]");
await key("K", ["meta"]);
await run(`printf '\\033]8;;https://example.com/a\\033\\\\docs\\033]8;;\\033\\\\  https://example.com/b\\n'`);
await shows(/docs\s+https:\/\/example\.com\/b/);
const [docs, plain] = [await cell("docs"), await cell("example.com/b")];
await press(plain);
await press(docs);
await sleep(500);
check(docs !== null && plain !== null && (await pages()) === 0 && (await asked()) === null, "a plain press on either link opens nothing");
await press(docs, ["meta"]);
check(await waitUntil(async () => /Open https:\/\/example\.com\/a \?/.test((await asked()) ?? "")), "⌘ on an OSC 8 link whose words differ asks first, with the whole address");
await answer(false);
await press(plain, ["meta"]);
check(await waitUntil(async () => (await pages()) === 1, 5_000), "⌘ on a plain address opens it in a Browser tab");
await app.eval(`document.querySelector(".ptab[data-what=page] [data-act=tab-close]")?.click()`);
await app.eval(`document.querySelector(".ptab[data-what=term]")?.click()`);
await sleep(400);

// the host knows nothing of it: a remote client of the host, as the phone is, sees no terminal
const known = await app.eval(`(async () => { const id = window.__kiso.state.snapshot?.sessionId; return id ? await fetch("/v1/sessions/" + id + "/state").then((r) => r.text()) : ""; })()`);
check(known !== "" && !known.includes("k123") && !known.includes("kiso-term"), "the host's state of the conversation holds nothing of the terminal");

// closing a terminal that runs something asks; Keep It keeps it, Close ends it and only it
await run("sleep 300");
await sleep(1_500);
await app.answer(0);
await app.eval(`document.querySelector(".ptab[data-what=term] [data-act=tab-close]").click()`);
await sleep(800);
check(/sleep is running in this terminal/.test(JSON.stringify(await app.asked())) && (await app.count(".ptab[data-what=term]")) === 1, "closing a terminal that runs sleep asks, and Keep It keeps it");
await app.answer(1);
await app.menu("Close");
await sleep(300);
check(await waitUntil(async () => (await app.count(".ptab[data-what=term]")) === 0 && (await app.main(`${TERMS}.length`)) === 0), "⌘W in the terminal closes its tab");
check(await app.visible(), "and not the window");
check(await waitUntil(() => tty !== "" && onTty(tty) === "", 5_000), `nothing of that terminal's session is left (${tty})`);

// two terminals, Terminal and Terminal 2; quitting asks once, naming what runs (an idle shell is not named); a nohup lives on
const names = () => app.eval(`[...document.querySelectorAll(".ptab[data-what=term]")].map((t) => t.textContent.trim()).join("|")`);
// opened one right after the other, with no wait between: the first goes behind before its page has drawn
await fromMenu(app, "term");
await fromMenu(app, "term");
check(await waitUntil(async () => (await app.main(`${TERMS}.length`)) === 2 && /^Terminal\|Terminal 2$/.test(await names()), 15_000), `the menu opens a second terminal: ${await names()}`);
/** for a red: each terminal's page, as it stands */
const shells = () => execFileSync("/bin/ps", ["-A", "-o", "tty=,comm="], { encoding: "utf8" }).split("\n").filter((l) => /zsh/.test(l) && !/^\s*\?\?/.test(l)).map((l) => l.trim()).join(", ");
const pagesSay = async () => (await app.main(`Promise.all(${TERMS}.map((w) => w.executeJavaScript("JSON.stringify({ seen: document.visibilityState, focus: document.hasFocus(), rows: document.querySelectorAll('.xterm-rows > div').length, text: (document.querySelector('.xterm-rows')?.innerText ?? '').trim().length })").catch((e) => String(e)))).then((a) => a.join(" "))`)) + `; shells: ${shells()}`;
check(await shows(/\S/, 5_000), `Terminal 2, in front, shows its prompt (${await pagesSay()})`);
await snap("two");
await app.eval(`document.querySelector(".ptab[data-what=term]")?.click()`);
check(await shows(/\S/, 5_000), `Terminal, in front again, shows its own (${await pagesSay()})`);
await run("echo FIRST$((40+2))");
check(await shows(/^FIRST42\s*$/m, 5_000), `and its shell answers (${await tail(3)}; ${await pagesSay()})`);
await app.eval(`document.querySelector("[data-kind=composer] textarea")?.focus()`);
await app.eval(`dispatchEvent(new KeyboardEvent("keydown", { key: "j", metaKey: true, bubbles: true }))`);
await sleep(400);
check((await app.eval(`document.querySelector(".ptab.on")?.textContent.trim()`)) === "Terminal", "⌘J goes to the terminal last in front");
// whether main had to start a shell its page gave no size to (view.ts): said, not judged, so the next run tells why one stayed empty
console.log(`OBSERVED shells started with no size from their page: ${(app.said().match(/had no size from its page/g) ?? []).length}`);
await inTerm(`0`);
await run("tty; sleep 301 & nohup sleep 302 >/dev/null 2>&1 & echo NOHUP $!; sleep 300");
const ran = await shows(/NOHUP \d+/);
const seen = await tail();
const tty2 = /\/dev\/ttys\d+/.exec(await screen())?.[0] ?? "";
const nohup = Number(/NOHUP (\d+)/.exec(await screen())?.[1]);
await sleep(1_500);
await app.answer(1);
await app.quit(true);
await app.exited;
const said = JSON.stringify(await Promise.resolve(app.said()));
check(/A terminal is running sleep/.test(said), `quitting asked once, naming what runs in the terminal${ran ? "" : ` (the command never showed: ${seen})`}`);
check(tty2 !== "" && onTty(tty2).split("\n").filter((l) => l !== "" && !/sleep 302/.test(l)).length === 0, `after quitting, nothing of the terminal's session is left (${tty2})`);
let lives = false;
try {
	lives = process.kill(nohup, 0);
	process.kill(nohup, "SIGKILL");
} catch {}
check(lives, "what the person started with nohup lives on");

// a conversation with a busy terminal, deleted: its own question names what runs, and after its yes the terminal ends unasked
{
	const app = await start({ home: scratch("terminal-delete"), workspace: scratch("terminal-delete-work"), script: [says("Seen.")] });
	await app.send("hello");
	await waitUntil(async () => (await app.count("[data-act=workbench]")) === 1, 30_000);
	await app.eval(`document.querySelector("[data-act=workbench]").click()`);
	await fromMenu(app, "term");
	await waitUntil(async () => (await app.main(`${TERMS}.length`)) === 1, 15_000);
	const one = (expr) => app.main(`(async () => { const w = ${TERMS}[0]; return w === undefined ? null : (${expr}); })()`);
	const text = async () => (await one(`w.executeJavaScript("document.querySelector('.xterm-rows')?.innerText ?? ''")`)) ?? "";
	const press = (code, held = "") => one(`(w.focus(), w.sendInputEvent({ type: "keyDown", keyCode: "${code}", modifiers: [${held}] }), w.sendInputEvent({ type: "keyUp", keyCode: "${code}", modifiers: [${held}] }), 0)`);
	await waitUntil(async () => /\S/.test(await text()), 15_000);
	// Return only when the command stands on the screen, as in `run`
	for (let i = 0; i < 4; i++) {
		await one(`(w.focus(), w.insertText("sleep 400"), 0)`);
		if (await waitUntil(async () => /sleep\s+400/.test(await text()), 2_500)) break;
		await press("U", '"control"');
	}
	await press("Return");
	await sleep(2_000);
	await app.answer(0);
	// the conversation's row comes into the sidebar some time after it starts: wait for it before its menu is pressed
	let id;
	const row = await waitUntil(async () => {
		id = await app.eval(`window.__kiso.state.snapshot?.sessionId`);
		return typeof id === "string" && (await app.count(`[data-act=work-menu][data-for="${id}"]`)) === 1;
	}, 10_000);
	check(row, `the conversation's row is in the sidebar (${id})`);
	if (!row) throw new Error("no sidebar row for the conversation");
	await app.eval(`document.querySelector('[data-act=work-menu][data-for="${id}"]').click()`);
	check(await waitUntil(async () => (await app.count("[data-kind=work-menu]")) === 1, 5_000), "its menu opens");
	await app.eval(`document.querySelector('[data-menu-act=delete]').click()`);
	const words = () => app.eval(`document.querySelector("[data-kind=delete-terms]")?.textContent ?? ""`);
	check(await waitUntil(async () => /What runs in its terminals ends with it: sleep\./.test(await words()), 5_000), `the delete's question names what runs in its terminal (${await words()})`);
	await app.eval(`document.querySelector("[data-act=delete-confirm]").click()`);
	check(await waitUntil(async () => (await app.main(`${TERMS}.length`)) === 0, 8_000), "after its yes the terminal has ended");
	check((await app.main(`(globalThis.asked ?? []).length`)) === 0, "with no second question");
	await app.quit(true);
	await app.exited;
}

// a shell that cannot start: no error in main, and its tab says why
{
	const app = await start({ home: scratch("terminal-noshell"), workspace: scratch("terminal-noshell-work"), script: [says("Seen.")], env: { SHELL: "/nonexistent" } });
	await app.send("hello");
	await waitUntil(async () => (await app.count("[data-act=workbench]")) === 1, 30_000);
	await app.eval(`document.querySelector("[data-act=workbench]").click()`);
	await fromMenu(app, "term");
	const says_ = () => app.eval(`document.querySelector("[data-panel-body=term] .empty")?.textContent ?? ""`);
	check(await waitUntil(async () => /The terminal could not start\. there is no shell at \/nonexistent/.test(await says_()), 15_000), `SHELL=/nonexistent: the tab says the terminal could not start, and why (${await says_()})`);
	check((await app.main(`${TERMS}.length`)) === 0 && !/Uncaught|UnhandledPromiseRejection|Error: there is no shell/.test(app.said()), "and main holds no terminal and raised no error");
	await app.quit(true);
	await app.exited;
}
verdict();
