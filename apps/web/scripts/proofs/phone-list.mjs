// A phone's list (sidebar/PhoneList.tsx, state/phone.ts, styles/phone.css), touch emulated: the list is the first page, with what needs the
// person, what runs and the rest under Earlier; no logo and no word Kiso; the computer is a label and Settings a key; the keys float in glass,
// solid with reduced transparency. Back is the browser's, one step at a time, and keeps the list's place; a reload stays where it was; a link
// to a conversation has the list under it. With a mouse at the same width none of it applies. A real phone's back gesture is for a real phone.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { scratch, checker, launchApp, waitUntil, sleep } from "./lib.mjs";

const { check, verdict } = checker("phone-list");
const end = (reason) => ({ type: "stop", reason });
const data = scratch("plist-data");
writeFileSync(join(data, "config.json"), JSON.stringify({ model: "a", models: { a: { kind: "openai-compat", model: "vendor/a", baseUrl: "http://127.0.0.1:9/v1", apiKeyEnv: "PL_KEY" } } }));
const app = await launchApp({ data, workspace: scratch("plist-ws"), env: { KISO_WEB_SESSION: "done", KISO_WEB_MODE: "default", PL_KEY: "k" }, fauxScript: [{ events: [{ type: "text_delta", text: "Done." }, end("end_turn")] }, { events: [{ type: "tool_call_end", callId: "c", name: "shell", input: { command: "touch x" } }, end("tool_use")] }] });
const q = (js) => app.evaluate(js);
await q(`void window.__kiso.send("Look at it.")`).then(() => waitUntil(async () => (await app.count("[data-kind=reply-acts]")) > 0));
// many more rows, long and Chinese titles and a long folder name, laid into the history the page reads: only to see the list hold them
await app.cdp("Page.enable");
await app.cdp("Page.addScriptToEvaluateOnNewDocument", { source: `(() => { const real = window.fetch; window.fetch = async (u, o) => { const r = await real(u, o); if (!sessionStorage.getItem("many") || !String(u).startsWith("/desk/history")) return r; const b = await r.json(); const t = ["\u4fee\u590d\u767b\u5f55\u9875\u5728\u5f31\u7f51\u4e0b\u7684\u91cd\u8bd5\u903b\u8f91\uff0c\u5e76\u8865\u4e0a\u6d4b\u8bd5", "Move the settings page into its own tab and keep the old links working for everyone"]; return new Response(JSON.stringify({ ...b, works: [...b.works, ...Array.from({ length: 100 }, (_, i) => ({ id: "f" + i, key: "k" + (i % 20), folder: "a-very-long-folder-name-for-the-billing-service", title: t[i % 2], createdAt: 1, updatedAt: Date.now() - i * 9e6, events: 1, runs: 1, state: "idle" }))] })); }; })()` });
const P = `window.P = { wait: (ms) => new Promise((r) => setTimeout(r, ms)), box: (s) => { const r = document.querySelector(s)?.getBoundingClientRect(); return r ? { l: r.left, t: r.top, w: r.width, h: r.height, b: r.bottom } : null; }, seen: (s) => { const e = document.querySelector(s); return e !== null && getComputedStyle(e).visibility === "visible" && e.getBoundingClientRect().width > 0; }, back: async () => (history.back(), await P.wait(500)) }; true`;
const load = async (width, height, touch, hash = "") => {
	await app.cdp("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile: touch });
	await app.cdp("Emulation.setTouchEmulationEnabled", { enabled: touch, maxTouchPoints: 5 });
	await app.cdp("Page.navigate", { url: `${app.host().origin}/?w=${width}${touch}${Math.random()}${hash}` });
	await waitUntil(async () => (await q(`window.__kiso !== undefined && document.querySelectorAll(".hlist .item").length > 0`)) === true);
	await sleep(600).then(() => q(P));
};
const tap = (s) => q(`(document.querySelector(${JSON.stringify(s)}).click(), P.wait(500))`);
const at = () => q(`JSON.stringify([document.querySelector(".win").dataset.side, history.state?.kiso?.at ?? null, document.querySelector(".win").dataset.side === "0" ? document.querySelector(".hdr-title")?.textContent : ""])`);

await load(390, 844, true);
await q(`void window.__kiso.send("Write it.")`).then(() => waitUntil(async () => (await q(`document.querySelectorAll("[data-kind=phone-waiting] .item").length`)) === 1));
const first = await q(`JSON.stringify({ list: P.seen(".hlist") && !P.seen(".main") && P.box(".side").w === innerWidth, waiting: document.querySelector("[data-kind=phone-waiting] .sub").textContent, earlier: [...document.querySelectorAll(".hlist .ghead")].map((g) => g.textContent).join(), kiso: /kiso/i.test([...document.querySelectorAll(".ptop, .hlist .grp")].map((e) => e.textContent).join()), brand: P.seen(".brand"), label: document.querySelector("[data-kind=computer]").tagName, keys: ["[data-act=phone-settings]", "[data-act=phone-new]", "[data-act=side-menu]", ".hlist [data-act=work-menu]", ".hlist .item"].map((s) => Math.min(P.box(s).w, P.box(s).h) >= 44).join(), glass: getComputedStyle(document.querySelector(".gkey")).backdropFilter })`).then(JSON.parse);
check(first.list && first.waiting.startsWith("Waiting for your answer") && first.earlier === "Earlier" && !first.kiso && !first.brand && first.label === "SPAN" && first.keys === "true,true,true,true,true" && /blur/.test(first.glass), `the list is the first page: Needs you says it waits, the rest is under Earlier, no logo or Kiso, the computer is a label, the keys are 44 px and glass (${JSON.stringify(first)})`);
await app.shot("phone-list-390");
const grouping = await q(`(async () => { document.querySelector("[data-act=side-menu]").click(); await P.wait(400); const open = P.box(".smenu"); await P.back(); return [open !== null && open.b <= innerHeight, document.querySelector(".smenu:not(.prcard)") === null, P.seen(".hlist")].join(); })()`);
check(grouping === "true,true,true", `the ways to group open as a sheet in sight; back closes it and stays on the list (${grouping})`);
// Earlier is one list by time until the person picks; by folder, a row under its folder's heading says only when
const views = await q(`(async () => { const flat = [document.querySelectorAll(".hlist .fgrp").length, document.querySelector("[data-work=done] .sub").textContent.includes(" · ")]; document.querySelector("[data-act=side-menu]").click(); await P.wait(300); document.querySelector("[data-menu-act=by-folder]").click(); await P.wait(400); return JSON.stringify([...flat, document.querySelectorAll(".hlist .fgrp").length, document.querySelector(".fin [data-work=done] .sub").textContent.includes(" · ")]); })()`);
check(views === "[0,true,1,false]", `Earlier is one list by time on a phone that has chosen nothing, each row naming its folder; by folder a row says only when (${views})`);
// the strip under the box: drawn 34 px; each choice takes a finger's 44 px at its edges, never the box's, its + or send, nor a neighbour's
const strip = () => q(`(() => { const c = [...document.querySelectorAll(".comp")].find((e) => e.offsetParent !== null), s = c.querySelector(".sline"), b = c.querySelector(".box").getBoundingClientRect(), at = (x, y) => document.elementFromPoint(x, y); const h = Math.round((c.classList.contains("inline") ? c.getBoundingClientRect().bottom - b.bottom : s.getBoundingClientRect().height) * 10) / 10; const pills = [...s.querySelectorAll("button.cpill")].map((e) => { const r = e.getBoundingClientRect(), a = getComputedStyle(e, "::after"), x = r.left + r.width / 2, l = r.left + parseFloat(a.left) + 1, rt = r.right - parseFloat(a.right) - 1; return r.bottom - parseFloat(a.bottom) - (r.top + parseFloat(a.top)) >= 44 && rt - l >= 42 && [[x, b.bottom + 0.5], [x, r.bottom + 12], [l, r.top + 4], [rt, r.top + 4]].every(([x, y]) => at(x, y)?.closest("button") === e) && !at(x, b.bottom - 1)?.closest(".sline"); }); const own = [".box .cpill.round", ".box .sendb"].map((k) => { const e = c.querySelector(k), r = e.getBoundingClientRect(); return at(r.left + r.width / 2, r.bottom - 1)?.closest("button") === e; }); const sc = !c.classList.contains("inline") && document.querySelector(".scroll"), last = sc && [...sc.querySelectorAll(".col > *")].at(-1); if (sc) sc.scrollTop = 1e6; return JSON.stringify([h, pills.length > 1 && pills.every(Boolean), own.join(), last ? last.getBoundingClientRect().bottom <= c.getBoundingClientRect().top : "none"]); })()`);
const steps = [];
await tap("[data-kind=phone-waiting] .item"), steps.push(await at());
check(await q(`[".sidetoggle", "[data-act=workbench]"].map((s) => /blur/.test(getComputedStyle(document.querySelector(s)).backdropFilter) && P.box(s).w >= 44).join()`) === "true,true", "in a conversation the back key and the header's keys float in glass, 44 px");
await app.shot("phone-list-conversation");
const drawn = [await strip()];
// back with the focus in the composer, over a running conversation: what lay over it closes, the run goes on
const kept = [];
for (const s of ["[data-act=workbench]", "[data-act=tier]"]) kept.push(await q(`(async () => { document.querySelector(".box textarea").focus(); document.querySelector(${JSON.stringify(s)}).click(); await P.wait(400); const over = history.state.layer > 0; await P.back(); return over && document.querySelector("[data-act=allow]:not(:disabled)") !== null && window.__kiso.state.turns.at(-1).outcome !== "aborted" && !(history.state.layer > 0); })()`));
check(kept.join() === "true,true", `back over the sheet of what the run did and a menu, the focus in the box, closes them and does not stop the run (${kept})`);
// the title's capsule: the folder alone where there is no branch; a tap anywhere on the capsule renames it in place
const cap = await q(`(async () => { const sub = document.querySelector(".hcap [data-field=title-sub]").textContent; const b = P.box(".hcap [data-field=title-sub]"); document.elementFromPoint(b.l + 4, b.t + b.h / 2).closest("[data-field=title]").click(); await P.wait(200); const edit = document.querySelector(".hcap [data-field=title-input]") !== null; dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); document.querySelector(".hcap [data-field=title-input]")?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); await P.wait(200); return [/^kiso-web-plist-ws-[^ ]+$/.test(sub), edit, document.querySelector(".hcap [data-field=title]") !== null].join(); })()`);
check(cap === "true,true,true", `the capsule says the folder alone without a branch, and a tap anywhere on the capsule renames it in place (${cap})`);
check((await q(`[getComputedStyle(document.querySelector(".win")).backgroundImage.startsWith("radial-gradient"), getComputedStyle(document.querySelector(".chat")).backgroundImage, getComputedStyle(document.querySelector(".chat")).boxShadow].join()`)) === "true,none,none", "under the status bar, the conversation's own wash, drawn once from the screen's top: no flat band, no line at the conversation's top edge");
const even = await q(`(async () => { document.querySelector("[data-act=workbench]").click(); await P.wait(500); [...document.querySelectorAll(".rail button")].find((b) => b.textContent.trim() === "Files").click(); await P.wait(800); const r = document.querySelector(".tabpane > *").getBoundingClientRect(), d = [Math.round(r.left), Math.round(innerWidth - r.right)].join(); await P.back(); await P.back(); return d; })()`);
check(even === "10,10", `a panel on a phone is the whole window: its card stands as far from either edge (left, right: ${even})`);
// the sheet of what the run did: Context first; a panel opened from it goes back to it; Esc, a tap beside it and a pull down close it, each one step
const sheet = await q(`(async () => { const w = () => document.querySelector(".win").dataset, r = [], at = () => history.state.layer ?? 0, touch = (type, y, s = ".rail-h") => { const e = document.querySelector(s); e.dispatchEvent(new TouchEvent(type, { bubbles: true, [/end|cancel/.test(type) ? "changedTouches" : "touches"]: [new Touch({ identifier: 1, target: e, clientY: y })] })); }; const open = async () => (document.querySelector("[data-act=workbench]").click(), await P.wait(400)); await open(); r.push(w().rail, at(), [...document.querySelectorAll(".rail-b > section")].sort((a, b) => getComputedStyle(a).order - getComputedStyle(b).order)[0].dataset.section); document.querySelector("[data-act=sheet-files]").click(); await P.wait(400); r.push(w().panel !== "closed", at()); await P.back(); r.push(w().rail + w().panel, at()); for (const type of ["keydown", "keyup"]) dispatchEvent(new KeyboardEvent(type, { key: "Escape" })); await P.wait(400); r.push(w().rail, at()); await open(); document.querySelector(".win").click(); await P.wait(400); r.push(w().rail, at()); await open(); touch("touchstart", 100), touch("touchmove", 220), touch("touchend", 220); await P.wait(400); r.push(w().rail, at()); await open(); const k = P.box(".sidetoggle"); r.push(P.box(".rail-h").h, document.elementFromPoint(k.l + k.w / 2, k.t + k.h / 2).closest(".sidetoggle") === null); touch("touchstart", 100), touch("touchmove", 220), touch("touchcancel", 220); await P.wait(300); r.push(w().rail, document.querySelector(".rail").style.translate === ""); touch("touchstart", 300, ".rail-b"), touch("touchmove", 420, ".rail-b"), touch("touchend", 420, ".rail-b"); await P.wait(400); r.push(w().rail, at()); return r.join(); })()`);
check(sheet === "1,1,context,true,2,1closed,1,0,0,0,0,0,0,44,true,1,true,0,0", `the key opens one sheet, Context first, the back key under its veil; a panel opened from it, back gives the sheet; Esc, a tap beside it and a pull down from its 44 px hold or its top close it with its step; a pull the system takes puts it back (${sheet})`);
await tap("[data-act=workbench]"), steps.push(await q(`document.querySelector(".win").dataset.rail`));
await q("P.back()"), steps.push(await q(`document.querySelector(".win").dataset.rail`), await at());
await q("location.reload()"), await sleep(500), await waitUntil(async () => (await q(`window.__kiso !== undefined && document.querySelector(".hdr-title") !== null`)) === true), await q(P), steps.push(await at());
await q("P.back()"), steps.push(await at());
check(JSON.stringify(steps) === JSON.stringify([`["0","work","Write it."]`, "1", "0", `["0","work","Write it."]`, `["0","work","Write it."]`, `["1","list",""]`]), `back goes one step: the overview closes, then the conversation goes to the list; a reload stays in the conversation (${steps.join(" | ")})`);
// two quick backs, then forward twice: forward gives the conversation back and passes over the closed overview; no step does nothing
await tap("[data-kind=phone-waiting] .item"), await tap("[data-act=workbench]");
await q("history.back(), history.back(), P.wait(700)");
const quick = [await at()];
await q("history.forward(), P.wait(600)"), quick.push(await at());
await q("history.forward(), P.wait(600)"), quick.push(await at(), await q(`document.querySelector(".win").dataset.rail + "," + (history.state.layer > 0)`));
await q("P.back()"), quick.push(await at());
check(JSON.stringify(quick) === JSON.stringify([`["1","list",""]`, `["0","work","Write it."]`, `["0","work","Write it."]`, "0,false", `["1","list",""]`]), `two quick backs reach the list; forward gives the conversation back, passes over the closed overview, and one back is the list again (${quick.join(" | ")})`);
const settings = [];
for (const s of ["[data-act=phone-settings]", "[data-settings-page=general]"]) await tap(s), settings.push(await q("P.seen('.setnav') + ',' + P.seen('.main .settings') + ',' + history.state.kiso.page"));
for (let i = 0; i < 2; i++) await q("P.back()"), settings.push(await at());
await tap("[data-act=phone-new]"), settings.push(await q(`P.seen("[data-kind=home]") + "," + history.state.kiso.at`)), drawn.push(await strip());
check(JSON.stringify(drawn) === JSON.stringify([`[34,true,"true,true",true]`, `[34,true,"true,true","none"]`]), `the strip under the box is 34 px in a conversation and on a new one; each choice takes 44 px down and to the sides, not the box's taps, and the last line stays clear of the composer (${drawn.join(" | ")})`);
await q("P.back()"), settings.push(await at());
check(settings.join(" | ") === `true,false, | false,true,general | ["1","settings",""] | ["1","list",""] | true,work | ["1","list",""]`, `Settings' pages and a page of them are steps, and so is the box that opens a new conversation (${settings.join(" | ")})`);
// a link to a conversation: the list under it
await load(390, 844, true, "#session=done");
const link = [await at()];
await q("P.back()"), link.push(await at());
check(JSON.stringify(link) === JSON.stringify([`["0","work","Look at it."]`, `["1","list",""]`]), `a link opens its conversation with the list under it (${link.join(" | ")})`);
// many rows at 360: nothing sideways, the place in the list is kept across a conversation
await q(`sessionStorage.setItem("many", "1")`), await load(360, 740, true);
await waitUntil(async () => (await q(`document.querySelectorAll(".hlist .item").length`)) > 10);
const many = await q(`(async () => { const l = document.querySelector(".hlist"); l.scrollTop = l.scrollHeight; await P.wait(200); const was = l.scrollTop; document.querySelector("[data-kind=phone-waiting] .item").click(); await P.wait(500); await P.back(); return [document.documentElement.scrollWidth, l.scrollWidth <= l.clientWidth, l.scrollTop === was && was > 1000, [...document.querySelectorAll(".hlist .item")].every((e) => e.getBoundingClientRect().height >= 44)].join(); })()`);
await app.shot("phone-list-many-360");
check(many === "360,true,true,true", `100 rows with long and Chinese titles fit 360 px, rows stay 44 px, and the list's place is kept across a conversation (${many})`);
await q(`sessionStorage.removeItem("many")`);
await app.cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-transparency", value: "reduce" }] });
check((await q(`getComputedStyle(document.querySelector(".gkey")).backdropFilter`)) === "none", "with reduced transparency the keys are solid");
await app.cdp("Emulation.setEmulatedMedia", { features: [] });
await load(390, 844, false);
const mouse = await q(`JSON.stringify([document.querySelectorAll("[data-kind=phone-top]").length, document.querySelector(".win").dataset.side, document.querySelector(".sidetoggle").getAttribute("aria-label"), history.state])`);
check(mouse === `[0,"0","Show the sidebar",null]`, `a mouse at the same width: no list page, the sidebar's own key, nothing in the history (${mouse})`);
await app.close();
verdict();
