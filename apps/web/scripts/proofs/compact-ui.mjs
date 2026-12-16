// The Context section's "Compact at" row in a browser (ADR-0055 Amendment 4): the button names the choice and the number, its menu
// offers Auto, Max and a size of one's own within the model's range, a choice under what is used says when it takes effect, and the
// bar carries a tick there, folded too. On a phone the menu is a sheet and what a finger presses is 44 px. A local endpoint bills
// 352,000 tokens on a model of 1M; the second model states no window.
import { createServer } from "node:http";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { scratch, checker, launchApp, waitUntil } from "./lib.mjs";

const { check, verdict } = checker("compact-ui");
const chunk = (delta, finish = null, usage) => `data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", model: "mock-1", choices: [{ index: 0, delta, finish_reason: finish }], ...(usage ? { usage } : {}) })}\n\n`;
const endpoint = createServer((req, res) => {
	req.resume();
	req.on("end", () => (res.writeHead(200, { "content-type": "text/event-stream" }), res.end(chunk({ role: "assistant", content: "Ok." }) + chunk({}, "stop", { prompt_tokens: 352_000, completion_tokens: 10, prompt_tokens_details: { cached_tokens: 310_000 } }) + "data: [DONE]\n\n")));
});
await new Promise((r) => endpoint.listen(0, "127.0.0.1", r));
const model = (over) => ({ kind: "openai-compat", model: "mock-1", baseUrl: `http://127.0.0.1:${endpoint.address().port}/v1`, apiKeyEnv: "COMPACT_KEY", ...over });
const data = scratch("compact-ui-data");
writeFileSync(join(data, "config.json"), JSON.stringify({ model: "big", models: { big: model({ contextWindow: 1_000_000 }), silent: model({}) } }));
const app = await launchApp({ data, workspace: scratch("compact-ui-ws"), env: { KISO_HOME: data, KISO_WEB_SESSION: "compact", COMPACT_KEY: "k" } });
const q = (js) => app.evaluate(js);
const text = (s) => q(`document.querySelector(${JSON.stringify(s)})?.innerText.replace(/\\s+/g, " ").trim() ?? null`);
const becomes = (s, want) => waitUntil(async () => (await text(s)) === want, 10_000);
const tick = () => q(`document.querySelector(".r-meter .r-tick")?.style.left ?? null`);
const fill = (v) => q(`(() => { const e = document.querySelector("[data-field=compact-custom]"); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(e, ${JSON.stringify(v)}); e.dispatchEvent(new Event("input", { bubbles: true })); return new Promise((r) => setTimeout(() => (document.querySelector("[data-act=compact-set]").click(), setTimeout(r, 300)), 100)); })()`);

await q(`void window.__kiso.send("Go on.")`);
check(await waitUntil(async () => /^35%/.test((await text(".r-ctxv")) ?? "") && (await tick()) === "40%", 20_000), `folded, the bar carries a tick at 400k of 1M (${await text(".r-ctxv")}, ${await tick()})`);
await app.click("[data-act=fold-context]");
check(await becomes("[data-act=compact-at]", "Auto · 400k") && (await app.count("[data-field=compact-next]")) === 0 && (await app.count("[data-act=compact-at] svg")) === 1, `the row's button names the choice and the number, with a menu's chevron (${await text("[data-act=compact-at]")})`);
await app.click("[data-act=compact-at]");
const menu = await text("[data-menu=compact-at]");
check(menu === "Auto 400k Max 836k Custom… Lower costs less; higher keeps more word for word. Applies to all conversations.", `the menu: Auto, Max, a size of one's own, and two lines (${menu})`);
await app.click("[data-compact=custom]");
const range = await q(`document.querySelector("[data-field=compact-custom]").placeholder`);
await fill("50k");
check(range === "100k – 836k" && (await text("[data-field=compact-err]")) === "Between 100k and 836k." && (await tick()) === "40%", `the field names its range and keeps to it (${range})`);
await app.shot("compact-menu");
await fill("300k");
check(await becomes("[data-act=compact-at]", "300k") && (await text("[data-field=compact-next]")) === "Compacts with your next message" && (await tick()) === "30%" && (await app.count("[data-menu=compact-at]")) === 0, "a size under what is used is taken, and the row says when it takes effect");

await app.cdp("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
await app.cdp("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
await q(`document.querySelector(".win").dataset.rail === "1" || document.querySelector("[data-act=rail]").click()`);
await waitUntil(async () => (await app.count("[data-act=compact-at]")) === 1, 5_000);
const pill = await q(`getComputedStyle(document.querySelector("[data-act=compact-at]"), "::after").height`);
await app.click("[data-act=compact-at]");
await app.click("[data-compact=custom]");
const sheet = await q(`new Promise((r) => setTimeout(r, 400)).then(() => { const b = document.querySelector("[data-menu=compact-at]").getBoundingClientRect(); return [b.left, b.right, b.bottom, Math.min(...[...document.querySelectorAll("[data-menu=compact-at] :is(button, input)")].map((e) => e.getBoundingClientRect().height)) >= 44].join(); })`);
check(sheet === "8,382,836,true" && parseFloat(pill) >= 44, `on a phone the menu is a sheet at the bottom, and what a finger presses is 44 px (${sheet}; the button ${pill})`);
await app.shot("compact-phone");
await app.click("[data-compact=auto]");
check(await becomes("[data-act=compact-at]", "Auto · 400k"), "Auto is chosen again from the sheet");

await app.cdp("Emulation.clearDeviceMetricsOverride", {});
await app.cdp("Emulation.setTouchEmulationEnabled", { enabled: false });
await q(`fetch("/desk/settings", { method: "POST", headers: { authorization: "Bearer ${app.host().token}" }, body: JSON.stringify({ session: "compact", profile: "silent" }) }).then((r) => r.status)`);
await app.cdp("Page.navigate", { url: `${app.host().origin}/?n=2#session=compact` });
await waitUntil(async () => (await app.count("[data-act=fold-context]")) === 1, 15_000);
await app.click("[data-act=fold-context]");
check(await becomes("[data-act=compact-at]", "Auto · 100k"), `a model that states no window: half of an assumed 200k (${await text("[data-act=compact-at]")})`);
await app.click("[data-act=compact-at]");
const only = await text("[data-menu=compact-at]");
check(only === "Auto Compacts with your next message 100k Lower costs less; higher keeps more word for word. Applies to all conversations. This model states no window; 200k is assumed.", `where Auto and Max are one number there is only Auto, and the assumption is said (${only})`);
await app.close();
endpoint.close();
verdict();
