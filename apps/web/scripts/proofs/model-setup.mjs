// Adding a model in the app (plan 2026-12-20): a clean home has no setup card, only a quiet line under the box; a message sent with no
// model makes no request and stays in the box; the sheet tests a key against a local endpoint and says what happened; saving sends the
// kept message once; a run the provider refuses shows a card with what to do; Settings adds, changes a key and removes. No key is in
// the page, the host's output or this proof's. The endpoint answers by model id: m-401, m-402, m-404 and m-503 fail so, m-hang never answers.
import { createServer } from "node:http";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { scratch, checker, launchApp, waitUntil, sleep } from "./lib.mjs";

const { check, verdict } = checker("model-setup");
const asks = [];
const chunk = (delta, finish = null) => `data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", model: "m", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
const endpoint = createServer((req, res) => {
	let body = "";
	req.on("data", (d) => (body += d));
	req.on("end", () => {
		const b = body === "" ? {} : JSON.parse(body), status = Number(/^m-(\d+)$/.exec(b.model ?? "")?.[1] ?? 200);
		asks.push(b);
		if (b.model === "m-hang") return;
		if (status !== 200) return res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify({ error: { message: status === 402 ? "Insufficient balance" : status === 404 ? "The model does not exist" : "nope" } }));
		res.writeHead(200, { "content-type": "text/event-stream" }).end(chunk({ role: "assistant", content: "Ok, answered." }) + chunk({}, "stop") + "data: [DONE]\n\n");
	});
});
await new Promise((r) => endpoint.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${endpoint.address().port}/v1`;
const keys = ["sk-decoy-SHEET-0000000001", "sk-decoy-SHEET-0000000002", "sk-decoy-SHEET-0000000003"];
const data = scratch("ms-data");
const app = await launchApp({ data, workspace: scratch("ms-ws"), env: { KISO_WEB_SESSION: "m1", KISO_FIRST_EVENT_MS: "1500" } });
const q = (js) => app.evaluate(js);
const fill = (sel, text) => q(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set.call(el, ${JSON.stringify(text)}); el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
const outcome = () => q("document.querySelector('[data-kind=model-test]')?.dataset.outcome ?? null");
const leaked = async () => { const page = (await q("document.documentElement.outerHTML + JSON.stringify([localStorage, sessionStorage])")) ?? ""; return keys.some((k) => page.includes(k) || app.host().said().includes(k)); };
const desk = (path, body) => fetch(`${app.host().origin}${path}`, { method: "POST", headers: { authorization: `Bearer ${app.host().token}` }, body: JSON.stringify(body) }).then((r) => r.json());

check(await waitUntil(async () => (await app.count("[data-kind=no-model-line]")) === 1) && (await app.count("[data-kind=guide]")) === 0 && (await app.count("textarea")) === 1, "a clean home: the input box, no setup card, one quiet line under it");
check(((await app.text("[data-kind=no-model-line]")) ?? "") === "No model yet · Add a model", "the line: no model yet, add one");
const read = await fetch(`${app.host().origin}/v1/sessions/m1/state`, { headers: { authorization: `Bearer ${app.host().token}` } }), link = () => q("JSON.stringify(window.__kiso.link())");
const settled = (await waitUntil(async () => JSON.parse(await link()).state.kind === "open")) && (await link()) === (await sleep(2000), await link());
check(read.status === 200 && settled, `no model yet, the Work still opens: its state reads (${read.status}) and its stream stays up (${await link()})`);
await fill("textarea", "hello from before");
await app.click("[data-act=send]");
check(await waitUntil(async () => (await app.count("[data-kind=no-model]")) === 1) && (await q("document.querySelector('textarea').value")) === "hello from before" && asks.length === 0, "send with no model: no request, the message stays in the box, a card says why");
await app.click("[data-act=no-model-add]");
check(await waitUntil(async () => (await app.count("[data-kind=model-dialog]")) === 1) && (await q("document.querySelector('[data-act=model-confirm]').disabled")), "the card opens the sheet; nothing to test until a provider is chosen");
await app.click("[data-provider=other]");
await fill("[data-field=base-url]", base);
await fill("[data-field=model-id]", "m-401");
await fill("[data-field=key]", keys[0]);
await app.click("[data-act=model-confirm]");
check(await waitUntil(async () => (await outcome()) === "key-refused") && (await app.count("[data-act=model-alt]")) === 0 && (await q("document.querySelector('[data-field=key]').value")) === "", `a refused key says so, offers no Save anyway, and the field is already empty (${await app.text("[data-kind=model-test]")})`);
await fill("[data-field=model-id]", "m-503");
await fill("[data-field=key]", keys[0]);
await app.click("[data-act=model-confirm]");
check(await waitUntil(async () => (await outcome()) === "failed") && /503/.test((await app.text("[data-kind=model-test]")) ?? "") && (await app.count("[data-act=model-alt]")) === 1, "another failure says the status and offers Save anyway");
const before = asks.length;
await fill("[data-field=model-id]", "m-ok");
await app.click("[data-act=model-confirm]"); // the key is still held for this sheet: nothing typed again
check(await waitUntil(async () => (await outcome()) === "works") && /m-ok/.test((await app.text("[data-kind=model-test]")) ?? "") && (await app.count("[data-act=model-cancel]")) === 0, "the right model works: the sheet says so, and only Done is left");
check(await waitUntil(async () => asks.slice(before).filter((b) => JSON.stringify(b.messages).includes("hello from before")).length === 1, 10_000) && (await q("document.querySelector('textarea').value")) === "", "and the kept message is sent, once");
check(await waitUntil(async () => ((await app.text("[data-kind=answer]")) ?? "").includes("Ok, answered.")) && (await app.count("[data-kind=no-model-line]")) === 0, "the answer comes; the line under the box is gone");
await app.click("[data-act=model-confirm]");
for (const [model, kind, act] of [["m-401", "key-refused", "fail-change-key"], ["m-402", "no-credit", "fail-switch"], ["m-404", "model-not-found", "fail-switch"]]) {
	await desk("/desk/models", { op: "add", name: `p-${model}`, kind: "openai-compat", model, baseUrl: base, key: keys[1], anyway: true });
	await desk("/desk/settings", { session: "m1", profile: `p-${model}` });
	await q(`window.__kiso.send("try ${model}")`);
	check(await waitUntil(async () => (await q(`document.querySelector('[data-kind=run-fail]')?.dataset.fail`)) === kind && (await app.count(`[data-act=${act}]`)) === 1 && (await app.count(".fail-detail summary")) === 1, 20_000), `${model}: a card for ${kind}, with ${act} and the details one click away`);
}
await desk("/desk/models", { op: "add", name: "p-hang", kind: "openai-compat", model: "m-hang", baseUrl: base, key: keys[1], anyway: true });
await desk("/desk/settings", { session: "m1", profile: "p-hang" });
await q(`window.__kiso.send("try a hang")`);
check(await waitUntil(async () => (await app.count("[data-kind=stall]")) === 1 && (await app.count("[data-kind=run-fail]")) === 0, 20_000), "an endpoint that never answers: the stall card, not a refusal card");
await q("document.querySelector('[data-act=settings]').click()");
await app.click("[data-settings-page=models]");
check(await waitUntil(async () => (await app.count("[data-model]")) >= 5 && (await app.count("[data-act=settings-add-model]")) === 1), "Settings lists the models, with Add");
await app.click("[data-act=settings-add-model]");
check(await waitUntil(async () => (await app.count("[data-kind=model-dialog] [data-provider]")) === 6), "Add opens the same sheet, six providers");
await app.click("[data-act=model-cancel]");
await q(`document.querySelector('[data-model="p-m-401"] [data-act=change-key]').click()`);
await waitUntil(async () => (await app.count("[data-kind=model-dialog]")) === 1);
await fill("[data-field=key]", keys[2]);
await app.click("[data-act=model-confirm]");
check(await waitUntil(async () => (await outcome()) === "key-refused"), "Change key tests the new key on that model");
await app.click("[data-act=model-cancel]");
await q(`document.querySelector('[data-model="p-m-404"] [data-act=remove-model]').click()`);
await app.click("[data-act=remove-confirm]");
check(await waitUntil(async () => (await app.count(`[data-model="p-m-404"]`)) === 0), "Remove, confirmed, takes a model away");
const first = "p-m-401", cfg = JSON.parse(readFileSync(join(data, "config.json"), "utf8"));
writeFileSync(join(data, "config.json"), JSON.stringify({ ...cfg, model: first })); // the terminal makes it its default
await q(`document.querySelector('[data-model="${first}"] [data-act=remove-model]').click()`);
await app.click("[data-act=remove-confirm]");
check(await waitUntil(async () => ((await app.text("[data-kind=remove-refused]")) ?? "").length > 10) && (await app.count(`[data-model="${first}"]`)) === 1, `the terminal's default is not removed, and the page says why (${await app.text("[data-kind=remove-refused]")})`);
check(!(await leaked()), "no key is in the page, its storage or the host's output");
await app.close();
endpoint.close();
verdict();
