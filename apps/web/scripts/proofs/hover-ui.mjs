// The Workbench's pills under a real pointer, in light and dark: "Show Kiso" of a page, a file and a picture opened large, and the start
// page's "Open page" and "Output". Each answers the pointer, its words stay 4.5 to 1 on it as it is drawn, and a dark pill keeps its colours.
import { writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { checker, launchApp, png, scratch, sleep, waitUntil } from "./lib.mjs";

const { check, verdict } = checker("hover-ui");
const dev = createServer((req, res) => res.writeHead(200, { "content-type": "text/html" }).end("<h1>a page</h1>"));
await new Promise((ok) => dev.listen(0, "127.0.0.1", ok));
const url = `http://localhost:${dev.address().port}/`;
const workspace = scratch("hv-ws");
writeFileSync(join(workspace, "README.md"), "# Title\n\nSome words.\n");
writeFileSync(join(workspace, "shot.png"), png(300, 200, [[183, 121, 31]]));
const app = await launchApp({ data: scratch("hv-data"), workspace, env: { KISO_WEB_MODE: "full-access", KISO_WEB_MIN_FG_MS: "0", KISO_WEB_SESSION: "hv" }, fauxScript: [
	{ events: [{ type: "tool_call_end", callId: "c1", name: "shell", input: { command: `echo "  Local:   ${url}"; sleep 90`, foregroundMs: 300 } }, { type: "stop", reason: "tool_use" }] },
	...["Done.", "Seen."].map((text) => ({ events: [{ type: "text_delta", text }, { type: "stop", reason: "end_turn" }] })),
] });
const q = (js) => app.evaluate(js);
const front = (sel) => `document.querySelector('.tabpane:not([style*="none"]) ${sel}')`;
const there = (el) => waitUntil(() => q(`${el} !== null`));
const openFile = async (name) => {
	await app.click("[data-act=tab-new]");
	await there(`document.querySelector('[data-menu=tab-new] [data-open=files]')`);
	await app.click("[data-menu=tab-new] [data-open=files]");
	await q(`(() => { const el = ${front("[data-field=files-filter]")}; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ${JSON.stringify(name)}); el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
	await there(front(`[data-found="${name}"]`));
	await q(`${front(`[data-found="${name}"]`)}.click()`);
	await there(front(`[data-path="${name}"]`));
};
const move = (at) => app.cdp("Input.dispatchMouseEvent", { type: "mouseMoved", ...at });
/** the button's look once nothing on it moves: its colours, and the lowest contrast of its words as drawn, its own opacity included */
const look = (el) => q(`(async () => {
	const el = ${el}, own = getComputedStyle(el);
	await new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok)));
	await Promise.all(el.getAnimations().map((a) => a.finished));
	const c = Object.assign(document.createElement("canvas"), { width: 1, height: 1 }).getContext("2d", { willReadFrequently: true });
	const over = (layers) => { c.clearRect(0, 0, 1, 1); for (const l of layers) { c.fillStyle = l; c.fillRect(0, 0, 1, 1); } return [...c.getImageData(0, 0, 1, 1).data].slice(0, 3); };
	const grounds = (s) => [s.backgroundColor, ...(s.backgroundImage === "none" ? [] : s.backgroundImage.match(/rgba?\\([^)]*\\)/g))];
	const under = [];
	for (let p = el.parentElement; p !== null; p = p.parentElement) under.unshift(getComputedStyle(p).backgroundColor);
	const base = over(["white", ...under]), a = Number(own.opacity);
	const drawn = (layers) => over(["rgb(" + base + ")", ...layers]).map((v, i) => v * a + base[i] * (1 - a));
	const lum = (rgb) => rgb.map((v) => (v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4).reduce((n, v, i) => n + v * [0.2126, 0.7152, 0.0722][i], 0);
	const [flat, ...stops] = grounds(own);
	const contrast = Math.min(...(stops.length > 0 ? stops : [flat]).map((g) => { const [x, y] = [lum(drawn([flat, g, own.color])), lum(drawn([flat, g]))]; return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); }));
	return { ground: stops.length > 0 ? stops.join(" ") : flat, words: own.color, opacity: own.opacity, contrast: Math.round(contrast * 100) / 100, hovered: el.matches(":hover") };
})()`);
const hover = async (name, el, dark) => {
	await there(el);
	for (const theme of ["light", "dark"]) {
		await app.cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }] });
		await move({ x: 2, y: 2 });
		await sleep(250);
		const rest = await look(el);
		await move(await q(`(() => { const r = ${el}.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`));
		await sleep(250);
		const on = await look(el);
		const kept = on.ground === rest.ground && on.words === rest.words;
		const answers = !kept || on.opacity !== rest.opacity;
		check(!rest.hovered && on.hovered && on.contrast >= 4.5 && answers && (kept || !dark), `${theme}, ${name}: ${on.contrast} to 1 under the pointer (${rest.contrast} at rest)${dark ? `, its colours ${kept ? "kept" : `${rest.ground} -> ${on.ground}`}` : ""}, ${answers ? "and it answers" : "but it does not answer"}`);
		await app.shot(`hover-${name.replace(/\W+/g, "-")}-${theme}`);
	}
};
await app.cdp("Emulation.setDeviceMetricsOverride", { width: 1400, height: 860, deviceScaleFactor: 2, mobile: false });
await q(`window.__kiso.send("start the dev server")`);
await waitUntil(async () => (await app.count("[data-kind=footer]")) > 0 && (await app.count("[data-field=task]")) === 1, 40_000);
await app.click("[data-act=workbench]");
await hover("Open page", front(".pill[data-local]"), true);
await hover("Output", front(".pill[data-task-output]"), false);
await q(`${front(".pill[data-local]")}.click()`);
await hover("page tab", front(".urlbar [data-act=show-model]"), true);
await openFile("README.md");
{
	// the Files tab's header: Show Kiso is a key with an eye and no words, like the tree's key beside it; it answers under the pointer
	const el = front(".fvh [data-act=show-model]");
	await there(el);
	await move({ x: 2, y: 2 });
	await sleep(250);
	const rest = await look(el);
	await move(await q(`(() => { const r = ${el}.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`));
	await sleep(250);
	const on = await look(el);
	check(!rest.hovered && on.hovered && on.ground !== rest.ground && (await q(`${el}.getAttribute("aria-label")`)) === "Show Kiso", `the file's header: Show Kiso is a named key that answers under the pointer (${rest.ground} -> ${on.ground})`);
}
await openFile("shot.png");
// a picture that was sent opens large
await there(front(".imgprev"));
await q(`${front("[data-act=show-model]")}.click()`);
await waitUntil(async () => (await app.count("[data-attachment=image] img")) === 1);
await app.click("[data-act=send]");
await there(`document.querySelector("[data-picture]")`);
await app.click("[data-picture]");
await hover("large picture", `document.querySelector("[data-act=lb-show]")`, false);
await app.close();
dev.close();
verdict();
