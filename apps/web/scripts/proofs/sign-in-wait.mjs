// While the model's page is the person's for a sign-in (the desktop app handed it over; the call waits for it, ADR-0069 Amendment 3), the
// conversation waits on the person as an approval does: its row says so (the amber dot, "Waiting for your answer") and the line of what
// runs now reads "Waiting for you to sign in", in its place and style. Back to the normal line the moment control is returned; a page the
// person took themselves (Take over, no sign-in) keeps the normal line. In a browser with a stand-in for the desktop app's bridge.
import { checker, launchApp, pageUrl, scratch, sleep, waitUntil } from "./lib.mjs";

const { check, verdict } = checker("sign-in-wait");
// A new conversation may be listed idle before its run opens: the host's list can be read between its creation and its run, before
// the page has its own state (App.tsx, ownState). So its states are judged from the first "running" on, with only that idle before
// it: never a row drawn without its state, and never idle or blank once it has run (main's Web run at 80906bff, 2027-01-02).
const drawn = (states) => {
	const first = states.findIndex((s) => s.startsWith("running|"));
	return first >= 0 && states.slice(0, first).every((s) => s === "idle|") && states.slice(first).every((s) => /^(running|waiting)\|dot (run|amber)/.test(s));
};
check(drawn(["idle|", "running|dot run", "waiting|dot amber"]) && !drawn([]) && !drawn(["idle|"]) && !drawn(["|", "running|dot run"]) && !drawn(["running|dot run", "idle|"]) && !drawn(["running|dot run", "|"]) && !drawn(["running|dot run", "running|"]), "the row's states are judged from its first run: idle only before it, no row without a state, none idle or blank after it");
const STUB = `(() => {
	const heard = [];
	window.__emit = (e) => heard.forEach((f) => f(e));
	window.kisoBrowser = { listen: (f) => void heard.push(f), call: async () => ({}) };
})();`;
const shell = { type: "tool_call_end", callId: "s1", name: "shell", input: { command: "sleep 40", foregroundMs: 45_000 } };
const app = await launchApp({ steps: "off", data: scratch("sw-data"), workspace: scratch("sw-ws"), env: { KISO_WEB_MODE: "full-access", KISO_WEB_MIN_FG_MS: "0", KISO_WEB_SESSION: "sw" }, fauxScript: [{ events: [shell, { type: "stop", reason: "tool_use" }] }, { events: [{ type: "text_delta", text: "Done." }, { type: "stop", reason: "end_turn" }] }] });
await app.cdp("Page.enable", {});
await app.cdp("Page.addScriptToEvaluateOnNewDocument", { source: STUB });
// a new document, so that the stand-in is there from its start
await app.cdp("Page.navigate", { url: "about:blank" });
await app.cdp("Page.navigate", { url: pageUrl(app.host(), { session: "sw" }) });
check(await waitUntil(() => app.evaluate("window.__kiso !== undefined && window.kisoBrowser !== undefined"), 30_000), "the page, with a stand-in for the desktop app's bridge");
await app.cdp("Emulation.setDeviceMetricsOverride", { width: 1500, height: 900, deviceScaleFactor: 1, mobile: false });
const q = app.evaluate;
const page = (more) => q(`window.__emit(${JSON.stringify({ type: "model", tab: "t00000000000000b1", work: "x/sw", url: "https://shop.example/login", title: "Sign in", holder: "agent", step: 1, width: 1280, pointer: null, named: [], handed: 0, ...more })})`);
const line = () => q(`document.querySelector("[data-kind=live]")?.textContent ?? null`);
const row = () => q(`(() => { const r = document.querySelector('[data-work="sw"]'); const d = r?.querySelector(".dot"); return [r?.dataset.state ?? null, d?.className ?? null, d?.title ?? null].join("|"); })()`);
// every state the row is drawn with, from its first: a row drawn without one would be a blank dot to the person
await q(`(() => { window.__states = []; const seen = () => { const r = document.querySelector('[data-work="sw"]'); const now = r === null ? null : (r.dataset.state ?? "") + "|" + (r.querySelector(".dot")?.className ?? ""); if (now !== null && window.__states.at(-1) !== now) window.__states.push(now); }; new MutationObserver(seen).observe(document.body, { subtree: true, childList: true, attributes: true }); return 0; })()`);
await q(`window.__kiso.send("Find my last order")`);
check(await waitUntil(async () => /^Running/.test((await line()) ?? ""), 20_000), `the shell runs: the line says so (${await line()})`);
// the row is there once the list has been read (its first read can take a while on a slow machine)
await waitUntil(async () => (await row()).startsWith("running|"), 15_000);
await page({});
await sleep(300);
const normal = await line();
check(/^Running/.test(normal ?? "") && (await row()).startsWith("running|"), `a page of the model's comes in: nothing changes (${normal}; ${await row()})`);

await page({ holder: "human", handed: 1, waits: true });
check(await waitUntil(async () => (await line()) === "Waiting for you to sign in", 5_000), `handed over for a sign-in, the call waiting: the line reads "Waiting for you to sign in" (${await line()})`);
check(await waitUntil(async () => (await row()) === "waiting|dot amber|Waiting for your answer", 5_000), `and the row is the approval's: the amber dot, "Waiting for your answer" (${await row()})`);
check(await q(`document.querySelector("[data-kind=live]")?.closest(".grp")?.classList.contains("quiet") === true`), "in the place and style of the line it replaces");

await page({ holder: "agent", handed: 1, waits: true, step: 2 });
check(await waitUntil(async () => /^Running/.test((await line()) ?? ""), 5_000), `control returned: the normal line at once (${await line()})`);
check(await waitUntil(async () => (await row()).startsWith("running|"), 5_000), `and the row runs again (${await row()})`);

await page({ holder: "human", handed: 1, step: 3 });
await sleep(600);
check(/^Running/.test((await line()) ?? "") && (await row()).startsWith("running|"), `the person took the page themselves (no sign-in): the normal line and row (${await line()}; ${await row()})`);

const states = await q("window.__states");
check(drawn(states), `the row was never drawn without its state, nor idle once it ran: ${states.join(" → ")}`);
await app.close();
verdict();
