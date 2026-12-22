// The window is one row of columns (the sidebar, the stream, the panel, the rail), at any width: measured at a wide, a middle and a
// narrow width, with the sidebar closed and open. The columns run in order (sidebar, stream, panel, rail) and no two overlap, none is
// laid over another (no positioning, no z-index), an open panel takes the rail's place (owner ruling 2026-11-02; the rail was 244 px beside it before)
// and the rail's key brings the rail back by closing the panel, the stream gives way first (to 240 px, panels/Edge.tsx) and then
// the panel takes its place at width 0 for the stream, and full screen does the same.
import { scratch, checker, launchApp, waitUntil, sleep } from "./lib.mjs";

const { check, verdict } = checker("layout-ui");
const app = await launchApp({ data: scratch("lay-data"), workspace: scratch("lay-ws"), env: { KISO_WEB_SESSION: "lay" }, fauxScript: [{ events: [{ type: "text_delta", text: "Hello." }, { type: "stop", reason: "end_turn" }] }] });
const q = (js) => app.evaluate(js);
await q(`window.__kiso.send("hi")`);
await waitUntil(async () => (await app.count("[data-kind=footer]")) > 0 && (await app.count("[data-kind=rail]")) === 1, 30_000);
await app.click("[data-act=workbench]");
await app.click("[data-open=changes]");
await waitUntil(async () => (await app.count("[data-kind=panel]")) === 1);
const COLUMNS = { side: ".side", chat: ".chat", panel: ".panel", rail: ".rail" };
const measure = () => q(`(() => { const out = {}; for (const [k, s] of Object.entries(${JSON.stringify(COLUMNS)})) { const el = document.querySelector(s); if (!el) continue; const r = el.getBoundingClientRect(), c = getComputedStyle(el), [ml, mr] = [parseFloat(c.marginLeft), parseFloat(c.marginRight)]; out[k] = { l: r.left - ml, r: r.right + mr, t: r.top, b: r.bottom, w: r.width + ml + mr, pos: c.position, z: c.zIndex }; } const m = document.querySelector('.main').getBoundingClientRect(); out.main = { l: m.left, r: m.right, w: m.width }; return JSON.stringify(out); })()`).then(JSON.parse);
const settle = async (width, sideOpen) => {
	await app.cdp("Emulation.setDeviceMetricsOverride", { width, height: 800, deviceScaleFactor: 1, mobile: false });
	if ((await q(`document.querySelector('.win').dataset.side`)) !== (sideOpen ? "1" : "0")) await app.click("[data-act=sidebar]");
	await sleep(1000);
	return measure();
};
const overlap = (a, b) => Math.min(a.r, b.r) - Math.max(a.l, b.l) > 1 && Math.min(a.b, b.b) - Math.max(a.t, b.t) > 1;
let configs = 0;
const problems = [];
for (const width of [1500, 1000, 700]) {
	for (const sideOpen of [false, true]) {
		const m = await settle(width, sideOpen);
		configs += 1;
		const here = `${width}px, sidebar ${sideOpen ? "open" : "closed"}`;
		if (width < 864) {
			if (m.main.w < width - 1 || (sideOpen && (m.side.pos !== "absolute" || m.side.w < 200))) problems.push(`${here}: narrow, the Work should be the whole window with the sidebar floating over it (Work ${m.main.w}, sidebar ${m.side.pos} ${m.side.w})`);
			continue;
		}
		const cols = Object.entries(m).filter(([k, v]) => k !== "main" && v.w > 0.5);
		for (const [i, [ka, a]] of cols.entries()) for (const [kb, b] of cols.slice(i + 1)) if (overlap(a, b)) problems.push(`${here}: ${ka} and ${kb} overlap`);
		const order = [...cols].sort((a, b) => a[1].l - b[1].l).map(([k]) => k).join();
		if (order !== ["side", "chat", "panel", "rail"].filter((k) => cols.some(([c]) => c === k)).join()) problems.push(`${here}: the columns run ${order}`);
		for (const [k, v] of cols) if (v.z !== "auto" || (v.pos !== "static" && v.pos !== "relative")) problems.push(`${here}: ${k} is ${v.pos} with z-index ${v.z}`);
		if (m.rail.w > 0.5) problems.push(`${here}: with a panel open the rail should give its place, it is ${m.rail.w} wide`);
		const room = m.main.w;
		if (room >= 640) {
			if (m.chat.w < 239 || m.panel.w < 239 || Math.abs(m.chat.w + m.panel.w - room) > 2) problems.push(`${here}: stream ${m.chat.w} and panel ${m.panel.w} in ${room}`);
		} else if (m.chat.w > 1 || Math.abs(m.panel.w - room) > 2) problems.push(`${here}: short of room (${room}) the panel should take the stream's place, got stream ${m.chat.w} panel ${m.panel.w}`);
	}
}
check(problems.length === 0, `${configs} layouts (3 widths, sidebar closed and open): no overlap, no positioning or z-index on a column, the panel in the rail's place, the stream down to 240 then the panel in its place${problems.length ? ` — ${problems.join("; ")}` : ""}`);
let m = await settle(1500, false);
check(m.chat.w >= 319 && Math.abs(m.chat.w - m.panel.w) < 2, "wide: the panel is half the Work, the stream the other half");
await app.shot("layout-wide");
await settle(1000, false);
await app.shot("layout-middle");
await settle(700, true);
await app.shot("layout-narrow");
await q("document.elementFromPoint(innerWidth - 10, 400).click()");
check(await waitUntil(async () => (await q("document.querySelector('.win').dataset.side")) === "0", 3000), "narrow: a tap on the veil beside the open sidebar closes it");
m = await settle(1500, false);
await app.click("[data-act=panel-full]");
await sleep(700);
m = await measure();
check(m.chat.w <= 1 && Math.abs(m.panel.w - m.main.w) < 2 && m.rail.w <= 1, "full screen: the panel takes the stream's place too, the rail still given way");
await app.click("[data-act=panel-full]");
await app.click("[data-act=rail]");
await sleep(800);
m = await measure();
check(Math.abs(m.rail.w - 268) < 1 && (await app.count("[data-kind=panel]")) === 0, "with a panel open, the rail's key closes the panel and the rail comes back at 268");
const depths = await q(`(() => { const cs = (s) => getComputedStyle(document.querySelector(s)), r = document.querySelector(".chat").getBoundingClientRect(); return [cs(".side").backgroundColor, cs(".rail").backgroundColor, cs(".win").backgroundColor, cs(".side-in").borderRightWidth, cs(".rail-in").borderLeftWidth, cs(".chat").backgroundColor, cs(".chat").borderRadius, r.top, innerHeight - r.bottom].join("|"); })()`);
check(depths === "rgba(0, 0, 0, 0)|rgba(0, 0, 0, 0)|rgb(233, 236, 241)|0px|0px|rgb(255, 255, 255)|12px|8|8", `two depths and no line between the columns: the sidebar and the rail stand on the window, the stream is a white sheet 8 px in from its edges (${depths})`);
await app.click("[data-act=workbench]"); // it kept its Changes tab
await sleep(800);
m = await measure();
check(m.rail.w <= 1 && (await app.count("[data-kind=panel]")) === 1, "opening a panel again takes the rail's place again");
await app.click("[data-act=panel-close]");
await sleep(800);
m = await measure();
check(Math.abs(m.rail.w - 268) < 1 && (await app.count("[data-kind=panel]")) === 0, "closing the panel gives the rail back");
// on the way: where each edge is at every frame, read after the frame is laid out, timed by the clock the motion is drawn by (the document's
// timeline: a script that runs late in one frame and early in the next does not make a step look large). The four move alike: a gentle start,
// no jump, one way, the end of the conversation in view, and the Workbench's cards at one width; a second press turns round where it is.
// Nothing moves with motion reduced
const press = (act, again = 0) => q(`(async () => { const r = (s) => document.querySelector(s)?.getBoundingClientRect(), key = () => document.querySelector("[data-act=${act}]").click(); const out = [], clock = () => document.timeline.currentTime, t0 = clock();
	const look = () => { const s = document.querySelector(".scroll"); out.push({ t: clock() - t0, left: r(".chat").left, right: r(".chat").right, text: r(".hdr-title").left, body: r(".pv-b")?.width ?? null, end: s.scrollHeight - s.scrollTop - s.clientHeight }); };
	look(); key(); let twice = ${again} === 0; while (out.at(-1).t < 700) { await new Promise((ok) => requestAnimationFrame(() => setTimeout(ok))); look(); if (!twice && out.at(-1).t > ${again}) (twice = true, key()); } return out; })()`);
const way = (out, k) => { const [a, b] = [out[0][k], out.at(-1)[k]], at = out.map((f) => (f[k] - a) / (b - a)); return { px: Math.round(b - a), late: out.find((f, i) => at[i] > 0.99).t, start: at[out.findIndex((f) => f.t > 20)], ok: at.every((x, i) => i === 0 || (x >= at[i - 1] - 0.001 && x - at[i - 1] <= 0.03 + (0.011 * (out[i].t - out[i - 1].t)))) }; };
await settle(1500, true);
for (const [act, edges] of [["sidebar", ["left", "text"]], ["rail", ["right"]], ["workbench", ["right"]], ["panel-full", ["right"]]]) {
	if (act === "panel-full") (await app.click("[data-act=workbench]"), await sleep(500));
	for (const which of ["", " back"]) {
		const out = await press(act);
		const ways = act === "panel-full" ? [] : edges.map((k) => way(out, k)); // the conversation gives its place and is then 0 wide: its edge is no single way
		const widths = new Set(out.map((f) => f.body).filter((w) => w !== null));
		const most = act === "panel-full" ? 3 : act === "workbench" ? 1 : 2;
		check(ways.every((w) => w.ok && w.start < 0.15 && w.late > 180 && w.late < 420) && out.every((f) => f.end <= 1) && widths.size <= most, `${act}${which}: gentle, one way, no jump (${ways.map((w) => `${w.px} px in ${Math.round(w.late)} ms`).join(", ")}), the end in view, the cards laid out ${widths.size} time(s)`);
	}
}
await app.click("[data-act=workbench]");
await sleep(500);
for (const act of ["sidebar", "workbench"]) {
	const k = act === "sidebar" ? "left" : "right";
	const out = await press(act, 110);
	const far = Math.max(...out.map((f) => Math.abs(f[k] - out[0][k])));
	check(Math.abs(out.at(-1)[k] - out[0][k]) < 1 && far > 5 && far < 480 && out.every((f, i) => i === 0 || Math.abs(f[k] - out[i - 1][k]) <= 15 + 5.5 * (f.t - out[i - 1].t)), `${act}, pressed again on the way: it turns round where it is (${Math.round(far)} px out) and comes back with no jump`);
}
await app.cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
for (const act of ["sidebar", "sidebar", "workbench", "workbench"]) {
	const out = await press(act);
	check(new Set(out.slice(1).map((f) => `${f.left} ${f.right} ${f.text}`)).size === 1, `motion reduced: ${act} is there at once`);
}
await app.cdp("Emulation.setEmulatedMedia", { features: [] });
await settle(700, false);
await app.click("[data-act=rail]");
await sleep(600);
m = await measure();
check(m.rail.pos === "absolute" && m.rail.w >= 200 && m.main.w >= 699, `narrow: the overview opens over the Work without moving it (${m.rail.pos} ${m.rail.w} px, Work ${m.main.w} px)`);
await q("document.elementFromPoint(10, 400).click()");
check(await waitUntil(async () => (await q("document.querySelector('.win').dataset.rail")) === "0", 3000), "narrow: a tap on the veil closes the overview");
await app.cdp("Emulation.clearDeviceMetricsOverride", {});
await app.close();
verdict();
