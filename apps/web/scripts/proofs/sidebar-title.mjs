// finding #44: a sidebar row's title. Hover never narrows it; a cut one fades; the whole title shows beside the sidebar only while some of it is hidden.
import { checker, clientFor, launchApp, scratch, sleep, waitUntil } from "./lib.mjs";

const [{ check, verdict }, LONG] = [checker("sidebar-title"), "A very long conversation title that cannot possibly fit in one row of the sidebar"];
const say = { events: [{ type: "text_delta", text: "Ok." }, { type: "stop", reason: "end_turn" }] };
const app = await launchApp({ data: scratch("st44-data"), workspace: scratch("st44-ws"), env: { KISO_WEB_SESSION: "short" }, fauxScript: [say, say, say] });
for (const [id, line] of [["short", "Short one"], ["long", LONG], ["edge", "edge"]]) (await clientFor(app.host()).session(id).run(line), await sleep(900));
await waitUntil(async () => (await app.count(".item[data-work]")) === 3, 20_000);
const item = (id) => `document.querySelector('.item[data-work="${id}"]')`, read = (id) => app.evaluate(`(() => { const i = ${item(id)}, t = i.querySelector('.tt'), tip = document.querySelector('[data-kind=row-tip]'); return { text: t.textContent, w: t.clientWidth, cut: t.scrollWidth > t.clientWidth, end: getComputedStyle(t).textOverflow, mask: getComputedStyle(t).maskImage !== 'none', tip: tip?.textContent ?? null, beside: tip !== null && tip.getBoundingClientRect().left >= document.querySelector('.side').getBoundingClientRect().right, inside: tip === null || tip.getBoundingClientRect().right <= innerWidth }; })()`);
const hover = async (id, shot) => {
	const p = await app.evaluate(`(() => { const r = ${item(id)}.getBoundingClientRect(); return { x: r.left + 40, y: r.top + r.height / 2 }; })()`);
	await app.cdp("Input.dispatchMouseEvent", { type: "mouseMoved", x: 600, y: 5 });
	const rest = await read(id);
	shot !== undefined && (await app.shot(`44-${shot}-rest`));
	await app.cdp("Input.dispatchMouseEvent", { type: "mouseMoved", ...p }).then(() => sleep(300));
	return (shot !== undefined && (await app.shot(`44-${shot}-hover`)), [rest, await read(id)]);
};
// "edge": a title that fits the box but whose end runs under the ⋯ (letters added until it does)
await app.evaluate(`(() => { const i = ${item("edge")}, t = i.querySelector('.tt'), r = document.createRange(); i.querySelector('.dot')?.remove(); t.textContent = 'Fits'; for (;;) { r.selectNodeContents(t); if (r.getBoundingClientRect().right > i.getBoundingClientRect().right - 28) break; t.textContent += '.'; } })()`);
const [short, long, edge] = [await hover("short", "short"), await hover("long", "long"), await hover("edge")];
check(short.every((s) => !s.cut && !s.mask && s.tip === null) && short[0].w === short[1].w, `a title that fits: no fade, no tooltip, the same width on hover ${JSON.stringify(short)}`);
check(long.every((s) => s.cut && s.mask && s.end === "clip") && long[0].w === long[1].w && long[0].tip === null && long[1].tip === long[1].text && long[1].beside, `a cut one: faded, not narrowed on hover, its whole title right of the sidebar ${JSON.stringify(long)}`);
check(!edge[0].cut && !edge[0].mask && edge[1].mask && edge[1].tip?.startsWith("Fits") && edge[0].w === edge[1].w, `a title that fits but ends under the ⋯: faded and told on hover ${JSON.stringify(edge)}`);
for (const width of [800, 390]) {
	await app.cdp("Emulation.setDeviceMetricsOverride", { width, height: 760, deviceScaleFactor: 1, mobile: false }).then(() => sleep(500));
	if ((await app.count(".win[data-side='1']")) === 0) (await app.click(".sidetoggle"), await sleep(500));
	const [, drawer] = await hover("long", `drawer-${width}`);
	check(drawer.tip === drawer.text && drawer.inside && drawer.beside === (width === 800), `the drawer at ${width} px: the tooltip inside the window, ${width === 800 ? "beside the sidebar" : "under its row"} ${JSON.stringify(drawer)}`);
}
(await app.close(), verdict());
