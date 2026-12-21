// The first line, typed or sent while the page is still starting, is never lost. The docked box gives way to the home screen's once the Work
// has loaded: here the line goes in within the very frame that swaps them (red before 2026-12-21: the new box came up empty, the line in
// neither). And a Send held for the settings outlasts a stream that is slow to open: Send is off by then, but this one was already given.
import { scratch, checker, launchApp, waitUntil } from "./lib.mjs";

const { check, verdict } = checker("first-send");
const says = { events: [{ type: "text_delta", text: "Here." }, { type: "stop", reason: "end_turn" }] };
const app = await launchApp({ data: scratch("fs-data"), workspace: scratch("fs-ws"), fauxScript: [says, says, says] });
const q = (js) => app.evaluate(js);
const seen = () => q("JSON.stringify({ box: document.querySelector('textarea')?.value, held: window.__kiso.view.held ?? null, note: document.querySelector('.cnote')?.textContent ?? null, link: window.__kiso.link().state.kind, turns: window.__kiso.state.turns.length, at: window.__at })");
/** a new Work's page whose matching requests wait until their time; `line`, sent or only typed, goes in at the swap's frame or at once */
const open = async (slow, line, send, atSwap) => {
	const { identifier } = (await app.cdp("Page.addScriptToEvaluateOnNewDocument", { source: `{ const go = window.fetch, frame = window.requestAnimationFrame.bind(window), slow = ${JSON.stringify(slow)};
		window.fetch = (u, o) => { const ms = slow.find(([part]) => String(u?.url ?? u).includes(part))?.[1] ?? 0; return new Promise((r) => setTimeout(r, Math.max(0, ms - performance.now()))).then(() => go(u, o)); };
		const put = () => { const el = document.querySelector("textarea"); if (window.__at || !el || !window.__kiso || (${atSwap} && !window.__kiso.loaded())) return; window.__at = { home: document.querySelectorAll("[data-kind=home]").length, link: window.__kiso.link().state.kind };
			Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(el, "${line}"); el.dispatchEvent(new Event("input", { bubbles: true })); if (${send}) setTimeout(() => document.querySelector("[data-act=send]").click(), ${atSwap} ? 0 : 50); };
		window.requestAnimationFrame = (f) => frame((t) => (f(t), put())); if (!${atSwap}) setInterval(put, 20); }` })) ?? {};
	await q("window.__old = 1, location.reload(), true");
	await waitUntil(() => q("window.__old === undefined && window.__at !== undefined").catch(() => false), 10_000);
	if (identifier) await app.cdp("Page.removeScriptToEvaluateOnNewDocument", { identifier });
};
const answered = () => waitUntil(async () => (await app.text("[data-kind=answer]")) === "Here.", 12_000);
await app.cdp("Page.enable");
await open([["/state", 600]], "typed early", false, true);
check((await waitUntil(async () => (await app.count("[data-kind=home]")) === 1)) && (await q("document.querySelector('textarea').value")) === "typed early" && (await q("window.__at.home")) === 0, `typed as the box moves to the home screen: the line moves with it ${await seen()}`);
await app.click("[data-act=send]");
check(await answered(), `and it is sent ${await seen()}`);
await open([["/desk/settings", 3500], ["/events", 5000]], "sent early", true, false);
check(await answered(), `sent before the settings, which come while the stream is still opening: it goes once the stream is up ${await seen()}`);
await app.close();
verdict();
