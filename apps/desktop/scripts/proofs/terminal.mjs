// The real terminal (ADR-0068), in the app: the person's shell in a view of its own, where the Terminal tab's hole is. Its environment,
// its keys, a paste, a flood, an input method, wide characters, kiso's page loading again, ⌘W and ⌘J, the question before closing and
// before quitting, and what is left after: nothing of the terminal's own. Opens a window: run it on a machine nobody is using (CI's
// Desktop job, on this build and on the packed app).
import { execFileSync } from "node:child_process";
import { checker, fromMenu, scratch, says, sleep, start, waitUntil } from "./lib.mjs";

const { check, verdict } = checker("terminal");
const DECOY = "npm_decoy_auth_0123456789abcdef";
const app = await start({ home: scratch("terminal"), workspace: scratch("terminal-work"), script: [says("Seen.")], env: { "npm_config_//registry.npmjs.org/:_authToken": DECOY } });

const TERMS = `electron.webContents.getAllWebContents().filter((w) => w.getURL().startsWith("kiso-term://app/"))`;
const inTerm = (expr) => app.main(`(async () => { const w = ${TERMS}.at(-1); return w === undefined ? null : (${expr}); })()`);
const screen = async () => (await inTerm(`w.executeJavaScript("document.querySelector('.xterm-rows')?.innerText ?? ''")`)) ?? "";
const typed = (text) => inTerm(`(w.focus(), w.insertText(${JSON.stringify(text)}), 0)`);
const key = (keyCode, modifiers = []) => inTerm(`(w.focus(), w.sendInputEvent({ type: "keyDown", keyCode: ${JSON.stringify(keyCode)}, modifiers: ${JSON.stringify(modifiers)} }), w.sendInputEvent({ type: "keyUp", keyCode: ${JSON.stringify(keyCode)}, modifiers: ${JSON.stringify(modifiers)} }), 0)`);
const run = async (command) => (await typed(command), await key("Return"));
const shows = (re, ms = 8_000) => waitUntil(async () => re.test(await screen()), ms);
const asked = () => inTerm(`w.executeJavaScript("(() => { const q = document.getElementById('q'); return q.hidden ? null : q.querySelector('p').textContent; })()")`);
const answer = (yes) => inTerm(`w.executeJavaScript("document.querySelector('#q [data-answer=${yes ? "yes" : "no"}]').click(), 0")`);
const onTty = (tty) => execFileSync("/bin/ps", ["-t", tty.replace("/dev/", ""), "-o", "pid=,command="], { encoding: "utf8" }).trim();

await app.send("hello");
check(await waitUntil(async () => (await app.count("[data-act=workbench]")) === 1, 30_000), "a conversation with its Workbench");
await app.eval(`document.querySelector("[data-act=workbench]").click()`);
await sleep(500);
await fromMenu(app, "term");
check(await waitUntil(async () => (await app.main(`${TERMS}.length`)) === 1, 15_000) && (await shows(/\S/, 15_000)), "the menu's Terminal opens a shell in a view of its own");
const prefs = await inTerm(`w.getLastWebPreferences()`);
check(prefs.sandbox && prefs.contextIsolation && !prefs.nodeIntegration && /terminal\/preload\.cjs$/.test(prefs.preload ?? ""), "its view is sandboxed and isolated, with the terminal's own preload");
check((await inTerm(`w.executeJavaScript("[typeof window.kisoTerm, typeof window.kisoBrowser, typeof require].join()")`)) === "object,undefined,undefined", "its page has its own door and nothing else");
check((await inTerm(`w.executeJavaScript("fetch('https://example.com/').then(() => 'reached', () => 'refused')")`)) === "refused", "and no network");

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
await run("od -c");
await sleep(400);
await inTerm(`(async () => { w.debugger.attach("1.3"); for (const text of ["zhong", "zhongwen"]) await w.debugger.sendCommand("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length }); return 0; })()`);
await sleep(400);
const composing = await screen();
await inTerm(`(async () => { await w.debugger.sendCommand("Input.insertText", { text: "\\u4e2d\\u6587" }); w.debugger.detach(); return 0; })()`);
await key("Return");
await key("D", ["control"]);
check(!/z\s+h\s+o/.test(composing) && (await shows(/344\s+270\s+255\s+346\s+226\s+207\s+\\n/)), "composed text is sent once, when it is committed, and nothing while composing");
await run(`bash -c 'printf "\\344\\270\\255\\346\\226\\207abc"; IFS= read -rs -d R -p $(printf "\\033[6n") at; echo; echo "COL\${at#*;}"'`);
check(await shows(/COL8\b/), "two wide characters take two cells each: the cursor stands at column 8");

// a paste with no bracket: control characters out, and asked
await run("cat -v");
await sleep(400);
await app.main(`(electron.clipboard.writeText("echo P1\\u001b[31m\\u0003\\necho P2\\n"), 0)`);
await inTerm(`(w.paste(), 0)`);
check(await waitUntil(async () => /Paste 2 lines\? Each runs as a command\. 2 control characters were taken out\./.test((await asked()) ?? "")), "a paste of two lines into a program that did not ask for the bracket asks first, saying what was taken out");
await answer(false);
await sleep(400);
check(!/P1/.test(await screen()), "Cancel writes nothing");
await inTerm(`(w.paste(), 0)`);
await waitUntil(async () => (await asked()) !== null);
await answer(true);
check((await shows(/echo P1\[31m\s*\necho P1\[31m/)) && !/\^\[|\^C/.test(await screen()), "Paste writes the lines without the control characters");
await key("C", ["control"]);
// at the shell's prompt the paste is bracketed: no question, nothing run
await app.main(`(electron.clipboard.writeText("echo B1\\necho B2"), 0)`);
await inTerm(`(w.paste(), 0)`);
await sleep(600);
check((await asked()) === null && (await shows(/echo B2/)) && !/^B1$/m.test(await screen()), "at the prompt a paste is bracketed: not asked, and not run");
await key("C", ["control"]);

// a flood: Ctrl-C answers within a second
await key("K", ["meta"]);
await run("yes");
await sleep(3_000);
await key("C", ["control"]);
const asked1 = Date.now();
await run("echo F$((1+1))");
check(await shows(/^F2$/m, 5_000), `after 3 s of yes, Ctrl-C and the prompt answer (${Date.now() - asked1} ms)`);
check(Date.now() - asked1 < 1_000 + 300, "within a second");
check((await app.main(`process.memoryUsage().rss`)) < 1.5e9, "and main did not fill its memory");

// ⌘K clears; ⌘J goes back to the composer
await key("K", ["meta"]);
check(await waitUntil(async () => !/F2|yes/.test(await screen())), "⌘K clears the screen and what scrolled away");
await key("J", ["meta"]);
check(await waitUntil(() => app.eval(`document.activeElement?.closest("[data-kind=composer]") !== null`)), "⌘J in the terminal goes back to the composer");

// kiso's page loads again: the same shell comes back in its tab
await run("export KEEP=k$((100+23))");
await app.main("(electron.webContents.getAllWebContents().find((w) => w.session === electron.session.defaultSession).reload(), 0)");
await app.attach();
await app.eval(`document.querySelector("[data-act=workbench]")?.click()`);
check(await waitUntil(async () => (await app.count(".ptab[data-what=term]")) === 1, 15_000), "after a reload of kiso's page the conversation's terminal has its tab again");
await app.eval(`document.querySelector(".ptab[data-what=term]")?.click()`);
await run("echo KEEP=$KEEP");
check((await shows(/KEEP=k123/)) && (await app.main(`${TERMS}.length`)) === 1, "with the same shell");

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

// quitting asks once, naming what runs; a nohup is the person's and lives on
await fromMenu(app, "term");
await waitUntil(async () => (await app.main(`${TERMS}.length`)) === 1, 15_000);
await shows(/\S/, 15_000);
await run("tty; sleep 301 & nohup sleep 302 >/dev/null 2>&1 & echo NOHUP $!; sleep 300");
await shows(/NOHUP \d+/);
const tty2 = /\/dev\/ttys\d+/.exec(await screen())?.[0] ?? "";
const nohup = Number(/NOHUP (\d+)/.exec(await screen())?.[1]);
await sleep(1_500);
await app.answer(1);
await app.quit(true);
await app.exited;
const said = JSON.stringify(await Promise.resolve(app.said()));
check(/A terminal is running sleep/.test(said), "quitting asked once, naming what runs in the terminal");
check(tty2 !== "" && onTty(tty2).split("\n").filter((l) => l !== "" && !/sleep 302/.test(l)).length === 0, `after quitting, nothing of the terminal's session is left (${tty2})`);
let lives = false;
try {
	lives = process.kill(nohup, 0);
	process.kill(nohup, "SIGKILL");
} catch {}
check(lives, "what the person started with nohup lives on");
verdict();
