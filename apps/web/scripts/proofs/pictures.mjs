// Pictures where they were made, in a browser tab. A Work whose log holds a tool result with an image block (as a product's own
// tool writes it): the row and the group line get its thumbnail, the row opens it in place, a click opens it in the panel, and
// the route serves it from the log only to a signed-in page. A command that writes a picture during a live run: its row opens the
// image by itself while the person follows the bottom. After the host is killed and started again, the Work replays from the log
// and both images still load. Screenshots go outside the repository.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checker, clientFor, launch, launchApp, png, scratch, sleep, waitUntil } from "./lib.mjs";

const { check, verdict } = checker("pictures");
const data = scratch("pic-data");
const workspace = scratch("pic-ws");
const SHOT = png(240, 144, [[36, 87, 197], [250, 250, 247], [183, 121, 31]]);
writeFileSync(join(workspace, "pic.bin"), png(240, 144, [[31, 157, 85], [29, 29, 31]]));
const end = (text) => ({ events: [{ type: "text_delta", text }, { type: "stop", reason: "end_turn" }] });
// a Work with a tool result, then its log given an image block in that result
const seed = await launch({ data, workspace, fauxScript: [{ events: [{ type: "text_delta", text: "Capturing the page." }, { type: "tool_call_end", callId: "c1", name: "list_dir", input: {} }, { type: "stop", reason: "tool_use" }] }, end("Here it is.")], env: { KISO_WEB_MODE: "full-access" } });
const s = clientFor(seed).session("pic");
await s.run("take a picture of the page");
await waitUntil(async () => !(await s.state()).running);
seed.child.kill("SIGTERM");
await new Promise((r) => seed.child.once("exit", r));
const projects = join(data, "projects");
const log = join(projects, readdirSync(projects).find((d) => readdirSync(join(projects, d)).includes("pic.jsonl")), "pic.jsonl");
writeFileSync(log, readFileSync(log, "utf8").split("\n").map((line) => {
	if (!line.includes('"type":"tool_result"')) return line;
	const r = JSON.parse(line);
	r.event.content = [{ type: "text", text: "captured" }, { type: "image", sourceType: "base64", mediaType: "image/png", data: SHOT.toString("base64") }];
	return JSON.stringify(r);
}).join("\n"));
const app = await launchApp({ data, workspace, env: { KISO_WEB_SESSION: "pic", KISO_WEB_MODE: "full-access", KISO_WEB_MIN_FG_MS: "0" }, fauxScript: [
	{ events: [{ type: "tool_call_end", callId: "c9", name: "shell", input: { command: "cp pic.bin shot.png && echo saved shot.png" } }, { type: "stop", reason: "tool_use" }] },
	{ events: [{ type: "delay", ms: 2500 }, { type: "text_delta", text: "Saved." }, { type: "stop", reason: "end_turn" }] },
] });
const q = (js) => app.evaluate(js);
const loaded = (sel) => q(`[...document.querySelectorAll(${JSON.stringify(sel)})].map((i) => i.complete ? i.naturalWidth : 0).join()`);
check(await waitUntil(async () => (await loaded(".ph [data-thumb=image] img")) === "240", 20_000), "the image block of a result in the log: a thumbnail on its group line, loaded from the log");
await app.click("[data-kind=group] .ph");
check(await waitUntil(async () => (await loaded(".step [data-thumb=image] img")) === "240"), "the group opened (folded, its rows are not in the page): the thumbnail on its row");
const focus = await q("document.querySelector('.step [data-thumb=image]').dataset.artifact");
await app.click(".step[data-shown] .s-row");
check(await waitUntil(async () => (await loaded(".inplace img")) === "240") && (await q("document.querySelector('.step[data-shown]').dataset.shown")) === "true" && (await app.count(".ph [data-thumb], .step [data-thumb]")) === 0, "a click on the row opens the image in place, at column width; then it is the one copy in the stream (not on the open group's line, not on the row)");
await app.click(".inplace [role=button]");
check(await waitUntil(async () => (await loaded("[data-kind=lightbox] img")) === "240") && (await app.count("[data-kind=panel]")) === 0, "a click on the picture opens it in the lightbox, over the window, not in a panel");
await app.shot("pictures-1b-lightbox");
await sleep(700);
await q("document.querySelector('.scroll').scrollTop = 120");
check((await q("document.querySelector('.scroll').scrollTop > 0 && document.querySelector('.scroll').getBoundingClientRect().top >= document.querySelector('.sidetoggle').getBoundingClientRect().bottom")), "scrolled, the stream starts below the sidebar toggle: no text draws under it");
await app.shot("pictures-1-in-place-and-panel");
const route = `${app.host().origin}/desk/image/${focus.slice(4)}`;
const signedOut = await fetch(route);
const bearer = await fetch(route, { headers: { authorization: `Bearer ${app.host().token}` } });
check(signedOut.status === 401 && bearer.status === 200 && bearer.headers.get("content-type") === "image/png" && Buffer.from(await bearer.arrayBuffer()).equals(SHOT), `the route serves the block's bytes from the log, and refuses a request that is not signed in (${signedOut.status})`);
check((await fetch(`${app.host().origin}/desk/image/pic/0/0`, { headers: { authorization: `Bearer ${app.host().token}` } })).status === 404 && (await fetch(`${app.host().origin}/desk/image/nope/1/1`, { headers: { authorization: `Bearer ${app.host().token}` } })).status === 404, "an event with no image, or a Work that does not exist: 404");
await q("dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); true");
check(await waitUntil(async () => (await app.count("[data-kind=lightbox]")) === 0), "Esc closes the lightbox");
// live: a command saves a picture; following the bottom, its row opens it by itself
await q("(() => { const el = document.querySelector('.scroll'); el.scrollTop = el.scrollHeight; el.dispatchEvent(new Event('scroll')); return true; })()");
await q(`window.__kiso.send("save it as a file")`);
check(await waitUntil(async () => (await q("document.querySelector('.step[data-tool=shell]')?.dataset.shown")) === "true" && (await loaded(".step[data-tool=shell] .inplace img")) === "240" && (await q("window.__kiso.state.turns.at(-1).phase")) === "running", 20_000), "live, the newest picture of a group opens in place by itself while the person follows the bottom");
await app.shot("pictures-2-live-auto-open");
await waitUntil(async () => (await app.count("[data-kind=footer]")) === 2, 20_000);
// the host killed and started again; the page reloaded and the Work opened from the sidebar
await app.restart();
await q("location.reload()");
await sleep(1500);
await app.click("[data-act=sidebar]");
await waitUntil(async () => (await app.count(".item[data-work=pic]")) === 1);
await app.click(".item[data-work=pic]");
check(await waitUntil(async () => (await loaded("[data-thumb=image] img, .inplace img")).split(",").filter((w) => w === "240").length >= 2, 20_000), "after a host restart the Work replays from the log and both pictures load again");
// the one way an artifact opens, from every place it is listed: each run's strip after its answer, and the rail's Outputs (the whole Work)
const lb = async (sel) => (await app.click(sel), (await waitUntil(async () => (await loaded("[data-kind=lightbox] img")) === "240")) && (await q("dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); true")) && (await waitUntil(async () => (await app.count("[data-kind=lightbox]")) === 0)));
check((await app.count("[data-kind=made] [data-made]")) === 2 && (await lb("[data-kind=made] [data-made]")), "each run lists what it made after its answer, and its picture opens in the lightbox");
check((await app.count("[data-field=output]")) === 2 && (await lb("[data-field=output]")) && (await app.count("[data-kind=panel]")) === 0, "the rail's Outputs list both pictures of the Work, newest first, and open them the same way");
// each picture by its own name, the tool and the result (owner 2026-11-03: three chips all read "An image a tool returned")
const names = await q("[...document.querySelectorAll('[data-kind=made] [data-made], [data-field=output] .r-nm')].map((e) => e.textContent.trim())");
check(names.length === 4 && new Set(names).size === 2 && names.some((n) => /^list_dir-\d+\.png$/.test(n)) && !names.some((n) => /tool returned/.test(n)), `each picture is listed by its own name (the tool's and the result's for an image block, the file's for a file), not by generic words (${names.join(", ")})`);
await app.close();

// finding #40: a picture pasted into a line sent while the run works (a steer): drawn while it waits, drawn once the run
// has taken it, and in the log; taken back it returns to the box with the picture; two waiting lines sent now keep both
const hold = (ms) => ({ events: [{ type: "delay", ms }, { type: "tool_call_end", callId: `h${ms}`, name: "list_dir", input: {} }, { type: "stop", reason: "tool_use" }] });
const stdata = scratch("steer-pic");
const st = await launchApp({ data: stdata, workspace: scratch("steer-pic-ws"), env: { KISO_WEB_SESSION: "sp", KISO_WEB_MODE: "full-access" }, fauxScript: [hold(3000), end("Seen."), hold(8000), end("Both seen.")] });
const PASTE = png(240, 144, [[183, 121, 31], [36, 87, 197]]).toString("base64");
const type = (v) => st.evaluate(`(() => { const t = document.querySelector('textarea'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(t, ${JSON.stringify(v)}); t.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
const enter = () => st.evaluate("document.querySelector('textarea').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); true");
const paste = async (line) => {
	await type(line);
	await st.evaluate(`(() => { const d = new DataTransfer(); d.items.add(new File([Uint8Array.from(atob('${PASTE}'), (c) => c.charCodeAt(0))], 'pasted.png', { type: 'image/png' })); document.querySelector('textarea').dispatchEvent(new ClipboardEvent('paste', { clipboardData: d, bubbles: true, cancelable: true })); return true; })()`);
	await sleep(400);
	await enter();
};
const widths = (sel) => st.evaluate(`[...document.querySelectorAll(${JSON.stringify(sel)})].map((i) => i.complete ? i.naturalWidth : 0).join()`);
const inputsOf = () => readFileSync(join(stdata, "projects", readdirSync(join(stdata, "projects")).find((d) => readdirSync(join(stdata, "projects", d)).includes("sp.jsonl")), "sp.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l).event).filter((e) => e.type === "user_input");
const picturesIn = (e) => (Array.isArray(e?.content) ? e.content.filter((b) => b.type === "image").length : 0);
await st.evaluate(`window.__kiso.send("look around")`);
await sleep(700);
await paste("this is what I see");
check(await waitUntil(async () => (await widths("[data-kind=pending-steer] img")) === "240", 2_000, 50), "a pasted picture in a waiting steer shows while it waits");
await st.shot("40-1-steer-waiting");
check(await waitUntil(async () => (await st.count("[data-kind=footer]")) === 1 && (await widths("[data-kind=process] [data-kind=me-pictures] img")) === "240", 20_000) && (await st.text("[data-kind=process] .steer")) === "this is what I see", "once the run has taken it, the line shows its picture, read from the log");
check(picturesIn(inputsOf()[1]) === 1, "and the picture is in the line the run was given");
await st.shot("40-2-steer-read");
await st.evaluate(`window.__kiso.send("again")`);
await sleep(700);
await paste("take me back");
await waitUntil(async () => (await st.count("[data-act=pending-cancel]")) === 1, 2_000, 50);
await st.click("[data-act=pending-cancel]");
check(await waitUntil(async () => (await st.evaluate("document.querySelector('textarea').value")) === "take me back" && (await widths("[data-kind=composer] img")) === "240", 3_000, 50), "taken back, the line returns to the box with its picture");
await enter();
await waitUntil(async () => (await st.count("[data-act=send-now]")) === 1, 2_000, 50);
await paste("and this one");
await waitUntil(async () => (await st.count("[data-kind=pending-steer]")) === 2, 2_000, 50);
await st.click("[data-act=send-now]");
check(await waitUntil(() => picturesIn(inputsOf().at(-1)) === 2, 15_000), "two waiting lines sent now go as one, with both pictures");
await st.close();
verdict();
