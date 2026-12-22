// Switching to a running Work: its row keeps the spinner from the first frame (it said idle until the page had read the Work). The log is held
// back here, so the host's "running" comes before the run itself: for a Work not opened before, and for one kept from when it was idle.
import { checker, clientFor, launchApp, scratch, sleep, waitUntil } from "./lib.mjs";

const { check, verdict } = checker("switch-state");
const say = (text) => ({ events: [{ type: "text_delta", text }, { type: "stop", reason: "end_turn" }] });
const slow = { events: [{ type: "tool_call_end", callId: "k", name: "shell", input: { command: "sleep 30" } }, { type: "stop", reason: "tool_use" }] };
const app = await launchApp({ data: scratch("sw-data"), workspace: scratch("sw-ws"), env: { KISO_WEB_SESSION: "a1", KISO_WEB_MODE: "full-access" }, fauxScript: [say("Done."), slow, slow] });
await app.evaluate(`window.__kiso.send("one")`);
await waitUntil(async () => (await app.count("[data-kind=footer]")) > 0);
if ((await app.evaluate("document.querySelector('.win').dataset.side")) !== "1") await app.click("[data-act=sidebar]"); // it opens at first
await app.evaluate(`(() => { const f = window.fetch; window.fetch = async (u, o) => { const r = await f(u, o); if (/\\/events/.test(String(u.url ?? u))) await new Promise((k) => setTimeout(k, 300)); return r; }; })()`);
// the row on every frame from the click until the page has read the Work, with what decides it: the session shown, its snapshot, load, staleness and stream
for (const [id, what] of [["b2", "a Work not opened before"], ["a1", "one kept from when it was idle"]]) {
	await (await clientFor(app.host()).session(id).run("two"), waitUntil(async () => (await app.count(`.item[data-work=${id}] .dot.run`)) === 1, 30_000));
	await app.evaluate(`(() => { window.__seen = []; const k0 = window.__kiso, row = () => document.querySelector('.item[data-work=${id}]'); row().click(); const tick = () => { const k = window.__kiso; window.__seen.push([Math.round(performance.now()), row().dataset.state + (row().querySelector('.dot.run') ? '+sp' : ''), k === k0 ? 'old' : 'new', k.state.snapshot != null ? 'snap' : 'nosnap', k.loaded() ? 'loaded' : 'loading', k.stale() ? 'stale' : 'fresh', k.link().state.kind].join(' ')); if (window.__seen.length < 60) requestAnimationFrame(tick); }; tick(); })()`);
	await sleep(1500);
	const frames = JSON.parse(await app.evaluate("JSON.stringify(window.__seen)")), rest = (f) => f.slice(f.indexOf(" "));
	const seen = [...new Set(frames.map((f) => f.split(" ")[1]))].join(), changes = frames.filter((f, i) => i === 0 || rest(f) !== rest(frames[i - 1]));
	check(seen === "running+sp", `${what}: the running Work's row is running with its spinner on every frame after the switch (${seen})${seen === "running+sp" ? "" : ` | frames that changed: ${changes.join("; ")}`}`);
}
await app.close();
verdict();
process.exit(process.exitCode ?? 0);
