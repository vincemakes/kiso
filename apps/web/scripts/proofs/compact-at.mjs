// Where the context is compacted (ADR-0055 Amendment 4), host side: the rail's numbers are the runtime's for the model in use, the
// choice is one for all conversations, kept as typed in preferences.json (the terminal's file), and an open conversation takes it
// before its next request without being rebuilt. A local endpoint bills every request at 150,000 tokens.
import { createServer } from "node:http";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { launch, clientFor, scratch, checker, sleep, waitUntil } from "./lib.mjs";
import { sizeOf, wholeSize } from "../../dist/renderer/state/sizes.js";
import { windowLabel } from "../../dist/renderer/i18n/index.js";
import { initialState, reduce } from "../../dist/renderer/state/model.js";

const { check, verdict } = checker("compact-at");
const asked = [];
let answer = "good"; // how the endpoint answers a summary: "good", "bloated", "broken" or "never"
const chunk = (delta, finish = null, usage) => `data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", model: "mock-1", choices: [{ index: 0, delta, finish_reason: finish }], ...(usage ? { usage } : {}) })}\n\n`;
const CHECKPOINT = ["Goal", "Constraints", "User requests", "Files and changes", "Errors and fixes", "Current work", "Next steps"].map((h) => `## ${h}\nnone`).join("\n");
const endpoint = createServer((req, res) => {
	let body = "";
	req.on("data", (d) => (body += d));
	req.on("end", async () => {
		const summary = /## Files and changes/.test(JSON.stringify(JSON.parse(body).messages.at(-1)));
		asked.push(summary ? "summary" : "turn");
		if (summary && answer === "never") return void (await sleep(60_000));
		const checkpoint = answer === "broken" ? "no headings" : answer === "bloated" ? `${CHECKPOINT}\n${"restated detail ".repeat(60_000)}` : CHECKPOINT;
		res.writeHead(200, { "content-type": "text/event-stream" });
		res.end(chunk({ role: "assistant", content: summary ? checkpoint : "a line of the answer\n".repeat(8_000) }) + chunk({}, "stop", { prompt_tokens: summary ? 151_000 : 150_000, completion_tokens: 100 }) + "data: [DONE]\n\n");
	});
});
await new Promise((r) => endpoint.listen(0, "127.0.0.1", r));
const origin = `http://127.0.0.1:${endpoint.address().port}`;
const home = scratch("compact-home");
const model = (over) => ({ kind: "openai-compat", model: "mock-1", baseUrl: `${origin}/v1`, apiKeyEnv: "MOCK_ENDPOINT_KEY", ...over });
writeFileSync(join(home, "config.json"), JSON.stringify({ model: "mock", models: { mock: model({ contextWindow: 400_000 }), small: model({ contextWindow: 200_000 }), silent: model({}), ds: model({ model: "deepseek-flash", baseUrl: "https://api.deepseek.com", apiKeyEnv: "DS_PROOF_KEY" }) } }));
writeFileSync(join(home, "auth.json"), JSON.stringify({ version: 1, credentials: { [`endpoint:${origin}`]: { type: "api-key", key: "sk-compact-0000", savedAt: 1 } } }));
const env = { ...process.env, KISO_HOME: home, DS_PROOF_KEY: "not-a-key" };
delete env.MOCK_ENDPOINT_KEY;
const host = await launch({ data: home, workspace: scratch("compact-ws"), env });
const headers = { authorization: `Bearer ${host.token}` };
const numbers = async (session) => (await (await fetch(`${host.origin}/desk/context?session=${session}`, { headers })).json()).compaction;
const set = (body) => fetch(`${host.origin}/desk/settings`, { method: "POST", headers, body: JSON.stringify(body) });
const run = async (id) => ((s) => s.run("Go on.").then(() => waitUntil(async () => !(await s.state()).running, 15_000)))(clientFor(host).session(id));
const kept = () => JSON.parse(readFileSync(join(home, "preferences.json"), "utf8")).compactAt;

let c = await numbers("w-one");
// 400K less the 131,072 an endpoint may keep for an answer nobody stated, less the 5% margin
check(c.at === "auto" && c.trigger === 200_000 && c.auto === 200_000 && c.max === 248_928 && c.min === 100_000 && c.window === 400_000 && !c.assumed, `Auto is half of a 400K window and Max what the endpoint leaves (${JSON.stringify(c)})`);
for (let i = 0; i < 3; i += 1) await run("w-one");
check(asked.join() === "turn,turn,turn", `150,000 used is under Auto: nothing is summarized (${asked.join()})`);
await set({ session: "w-one", compactAt: 120_000 });
c = await numbers("w-two");
check(kept() === 120_000 && c.at === 120_000 && c.trigger === 120_000, "a number chosen in one conversation is every conversation's, kept in preferences.json");
await run("w-one");
check(asked.slice(3).join() === "summary,turn", `the open conversation compacts before its next request (${asked.slice(3).join()})`);
await set({ session: "w-two", profile: "small" });
await set({ session: "w-two", compactAt: 230_000 });
c = await numbers("w-two");
check(kept() === 230_000 && c.at === 230_000 && c.trigger === 100_000 && c.auto === c.max, "a smaller model lowers the number in force, never the one typed");
await set({ session: "w-two", profile: "silent" });
c = await numbers("w-two");
check(c.assumed && c.window === 200_000, "a model that states no window: the numbers are the assumed 200K's, and say so");
await set({ session: "w-two", profile: "ds" });
c = await numbers("w-two");
check(c.max === 836_928 && c.window === 1_000_000, `DeepSeek's own endpoint was measured to reserve nothing: Max is 836k there (only read, nothing is sent; ${JSON.stringify(c)})`);
for (const bad of ["often", -5, 0.5, null]) await set({ compactAt: bad });
check(kept() === 230_000, "anything that is not a choice changes nothing");
writeFileSync(join(home, "preferences.json"), JSON.stringify({ compactAt: "max", later: 1 })); // the terminal chooses, the host running
c = await numbers("w-one");
check(c.at === "max" && c.trigger === 248_928, "what the terminal chooses while the host runs counts at once");
await set({ compactAt: "auto" });
check(kept() === "auto" && JSON.parse(readFileSync(join(home, "preferences.json"), "utf8")).later === 1, "a write keeps what this version does not know");

// the row's numbers are whole thousands, and each one shown is taken when typed back: Max down (836,928), a least between two thousands up (65,536)
for (const [m, want] of [[{ auto: 400_000, max: 836_928, min: 100_000 }, "400k 836k 100k"], [{ auto: 65_536, max: 92_518, min: 65_536 }, "66k 92k 66k"], [{ auto: 100_000, max: 100_000, min: 100_000 }, "100k 100k 100k"]]) {
	const shown = [m.auto, m.max, m.min].map((n) => windowLabel(wholeSize(n, m)));
	check(shown.join(" ") === want && shown.every((x) => sizeOf(x) >= m.min && sizeOf(x) <= m.max), `whole thousands that can be typed back (${shown.join(" ")})`);
}
check(["300", "300k", "0.3m", "300,000", "300000"].every((x) => sizeOf(x) === 300_000) && sizeOf("soon") === null && sizeOf("") === null, "a bare number is thousands; a size written out is understood too");

// a compaction that frees too little, or fails, is said in the conversation as one quiet line; one the person stopped is not
for (const [how, words] of [["bloated", /^Compaction discarded — the checkpoint did not shrink the context \(~[\d.]+k → ~[\d.]+k; it wrote ~[\d.]+k\)$/], ["broken", /^Compaction failed — the context is unchanged$/], ["never", null]]) {
	const id = `w-${how}`;
	answer = "good";
	await set({ compactAt: "auto" });
	for (let i = 0; i < 3; i += 1) await run(id);
	const view = initialState();
	const stop = new AbortController();
	const s = clientFor(host).session(id);
	const reading = (async () => {
		for await (const ev of s.events({ signal: stop.signal })) reduce(view, ev.kind === "event" ? { kind: "event", event: ev.event } : { kind: "frame", name: ev.event, data: ev.data });
	})().catch(() => undefined);
	await waitUntil(async () => view.turns.length === 3, 15_000);
	answer = how;
	await set({ compactAt: 120_000 });
	const before = asked.filter((a) => a === "summary").length;
	await s.run("Go on.");
	if (how === "never") {
		await waitUntil(async () => asked.filter((a) => a === "summary").length > before, 15_000);
		await s.abort();
	}
	await waitUntil(async () => view.turns.length === 4 && view.turns[3].phase === "ended", 15_000);
	const lines = view.turns.flatMap((t) => t.items).filter((i) => i.kind === "notice").map((i) => i.text);
	check(words === null ? lines.length === 0 : lines.length === 1 && words.test(lines[0]), `${how}: ${words === null ? "a stopped compaction says nothing" : "one line says why nothing was kept"} (${lines.join(" | ")})`);
	stop.abort();
	await reading;
}
host.child.kill("SIGKILL");
endpoint.close();
verdict();
