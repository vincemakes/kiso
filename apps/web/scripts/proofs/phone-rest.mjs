// A phone's new conversation, Settings and a computer it cannot reach (apps/desktop/DESIGN.md, A phone), touch emulated. The new
// conversation's box stands at the foot and rides on the keyboard, its strip whole. Settings is one page: App's choices change in place, the
// rest are rows that open their page, back one step each. A host that stops answering for 30 s takes the list's place with when it last
// answered, the next try and Retry now; when it answers the rows come back. With a mouse Settings keeps its three pages.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { scratch, checker, launch, launchApp, waitUntil, sleep } from "./lib.mjs";

const { check, verdict } = checker("phone-rest");
const data = scratch("prest-data"), workspace = scratch("prest-ws");
writeFileSync(join(data, "config.json"), JSON.stringify({ model: "a", models: { a: { kind: "openai-compat", model: "vendor/a", baseUrl: "http://127.0.0.1:9/v1", apiKeyEnv: "PR_KEY" } } }));
const env = { KISO_WEB_MODE: "default", PR_KEY: "k" };
const fauxScript = [{ events: [{ type: "text_delta", text: "Done." }, { type: "stop", reason: "end_turn" }] }];
const app = await launchApp({ data, workspace, env, fauxScript });
let host = app.host();
const q = (js) => app.evaluate(js);
await q(`void window.__kiso.send("Look at it.")`).then(() => waitUntil(async () => (await app.count("[data-kind=reply-acts]")) > 0));
const load = async (touch) => {
	await app.cdp("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: touch });
	await app.cdp("Emulation.setTouchEmulationEnabled", { enabled: touch, maxTouchPoints: 5 });
	await app.cdp("Page.navigate", { url: `${app.host().origin}/?${touch}${Math.random()}` });
	await waitUntil(async () => (await q(`window.__kiso !== undefined && document.querySelectorAll(".hlist .item").length > 0`)) === true);
	await sleep(600).then(() => q(`window.P = { wait: (ms) => new Promise((r) => setTimeout(r, ms)), seen: (s) => { const e = document.querySelector(s); return e !== null && e.checkVisibility(); }, keys: async (h) => { Object.defineProperty(visualViewport, "height", { get: () => h, configurable: true }); visualViewport.dispatchEvent(new Event("resize")); await P.wait(300); } }; true`));
};
const tap = (s) => q(`(document.querySelector(${JSON.stringify(s)}).click(), P.wait(500))`);

await load(true);
await tap("[data-act=phone-new]");
const foot = await q(`(async () => { const r = []; for (const h of [844, 508]) { await P.keys(h); const c = document.querySelector("[data-kind=home] .comp").getBoundingClientRect(); r.push(Math.round(h - c.bottom) <= 16, document.querySelector("[data-kind=home] h1").getBoundingClientRect().bottom < c.top); } r.push([...document.querySelectorAll("[data-kind=home] .sline button")].map((b) => b.dataset.act).join("+"), document.querySelector("[data-kind=home] .sline [data-act=folder]").title); await P.keys(844); return r.join(); })()`);
check(foot === "true,true,true,true,folder+tier+model,The folder this Work runs in", `a new conversation: the box at the foot, on the keyboard when it is up, the question above it, the strip whole, the folder's label with no key (${foot})`);
await q("history.back(), P.wait(500)");

await tap("[data-act=phone-settings]");
const one = await q(`(async () => { const nav = document.querySelector(".setnav"); const on = nav.querySelector("[data-act=steps]").getAttribute("aria-checked"); nav.querySelector("[data-act=steps]").click(); await P.wait(200); return [P.seen(".setnav .settings"), [...nav.querySelectorAll("[data-settings-page]")].map((b) => b.dataset.settingsPage).join("+"), nav.querySelectorAll("[data-theme-choice]").length, nav.querySelector("[data-act=notify]") !== null, nav.querySelector("[data-act=steps]").getAttribute("aria-checked") !== on].join(); })()`);
await q(`document.querySelector(".setnav [data-act=steps]").click()`);
const ink = await q(`[".setnav .back", ".setnav .back svg"].map((e) => getComputedStyle(document.querySelector(e)).color).join(" / ")`);
check(ink.split(" / ")[0] === ink.split(" / ")[1], `the one page's back key draws its arrow in the key's ink (${ink})`);
check(one === "true,general+models+devices,3,true,true", `Settings is one page: the theme, each step and notifications change in place, Permissions, the model and Devices are rows that open (${one})`);
const steps = [];
for (const page of ["general", "models", "devices"]) {
	await tap(`.setnav [data-settings-page=${page}]`);
	steps.push(await q(`[history.state.kiso.page, P.seen(".main .settings"), document.querySelectorAll(".main .settings [data-act=steps]").length, [...document.querySelectorAll(".main .settings :is(h1, h2)")].map((h) => (h.firstChild?.nodeType === 3 ? h.firstChild.textContent : "")).filter(Boolean).join("/")].join()`));
	await q("history.back(), P.wait(500)"), steps.push(await q(`P.seen(".setnav .settings") + "," + history.state.kiso.page`));
}
await q("history.back(), P.wait(500)"), steps.push(await q("history.state.kiso.at"));
check(steps.join(" | ") === "general,true,0,Permissions | true, | models,true,0,Models/New conversations/Your models | true, | devices,true,0,Devices/Signed in | true, | list", `each row opens its page, Permissions named once, none repeating the one page's choices; back gives the one page, then the list (${steps.join(" | ")})`);

// the computer stops answering: the list says so after 30 s, and comes back when it answers
process.kill(host.pid, "SIGKILL"), await new Promise((r) => (host.child.exitCode !== null ? r() : host.child.once("exit", r)));
await sleep(2500), await q(`Date.now = ((now) => () => now() + 31_000)(Date.now)`);
const down = await waitUntil(() => q(`P.seen("[data-kind=phone-down] [data-act=retry-now]")`), 4_000);
const said = await q(`[document.querySelector("[data-kind=phone-down]").innerText.replace(/\\s+/g, " "), P.seen(".hlist"), P.seen("[data-act=phone-new]"), document.querySelector("[data-kind=computer] .dot").classList.contains("on")].join()`);
check(down && /^Can't reach this computer Last answered \S+ ago \u00b7 (Trying again in \d+ s|Trying again\u2026) Retry now,false,false,false$/.test(said), `after 30 s the list's place says the computer does not answer, since when, the next try and Retry now; no rows, no box, the dot off (${said})`);
const held = await q(`new Promise((r) => { let gone = false; const o = new MutationObserver(() => (gone ||= !document.querySelector("[data-kind=phone-down]"))); o.observe(document.body, { childList: true, subtree: true }); document.querySelector("[data-kind=phone-down] [data-act=retry-now]").click(); setTimeout(() => (o.disconnect(), r(!gone && P.seen("[data-kind=phone-down]"))), 1500); })`);
check(held, "a try while it still does not answer keeps that screen, never the rows for a moment (a try between two of the reads above would find neither)");
host = await launch({ data, workspace, fauxScript, env: { ...env, KISO_WEB_PORT: String(host.port), KISO_WEB_TOKEN: host.token } });
await tap("[data-kind=phone-down] [data-act=retry-now]");
const up = await waitUntil(() => q(`!P.seen("[data-kind=phone-down]") && P.seen(".hlist .item") && document.querySelector("[data-kind=computer] .dot").classList.contains("on")`), 6_000);
check(up, "it answers: Retry now connects, the rows and the dot come back");

await load(false);
await tap("[data-act=settings]");
const mouse = await q(`[document.querySelectorAll(".setnav .settings").length, [...document.querySelectorAll(".setnav [data-settings-page]")].map((b) => b.className).join("+")].join()`);
check(mouse === "0,item on+item+item", `with a mouse Settings keeps its list of three pages (${mouse})`);
await app.closeTab();
await app.chrome.close();
host.child.kill("SIGTERM");
verdict();
