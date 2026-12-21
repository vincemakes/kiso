// A request that is kept alive is not a silent one (2026-12-21). A local endpoint bills 377.7k tokens, then keeps the next request alive with SSE
// comments and says nothing: the line gives the Context section's figure, then says the request is active; a tab opened mid-wait shows the same
// time. At the deadline (8 s here) the run waits for the person after that ONE request, with no "5 minutes"; Retry sends the second.
import { createServer } from "node:http";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { checker, launchApp, scratch, sleep, waitUntil } from "./lib.mjs";

const { check, verdict } = checker("wait-active");
const chunk = (delta, finish = null, usage) => `data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", model: "mock-1", choices: [{ index: 0, delta, finish_reason: finish }], ...(usage ? { usage } : {}) })}\n\n`;
let hits = 0;
const endpoint = createServer((req, res) => {
	req.resume();
	req.on("end", () => {
		res.writeHead(200, { "content-type": "text/event-stream" });
		if (++hits !== 2) return res.end(chunk({ role: "assistant", content: "Ok." }) + chunk({}, "stop", { prompt_tokens: 377_700, completion_tokens: 10, prompt_tokens_details: { cached_tokens: 310_000 } }) + "data: [DONE]\n\n");
		let beat;
		const first = setTimeout(() => (beat = setInterval(() => res.write(": keep-alive\n\n"), 400)), 1800);
		res.on("close", () => (clearTimeout(first), clearInterval(beat)));
	});
});
await new Promise((r) => endpoint.listen(0, "127.0.0.1", r));
const data = scratch("active-data");
writeFileSync(join(data, "config.json"), JSON.stringify({ model: "big", models: { big: { kind: "openai-compat", model: "mock-1", baseUrl: `http://127.0.0.1:${endpoint.address().port}/v1`, apiKeyEnv: "ACTIVE_KEY", contextWindow: 1_000_000 } } }));
const app = await launchApp({ data, workspace: scratch("active-ws"), env: { KISO_WEB_SESSION: "a1", ACTIVE_KEY: "k", KISO_FIRST_EVENT_MS: "3000", KISO_FIRST_OUTPUT_DEADLINE_MS: "8000" } });
await app.front();
const line = (tab = app) => tab.text("[data-kind=wait]").then((s) => s ?? "");
const secs = (s) => Number(/(\d+)s(?: total)?$/.exec(s)?.[1] ?? -1);
const dark = async (name) => {
	await app.shot(`${name}-light`);
	await app.cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }] });
	await sleep(200);
	await app.shot(`${name}-dark`);
	await app.cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "light" }] });
};
await app.evaluate(`window.__kiso.send("Read the long file.")`);
check(await waitUntil(async () => (await app.count("[data-kind=footer]")) === 1, 20_000), "the first line is answered and billed");
await app.evaluate(`window.__kiso.send("Go on.")`);
check(await waitUntil(async () => /^Waiting for model · 377\.7k context · \d+s$/.test(await line()), 5_000, 50), `before a keep-alive: the size is the last bill's, as the Context section has it, with no "~" ("${await line()}")`);
await app.shot("wait-billed-light");
check(await waitUntil(async () => /^Still waiting · request active · \d+s$/.test(await line()), 5_000), `keep-alives arrive: the line says the request is active and claims nothing about the model ("${await line()}")`);
await waitUntil(async () => secs(await line()) >= 4, 5_000);
const other = await app.chrome.open(`${app.host().origin}/#session=a1`);
await waitUntil(async () => (await line(other)) !== "", 5_000);
const [here, there] = [secs(await line()), secs(await line(other))];
check(there >= 4 && Math.abs(here - there) <= 1, `a tab opened mid-wait shows the wait's own time, not a new one (${here}s and ${there}s)`);
await other.close();
await app.front();
await dark("wait-active");
check(await waitUntil(async () => (await app.count("[data-kind=stall]")) === 1, 12_000) && hits === 2, `at the deadline the run waits for the person after one request (${hits - 1} sent)`);
check((await app.text("[data-kind=stall] .h")) === "The request stayed active for 8s, but the model said nothing", `the card says what happened ("${await app.text("[data-kind=stall] .h")}")`);
check((await app.evaluate(`[...document.querySelectorAll('[data-kind=stall] button')].map((b) => b.textContent).join()`)) === "Retry,Switch model", "two choices: 5 minutes would be less than it was just given");
check(/^No output · waiting for you · \d+s total$/.test(await line()), `the live line says so ("${await line()}")`);
await dark("wait-deadline");
await app.click("[data-act=stall-retry]");
check(await waitUntil(async () => (await app.count("[data-kind=footer]")) === 2, 15_000) && hits === 3 && (await app.count("[data-kind=stall]")) === 0, "Retry sends one more request, which is answered");
await app.close();
endpoint.close();
verdict();
process.exit(process.exitCode ?? 0);
