// The composer's menus (stream/Menu.tsx, stream/Effort.tsx) in a browser tab, with a real mouse and real keys: each opens 6 px from its own
// button, up, at the edge it lines up with; one press goes from one menu to another; the current
// choice is highlighted, each model has its channel, with one highlight for the mouse and the keys; a model that cannot run is refused; the effort follows the hand and is
// saved once, and goes back when the host refuses it. In light and in dark.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { scratch, checker, launchApp, waitUntil, sleep } from "./lib.mjs";

const { check, verdict } = checker("menus-ui");
const data = scratch("menus-data");
const levels = ["none", "low", "medium", "high", "max"];
const m = (model, more = {}) => ({ kind: "openai-compat", model, baseUrl: "http://127.0.0.1:9/v1", apiKeyEnv: "MENU_KEY", ...more });
const graded = { effort: { levels, default: "high" } };
writeFileSync(join(data, "config.json"), JSON.stringify({ model: "a-long-name", models: { a: m("alpha-1", graded), "a-long-name": m("alpha-1", graded), plain: m("beta-1"), twin: m("gamma-1", graded), cc: m("gamma-1", { ...graded, upstream: "https://api.commandcode.ai/provider/v1" }), z1: m("maker/zeta-1"), z2: m("maker/zeta-1", { contextWindow: 100000 }), open: m("epsilon-1", { effort: { levels: ["low", "high", "max"] } }), keyless: m("delta-1", { apiKeyEnv: "NO_SUCH_KEY", baseUrl: "http://127.0.0.1:8/v1" }) } }));
const app = await launchApp({ data, workspace: scratch("menus-ws"), env: { KISO_WEB_SESSION: "menus", KISO_WEB_MODE: "default", MENU_KEY: "k" }, fauxScript: [{ events: [{ type: "text_delta", text: "Done." }, { type: "stop", reason: "end_turn" }] }] });
const q = (js) => app.evaluate(js);
await app.cdp("Emulation.setDeviceMetricsOverride", { width: 1200, height: 860, deviceScaleFactor: 1, mobile: false });
const box = (s) => q(`(() => { const r = document.querySelector(${JSON.stringify(s)})?.getBoundingClientRect(); return r ? { l: r.left, t: r.top, r: r.right, b: r.bottom, x: r.left + r.width / 2, y: r.top + r.height / 2 } : null; })()`);
const mouse = (type, x, y) => app.cdp("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1 });
const press = async (s) => { const b = await box(s); await app.cdp("Input.dispatchMouseEvent", { type: "mouseMoved", x: b.x, y: b.y }); await mouse("mousePressed", b.x, b.y); await mouse("mouseReleased", b.x, b.y); await sleep(220); };
const CODE = { Enter: 13, " ": 32, Escape: 27, Tab: 9, End: 35, Home: 36, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40 };
const key = async (k, type) => { for (const t of type ? [type] : ["keyDown", "keyUp"]) await app.cdp("Input.dispatchKeyEvent", { type: t, key: k, code: k === " " ? "Space" : k, windowsVirtualKeyCode: CODE[k], ...(t === "keyDown" && (k === "Enter" || k === " ") ? { text: k === "Enter" ? "\r" : " " } : {}) }); await sleep(60); };
const open = () => q("[...document.querySelectorAll('.cmenu')].map((e) => e.dataset.menu).join()");
const lit = () => q("[...document.querySelectorAll('.cmenu [data-lit]')].map((e) => e.querySelector('b').textContent).join()");
const on = () => q("document.activeElement?.dataset.act ?? document.activeElement?.tagName");
const pill = () => q("document.querySelector('[data-act=model]').textContent");
const effort = () => app.text(".eff-n");
// what the page asks the host to save, counted, and refused when told to
await q(`(() => { const real = window.fetch; window.__saves = []; window.fetch = (u, o) => { if (String(u).includes("/desk/settings") && o?.method === "POST") { window.__saves.push(JSON.parse(o.body)); if (window.__refuse) return Promise.resolve(new Response(JSON.stringify({ message: "not now" }), { status: 409 })); } return real(u, o); }; })()`);
const saves = () => q("JSON.stringify(window.__saves.splice(0).map(({ session, ...p }) => p))");
await waitUntil(async () => (await app.count("[data-act=model]:not(:disabled)")) === 1 && (await app.count("[data-act=folder]")) === 1, 20_000);

const places = async (acts, home) => {
	const wrong = [];
	for (const theme of ["light", "dark"]) {
		await app.cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }] });
		for (const act of acts) {
			await press(`[data-act=${act}]`); // the one before is still open: one press goes over to this one
			const [b, c, sheet] = [await box(`[data-act=${act}]`), await box(".cmenu"), await box(".chat")];
			const gap = b.t - c.b;
			const edge = act === "model" || act === "tier" ? c.r - b.r : c.l - b.l; // the tier and the model are at the right end of the line (owner 2026-12-18)
			const filled = await q(`(() => { const e = document.querySelector("[data-act=${act}]"); return e.ariaExpanded === "true" && getComputedStyle(e).backgroundColor !== "rgba(0, 0, 0, 0)"; })()`);
			const seen = await q(`document.elementFromPoint(${c.x}, ${c.t + 8})?.closest(".cmenu") !== null && document.elementFromPoint(${c.x}, ${c.b - 8})?.closest(".cmenu") !== null`);
			if ((await open()) !== act || Math.abs(gap - 6) > 0.6 || Math.abs(edge) > 0.6 || !filled || !seen || c.r > sheet.r) wrong.push(`${theme} ${act}: open ${await open()}, gap ${gap}, edge ${edge}, filled ${filled}, in front ${seen}`);
			await app.shot(`menu-${home ? "home" : "talk"}-${act}-${theme}`);
			if (act !== "model") continue;
			await press("[data-act=models]");
			const list = await box(".cmenu");
			if ((await app.count(".cmenu .cm-i")) !== 8 || Math.abs(b.t - list.b - 6) > 0.6 || Math.abs(list.r - b.r) > 0.6) wrong.push(`${theme} models: ${JSON.stringify([b, list])}`);
		}
		await press(`[data-act=${acts.at(-1)}]`);
		if ((await open()) !== "") wrong.push(`${theme}: a second press leaves ${await open()} open`);
	}
	check(wrong.length === 0, `${home ? "home" : "a conversation"}: each menu opens 6 px above its own button, the list of models too, in front, lined up with it; its button is filled; one press goes to the next; a second press closes, in light and dark (${wrong.join("; ")})`);
};
await places(["add", "model", "folder", "tier"], true);
await press("[data-act=add]");
check((await q("[...document.querySelectorAll('[data-menu=add] .cm-i')].map((e) => e.textContent).join()")) === "Add files,Add folder\u2026,Mention a file@" && (await q("document.querySelector('.box input[type=file]').accept")) === "", "plus: three rows, one picker for pictures and files, no limits said");
await press("[data-act=add]");
// no room above: they open down
const rise = (px) => q(`document.querySelector(".comp").style.transform = ${JSON.stringify(px === 0 ? "" : `translateY(${px}px)`)}`);
const turned = [];
for (const act of ["add", "model", "folder", "tier"]) {
	await rise(0);
	await rise(30 - (await box(`[data-act=${act}]`)).t);
	await press(`[data-act=${act}]`);
	turned.push(Math.round((await box(".cmenu")).t - (await box(`[data-act=${act}]`)).b));
	await press(`[data-act=${act}]`);
}
await rise(0);
check(turned.join() === "6,6,6,6", `with no room above they open 6 px below (${turned})`);

// the keyboard, on the access level and the folder
await q("document.querySelector('[data-act=tier]').focus()");
await key("Enter");
check((await open()) === "tier" && (await lit()) === "Asks each time", `it opens with the current choice highlighted (${await lit()})`);
const walk = [];
for (const k of ["ArrowDown", "End", "ArrowDown", "ArrowUp", "Home"]) await key(k), walk.push(await lit());
check(walk.join() === "Edits allowed,Full access,Read-only,Full access,Read-only", `the arrows go round, Home and End go to the ends (${walk})`);
const row = await box("[data-tier=accept-edits]");
await app.cdp("Input.dispatchMouseEvent", { type: "mouseMoved", x: row.x, y: row.y });
await sleep(60);
const byMouse = await lit();
await key("ArrowDown");
check(byMouse === "Edits allowed" && (await lit()) === "Full access", `the mouse and the keys move one highlight (${byMouse}, then ${await lit()})`);
check((await q("getComputedStyle(document.querySelector('.cmenu')).outlineStyle + getComputedStyle(document.activeElement).outlineStyle")) === "nonenone", "and no focus ring stands round the menu or the row");
await key("Escape");
check((await open()) === "" && (await on()) === "tier" && (await app.text("[data-field=tier-pill]")) === "Asks each time", "Esc closes it, changes nothing and goes back to the button");
await key(" ");
await key("ArrowUp");
await key(" ");
check((await waitUntil(async () => (await app.text("[data-field=tier-pill]")) === "Read-only" && (await open()) === "", 5000, 50)) && (await on()) === "tier", "Space opens it and picks");
await key("ArrowDown");
await key("Tab");
check((await open()) === "" && (await on()) !== "tier", "an arrow opens it too, and Tab closes it and goes on");

// the effort: a drag, a click, the keys; each saved once
await saves();
await press("[data-act=model]");
check((await effort()) === "Highdefault" && (await q("getComputedStyle(document.querySelector('.eff-n b')).color === getComputedStyle(document.querySelector('.cmenu')).color")) && (await app.count(".sl u")) === 5, `the model's button opens its effort: the name in plain ink, its default said, one stop a level (${await effort()})`);
const track = await box(".sl");
const stop = (n) => track.l + 14 + (n * (track.r - track.l - 28)) / 4;
await mouse("mousePressed", stop(3), track.y);
for (const at of [2.6, 2.1, 1.4, 0.8, 0.2, 0.1]) await mouse("mouseMoved", stop(at), track.y + 70);
const stays = Math.abs((await box(".sl")).l - track.l) < 0.6;
const during = [await effort(), await pill(), await saves()];
await mouse("mouseReleased", stop(0.1), track.y);
await waitUntil(async () => (await q("window.__saves.length")) > 0, 3000, 50);
await sleep(300);
const thumb = await box(".sl s");
const once = await saves();
check(stays && during.join() === "No thinking,alpha-1no thinking,[]" && once === '[{"effort":"none"}]' && Math.abs(thumb.x - stop(0)) < 1 && (await effort()) === "No thinking", `a drag is followed, off the track too, with the card in its place; it is saved once when let go, and comes to rest on the nearest level (${during}; then ${once})`);
await mouse("mousePressed", stop(2.2), track.y), await mouse("mouseReleased", stop(2.2), track.y);
await sleep(300);
check((await saves()) === '[{"effort":"medium"}]' && (await effort()) === "Medium", "a click goes to the nearest level");
for (let n = 0; n < 3; n++) await key("ArrowRight", "keyDown");
const held = await saves();
await key("ArrowRight", "keyUp");
await sleep(300);
check(held === "[]" && (await saves()) === '[{"effort":"max"}]' && (await effort()) === "Max", "an arrow moves one level; held down it is saved once, when let go");
await q("window.__refuse = true");
await key("Home");
await waitUntil(async () => (await app.count("[data-kind=model-refused]")) === 1, 3000, 50);
await sleep(200);
check((await effort()) === "Max" && (await pill()) === "alpha-1max" && (await app.text("[data-kind=model-refused]")) === "not now", `refused, it goes back to the saved level and says why (${await effort()}: ${await app.text("[data-kind=model-refused]")})`);
await q("window.__refuse = false");
await saves();

// the models, in the card's place
await press("[data-act=models]");
const ends = await q("[...new Set([...document.querySelectorAll('.cmenu [data-profile] > small')].map((e) => Math.round(e.getBoundingClientRect().right)))].length");
check(ends === 1 && (await app.count("[data-profile=a-long-name][aria-checked=true]")) === 1 && (await app.count("[data-profile=a]")) === 0, "the channels end in one line, and of two that are the same the one in use is shown");
const said = await q("document.querySelector('[data-field=model-pill]').title");
const rows = await q("[...document.querySelectorAll('.cmenu [data-profile]')].map((e) => [...e.querySelectorAll('b, small')].map((x) => x.textContent).join(':') + (e.disabled ? ' off' : '')).join()");
check(rows === "alpha-1:127.0.0.1:9,beta-1:127.0.0.1:9,gamma-1:127.0.0.1:9,gamma-1:Command Code,zeta-1:z1 · 127.0.0.1:9,zeta-1:z2 · 127.0.0.1:9,epsilon-1:127.0.0.1:9,delta-1:127.0.0.1:8 · no key yet off" && (await lit()) === "alpha-1" && said === "alpha-1 · 127.0.0.1:9\nalpha-1", `the list: a model and its channel (what a forwarder forwards to); one row for two profiles that are the same; their names where they differ and read the same; the reason where one cannot run (${rows}; ${said})`);
await app.shot("menu-models");
await press("[data-profile=keyless]");
await key("End");
check((await saves()) === "[]" && (await open()) === "model" && (await lit()) === "epsilon-1", "one that cannot run is not picked by a press, and the keys pass it by");
await key("Escape");
check((await effort()) === "Max" && (await open()) === "model", "Esc goes back to the effort");
await key("Escape");
check((await open()) === "" && (await on()) === "model", "and a second Esc closes it");
await press("[data-act=model]"), await press("[data-act=models]"), await press("[data-profile=twin]");
check(await waitUntil(async () => (await app.text(".eff-m")) === "gamma-1 · 127.0.0.1:9" && (await open()) === "model", 5000, 50), "a model picked shows its own effort");
await press("[data-act=models]"), await press("[data-profile=plain]");
check((await waitUntil(async () => (await open()) === "", 5000, 50)) && (await pill()) === "beta-1", "one without levels closes the menu");
await press("[data-act=model]");
check((await lit()) === "beta-1", "and its button opens on the list");
// levels but no default stated, and none chosen yet
await press("[data-profile=open]");
await sleep(300);
const unset = () => q("JSON.stringify([document.querySelector('.eff-n')?.textContent, document.querySelector('[data-act=model]').textContent, document.querySelectorAll('.sl u').length, document.querySelectorAll('.sl :is(i, s)').length, document.querySelector('.sl')?.getAttribute('aria-valuenow') ?? null, document.querySelector('.sl')?.getAttribute('aria-valuetext') ?? null])");
await saves();
const none = [await unset()];
for (const theme of ["light", "dark"]) await app.cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }] }), await sleep(100), await app.shot(`menu-unset-${theme}`);
await key("ArrowLeft"), await key("ArrowDown");
none.push(await unset());
await key("Escape"), await press("[data-act=model]");
none.push(await unset());
check(none.every((x) => x === '["Default","epsilon-1",3,0,null,"Default"]') && (await saves()) === "[]", `a model with levels and no default, none chosen: the card says Default, with its stops and no thumb; left, down and Esc save nothing (${none[0]})`);
const track3 = await box(".sl");
await q("window.__refuse = true");
await mouse("mousePressed", track3.x, track3.y), await mouse("mouseReleased", track3.x, track3.y), await sleep(300);
const clicked = [await saves(), await effort()];
await q("window.__refuse = false");
check(clicked.join() === '[{"effort":"high"}],Default', `a click picks too, and refused, it is Default again (${clicked})`);
await key("ArrowRight");
await sleep(300);
const first = [await saves(), await effort()];
await key("Escape"), await press("[data-act=model]");
check(first.join() === '[{"effort":"low"}],Low' && (await app.count(".sl s")) === 1, `an arrow to the right picks its first level (${first})`);
await press("[data-act=models]"), await press("[data-profile=a]");
await waitUntil(async () => (await app.count(".eff")) === 1, 5000, 50);
await key("Escape");

await app.cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
await press("[data-act=tier]");
check((await q("getComputedStyle(document.querySelector('.cmenu')).animationName")) === "none", "with less motion asked for, a menu does not fade in");
await key("Escape");

await q(`void window.__kiso.send("Go on.")`);
await waitUntil(async () => (await app.count("[data-kind=footer]")) === 1, 20_000);
await sleep(400);
await places(["add", "model", "tier"], false);
await app.close();
verdict();
