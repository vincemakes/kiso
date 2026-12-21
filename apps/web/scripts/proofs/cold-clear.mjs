// The clear before a cold first request (ADR-0055 Amendment 6), as the page tells it: a conversation of ten reads billed at 250,000 tokens
// is left for two hours, and the next message goes out without its old output and thinking. One quiet line under that message says so, is
// not folded with the run's steps, and is there again, once, when the page is loaded anew. A local endpoint answers; nothing leaves the machine.
import { createServer } from "node:http";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checker, clientFor, launch, launchApp, scratch, sleep, waitUntil } from "./lib.mjs";
import { initialState, reduce } from "../../dist/renderer/state/model.js";

const { check, verdict } = checker("cold-clear");
const READS = 10;
const bodies = [];
const chunk = (delta, finish = null, usage) => `data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", model: "mock-1", choices: [{ index: 0, delta, finish_reason: finish }], ...(usage ? { usage } : {}) })}\n\n`;
const read = (id, path) => ({ tool_calls: [{ index: 0, id, type: "function", function: { name: "read_file", arguments: JSON.stringify({ path }) } }] });
const endpoint = createServer((req, res) => {
	let body = "";
	req.on("data", (d) => (body += d));
	req.on("end", () => {
		const i = bodies.push(body) - 1;
		const [delta, finish] = i < READS ? [read(`r${i}`, `f${i}.txt`), "tool_calls"] : i === READS ? [{ content: "I have read all ten files." }, "stop"] : i === READS + 1 ? [read("again", "f9.txt"), "tool_calls"] : [{ content: "The changelog has the new line." }, "stop"];
		res.writeHead(200, { "content-type": "text/event-stream" });
		setTimeout(() => res.end(chunk({ role: "assistant", reasoning_content: "a step of reasoning ".repeat(1_000) }) + chunk(delta) + chunk({}, finish, { prompt_tokens: i <= READS ? 250_000 : 110_000, completion_tokens: 40 }) + "data: [DONE]\n\n"), i === READS + 1 ? 2_500 : 0); // the wait after the clear is long enough to read
	});
});
await new Promise((r) => endpoint.listen(0, "127.0.0.1", r));
const [data, workspace] = [scratch("cold-data"), scratch("cold-ws")];
for (let i = 0; i < READS; i += 1) writeFileSync(join(workspace, `f${i}.txt`), `${"a long line of a source file, as they come ".repeat(4)}\n`.repeat(190));
writeFileSync(join(data, "config.json"), JSON.stringify({ model: "mock", models: { mock: { kind: "openai-compat", model: "mock-1", baseUrl: `http://127.0.0.1:${endpoint.address().port}/v1`, apiKeyEnv: "COLD_KEY", contextWindow: 1_000_000 } } }));
const first = await launch({ data, workspace, env: { COLD_KEY: "k" } });
const work = clientFor(first).session("w-cold");
await work.run("Read the ten files and tell me when you are done");
await waitUntil(async () => bodies.length === READS + 1 && !(await work.state()).running, 30_000);
first.child.kill("SIGKILL");
await new Promise((r) => (first.child.signalCode !== null ? r() : first.child.once("exit", r)));
// two hours pass
const log = join(data, String(readdirSync(data, { recursive: true }).find((f) => String(f).endsWith("w-cold.jsonl"))));
writeFileSync(log, readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l)).map((r) => `${JSON.stringify({ ...r, ts: r.ts - 2 * 3_600_000 })}\n`).join(""));

const app = await launchApp({ data, workspace, env: { KISO_WEB_SESSION: "w-cold", COLD_KEY: "k" } });
await app.front();
await waitUntil(async () => (await app.count("[data-kind=footer]")) === 1, 30_000);
check((await app.count("[data-kind=notice]")) === 0, "opening the conversation clears nothing");
await app.evaluate(`window.__kiso.send("Now add a line to the changelog")`);
const wait = async () => (await app.text("[data-kind=wait]")) ?? "";
await waitUntil(async () => /context/.test(await wait()), 2_000, 20);
const waited = await wait();
const size = Number(/· ~([\d.]+)k context/.exec(waited)?.[1]);
const sent = (i) => JSON.stringify(JSON.parse(bodies[i]), (k, v) => (k === "reasoning_content" ? undefined : v)).length / 4000; // the runtime's estimate leaves the thinking out
check(Math.abs(size - sent(READS + 1)) < 5 && size < sent(READS) - 10, `the wait right after the clear estimates what is sent now, not what the last bill was for (${waited}; before ${Math.round(sent(READS))}k, now ${Math.round(sent(READS + 1))}k)`);
await waitUntil(async () => (await app.count("[data-kind=footer]")) === 2, 30_000);
const LINE = /^Cleared old tool output and thinking after a 2 h pause: about 2\d\dk to \d+k tokens$/;
const lines = () => app.evaluate("[...document.querySelectorAll('[data-kind=notice]')].map((e) => e.textContent.trim())");
const place = () => app.evaluate("(() => { const n = document.querySelector('[data-kind=notice]'), g = document.querySelector('.turn:last-of-type .grp') ?? [...document.querySelectorAll('.grp')].at(-1), me = [...document.querySelectorAll('[data-kind=me]')].at(-1); const at = (e) => e.getBoundingClientRect(); return n.closest('.grp') === null && at(n).height > 0 && at(n).top >= at(me).bottom && at(n).bottom <= at(g).top; })()");
const live = await lines();
check(bodies[READS + 1].split("[old tool output cleared: read_file").length - 1 === 6, "the message's first request goes out without the six oldest reads");
check(live.length === 1 && LINE.test(live[0]), `one line says what went, after what pause, and the sizes (${live.join(" | ")})`);
check(await place(), "it stands under the message and above the steps, which are folded without it");
check(await app.evaluate(`(() => { const s = getComputedStyle(document.querySelector("[data-kind=notice] .what")), m = getComputedStyle(document.querySelector(".grp .clk, [data-kind=footer]")); return s.fontSize === "13px" && s.color === m.color; })()`), "in the notice's own look: 13px and quiet");
await sleep(400);
await app.shotBoth("cold-clear");
await app.cdp("Page.reload");
await sleep(300);
await waitUntil(async () => (await app.count('.item[data-work="w-cold"]')) === 1, 30_000);
await app.evaluate(`(() => { const e = document.querySelector('.item[data-work="w-cold"]'); (e.querySelector("button") ?? e).click(); })()`);
await waitUntil(async () => (await app.count("[data-kind=footer]")) === 2, 30_000);
check((await lines()).join() === live.join() && (await place()), "loaded anew and opened again, the same line is in the same place");
await app.close();
endpoint.close();

// the words, and a frame that a reconnect brings again
const told = (frames) => {
	const view = initialState();
	reduce(view, { kind: "event", event: { type: "user_input", seq: 1, content: "go on" } });
	for (const f of frames) reduce(view, { kind: "frame", name: "compaction", data: { outcome: "cleared", seq: 2, thinking: true, idleMs: 7_200_000, pre: 377_400, post: 150_200, ...f } });
	return view.turns[0].items.map((i) => i.text).join(" | ");
};
check(told([{}, {}]) === "Cleared old tool output and thinking after a 2 h pause: about 377k to 150k tokens", "told twice, it is one line");
check(told([{ thinking: false, idleMs: 61 * 60_000 }]) === "Cleared old tool output after a 61 min pause: about 377k to 150k tokens" && told([{ idleMs: 72 * 3_600_000 }]).includes("after a 3 day pause"), "thinking is named only when it went; minutes, hours and days as the terminal says them");
verdict();
