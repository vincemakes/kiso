// A page the model hands to the person (a sign-in) comes to them (finding W2 of 2026-12-28, the owner's ruling): in the conversation on
// screen the right side opens by itself with that page's tab in front, once per hand-over, and the text being typed keeps the focus. In
// another conversation nothing jumps: the tab is in front when the person comes to it, and nothing opens. Nothing else opens by itself,
// and a reload gives no hand-over again. In a browser with a stand-in for the desktop app's bridge (as kiso-page does).
import { checker, launchApp, pageUrl, scratch, sleep, waitUntil } from "./lib.mjs";

const { check, verdict } = checker("hand-over");
const STUB = `(() => {
	const heard = [];
	window.__calls = [];
	window.__emit = (e) => heard.forEach((f) => f(e));
	window.kisoBrowser = { listen: (f) => void heard.push(f), call: async (c) => (window.__calls.push(c), {}) };
})();`;
const say = (text) => ({ events: [{ type: "text_delta", text }, { type: "stop", reason: "end_turn" }] });
const app = await launchApp({ data: scratch("ho-data"), workspace: scratch("ho-ws"), env: { KISO_WEB_MODE: "full-access", KISO_WEB_SESSION: "ho" }, fauxScript: [say("Signing in is yours."), say("Another one.")] });
await app.cdp("Page.enable", {});
await app.cdp("Page.addScriptToEvaluateOnNewDocument", { source: STUB });
const url = pageUrl(app.host(), { session: "ho" });
const load = async () => (await app.cdp("Page.navigate", { url: "about:blank" }), await app.cdp("Page.navigate", { url }));
await load();
await waitUntil(() => app.evaluate("window.__kiso !== undefined && window.kisoBrowser !== undefined"), 30_000);
await app.cdp("Emulation.setDeviceMetricsOverride", { width: 1500, height: 900, deviceScaleFactor: 1, mobile: false });
const q = app.evaluate;
const page = (more) => q(`window.__emit(${JSON.stringify({ type: "model", tab: "t00000000000000a1", work: "x/ho", url: "https://shop.example/login", title: "Sign in", holder: "agent", step: 1, width: 1280, pointer: null, named: [], handed: 0, ...more })})`);
const panel = () => q(`document.querySelector(".win")?.dataset.panel ?? null`);
const front = () => q(`document.querySelector(".ptab.on")?.dataset.what ?? null`);
await q(`window.__kiso.send("first")`);
await waitUntil(() => q(`document.querySelector('[data-kind=footer]') !== null`), 20_000);
await page({});
await sleep(300);
check((await panel()) === "closed", `a page of the model's comes in and opens nothing (${await panel()})`);
// the person types meanwhile
await q(`(() => { const t = document.querySelector("textarea"); t.focus(); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(t, "half a senten"); t.dispatchEvent(new Event("input", { bubbles: true })); t.setSelectionRange(13, 13); })()`);
await page({ holder: "human", handed: 1 });
check(await waitUntil(async () => (await panel()) !== "closed" && (await front()) === "kiso", 5_000), `handed over: the right side opens with the page's tab in front (${await panel()}, ${await front()})`);
const typing = () => q(`(() => { const t = document.activeElement; return t?.tagName === "TEXTAREA" ? [t.value, t.selectionStart] : [t?.tagName ?? null]; })()`);
check(JSON.stringify(await typing()) === JSON.stringify(["half a senten", 13]), `and what the person was typing keeps the focus and its place (${JSON.stringify(await typing())})`);
check(!(await q(`window.__calls.some((c) => c.op === "take" || c.op === "give")`)), "and nothing is taken or given back for them");
// the same hand-over heard again (another step, the person's own take, a reload of main's news): nothing opens again
await app.click('[data-act="workbench"]');
await waitUntil(async () => (await panel()) === "closed");
for (const more of [{ holder: "human", handed: 1, step: 2 }, { holder: "agent", handed: 1, step: 3 }, { holder: "transferring", handed: 1, step: 3 }]) await page(more);
await sleep(400);
check((await panel()) === "closed", `once per hand-over: the same one heard again, a return of control and a step open nothing (${await panel()})`);

// the person puts another tab in front and closes the right side
await app.click('[data-act="workbench"]');
await waitUntil(async () => (await panel()) !== "closed");
await app.click("[data-act=tab-new]");
await waitUntil(() => q(`document.querySelector("[data-menu=tab-new] [data-open=files]") !== null`));
await q(`document.querySelector("[data-menu=tab-new] [data-open=files]").click()`);
await waitUntil(async () => (await front()) === "files");
await app.click('[data-act="workbench"]');
await waitUntil(async () => (await panel()) === "closed");
// another conversation on screen: no jump, nothing opens
await app.click('[data-act="new"]');
await waitUntil(() => q(`document.querySelector("textarea") !== null && window.__kiso.state.turns.length === 0`), 10_000);
await q(`window.__kiso.send("second")`);
await waitUntil(() => q(`window.__kiso.state.turns.length === 1 && document.querySelector('[data-kind=footer]') !== null`), 20_000);
const second = await q(`window.__kiso.state.snapshot?.sessionId ?? ""`);
await page({ holder: "human", handed: 2, step: 4 });
await sleep(400);
check((await panel()) === "closed" && (await q(`window.__kiso.state.snapshot?.sessionId`)) === second, `handed over in another conversation: no jump, and nothing opens here (${await panel()})`);
await q(`[...document.querySelectorAll(".side .item")].find((e) => e.textContent.includes("first"))?.click()`);
await waitUntil(() => q(`window.__kiso.state.snapshot?.sessionId === "ho"`), 10_000);
await sleep(300);
check((await panel()) === "closed", `coming to it, the right side stays as it was (${await panel()})`);
await app.click('[data-act="workbench"]');
check(await waitUntil(async () => (await front()) === "kiso"), `and the page's tab is the one in front (${await front()})`);

// a reload hears every page again as it is: no hand-over is given twice
await load();
await waitUntil(() => app.evaluate("window.__kiso !== undefined && window.kisoBrowser !== undefined"), 30_000);
await waitUntil(() => q(`document.querySelector('[data-kind=footer]') !== null`), 20_000);
await page({ holder: "human", handed: 2, step: 4 });
await sleep(500);
check((await panel()) === "closed", `after a reload, a hand-over already given opens nothing (${await panel()})`);
await page({ holder: "human", handed: 3, step: 5 });
check(await waitUntil(async () => (await panel()) !== "closed" && (await front()) === "kiso", 5_000), "and the next one does");
await app.close();
verdict();
