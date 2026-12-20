// The model sends nothing, twice: the run waits for the person instead of ending or resending into the silence. The card says what
// happened and offers the same request again, the same with 5 minutes for its first word, or another model; each choice says it is a
// new request. Retry and "give it 5 minutes" go out as the run's own next attempt (nothing is added to the conversation); a silent
// attempt after the person's retry asks again at once; "switch model" stops the run and opens the model list. The sidebar shows a held
// run as waiting for the person, and the live line says so.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checker, launchApp, scratch, sleep, waitUntil } from "./lib.mjs";

const { check, verdict } = checker("stall-ui");
const data = scratch("stall-data");
const m = (model) => ({ kind: "openai-compat", model, baseUrl: "http://127.0.0.1:9/v1", apiKeyEnv: "STALL_KEY" });
writeFileSync(join(data, "config.json"), JSON.stringify({ model: "first", models: { first: m("alpha-1"), second: m("beta-1") } }));
// each silent attempt outlasts the 2 s first-event bound; the fourth answers after 4 s, which only a 5-minute bound lets through
const silent = { events: [{ type: "delay", ms: 2600 }, { type: "text_delta", text: "never shown" }, { type: "stop", reason: "end_turn" }] };
const app = await launchApp({ data, workspace: scratch("stall-ws"), env: { KISO_WEB_SESSION: "s1", KISO_WEB_MODE: "full-access", KISO_FIRST_EVENT_MS: "2000", STALL_KEY: "k" }, fauxScript: [
	silent,
	silent,
	silent,
	{ events: [{ type: "delay", ms: 4000 }, { type: "text_delta", text: "Here it is." }, { type: "stop", reason: "end_turn" }] },
	silent,
	silent,
] });
await app.front();
const card = () => app.text("[data-kind=stall] .h").then((s) => s ?? "");
const line = () => app.text("[data-kind=wait]").then((s) => s ?? "");
// the Work's log, as written: what a hold adds to it (nothing)
const logTypes = () => {
	const file = readdirSync(data, { recursive: true }).find((f) => String(f).endsWith("s1.jsonl"));
	return file === undefined ? [] : readFileSync(join(data, String(file)), "utf8").trim().split("\n").map((l) => JSON.parse(l).event.type);
};
const dot = () => app.evaluate(`document.querySelector('.item[data-work="s1"] .dot')?.className ?? "none"`);
await app.evaluate(`window.__kiso.send("go")`);
check(await waitUntil(async () => (await card()) === "The model sent nothing for 2s, twice in a row", 20_000), `two silent attempts: the run waits and the card says why ("${await card()}")`);
check((await app.evaluate(`[...document.querySelectorAll('[data-kind=stall] button')].map((b) => b.textContent).join()`)) === "Retry,Give it 5 minutes and retry,Switch model", "three choices: retry, longer, another model");
check(/new request, which may cost again/.test((await app.text("[data-kind=stall] .note")) ?? ""), "and it says each choice is a new request that may cost again");
check(/^No response · waiting for you · \d+s total$/.test(await line()), `the live line says the run waits for the person ("${await line()}")`);
check(await waitUntil(async () => (await dot()).includes("amber"), 12_000), `the sidebar shows the run as waiting for the person (${await dot()})`);
await sleep(1500);
check(logTypes().join() === "user_input", `while held, the log holds the person's line and nothing else (${logTypes().join()})`);
await app.shot("stall-held-light");
await app.cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }] });
await sleep(200);
await app.shot("stall-held-dark");
await app.cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "light" }] });
await app.click("[data-act=stall-retry]");
check(await waitUntil(async () => (await app.count("[data-kind=stall]")) === 0, 3_000), "retry: the card goes and the request goes out again");
check(await waitUntil(async () => (await app.count("[data-kind=stall]")) === 1, 10_000), "that attempt is silent too: the card is back at once, with no unattended resend first");
await app.click("[data-act=stall-extend]");
check(await waitUntil(async () => /Here it is\./.test((await app.text("[data-kind=answer]")) ?? (await app.evaluate("document.body.innerText"))), 15_000), "give it 5 minutes: an answer after 4 s gets through on a 2 s bound");
check(await waitUntil(async () => (await app.count("[data-kind=footer]")) === 1, 10_000) && (await app.count("[data-kind=stall]")) === 0, "and the run ends as usual");
check(!logTypes().includes("model_output_abandoned") && logTypes().filter((x) => x === "user_input").length === 1, `three silent attempts and two answers to the card added nothing to the log (${logTypes().join()})`);
// a second line: silent twice, then the person switches model
await app.evaluate(`window.__kiso.send("again")`);
check(await waitUntil(async () => (await app.count("[data-kind=stall]")) === 1, 20_000), "the second line's run is held too");
await app.click("[data-act=stall-switch]");
check(await waitUntil(async () => (await app.count("[data-kind=footer]")) === 2 || (await app.count("[data-kind=run-end]")) > 0, 10_000), "switch model: the run stops");
check(await waitUntil(async () => (await app.count("[data-menu=model] [data-profile]")) === 2, 5_000), `and the model list opens (${await app.count("[data-menu=model] [data-profile]")} models)`);
await app.shot("stall-switched-light");
await app.close();
verdict();
process.exit(process.exitCode ?? 0);
