// The sidebar's pull request card: each state `gh` can give, in its words, its colour and its order; a row shows the most urgent one known and
// how many there are; the card opens on a resting pointer or the keyboard, and on a phone by a tap; a state not known says nothing.
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checker, clientFor, launchApp, scratch, sleep, waitUntil } from "./lib.mjs";
import { checksOf } from "../../dist/main/git.js";

const { check, verdict } = checker("pr-card");
const run = (conclusion) => ({ __typename: "CheckRun", status: conclusion === "" ? "IN_PROGRESS" : "COMPLETED", conclusion });
const [ok, bad, going] = [run("SUCCESS"), run("FAILURE"), run("")];
check(JSON.stringify(checksOf([ok, run("TIMED_OUT"), going, { state: "SUCCESS" }, { state: "PENDING" }, { state: "FAILURE" }])) === '{"total":6,"done":4,"failed":2}', "checks are counted whether they are runs or the older commit statuses; a timed-out one failed");

const W = "https://github.com/acme/widgets/pull";
const G = "https://github.com/acme/gadgets/pull";
const LONG = "Show the dates of an invoice the way people in each country read them, in the list, on the page and in the printed copy, without a year when it is this one";
const pr = (title, more = {}, checks = [ok, ok]) => ({ state: "OPEN", title, additions: 58, deletions: 20, statusCheckRollup: checks, isDraft: false, mergeable: "MERGEABLE", reviewDecision: "", ...more });
const PRS = {
	[`${W}/119`]: pr("Try another table library", { state: "CLOSED", mergeable: "UNKNOWN" }, [bad]),
	[`${W}/121`]: pr("Add the invoice list", { state: "MERGED", mergeable: "UNKNOWN", additions: 402, deletions: 17 }),
	[`${W}/126`]: pr("Sort invoices by due date", {}, []),
	[`${W}/127`]: pr("Export invoices as a file", { mergeable: "CONFLICTING" }, [ok, going]),
	[`${W}/128`]: pr(LONG, { mergeable: "CONFLICTING", additions: 1214, deletions: 331 }, [ok, bad, going, ok]),
	[`${W}/129`]: pr("Filter by customer", { mergeable: "UNKNOWN" }, [ok, ok, going, going]),
	[`${W}/130`]: pr("Print an invoice", { isDraft: true, mergeable: "CONFLICTING", deletions: 0 }, [ok, bad]),
	[`${W}/131`]: pr("Round the totals", { reviewDecision: "CHANGES_REQUESTED" }, [ok, going]),
	[`${W}/133`]: pr("Paid invoices in grey"),
	[`${W}/132`]: pr("Not sure yet", { mergeable: "UNKNOWN" }),
	[`${G}/9`]: pr("Send the reminder", { isDraft: true }),
};
const bin = scratch("prc-bin");
const log = join(bin, "asked.log");
const made = [119, 121, 126, 127, 128, 129, 130, 131];
writeFileSync(join(bin, "gh"), `#!/bin/sh\necho "$@" >> ${log}\ncase "$1 $2 $3" in\n"pr create --head") echo ${W}/$4 ;;\n${Object.entries(PRS).map(([url, p]) => `"pr view ${url}") cat <<'J'\n${JSON.stringify(p)}\nJ\n;;`).join("\n")}\n*) exit 1 ;;\nesac\n`);
chmodSync(join(bin, "gh"), 0o755);
const asked = (url) => (existsSync(log) ? readFileSync(log, "utf8").split("\n").filter((l) => l.startsWith(`pr view ${url} --json state`)).length : 0);
const stop = (reason) => ({ type: "stop", reason });
const say = { events: [{ type: "text_delta", text: "Done." }, stop("end_turn")] };
const script = [{ events: [...made.map((n) => ({ type: "tool_call_end", callId: `c${n}`, name: "shell", input: { command: `gh pr create --head ${n}` } })), stop("tool_use")] }, ...Array.from({ length: 10 }, () => say), { events: [{ type: "tool_call_end", callId: "long", name: "shell", input: { command: "sleep 30" } }, stop("tool_use")] }, say];
const app = await launchApp({ data: scratch("prc-data"), workspace: scratch("prc-ws"), fauxScript: script, env: { PATH: `${bin}:${process.env.PATH}`, KISO_WEB_SESSION: "all", KISO_WEB_MODE: "full-access" } });
const q = (js) => app.evaluate(js);
const size = (width, height, mobile = false) => app.cdp("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile });
const look = (value) => app.cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value }] });
const mouse = (x, y, type = "mouseMoved", more = {}) => app.cdp("Input.dispatchMouseEvent", { type, x, y, ...more });
const key = async (name, code, modifiers = 0) => { for (const type of ["keyDown", "keyUp"]) await app.cdp("Input.dispatchKeyEvent", { type, key: name, code: name, windowsVirtualKeyCode: code, modifiers }); };
const ico = (id) => `document.querySelector('.item[data-work="${id}"] .pr-ico')`;
const mid = (js) => q(`(() => { const r = ${js}.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`);
const rest = async (js) => mouse(...(await mid(js)));
const open = () => waitUntil(async () => (await app.count(".prcard a")) > 0 && (await q("getComputedStyle(document.querySelector('.prcard')).visibility")) === "visible");
const shut = () => waitUntil(async () => (await app.count(".prcard")) === 0);
// a capture tells the page, for a moment, of a pointer at half its place: off the card, which a slow machine then saw shut
const hear = (on) => q(`window.__deaf ??= (e) => e.stopImmediatePropagation(); for (const t of ["pointerover", "pointerout", "pointermove"]) ${on ? "remove" : "add"}EventListener(t, window.__deaf, true)`);
const shot = async (name) => (await hear(false), await app.shot(name), await rest("document.querySelector('.prcard > a')"), await hear(true));
const lines = () => q("[...document.querySelectorAll('.prcard > a')].map((a) => `${a.dataset.pr} ${a.dataset.kindOf}: ${a.querySelector('.prc-s > span').textContent}`).join('|')");
const inkOf = (js) => q(`(() => { const e = ${js}, probe = document.createElement('i'); document.body.append(probe); const c = getComputedStyle(e).color; const name = ['red', 'warn', 'link', 'green', 'violet', 'mute'].find((n) => ((probe.style.color = 'var(--' + n + ')'), getComputedStyle(probe).color === c)); probe.remove(); return name; })()`);

await size(1280, 860);
await q(`window.__kiso.send("open them")`);
await waitUntil(async () => (await app.count("[data-kind=footer]")) === 1, 30_000);
const host = app.host();
const link = (session, url) => fetch(`${host.origin}/desk/work-pr`, { method: "POST", headers: { authorization: `Bearer ${host.token}`, "content-type": "application/json" }, body: JSON.stringify({ session, pr: url }) });
const ONE = { conflict: `${W}/127`, running: `${W}/129`, ready: `${W}/126`, draft: `${W}/130`, merged: `${W}/121`, closed: `${W}/119`, changes: `${W}/131`, unknown: `${W}/132`, none: `${W}/404` };
for (const [id, url] of Object.entries(ONE)) {
	const s = clientFor(host).session(id);
	await s.run(`${id} work`);
	await waitUntil(async () => !(await s.state()).running, 10_000);
	if (id === "closed") await link(id, `${W}/133`);
	await link(id, url);
}
await link("draft", `${G}/9`);
if ((await q("document.querySelector('.win').dataset.side")) !== "1") await app.click("[data-act=sidebar]");
await waitUntil(async () => (await app.count("[data-act=folder-more]")) === 1, 20_000);
await app.click("[data-act=folder-more]");

// the rows
const states = () => q("JSON.stringify(Object.fromEntries([...document.querySelectorAll('.item[data-work]')].map((e) => [e.dataset.work, e.querySelector('.pr-ico')?.dataset.prState ?? null])))").then(JSON.parse);
const EACH = { conflict: "conflict", running: "running", ready: "ready", draft: "draft", merged: "merged", closed: "closed", changes: "changes", unknown: "unknown", none: "unknown" };
check(await waitUntil(async () => { const s = await states(); return Object.entries(EACH).every(([id, kind]) => s[id] === kind); }, 25_000), `a row says its pull request's state; one GitHub is not sure of, or gives no answer for, is unknown (${JSON.stringify(await states())})`);
const INK = { conflict: "warn", running: "link", ready: "green", draft: "mute", merged: "violet", closed: "red", changes: "warn", unknown: "mute" };
for (const [id, ink] of Object.entries(INK)) check((await inkOf(ico(id))) === ink, `${id} is drawn in --${ink}`);
check((await q(`${ico("all")}.textContent`)) === "8" && (await q(`${ico("draft")}.textContent`)) === "2" && (await q(`${ico("ready")}.textContent`)) === "", "the count stands beside the icon from two on");
await sleep(2500);
check(Object.keys(PRS).every((url) => asked(url) <= 1) && asked(`${W}/133`) === 0, "the sidebar asked for none twice, and not for an older one of a conversation that is not open");

// the card, by the pointer
await rest(".item[data-work=all] .tt".replace(/^(.*)$/, "document.querySelector('$1')"));
await sleep(500);
check((await app.count(".prcard")) === 0, "resting on the title does not open it");
await rest(ico("all"));
check(await open(), "resting on the icon does");
await waitUntil(async () => /128 failed/.test(await lines()), 15_000);
const FIVE = "128 failed: 1 of 4 checks failed · #128|127 conflict: Conflict · #127|131 changes: Changes requested · #131|129 running: Checks running, 2 of 4 · #129|126 ready: Ready · #126";
check((await lines()) === FIVE, `the open ones first, the most urgent on top, each in its words (${await lines()})`);
check((await app.text("[data-act=more-prs]")) === "Show 3 more", "five, then how many more");
check(await q("(() => { const c = document.querySelector('.prcard').getBoundingClientRect(), s = document.querySelector('.side').getBoundingClientRect(); return c.left >= s.right && c.top >= 0 && c.bottom <= innerHeight && c.right <= innerWidth && (document.querySelector('.prcard .prc-t').getBoundingClientRect().height <= 39); })()"), "it stands to the right of the sidebar, whole in the window; a long title takes two lines at most");
await rest("document.querySelector('.prcard > a')");
await sleep(600);
check((await app.count(".prcard")) === 1, "it stays while the pointer is on it");
await sleep(200);
await shot("pr-card-more");
const press = async (js) => { const [x, y] = await mid(js); for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) await mouse(x, y, type, type === "mouseMoved" ? {} : { button: "left", clickCount: 1 }); };
await press("document.querySelector('[data-act=more-prs]')");
check((await lines()) === `${FIVE}|130 draft: Draft · Checks failed · #130|121 merged: Merged · #121|119 closed: Closed · #119` && (await inkOf("document.querySelectorAll('.prcard > a')[5].querySelectorAll('.prc-s .prk')[1]")) === "red" && (await q("[...document.querySelectorAll('.prcard > a')].every((a) => getComputedStyle(a.querySelector('.ico')).color === getComputedStyle(a.querySelector('.prc-s .prk')).color)")), "then all of them: a draft is a draft first and says its failed check in red; the merged and the closed last; each icon in its words' colour");
await sleep(200);
await shot("pr-card-light");
const LOW = `(() => { const rgb = (c) => { const x = document.createElement('canvas').getContext('2d'); x.fillStyle = c; x.fillRect(0, 0, 1, 1); return [...x.getImageData(0, 0, 1, 1).data]; }; const lum = (c) => c.slice(0, 3).map((v) => (v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4).reduce((n, v, i) => n + v * [0.2126, 0.7152, 0.0722][i], 0); const bg = lum(rgb(getComputedStyle(document.querySelector('.prcard')).backgroundColor)); return [...document.querySelectorAll('.prcard :is(.prc-t, .prc-s, .prc-s .prk, .prc-s em)')].filter((e) => { const [a, b] = [lum(rgb(getComputedStyle(e).color)), bg].sort((x, y) => y - x); return (a + 0.05) / (b + 0.05) < 4.5; }).map((e) => e.textContent).join(); })()`;
const light = await q(LOW);
await look("dark");
await sleep(300);
await shot("pr-card-dark");
const dark = await q(LOW);
await look("light");
check(light === "" && dark === "", `its words read at 4.5 to 1 or more in light and in dark (${light} / ${dark})`);
await mouse(900, 700);
check(await shut(), "it shuts when the pointer leaves");
await rest(ico("draft"));
await open();
check(await waitUntil(async () => (await lines()) === "9 draft: Draft · gadgets #9|130 draft: Draft · Checks failed · widgets #130", 10_000), `with two repositories each line names its own (${await lines()})`);
await rest(ico("closed"));
check(await waitUntil(async () => (await lines()) === "133 ready: Ready · #133|119 closed: Closed · #119" && (await q(`${ico("closed")}.dataset.prState`)) === "ready", 10_000) && asked(`${W}/133`) === 1, "the card asks for its own; an open one it learns of takes the row's icon from a closed one");
await rest(ico("none"));
check(await waitUntil(async () => (await lines()) === "404 unknown: #404", 10_000), "one that gh has no answer for has its number, and no word of a state");
await mouse(900, 700);
await shut();

// a click opens the right one
await q("window.__opened = []; window.open = (url) => (window.__opened.push(url), null)");
await q(`${ico("all")}.click()`);
check((await q("window.__opened.join()")) === `${W}/128` && (await q("new URLSearchParams(location.hash.slice(1)).get('session') ?? 'all'")) === "all", "a click on the icon opens the one it shows");

// the keyboard
await mouse(900, 700);
await q(`document.querySelector('.item[data-work=ready]').focus()`);
await key("Tab", 9);
check((await q(`document.activeElement === ${ico("ready")}`)) && (await open()), "Tab from a row reaches its icon, and the card opens");
await key("Escape", 27);
check((await shut()) && (await q(`document.activeElement === ${ico("ready")}`)), "Esc shuts it, and the icon keeps the focus");
await q(`document.querySelector('.item[data-work=all]').focus()`);
await key("Tab", 9);
await open();
await key("ArrowDown", 40);
await key("ArrowDown", 40);
check((await q("document.activeElement.dataset.pr")) === "127" && (await q("document.activeElement.href")) === `${W}/127`, "the arrows walk its lines, each a link to its own pull request");
await sleep(200);
await app.shot("pr-card-keyboard");
await key("Escape", 27);
await sleep(300);
check((await app.count(".prcard")) === 0 && (await q(`document.activeElement === ${ico("all")}`)), "Esc in it goes back to the icon, and it stays shut");

// a run going on, the focus in the box, the card open by the pointer: Esc is the card's first, then the run's
const busy = () => app.count("[data-act=stop]");
await q(`window.__kiso.send("a long one"); document.querySelector("textarea").focus()`);
check(await waitUntil(async () => (await app.count(".step.running")) === 1, 10_000), "a run is going on");
await rest(ico("all"));
await open();
await q("window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', isComposing: true }))");
await sleep(200);
check((await app.count(".prcard")) === 1 && (await q("document.activeElement.tagName")) === "TEXTAREA", "the focus is in the box; an input method's own Esc leaves the card");
await key("Escape", 27);
check((await shut()) && (await busy()) === 1, "the first Esc shuts the card, and the run goes on");
await waitUntil(async () => (await q("document.querySelector('.item[data-work]').dataset.work")) === "all", 15_000);
await sleep(600);
check((await q("document.querySelector('.pr-ico:hover')?.closest('.item').dataset.work ?? 'all'")) !== "all" && (await app.count(".prcard")) === 0, "the list moves another icon under the still pointer: no card opens, to take the next Esc");
await key("Escape", 27);
check(await waitUntil(async () => (await busy()) === 0, 5000), "the second stops the run");
await mouse(900, 700);

// a phone: no hover, so the icon opens the card
await app.cdp("Emulation.setTouchEmulationEnabled", { enabled: true });
await size(390, 844, true);
await sleep(600);
if ((await q("document.querySelector('.win').dataset.side")) !== "1") await app.click("[data-act=sidebar]");
await sleep(500);
await q("window.__opened = []");
const [x, y] = await mid(ico("all"));
await app.cdp("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
await app.cdp("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
check((await open()) && (await q("window.__opened.length")) === 0 && (await q(`(() => { const c = document.querySelector('.prcard').getBoundingClientRect(), i = ${ico("all")}.getBoundingClientRect(); return i.height >= 44 && i.width >= 44 && c.left >= 0 && c.right <= innerWidth && [...document.querySelectorAll('.prcard > *')].every((e) => e.getBoundingClientRect().height >= 44); })()`)), "a tap on the icon opens the card and no page; everything in it takes a finger");
await sleep(400);
await app.shot("pr-card-phone");
await app.close();
verdict();
