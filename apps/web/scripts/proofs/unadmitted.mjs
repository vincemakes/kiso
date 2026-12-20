// A steer a run accepted but never admitted (the run ended first) becomes a new run, started by the page, once.
import { scratch, checker, launchApp, waitUntil, sleep } from "./lib.mjs";

const { check, verdict } = checker("unadmitted");
const app = await launchApp({ data: scratch("un-data"), workspace: scratch("un-ws"), env: { KISO_WEB_SESSION: "un" }, fauxScript: [
	{ events: [{ type: "text_delta", text: "Going." }, { type: "delay", ms: 1200 }, { type: "fail", code: "bad_request", status: 400, retryable: false, message: "scripted failure" }] },
	{ events: [{ type: "text_delta", text: "Got the late line." }, { type: "stop", reason: "end_turn" }] },
] });
/** Send, and wait for the model's first words: a line added before the run's first request is read at once, so it would not wait. */
const begin = async (page, line) => {
	await page.evaluate(`window.__kiso.send(${JSON.stringify(line)})`);
	if (!(await waitUntil(() => page.evaluate(`((t) => t?.user === ${JSON.stringify(line)} && JSON.stringify(t.items).includes("Going."))(window.__kiso.state.turns.at(-1))`), 15_000, 25))) check(false, `"${line}" never got the model's first words`);
};
await begin(app, "first request");
await app.evaluate(`window.__kiso.steer("late line")`);
check(await waitUntil(() => app.evaluate(`document.body.textContent.includes('Got the late line.')`), 20_000), "the late line is answered by a run of its own");
await sleep(1500);
check((await app.evaluate(`JSON.stringify(window.__kiso.state.turns.map((t) => t.user))`)) === '["first request","late line"]' && (await app.evaluate(`document.body.textContent.split('Got the late line.').length - 1`)) === 1, "it is one new run: two requests, the answer once");
await app.close();

// a steer the run has not taken yet is drawn at once; it can be taken back, or sent now as the next turn
const say = (text, ms = 0) => ({ events: [...(ms > 0 ? [{ type: "text_delta", text: "Going." }, { type: "delay", ms }] : []), { type: "text_delta", text }, { type: "stop", reason: "end_turn" }] });
const p = await launchApp({ data: scratch("pd-data"), workspace: scratch("pd-ws"), env: { KISO_WEB_SESSION: "pd", KISO_WEB_MODE: "full-access" }, fauxScript: [
	{ events: [{ type: "text_delta", text: "Going." }, { type: "delay", ms: 3000 }, { type: "tool_call_end", callId: "c1", name: "shell", input: { command: "echo one" } }, { type: "stop", reason: "tool_use" }] },
	say("took it"), say("done again", 3000), say("slow", 8000), { events: [{ type: "text_delta", text: "on it" }, { type: "delay", ms: 1500 }, { type: "stop", reason: "end_turn" }] }, say("slow", 8000), say("slow", 8000),
] });
const waiting = () => p.evaluate("[...document.querySelectorAll('[data-kind=pending-steer] .steer')].map((e) => e.textContent).join('|')");
await begin(p, "go");
await p.evaluate(`window.__kiso.steer("first steer")`);
check(await waitUntil(async () => (await waiting()) === "first steer" && (await p.evaluate("getComputedStyle(document.querySelector('[data-act=send-now]')).opacity")) === "1", 1000, 50), "a steer shows at once, as waiting, with Send now showing without a hover, before the run takes it");
check(await waitUntil(async () => (await waiting()) === "" && (await p.evaluate("[...document.querySelectorAll('.steer')].some((e) => e.textContent === 'first steer' && e.nextElementSibling?.textContent === 'Read')")), 15_000), "once the run takes it, it is an ordinary steer marked Read and nothing waits");
await waitUntil(async () => (await p.count("[data-kind=footer]")) === 1, 15_000);
await begin(p, "again");
await p.evaluate(`window.__kiso.steer("drop me")`);
await waitUntil(async () => (await waiting()) === "drop me", 2000, 50);
await p.click("[data-act=pending-cancel]");
check(await waitUntil(async () => (await waiting()) === "" && (await p.evaluate("document.querySelector('textarea').value")) === "drop me", 3000, 50), "taken back, it is gone at once and its text is back in the box");
await p.evaluate("(() => { const t = document.querySelector('textarea'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(t, ''); t.dispatchEvent(new Event('input', { bubbles: true })); })()");
await waitUntil(async () => (await p.count("[data-kind=footer]")) === 2, 15_000);
await sleep(1200);
check(!(await p.evaluate("document.body.textContent.includes('drop me')")) && (await p.evaluate("window.__kiso.state.turns.length")) === 2, "the run never sees it, and no run starts from it");
await begin(p, "third");
await p.evaluate(`window.__kiso.steer("now please")`);
await waitUntil(async () => (await waiting()) === "now please", 2000, 50);
await p.click("[data-act=send-now]");
check(await waitUntil(async () => (await p.evaluate("window.__kiso.state.turns.at(-1)?.user")) === "now please" && (await p.evaluate("document.body.textContent.includes('on it')")), 20_000), "Send now stops the step and sends the line as the next turn");
// finding #54: what Send now cannot send, and what a stop leaves unread, is back in the box, with a note that outlives a toast (5 s)
const box = () => p.evaluate("document.querySelector('textarea').value");
const note = () => p.text("[data-kind=attach-note]");
const empty = () => p.evaluate("(() => { const t = document.querySelector('textarea'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(t, ''); t.dispatchEvent(new Event('input', { bubbles: true })); })()");
const waitWith = async (line) => (await begin(p, `go on: ${line}`), await p.evaluate(`window.__kiso.steer(${JSON.stringify(line)})`), await waitUntil(async () => (await waiting()) === line, 2000, 50));
await waitUntil(async () => !(await p.evaluate("window.__kiso.state.snapshot?.running ?? true")), 15_000); await waitWith("keep me"); // after "now please" has ended, or the line is a steer
await p.evaluate("window.__f = window.fetch; window.fetch = (...a) => (String(a[0]).endsWith('/run') ? Promise.reject(new TypeError('offline')) : window.__f(...a)); true");
await p.click("[data-act=send-now]");
check(await waitUntil(async () => (await box()) === "keep me", 20_000), `a line Send now could not send is back in the box (${JSON.stringify(await box())})`);
await sleep(5500);
check(/back in the box/.test((await note()) ?? ""), `and the note is still there after a toast would be gone (${await note()})`);
await p.evaluate("window.fetch = window.__f; true");
await empty();
await waitUntil(async () => !(await p.evaluate("window.__kiso.state.snapshot?.running ?? true")), 15_000);
await waitWith("and me");
await p.evaluate("window.__kiso.abort()");
check(await waitUntil(async () => (await box()) === "and me", 20_000), `a stop gives the waiting line back too (${JSON.stringify(await box())})`);
await p.close();
verdict();
