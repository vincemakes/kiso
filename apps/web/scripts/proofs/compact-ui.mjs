// The Context section's "Compact at" row in a browser (ADR-0055 Amendment 4): the button names the choice and the number, its menu
// offers Auto, Max and a size of one's own within the model's range, a choice under what is used says when it takes effect. The
// bar holds no mark. On a phone the menu is a sheet and what a finger presses is 44 px. A local endpoint bills
// 352,000 tokens on a model of 1M; the second model states no window.
import { createServer } from "node:http";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { scratch, checker, launchApp, waitUntil, sleep } from "./lib.mjs";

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

await q(`void window.__kiso.send("Go on.")`);
check(await waitUntil(async () => /^35%/.test((await text(".r-ctxv")) ?? ""), 20_000) && (await app.count(".r-meter i")) === 0, `folded, the row says how full it is and the bar holds no mark (${await text(".r-ctxv")})`);
await app.click("[data-act=fold-context]");
check(await becomes("[data-act=compact-at]", "Auto · 400k") && (await app.count("[data-field=compact-next]")) === 0 && (await app.count("[data-act=compact-at] svg")) === 1, `the row's button names the choice and the number, with a menu's chevron (${await text("[data-act=compact-at]")})`);
await app.click("[data-act=compact-at]");
const menu = await text("[data-menu=compact-at]");
check(menu === "Auto 400k Max 836k Custom… 100k – 836k Lower costs less; higher keeps more word for word. Applies to all conversations.", `the menu: Auto, Max, a size of one's own, and two lines (${menu})`);
await sleep(200);
const cut = await q(`document.querySelector(".rail").getBoundingClientRect().left - document.querySelector("[data-menu=compact-at]").getBoundingClientRect().left`);
check(cut <= 0, `it stands whole in the Overview (${cut})`);
await app.shot("compact-menu");
const press = async (k) => { for (const type of ["keyDown", "keyUp"]) await app.cdp("Input.dispatchKeyEvent", { type, key: k, code: k, windowsVirtualKeyCode: k === "Enter" ? 13 : 27, ...(k === "Enter" && type === "keyDown" ? { text: "\r" } : {}) }); };
const type = (v) => app.cdp("Input.insertText", { text: v });
const field = () => q(`(() => { const e = document.querySelector("[data-field=compact-custom]"); return e === null ? "none" : [e.value, e.value.slice(e.selectionStart, e.selectionEnd), e.parentElement.innerText.trim(), e.inputMode, document.activeElement === e].join(); })()`);
const all = `document.querySelector("[data-field=compact-custom]").select()`;
await app.click("[data-compact=custom]");
await waitUntil(async () => (await field()) !== "none", 5_000);
check((await field()) === "400,400,k,decimal,true" && (await text("[data-field=compact-range]")) === "100k – 836k", `the field opens on the number in force in thousands, selected, with its k and the range (${await field()}; ${await text("[data-field=compact-range]")})`);
await app.shot("compact-field");
await type("50"); // replaces what is selected
await press("Enter");
check((await becomes("[data-field=compact-err]", "Between 100k and 836k.")) && (await app.evaluate(`document.querySelector("[data-act=compact-at]").innerText.trim()`)) === "Auto · 400k", `a number out of the range says the range and changes nothing (${await field()})`);
await press("Escape");
check((await waitUntil(async () => (await field()) === "none", 5_000)) && (await app.count("[data-compact=custom]")) === 1 && (await app.count("[data-field=compact-err]")) === 0, "Esc goes back to the menu");
await press("Escape");
check(await waitUntil(async () => (await app.count("[data-menu=compact-at]")) === 0, 5_000), "and a second Esc closes it");
for (const [typed, shown] of [["0.5m", "500k"], ["600,000", "600k"], ["700k", "700k"], ["300", "300k"]]) {
	await app.click("[data-act=compact-at]");
	await app.click("[data-compact=custom]");
	await waitUntil(async () => (await field()) !== "none", 5_000);
	await q(all);
	await type(typed);
	await press("Enter");
	check((await becomes("[data-act=compact-at]", shown)) && (await app.count("[data-menu=compact-at]")) === 0, `${typed} is ${shown}, set by Enter (${await text("[data-act=compact-at]")})`);
}
check((await text("[data-field=compact-next]")) === "Compacts with your next message", "a size under what is used says when it takes effect");
await app.click("[data-act=compact-at]");
check((await text("[data-compact=custom]")) === "Custom… 300k" && (await app.count("[data-compact=custom][aria-checked=true] svg")) === 1, `one's own number is in its row, with the check (${await text("[data-compact=custom]")})`);
await app.click("[data-act=compact-at]");

// touch first: a narrow window without it is no phone yet, and the same key then opens the Workbench, not the sheet
await app.cdp("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
await waitUntil(() => q(`matchMedia("(pointer: coarse)").matches`), 5_000);
await app.cdp("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
await waitUntil(() => q(`document.querySelector(".win").dataset.rail === "0"`), 5_000); // a window that becomes a phone closes what floated: only then is the sheet opened
await app.click("[data-act=workbench]");
await waitUntil(() => q(`document.querySelector(".win").dataset.rail === "1"`), 5_000);
// drawn, not only there: on a slow machine the panel had no box yet when its button was read and pressed
await waitUntil(() => q(`(document.querySelector("[data-act=compact-at]")?.getBoundingClientRect().height ?? 0) > 0`), 5_000);
const pill = await q(`getComputedStyle(document.querySelector("[data-act=compact-at]"), "::after").height`);
await app.click("[data-act=compact-at]");
await app.click("[data-compact=custom]");
const sheet = await q(`new Promise((r) => setTimeout(r, 400)).then(() => { const b = document.querySelector("[data-menu=compact-at]").getBoundingClientRect(); return [b.left, b.right, b.bottom, Math.min(...[...document.querySelectorAll("[data-menu=compact-at] :is(button, label)")].map((e) => e.getBoundingClientRect().height)) >= 44].join(); })`);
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
