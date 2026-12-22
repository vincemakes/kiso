// A phone (styles/phone.css, state/viewport.ts), at two sizes with touch emulated: what a finger presses is 44 px, every menu and dialog
// is wholly in sight, nothing scrolls sideways, the header and the composer stay put when a keyboard shortens the window, and a tap
// beside a menu presses nothing under it. With a mouse at the same width none of it applies. What no emulator has (the browser's bars, the notch, a
// real keyboard) is for a real phone.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { projectMemory } from "@vincemakes/kiso-code/policy";
import { scratch, checker, launchApp, waitUntil, sleep } from "./lib.mjs";

const { check, verdict } = checker("phone-ui");
const end = (reason) => ({ type: "stop", reason });
const wide = `A table:\n\n| File | Change | Reason |\n|---|---|---|\n| \`src/a-long-file-name-here.mjs\` | retry with backoff | ${"word ".repeat(20)}|\n\n\`\`\`\n${"x".repeat(200)}\n\`\`\`\n`;
const data = scratch("phone-data");
writeFileSync(join(data, "config.json"), JSON.stringify({ model: "a", models: Object.fromEntries(["a", "b"].map((k) => [k, { kind: "openai-compat", model: `vendor/${k}-model-with-quite-a-long-name-4.1-flash`, baseUrl: "http://127.0.0.1:9/v1", apiKeyEnv: "PHONE_KEY", effort: { levels: ["low", "medium", "high"], default: "high" } }])) }));
const workspace = scratch("phone-ws");
const { dir } = projectMemory(data, workspace);
mkdirSync(dir, { recursive: true });
for (const f of ["one", "two"]) writeFileSync(join(dir, `${f}.md`), `---\ntype: pointer\n---\nThe fact of ${f}.\n`);
const app = await launchApp({ data, workspace, env: { KISO_WEB_SESSION: "phone", KISO_WEB_MODE: "default", PHONE_KEY: "k" }, fauxScript: [{ events: [{ type: "text_delta", text: wide }, end("end_turn")] }, { events: [{ type: "tool_call_end", callId: "c", name: "shell", input: { command: "touch staged.txt" } }, end("tool_use")] }] });
const q = (js) => app.evaluate(js);
for (const [text, seen] of [["Look at it.", "[data-kind=reply-acts]"], ["Write it.", "[data-act=deny]"]]) await q(`void window.__kiso.send(${JSON.stringify(text)})`).then(() => waitUntil(async () => (await app.count(seen)) > 0, 15_000)).then(() => sleep(600));
const LIB = `window.P = { wait: (ms) => new Promise((r) => setTimeout(r, ms)),
	box: (s) => { const r = document.querySelector(s)?.getBoundingClientRect(); return r ? { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height } : null; },
	open: async (act, s) => { document.querySelector(act).click(); await P.wait(500); const b = P.box(s), v = visualViewport; return s + (b && b.w > 100 && b.l >= 0 && b.t >= v.offsetTop && b.r <= v.width && b.b <= v.offsetTop + v.height ? "" : " OUT " + JSON.stringify(b)); },
	keys: async (h, t) => { for (const [k, v] of [["height", h], ["offsetTop", t]]) Object.defineProperty(visualViewport, k, { get: () => v, configurable: true }); visualViewport.dispatchEvent(new Event("resize")); await P.wait(300); },
	away: async () => { document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })); document.body.click(); await P.wait(200); } }; true`;
let loads = 0;
const load = async (width, height, touch) => {
	await app.cdp("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile: touch });
	await app.cdp("Emulation.setTouchEmulationEnabled", { enabled: touch, maxTouchPoints: 5 });
	await app.cdp("Page.navigate", { url: `${app.host().origin}/?n=${++loads}#session=phone` });
	await waitUntil(async () => (await q(`window.P === undefined && document.querySelector("[data-act=deny]") !== null && document.querySelector("[data-act=model]") !== null`)) === true, 15_000);
	await sleep(800).then(() => q(LIB));
};
const tap = async (x, y) => { for (const type of ["mousePressed", "mouseReleased"]) await app.cdp("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 }); await sleep(300); };
for (const [width, height] of [[390, 844], [430, 932]]) {
	const at = `${width}x${height}`;
	await load(width, height, true);
	const small = await q(`["[data-act=allow]", "[data-act=deny]", ".sendb", "[data-act=sidebar]", "[data-act=workbench]", ".cpill.round"].filter((s) => { const b = P.box(s); return b === null || Math.min(b.w, b.h) < 44; }).concat(["[data-act=tier]", "[data-act=model]"].filter((s) => { const e = document.querySelector(s), r = e.getBoundingClientRect(), a = getComputedStyle(e, "::after"); return Math.min(r.width - parseFloat(a.left) - parseFloat(a.right), r.height - parseFloat(a.top) - parseFloat(a.bottom)) < 44; })).join()`); // the strip's chips are drawn small and take 44 px through ::after
	const apart = await q(`P.box("[data-act=deny]").l - P.box("[data-act=allow]").r`);
	check(small === "" && apart >= 12, `${at}: Allow, Deny, Stop, the header's keys, the chips are 44 px or more, Allow and Deny ${apart} px apart (${small})`);
	const fits = await q(`JSON.stringify([getComputedStyle(document.querySelector(".box textarea")).fontSize, getComputedStyle(document.querySelector(".racts")).opacity, document.documentElement.scrollWidth, document.querySelector(".scroll").scrollWidth, P.box(".comp").h < 130])`);
	check(fits === JSON.stringify(["16px", "1", width, width, true]), `${at}: the field's text is 16 px, a message's actions show without hover, nothing scrolls sideways, an empty box is one row (${fits})`);
	// the icons stay together; the square that takes the finger is larger than the button, and is really hit near its outer edges
	const row = await q(`(() => { const bs = [...document.querySelectorAll("[data-kind=reply-acts] .ab")], at = bs.map((b) => b.querySelector("svg").getBoundingClientRect()), hit = bs.map((b) => { const s = getComputedStyle(b, "::after"), r = b.getBoundingClientRect(); return { w: parseFloat(s.width), h: parseFloat(s.height), l: r.left + parseFloat(s.left), r: r.right - parseFloat(s.right), y: r.top + r.height / 2 }; }); const on = (x, i) => document.elementFromPoint(x, hit[i].y)?.closest(".ab") === bs[i]; return JSON.stringify({ n: bs.length, gap: at[1].left - at[0].right, edge: at[0].left - document.querySelector(".col").getBoundingClientRect().left, hits: hit.every((h) => h.w >= 44 && h.h >= 44), over: hit[0].r - hit[1].l, taken: on(hit[0].l + 2, 0) && on(hit[1].r - 2, 1) }); })()`).then(JSON.parse);
	check(row.n === 2 && row.gap <= 24 && Math.abs(row.edge) <= 1 && row.hits && row.over <= 8 && row.taken, `${at}: under a reply the icons sit together at the text's edge, each in a 44 px square of its own (${JSON.stringify(row)})`);
	await app.shot(`phone-${width}-approval`);
	const menus = [];
	for (const [act, menu] of [["[data-act=tier]", "[data-menu=tier]"], ["[data-act=model]", "[data-menu=model]"], [".cpill.round", ".cmenu"], ["[data-act=sidebar]", ".side"], ["[data-act=work-menu]", ".smenu"], ["[data-menu-act=delete]", ".dlg"]]) {
		menus.push(await q(`P.open(${JSON.stringify(act)}, ${JSON.stringify(menu)})`));
		await app.shot(`phone-${width}-${menus.length}`);
		if (!/side\]|delete/.test(act) && act !== "[data-act=work-menu]") await q("P.away()");
	}
	await q(`document.querySelector(".dlg-btns button").click(), P.wait(400)`); // Cancel, then the conversation from the list
	await q(`document.querySelector(".hlist [data-work=phone]").click(), P.wait(400)`);
	menus.push(await q(`P.open("[data-act=workbench]", ".rail")`), await q(`P.open("[data-env-row]", "[data-kind=env-menu]")`));
	await app.shot(`phone-${width}-overview`);
	check(menus.length === 8 && !menus.join().includes("OUT") && (await q(`getComputedStyle(document.querySelector(".brand")).display`)) === "none", `${at}: each menu, the list, the overview and a dialog are wholly in sight, and the sidebar has no logo (${menus.filter((m) => m.includes("OUT"))})`);
	const notes = await q(`P.away().then(() => P.open("[data-act=memory]", ".mem")).then((m) => [m, P.box(".mem").w, P.box(".mem").b, P.box(".mem-list").b <= P.box(".mem-note").t, document.querySelector(".mem-cols").scrollWidth <= P.box(".mem-cols").w].join())`);
	await app.shot(`phone-${width}-memory`);
	check(notes === `.mem,${width - 16},${height - 8},true,true`, `${at}: the memory notes are a sheet at the bottom, the list above the note (${notes})`);
	await load(width, height, true);
	await q(`P.open("[data-act=model]", "[data-menu=model]")`);
	const finger = (type, x, y) => app.cdp("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y }] });
	const sl = await q(`P.box(".sl")`);
	await finger("touchStart", sl.r - 14, sl.t - 7);
	await finger("touchMove", sl.l + 60, sl.t - 7);
	await finger("touchMove", sl.l + 20, sl.t - 7);
	await finger("touchEnd");
	await sleep(500);
	const slid = await q(`document.querySelector(".eff-n b").textContent`);
	await app.shot(`phone-${width}-effort`);
	await app.click("[data-act=models]");
	await sleep(300);
	const thin = await q(`[...document.querySelectorAll(".cmenu .cm-i")].filter((e) => e.getBoundingClientRect().height < 44).length`);
	await app.shot(`phone-${width}-models`);
	check(slid === "Low" && sl.w > width - 60 && thin === 0, `${at}: the effort's track is as wide as the sheet and takes a finger 7 px off it; the models' rows are 44 px (${slid}, ${sl.w})`);
	await q("P.away()");
	const deny = await q(`P.open("[data-act=tier]", "[data-menu=tier]").then(() => P.box("[data-act=allow]"))`);
	await tap(deny.l + 10, deny.t + 6);
	check((await q(`[document.querySelectorAll(".cmenu").length, document.querySelectorAll("[data-act=allow]:not(:disabled)").length].join()`)) === "0,1", `${at}: a tap beside an open menu, over Allow, closes the menu and allows nothing`);
	const keyed = [];
	for (const top of [0, 90]) keyed.push(await q(`P.keys(${height - 360}, ${top}).then(() => P.open("[data-act=tier]", "[data-menu=tier]")).then(async (m) => (await P.away(), !m.includes("OUT") && Math.abs(P.box(".hdr").t - ${top}) < 1 && P.box(".comp").b <= ${top + height - 360} && P.box(".comp").t > P.box(".hdr").b))`));
	await app.shot(`phone-${width}-keyboard`);
	check(keyed.join() === "true,true", `${at}: with a keyboard up, and the page slid under it, the header is at the top, the composer and a menu above the keys (${keyed})`);
	const panel = await q(`P.keys(${height}, 0).then(() => P.open("[data-act=workbench]", ".rail")).then(() => P.open("[data-act=sheet-files]", ".panel")).then((p) => p + "," + (P.box(".ptabs").l >= P.box("[data-act=sidebar]").r))`);
	// back three times (the panel, the sheet it was opened from, then the conversation) to the list, whose key opens Settings
	const settings = await q(`(async () => { for (let i = 0; i < 3; i++) document.querySelector("[data-act=sidebar]").click(), await P.wait(400); return P.open("[data-act=phone-settings]", ".setnav").then((p) => p + "," + document.querySelector(".settings").scrollWidth); })()`);
	await app.shot(`phone-${width}-settings-pages`);
	await app.click("[data-settings-page=models]");
	await sleep(300);
	await app.shot(`phone-${width}-settings-models`);
	await app.click("[data-act=sidebar]");
	await sleep(400);
	await app.click("[data-settings-page=general]");
	await sleep(300);
	await app.shot(`phone-${width}-settings`);
	check(panel === ".panel,true" && settings === `.setnav,${width}`, `${at}: the Workbench's tabs clear the sidebar's key, Settings does not scroll sideways (${panel} ${settings})`);
}
await load(390, 844, false);
const mouse = await q(`P.open("[data-act=tier]", "[data-menu=tier]").then(() => [getComputedStyle(document.querySelector(".cmenu")).position, getComputedStyle(document.querySelector(".racts")).opacity, P.box("[data-act=deny]").h, document.documentElement.style.getPropertyValue("--vvh")].join())`);
check(mouse === "absolute,0,30,", `a mouse at the same width: the menu hangs from its chip, the actions wait for hover, the sizes are the desktop's (${mouse})`);
await app.close();
verdict();
