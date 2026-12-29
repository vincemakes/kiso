// Pictures on a run's line and finished files in the stream. Folded, a group's line shows its newest three pictures, older ones behind
// +N at their left, right after the chevron; a blank picture (a page not drawn yet) takes no place and is not counted, a sparse page is
// kept. Unfolded, each picture stays at its step and the thumbnails stand in one column, with a time or without. A file the run made,
// named in its words, is drawn right below the paragraph that names it while the run still goes on, in the quiet form and with every
// step shown: a video (landscape and portrait, side by side), a picture and a page, each at a fixed size and once per turn; the chips
// after the answer list only the rest. A reload draws the same; a file deleted since says so; at a phone's width nothing overflows.
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checker, launchApp, scratch, sleep, waitUntil } from "./lib.mjs";

const { check, verdict } = checker("stream-files");
const call = (callId, name, input) => ({ type: "tool_call_end", callId, name, input });
const say = (text) => ({ type: "text_delta", text });
const turn = (...events) => ({ events: [...events, { type: "stop", reason: events.at(-1)?.type === "text_delta" ? "end_turn" : "tool_use" }] });
const hold = (id, gate) => call(id, "shell", { command: `for i in $(seq 600); do [ -f ${gate} ] && break; sleep 0.1; done; echo on`, description: "Check the files", foregroundMs: 120_000 });
const shots = ["s1", "s2", "s3", "s4", "s5", "blank", "faint", "json"];
const workspace = scratch("sf-ws");
const app = await launchApp({ steps: "off", data: scratch("sf-data"), workspace, env: { KISO_WEB_MODE: "full-access", KISO_WEB_MIN_FG_MS: "0", KISO_WEB_SESSION: "sf" }, fauxScript: [
	turn(say("I'll look at the pages first."), ...shots.flatMap((s) => [call(`r-${s}`, "read_file", { path: `${s}.png` }), call(`l-${s}`, "list_dir", { path: "." })])),
	turn(say("Now the files."), call("mk", "shell", { command: "mkdir -p out && cp wide.webm out/demo.webm && cp tall.webm out/phone.webm && cp chart.png out/chart.png && echo out/demo.webm out/phone.webm out/chart.png" }), call("w1", "write_file", { path: "out/report.html", content: "<!doctype html><title>Quarterly report</title><h1>Q3</h1>" }), call("w2", "write_file", { path: "out/notes.md", content: "# Notes\n" }), call("w3", "write_file", { path: "out/extra.md", content: "# Extra\n" })),
	turn(say("The demo is out/demo.webm and the phone cut out/phone.webm.\n\nThe chart is out/chart.png and the page out/report.html.\n\n"), hold("h1", "go1")),
	turn(say("All done: out/report.html is ready, with out/notes.md beside it.")),
	turn(call("w4", "write_file", { path: "out/second.html", content: "<!doctype html><title>Second page</title>" })),
	turn(say("Here is out/second.html, next to out/report.html."), hold("h2", "go2")),
	turn(say("Done again.")),
] });
const q = (js) => app.evaluate(js);
// the fixtures, drawn in the page: five pictures, a blank one, a sparse page (a little grey text on white), a chart, two short videos
const made = await q(`(async () => {
	const draw = (w, h, paint) => { const c = Object.assign(document.createElement("canvas"), { width: w, height: h }); paint(c.getContext("2d"), w, h); return c; };
	const png = (c) => c.toDataURL("image/png").split(",")[1];
	const out = {};
	["#d9480f", "#2f9e44", "#1971c2", "#9c36b5", "#e67700"].forEach((fill, i) => (out["s" + (i + 1) + ".png"] = png(draw(1280, 800, (g, w, h) => { g.fillStyle = fill; g.fillRect(0, 0, w, h); g.fillStyle = "#fff"; g.fillRect(80, 80, 400, 240); }))));
	out["blank.png"] = png(draw(1280, 800, (g, w, h) => { g.fillStyle = "#fff"; g.fillRect(0, 0, w, h); }));
	const text = (fill, lines) => png(draw(1280, 800, (g, w, h) => { g.fillStyle = "#fff"; g.fillRect(0, 0, w, h); g.fillStyle = fill; g.font = "13px monospace"; lines.forEach((l, i) => g.fillText(l, 8, 18 + i * 16)); }));
	out["faint.png"] = text("#888", ['{"ok": true,', '  "items": []}']); // two lines of light grey: nothing a person sees in a thumbnail
	out["json.png"] = text("#1a1a1a", ["{", '  "id": 4182,', '  "name": "Sample order",', '  "status": "shipped",', '  "items": [', '    { "sku": "A-17", "qty": 2 },', "  ],", '  "total": 48.5', "}"]);
	out["chart.png"] = png(draw(960, 540, (g, w, h) => { g.fillStyle = "#f8f9fa"; g.fillRect(0, 0, w, h); [3, 5, 2, 6].forEach((v, i) => { g.fillStyle = "#1971c2"; g.fillRect(120 + i * 180, h - 60 - v * 60, 100, v * 60); }); }));
	const video = async (w, h) => {
		const c = draw(w, h, () => {}), g = c.getContext("2d"), rec = new MediaRecorder(c.captureStream(20), { mimeType: "video/webm" }), parts = [];
		rec.ondataavailable = (e) => parts.push(e.data);
		rec.start();
		for (let i = 0; i < 60; i++) (g.fillStyle = "hsl(" + i * 6 + ",70%,50%)", g.fillRect(0, 0, w, h), await new Promise((r) => setTimeout(r, 40)));
		await new Promise((r) => ((rec.onstop = r), rec.stop()));
		const url = await new Promise((r) => { const f = new FileReader(); f.onload = () => r(f.result); f.readAsDataURL(new Blob(parts)); });
		return url.split(",")[1];
	};
	out["wide.webm"] = await video(320, 180);
	out["tall.webm"] = await video(180, 320);
	return out;
})()`);
for (const [name, b64] of Object.entries(made)) writeFileSync(join(workspace, name), Buffer.from(b64, "base64"));
// by hand only: SF_VIDEOS names a folder with wide.webm and tall.webm made otherwise (an ordinary encoder's files)
for (const name of process.env.SF_VIDEOS === undefined ? [] : ["wide.webm", "tall.webm"]) writeFileSync(join(workspace, name), readFileSync(join(process.env.SF_VIDEOS, name)));
const placed = () => q(`[...document.querySelectorAll("[data-turn]")].map((t) => [...t.querySelectorAll("[data-placed]")].map((e) => e.closest(".placed").previousElementSibling.textContent.slice(0, 12) + ">" + e.dataset.placed).join()).join(" / ")`);
const sizes = () => q(`[...document.querySelectorAll("[data-placed]")].map((e) => { const r = (e.querySelector("img, video") ?? e).getBoundingClientRect(); return e.dataset.placed + ":" + Math.round(r.width) + "x" + Math.round(r.height); }).join()`);
const phoneLines = [];
// loaded anew, the conversation opened again from the list
const reload = async (cookie = "") => {
	await q(`${cookie}location.reload(); true`);
	await sleep(500);
	await waitUntil(async () => (await app.count('.item[data-work="sf"]').catch(() => 0)) === 1, 30_000);
	await q(`(() => { const e = document.querySelector('.item[data-work="sf"]'); (e.querySelector("button") ?? e).click(); return true; })()`);
	await waitUntil(async () => (await app.count("[data-kind=footer]").catch(() => 0)) > 0, 30_000);
	await sleep(1500);
};
const both = async (name, sel = "[data-kind=group]", block = "start") => {
	const into = (by = 16) => q(`document.querySelector(${JSON.stringify(sel)})?.scrollIntoView({ block: "${block}" }); document.querySelector(".scroll")?.scrollBy(0, -${by}); true`);
	await into(), await sleep(300);
	await app.shotBoth(`${name}-desktop`);
	await app.cdp("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
	await app.cdp("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });
	await sleep(600);
	await into(block === "start" ? 110 : 0), await sleep(300);
	await app.shotBoth(`${name}-phone`);
	phoneLines.push(await q(`[...document.querySelectorAll(".ph")].filter((p) => p.querySelector(".tns")).map((p) => p.querySelectorAll(".tns .tn").length + (p.querySelector(".tn-more")?.textContent ?? "") + ":" + (p.querySelector(".lab").getClientRects().length === 1 && p.querySelector(".lab").getBoundingClientRect().height < 24 ? "one line" : "wraps")).join()`));
	const over = await q(`[...document.querySelectorAll("[data-kind=placed] > *, .ph .tns")].filter((e) => e.getBoundingClientRect().right > innerWidth + 0.5).length + document.documentElement.scrollWidth - innerWidth`);
	await app.cdp("Emulation.clearDeviceMetricsOverride"), await app.cdp("Emulation.setTouchEmulationEnabled", { enabled: false });
	await sleep(400);
	return over;
};

await q(`window.__kiso.send("make the report and its media")`);
check(await waitUntil(async () => (await app.count(".tn-more")) > 0, 30_000), "live, the first group's line shows its pictures");
// ---- mid-run: the files drawn under the paragraphs that name them, in order, clickable, before the run ends (the quiet form)
check(await waitUntil(async () => (await app.count("[data-placed]")) === 4, 30_000) && (await app.count("[data-kind=footer]")) === 0, "while the run goes on, the named files are drawn in place");
const mid = await placed();
check(mid === "The demo is >out/demo.webm,The demo is >out/phone.webm,The chart is>out/chart.png,The chart is>out/report.html", `each right below the paragraph that names it, in order (${mid})`);
await waitUntil(async () => (await q(`((v) => v.length === 2 && v.every((x) => x.readyState >= 1))([...document.querySelectorAll("video.pl-video")])`)) === true, 10_000);
const s = await sizes();
check(/out\/demo\.webm:280x158,out\/phone\.webm:89x158,out\/chart\.png:280x158,out\/report\.html:280x52/.test(s), `fixed sizes, never the column's width: landscape 280x158, portrait the same height by its ratio, a page a small card (${s})`);
check((await q(`(() => { const [a, b] = document.querySelectorAll("video.pl-video"); return a.getBoundingClientRect().top === b.getBoundingClientRect().top && !a.autoplay && !a.controls && !b.controls && a.preload === "metadata" && a.paused && a.src.startsWith("http") && document.querySelectorAll(".pl-vid [data-act=play]").length === 2; })()`)) === true, "two videos side by side, metadata only, from the preview server: until pressed, no native controls, one play mark each");
// the run's first line, folded: the newest three of the pictures that are not blank, +3 at their left right after the chevron
const line = () => q(`(() => { const p = document.querySelector("[data-kind=group] .ph"); return [...p.children].map((e) => e.classList.contains("chev") ? "chev" : e.classList.contains("tns") ? [...e.children].map((t) => t.dataset.artifact ?? t.textContent).join(" ") : "").filter(Boolean).join(" | "); })()`);
const ln = await line();
const key0 = await q(`(() => { const k = document.querySelector("[data-kind=group] .ph .tn-more"), p = k.closest(".ph"), t = p.querySelector(".tns"); return { label: k.getAttribute("aria-label"), height: Math.round(k.getBoundingClientRect().height), ring: getComputedStyle(k).boxShadow !== "none", right: Math.abs(t.getBoundingClientRect().right - p.getBoundingClientRect().right) < 1 }; })()`);
const over1 = await both("1-midrun");
check(over1 === 0, `at a phone's width nothing overflows (${over1})`);
// (the newest is not blank, so the blank ones behind it are not judged and count in +N)
check(phoneLines[0].startsWith("1+7:one line,1:one line"), `at a phone's width a line keeps its label on one line and shows its newest picture, the rest in +N (${phoneLines[0]})`);
// the portrait one, at its 89 px: a press of the mouse plays it, with the browser's controls from then on; a press on it stops it;
// the keyboard does both (Enter on the mark, then Space on the video)
const at = (sel) => q(`(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
const press = async ([x, y]) => { for (const type of ["mousePressed", "mouseReleased"]) await app.cdp("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 }); };
const key = async (k, code, keyCode, text) => { for (const type of ["keyDown", "keyUp"]) await app.cdp("Input.dispatchKeyEvent", { type, key: k, code, windowsVirtualKeyCode: keyCode, ...(type === "keyDown" ? { text } : {}) }); };
const tall = "[data-placed='out/phone.webm'] video", wide = "[data-placed='out/demo.webm'] video";
const playing = (sel) => q(`(() => { const v = document.querySelector(${JSON.stringify(sel)}); return v.paused ? "paused" : "playing"; })()`);
await q(`document.querySelector(${JSON.stringify(tall)}).scrollIntoView({ block: "center" }); true`);
await sleep(300);
await press(await at("[data-placed='out/phone.webm'] [data-act=play]"));
check(await waitUntil(async () => (await playing(tall)) === "playing", 5_000) && (await q(`document.querySelector(${JSON.stringify(tall)}).controls`)) === true, "the portrait video: a press plays it in place, with the browser's controls from then on");
await press(await at(tall));
check(await waitUntil(async () => (await playing(tall)) === "paused", 5_000), "a press on it stops it, at its size");
await q(`document.querySelector("[data-placed='out/demo.webm'] [data-act=play]").focus(); true`);
await key("Enter", "Enter", 13, "\r");
check(await waitUntil(async () => (await playing(wide)) === "playing" && (await q(`document.activeElement === document.querySelector(${JSON.stringify(wide)})`)) === true, 5_000), `by the keyboard: Enter on the mark plays it, and the video takes the focus (${await q(`((v) => [v.paused, v.ended, v.currentTime.toFixed(1), document.activeElement?.tagName, v.controls].join())(document.querySelector(${JSON.stringify(wide)}))`)})`);
await key(" ", "Space", 32, " ");
check(await waitUntil(async () => (await playing(wide)) === "paused", 5_000), "and Space stops it");
check((await q(`["out/demo.webm", "out/chart.png"].map((p) => document.querySelector("[data-chip='" + p + "'] rect").getAttribute("fill")).join()`)) === "#c2255c,#2f9e44", "a video's chip carries the video icon");
check((await app.text("[data-placed='out/report.html']")) === "Quarterly reportout/report.html", `a page's card: its title and its file name (${await app.text("[data-placed='out/report.html']")})`);
await app.click("[data-placed='out/report.html']");
check(await waitUntil(async () => (await q(`document.querySelector(".ptabs")?.parentElement.parentElement.textContent.includes("report.html") ?? false`)) === true, 8_000), "a card opens at once, while the run goes on");
await app.click("[data-act=panel-close]");
await q(`document.querySelector("[data-placed='out/chart.png']").click()`);
check(await waitUntil(async () => (await app.count("[data-kind=lightbox]")) === 1, 5_000), "a picture opens in the lightbox");
await q(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); true`);
writeFileSync(join(workspace, "go1"), "");
check(await waitUntil(async () => (await app.count("[data-kind=footer]")) === 1, 30_000), "the run ends");
await sleep(500);
// ---- unfolded: every picture at its own step, the blank one too, the thumbnails in one column
await app.click("[data-kind=group] .tn-more");
await sleep(400);
check((await q(`document.querySelector("[data-kind=group]").dataset.folded`)) === "false", "+N unfolds the group's steps");
const rows = await q(`[...document.querySelectorAll("[data-kind=group]")[0].querySelectorAll(".step [data-artifact]")].map((t) => t.dataset.artifact)`);
check(rows.length === 8, `each picture stays at the step that made it, the blank ones too (${rows.length})`);
check(ln === `chev | +3 ${rows[3]} ${rows[4]} ${rows[7]}`, `folded, the newest three, without the blank page nor the faint one (a dark JSON page kept), +3 at their left (${ln})`);
check(key0.label === "Show 3 earlier pictures" && key0.height === 42 && key0.ring && key0.right, `+3 is a key of the thumbnails' height with a border and a name, and they stand at the line's right end (${JSON.stringify(key0)})`);
const column = () => q(`(() => { const r = [...document.querySelectorAll("[data-kind=group] .step .s-row")]; return [...new Set(r.map((x) => Math.round(x.querySelector(".tns")?.getBoundingClientRect().right ?? -1)))].filter((x) => x > 0).length + ":" + [...new Set(r.map((x) => Math.round(x.querySelector(".s-time").getBoundingClientRect().width)))].length + ":" + r.filter((x) => x.querySelector(".s-time").textContent === "").length; })()`);
const col = await column();
check(/^1:1:[1-9]/.test(col), `the thumbnails stand in one column, the time's place kept on rows without one (${col})`);
await both("2-unfolded");
await app.click("[data-kind=group] .ph");
await sleep(500);
// ---- ended: once per turn, the answer's new name drawn under it, the chips only for the rest
const end = await placed();
check(end === "The demo is >out/demo.webm,The demo is >out/phone.webm,The chart is>out/chart.png,The chart is>out/report.html,All done: ou>out/notes.md", `each file once, at its first naming; the answer draws only what it names first (${end})`);
const chips = await q(`[...document.querySelectorAll("[data-kind=made] [data-made]")].map((e) => e.dataset.made).join()`);
check(chips === "out/extra.md", `the chips after the answer: only what was made and not drawn (${chips})`);
check((await app.count("[data-kind=answer] [data-chip='out/report.html']")) === 1, "named again, a file is its chip in the text");
const over2 = await both("3-finished", "[data-kind=answer]", "center");
check(over2 === 0, `at a phone's width nothing overflows, ended (${over2})`);
// ---- with every step shown: a second turn draws its file in place while it runs; a file made in another turn is not drawn again
// opened again, folded: the line asks from the newest back until three are not blank, so the three oldest are neither loaded nor judged
await reload();
const loaded = await q(`new Set(performance.getEntriesByType("resource").map((e) => e.name).filter((n) => n.includes("/desk/image/"))).size`);
check(loaded === 5 && (await line()) === ln, `opened again, only the newest five pictures are loaded to find the three on the line (${loaded}: ${await line()})`);
await reload(`document.cookie = "kiso-steps=on; path=/"; `);
check((await placed()) === end, `after a reload, with every step shown, the same files at the same places (${await placed()})`);
await app.click("[data-kind=group] .ph");
await sleep(500);
const every = await column();
check(/^1:1:0$/.test(every), `every step shown: each row has its time, and the thumbnails stand in one column (${every})`);
await both("2-unfolded-every");
await app.click("[data-kind=group] .ph");
await q(`window.__kiso.send("one more page")`);
check(await waitUntil(async () => (await placed()).endsWith("Here is out/>out/second.html"), 30_000) && (await app.count("[data-kind=footer]")) === 1, `every step shown: drawn in place while the run goes on; a file of another turn is not drawn again (${await placed()})`);
await both("4-every-midrun", "[data-turn]:last-of-type");
writeFileSync(join(workspace, "go2"), "");
check(await waitUntil(async () => (await app.count("[data-kind=footer]")) === 2, 30_000), "the second run ends");
check((await app.count("[data-turn]:last-of-type [data-kind=made]")) === 0, "nothing left to list after the second answer: no row");
// ---- deleted since: drawn anew (Settings and back), the existing words and no broken frame; read back from the log, a file that is
// not there is no artifact (main/artifacts.ts), so it is not drawn at all
rmSync(join(workspace, "out/chart.png")), rmSync(join(workspace, "out/notes.md")), rmSync(join(workspace, "out/demo.webm"));
await app.click("[data-act=settings]");
await waitUntil(async () => (await app.count("[data-act=settings-back]")) === 1);
await app.click("[data-act=settings-back]");
await waitUntil(async () => (await app.count(".placed .gone")) === 3, 15_000);
const gone = await q(`[...document.querySelectorAll("[data-turn]")[0].querySelectorAll(".placed > *")].map((e) => (e.dataset.placed ?? e.querySelector("[data-placed]")?.dataset.placed ?? "") + ":" + (e.classList.contains("gone") || e.querySelector(".gone") !== null ? "gone" : "ok")).join()`);
check(gone === "out/demo.webm:gone,out/phone.webm:ok,out/chart.png:gone,out/report.html:ok,out/notes.md:gone", `a file deleted since says it is no longer available (${gone})`);
check((await app.count(".placed img:not([src]), .placed video:not([src])")) === 0, "no broken frame");
await q(`document.querySelector(".placed .gone").scrollIntoView({ block: "center" }); true`);
await app.shotBoth("5-deleted-desktop");
await reload();
check((await placed()).startsWith("The demo is >out/phone.webm,The chart is>out/report.html / "), `read back, a deleted file is not drawn, the rest as before (${await placed()})`);
await app.close();
verdict();
