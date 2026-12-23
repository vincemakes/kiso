// A page of the model's in the Workbench (panels/KisoPage.tsx), in a browser with a stand-in for the desktop app's bridge: whole and
// at its own ratio in a pane of any size, the pointer where the action was, and on the veil a click or a key takes the page while the
// app's shortcuts, Escape and the wheel take nothing. The desktop app's proof browser-live drives the real view. Screenshots go
// outside the repository.
import { checker, launchApp, pageUrl, scratch, sleep, waitUntil } from "./lib.mjs";

const { check, verdict } = checker("kiso-page");
const STUB = `(() => {
	const heard = [];
	window.__calls = [];
	window.__emit = (e) => heard.forEach((f) => f(e));
	// for the pictures, a page drawn where the desktop app would lay its view, with its corners (tabs.ts rounds the view by 12)
	const FORM = '<body style="font:16px system-ui;margin:40px;background:#fff;color:#222"><h1>Order for Saturday</h1><p><label>Name<br><input value="Test Customer" style="font:inherit;width:90%;padding:10px"></label></p><p><label>Phone<br><input value="555 01" style="font:inherit;width:90%;padding:10px"></label></p><button style="font:inherit;padding:12px 24px">Place order</button></body>';
	const drawn = (c) => {
		const hole = document.querySelector(".kp-hole");
		let f = hole?.querySelector("iframe");
		if (hole && !f) (f = document.createElement("iframe"), f.srcdoc = FORM, hole.prepend(f));
		if (f) f.style.cssText = "position:absolute;left:0;top:0;border:0;border-radius:" + 12 * window.__width / c.rect.width + "px;transform-origin:0 0;width:" + window.__width + "px;height:800px;transform:scale(" + c.rect.width / window.__width + ")";
	};
	window.kisoBrowser = { listen: (f) => void heard.push(f), call: async (c) => (window.__calls.push(c), c.op === "bounds" && drawn(c), {}) };
})();`;
const app = await launchApp({ data: scratch("kp-data"), workspace: scratch("kp-ws"), env: { KISO_WEB_MODE: "full-access", KISO_WEB_SESSION: "kp" }, fauxScript: [{ events: [{ type: "text_delta", text: "I am filling in the form." }, { type: "stop", reason: "end_turn" }] }] });
await app.cdp("Page.enable", {});
await app.cdp("Page.addScriptToEvaluateOnNewDocument", { source: STUB });
await app.cdp("Page.navigate", { url: "about:blank" });
await app.cdp("Page.navigate", { url: pageUrl(app.host(), { session: "kp" }) });
await waitUntil(() => app.evaluate("window.__kiso !== undefined && window.kisoBrowser !== undefined"), 30_000);
await app.cdp("Emulation.setDeviceMetricsOverride", { width: 1600, height: 900, deviceScaleFactor: 1, mobile: false });
const q = app.evaluate;
check(await waitUntil(() => q(`window.__calls.some((c) => c.op === "models")`), 10_000), "from its start the page asks for the model's pages as they are");
await q(`window.__kiso.send("Try the order form.")`);
await waitUntil(() => q(`document.querySelector('[data-act="workbench"]') !== null`), 15_000);
await app.click('[data-act="workbench"]');
const model = (more) => q(`window.__width = ${more.width ?? 1280}, window.__emit(${JSON.stringify({ type: "model", tab: "tk1", work: "x/kp", url: "http://127.0.0.1:5173/order.html", title: "Order", holder: "agent", step: 2, width: 1280, pointer: { x: 640, y: 700, act: "type", name: "Phone" }, ...more })})`);
await model({});
check(await waitUntil(() => q(`document.querySelector('.ptab[data-what="kiso"]') !== null`), 10_000), "the page's tab comes in");
await app.click('.ptab[data-what="kiso"]');
await waitUntil(() => q(`document.querySelector('.kp-hole') !== null`), 10_000);

/** the pane's body at a size of its own, and what the hole, the bar and the pointer take of it */
const at = (w, h) => q(`(() => {
	const pane = document.querySelector(".kisopage");
	Object.assign(pane.style, { flex: "none", width: "${w}px", height: "${h}px" });
	return new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(() => {
		const r = (el) => el.getBoundingClientRect().toJSON();
		ok({ pane: r(pane), stage: r(document.querySelector(".kp-stage")), hole: r(document.querySelector(".kp-hole")), bar: r(document.querySelector(".kp-bar")), pointer: document.querySelector(".kp-pointer") && r(document.querySelector(".kp-pointer")) });
	})));
})()`);
for (const [w, h, width] of [[1500, 760, 1280], [600, 760, 390], [420, 760, 390], [600, 760, 1280]]) {
	await model({ width, pointer: { x: width / 2, y: 700, act: "type", name: "Phone" } });
	await sleep(100);
	const { stage, hole, bar, pointer } = await at(w, h);
	const fits = hole.width <= stage.width + 0.5 && bar.bottom <= stage.bottom + 0.5 && hole.top >= stage.top - 0.5;
	const ratio = Math.abs(hole.width / hole.height - width / 800) < 0.01;
	const full = Math.abs(hole.width - stage.width) < 1 || Math.abs(hole.height + (bar.bottom - hole.bottom) + 10 - stage.height) < 2;
	check(fits && ratio && full, `a ${width} page in a ${w} x ${h} pane: all 800 rows shown, at its ratio, as large as fits (hole ${Math.round(hole.width)} x ${Math.round(hole.height)}, stage ${Math.round(stage.width)} x ${Math.round(stage.height)})`);
	check(pointer !== null && Math.abs(pointer.top - (hole.top + (700 / 800) * hole.height)) < 1.5 && Math.abs(pointer.left - (hole.left + hole.width / 2)) < 1.5, `and the pointer stands where the action was (${pointer && Math.round(pointer.top - hole.top)} of ${Math.round(hole.height)})`);
}
// pictures: the pane as the Workbench lays it, beside the conversation and across the window
await q(`document.querySelector(".kisopage").removeAttribute("style")`);
for (const width of [1280, 390]) {
	// the stand-in's Phone field, at its middle: where the desktop app would point (browser-live holds the real pointer on the real field)
	await model({ width, pointer: { x: 40 + 0.45 * (width - 80), y: 212, act: "type", name: "Phone" } });
	await sleep(300);
	await app.shotBoth(`kiso-page-${width}`);
	await app.click('[data-act="panel-full"]');
	await sleep(600);
	await app.shotBoth(`kiso-page-${width}-full`);
	await app.click('[data-act="panel-full"]');
	await sleep(600);
}

// the veil's edge has the view's shape: the desktop app rounds every corner of the view by 12 (browser/tabs.ts)
const corners = await q(`(() => { const c = getComputedStyle(document.querySelector(".kp-veil")); return [c.borderTopLeftRadius, c.borderTopRightRadius, c.borderBottomRightRadius, c.borderBottomLeftRadius]; })()`);
check(corners.every((r) => r === "12px"), `the veil's edge is rounded like the view, at every corner (${corners.join(" ")})`);
/** a key or a press on the veil: whether it took the page, whether it reached the app's own listeners, and whether it was kept from the page */
const on = (make) => q(`(() => { const v = document.querySelector(".kp-veil"); v.focus(); const n = window.__calls.filter((c) => c.op === "take").length; const e = ${make}; let reached = false; const f = () => (reached = true); addEventListener(e.type, f); const kept = !v.dispatchEvent(e) && !reached; removeEventListener(e.type, f); return { took: window.__calls.filter((c) => c.op === "take").length > n, kept, reached }; })()`);
const key = (key, mods = {}) => on(`new KeyboardEvent("keydown", ${JSON.stringify({ key, bubbles: true, cancelable: true, ...mods })})`);
for (const [k, mods] of [["j", { metaKey: true }], ["k", { ctrlKey: true }], ["Escape", {}], ["Tab", {}], ["x", { altKey: true }]]) {
	const got = await key(k, mods);
	check(!got.took && got.reached, `${JSON.stringify(mods)} ${k} on the veil takes nothing and reaches the app (${JSON.stringify(got)})`);
}
const wheel = await on(`new WheelEvent("wheel", { deltaY: 300, bubbles: true, cancelable: true })`);
check(!wheel.took, "the wheel takes nothing");
const typed = await key("a");
check(typed.took && typed.kept && !typed.reached, `a key inside takes the page, and the page does not get it (${JSON.stringify(typed)})`);
const pressed = await on(`new PointerEvent("pointerdown", { bubbles: true, cancelable: true })`);
check(pressed.took && pressed.kept && !pressed.reached, "a press takes the page, and the page does not get it");
await model({ holder: "human" });
await sleep(100);
check((await app.count(".kp-veil")) === 0 && (await app.text('[data-act="give-back"]')) === "Return control", "the person's: no veil, and Return control");
await app.close();
verdict();
