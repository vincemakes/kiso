// The wait is visible and honest: while the model has said nothing, the live line says so with a time that counts
// up; when an attempt stalls and the kernel retries, the line says why and the whole wait so far, every attempt
// counted; once the model answers, the line is the run's own again. A tab opened mid-wait is sent the open wait.
import { checker, launchApp, scratch, sleep, waitUntil } from "./lib.mjs";

const { check, verdict } = checker("wait-ui");
const stalled = { type: "fail", code: "network", retryable: true, message: "stream stalled: no event for 120s (120s into the request)" };
const app = await launchApp({ data: scratch("wait-data"), workspace: scratch("wait-ws"), env: { KISO_WEB_SESSION: "w1", KISO_WEB_MODE: "full-access" }, fauxScript: [
	{ events: [{ type: "delay", ms: 4000 }, stalled] },
	{ events: [{ type: "delay", ms: 8000 }, { type: "text_delta", text: "Here it is." }, { type: "stop", reason: "end_turn" }] },
] });
await app.front();
const line = () => app.text("[data-kind=wait]").then((s) => s ?? "");
const secs = (s) => { const m = /(?:(\d+)m )?(\d+)s(?: total)?$/.exec(s); return m === null ? -1 : (+(m[1] ?? 0)) * 60 + +m[2]; };
await app.evaluate(`window.__kiso.send("go")`);
check(await waitUntil(async () => /^Waiting for model · \d+s$/.test(await line()), 10_000), `the live line says the model is being waited for, and no size: "${await line()}"`);
// the line's clock is the page's own, ticking every 250 ms: read across a fixed 2.1 s it needed every tick within 0.1 s, and on CI it once
// stood 1 s behind (2026-12-25, 2026-12-26). It is read until it has counted two seconds, in 5 s at most; the page's own timer gaps are
// measured meanwhile, to say how late its ticks came
const a = secs(await line());
await app.evaluate(`(() => { let last = Date.now(); window.__gap = 0; window.__gaps = setInterval(() => { const now = Date.now(); __gap = Math.max(__gap, now - last); last = now; }, 250); })()`);
const counted = await waitUntil(async () => secs(await line()) >= a + 2, 5_000, 100);
const b = secs(await line());
const gap = await app.evaluate(`(clearInterval(window.__gaps), window.__gap)`);
check(counted, `and its time counts up (${a}s → ${b}s), never a frozen 0.0s (the page's longest timer gap meanwhile: ${gap} ms)`);
await app.shot("wait-waiting-light");
check(await waitUntil(async () => /^Retrying · no response · attempt 2 · \d+s total$/.test(await line()), 15_000), `a stalled attempt is retried and the line says why: "${await line()}"`);
const total = secs(await line());
check(total >= 4, `the retry's time is the whole wait, the first attempt's 4 s included (${total}s)`);
await app.shot("wait-retrying-light");
await app.cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }] });
await sleep(200);
await app.shot("wait-retrying-dark");
const other = await app.chrome.open(`${app.host().origin}/#session=w1`);
check(await waitUntil(async () => /^Retrying · no response · attempt 2/.test((await other.text("[data-kind=wait]")) ?? ""), 5_000), "a tab opened mid-wait shows the same wait");
await other.close();
check(await waitUntil(async () => (await app.count("[data-kind=footer]")) === 1, 20_000) && (await app.count("[data-kind=wait]")) === 0, "once the model answers, the wait is gone and the run ends as usual");
await app.close();
verdict();
process.exit(process.exitCode ?? 0);
