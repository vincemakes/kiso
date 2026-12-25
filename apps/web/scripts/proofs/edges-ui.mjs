// The two edges a mouse drags (owner 2026-12-18): one narrowest width, 240, for the sidebar, the Workbench and the conversation; the
// sidebar is at most 400; the Workbench may take all but 240 of the conversation. A width dragged is kept across a reload and is what
// opening goes back to; a double click gives the default back; the keys move it too. No edge where the columns do not stand side by side.
import { scratch, checker, launchApp, waitUntil, sleep } from "./lib.mjs";

const { check, verdict } = checker("edges-ui");
const app = await launchApp({ data: scratch("edg-data"), workspace: scratch("edg-ws"), env: { KISO_WEB_SESSION: "edg" }, fauxScript: [{ events: [{ type: "text_delta", text: "Hello." }, { type: "stop", reason: "end_turn" }] }] });
const q = (js) => app.evaluate(js);
const size = async (width) => (await app.cdp("Emulation.setDeviceMetricsOverride", { width, height: 800, deviceScaleFactor: 1, mobile: false }), await sleep(700));
await size(1400);
await q(`window.__kiso.send("hi")`);
await waitUntil(async () => (await app.count("[data-kind=footer]")) > 0, 30_000);
if ((await q(`document.querySelector('.win').dataset.side`)) !== "1") await app.click("[data-act=sidebar]");
await app.click("[data-act=workbench]");
await waitUntil(async () => (await app.count(".bench[data-open]")) === 1);
await sleep(700);
const w = (sel) => q(`Math.round(document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect().width)`);
const mid = (sel) => q(`(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
const mouse = (type, x, y, extra = {}) => app.cdp("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1, ...extra });
/** Press on an edge, move by dx in steps, and read what the label says while held. */
const drag = async (edge, dx) => {
	const { x, y } = await mid(`[data-edge=${edge}]`);
	await mouse("mouseMoved", x, y, { buttons: 0 });
	await mouse("mousePressed", x, y);
	for (let i = 1; i <= 6; i++) await mouse("mouseMoved", x + (dx * i) / 6, y);
	const label = await q(`document.querySelector("[data-field=edge-width]")?.textContent ?? ""`);
	const moving = await q(`getComputedStyle(document.querySelector(".side")).transitionDuration`);
	await mouse("mouseReleased", x + dx, y);
	await sleep(400);
	return { label, moving };
};
const side0 = await w(".side"), bench0 = await w(".bench");
check(side0 === 248 && (await app.count("[data-edge=side]")) === 1 && (await app.count("[data-edge=bench]")) === 1, `both edges are there, the sidebar at its 248 (${side0})`);
// under the pointer, at rest and held, the edge looks as it does without it: only the pointer changes (owner, 2026-12-23)
const look = async (edge) => { const { x } = await mid(`[data-edge=${edge}]`); return (await app.cdp("Page.captureScreenshot", { format: "png", clip: { x: x - 10, y: 200, width: 20, height: 100, scale: 1 } })).data; };
for (const edge of ["side", "bench"]) {
	const { x } = await mid(`[data-edge=${edge}]`);
	await mouse("mouseMoved", 700, 250, { buttons: 0 }).then(() => sleep(500));
	const bare = await look(edge);
	await mouse("mouseMoved", x, 250, { buttons: 0 }).then(() => sleep(500));
	const over = (await look(edge)) === bare, shape = await q(`getComputedStyle(document.querySelector("[data-edge=${edge}]")).cursor`);
	await mouse("mousePressed", x, 250).then(() => sleep(300));
	const held = (await look(edge)) === bare;
	await mouse("mouseReleased", x, 250).then(() => sleep(300));
	check(over && held && shape === "col-resize", `${edge}: no line under the pointer (${over}) or while held (${held}); the pointer says it (${shape})`);
}
// the pointer turns over the whole gap between the two cards, and just inside each of them (owner, 2026-12-25): not only over the right one
const across = await q(`(() => { const l = document.querySelector(".work > .chat").getBoundingClientRect().right, r = document.querySelector(".bench").getBoundingClientRect().left; return [l - 6, l - 2, (l + r) / 2, r + 2, r + 6].map((x) => document.elementFromPoint(x, 300)?.closest("[data-edge=bench]") != null).join(); })()`);
check(across === "false,true,true,true,false", `the Workbench's edge is the gap and 3 px of the card on each side (${across})`);
const a = await drag("side", 60);
check((await w(".side")) === 308 && a.label === "308" && a.moving === "0s", `dragging the sidebar's edge 60 px: 308 wide, said while held, nothing eased behind the pointer (${a.label}, ${a.moving})`);
const b = await drag("side", 400);
check((await w(".side")) === 400 && b.label === "400 · widest", `past its widest it stops at 400 (${b.label})`);
const c = await drag("side", -400);
check((await w(".side")) === 240 && c.label === "240 · narrowest", `past its narrowest it stops at 240 (${c.label})`);
const d = await drag("bench", -1400);
const chat = await w(".work > .chat");
check(chat === 240 && d.label.endsWith("widest"), `the Workbench at its widest leaves the conversation 240 (${chat}, ${d.label})`);
await drag("bench", 1400);
check((await w(".bench")) === 240, `and at its narrowest it is 240 (${await w(".bench")})`);
await drag("bench", -160);
const kept = { side: await w(".side"), bench: await w(".bench") };
await app.click("[data-act=workbench]");
await sleep(700);
await app.click("[data-act=workbench]");
await sleep(900);
check((await w(".bench")) === kept.bench, `closed and opened again, the Workbench comes back to the width dragged (${kept.bench})`);
await q("location.reload()");
await waitUntil(async () => (await app.count("[data-kind=footer]")) > 0, 30_000);
await sleep(1200);
check((await w(".side")) === kept.side, `after a reload the sidebar keeps its width (${await w(".side")} of ${kept.side})`);
const s = await mid("[data-edge=side]");
await app.cdp("Input.dispatchMouseEvent", { type: "mousePressed", x: s.x, y: s.y, button: "left", buttons: 1, clickCount: 2 });
await app.cdp("Input.dispatchMouseEvent", { type: "mouseReleased", x: s.x, y: s.y, button: "left", buttons: 0, clickCount: 2 });
await sleep(700);
check((await w(".side")) === 248 && (await q(`localStorage.getItem("kiso.edge.side")`)) === null, `a double click gives the sidebar its 248 back (${await w(".side")})`);
await q(`document.querySelector("[data-edge=side]").focus()`);
await app.cdp("Input.dispatchKeyEvent", { type: "keyDown", key: "ArrowRight", code: "ArrowRight", windowsVirtualKeyCode: 39 });
await sleep(500);
check((await w(".side")) === 264 && (await q(`document.querySelector("[data-edge=side]").getAttribute("aria-valuenow")`)) === "264", `the arrow keys move it 16 px, and say so (${await w(".side")})`);
check((await q(`(() => { const s = getComputedStyle(document.querySelector("[data-edge=side]"), "::after"); return s.content !== "none" && s.backgroundColor !== "rgba(0, 0, 0, 0)"; })()`)) === true, "with the keyboard, which has no pointer, a line shows where it is");
await app.shot("edges");
await size(800);
check((await q(`[...document.querySelectorAll(".edge")].filter((e) => getComputedStyle(e).display !== "none").length`)) === 0, "under 864 px the columns do not stand side by side: no edge");
await app.close();
verdict();
