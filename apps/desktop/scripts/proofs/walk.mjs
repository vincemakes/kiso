// The desktop walk's findings of 2026-12-28 on the real path: the whole app, a run in progress with a scripted model behind a real
// provider's wire, and a page of this computer that the conversation did not start, whose outline is far longer than the first lines
// of an answer that kiso's page keeps. The card of a click names the site and the button as main read them, never `e70` or the page's
// id (W1); the line of what runs now says "Clicking Delete" (W4); a Deny tells the model not to ask the same step again (W6); and an
// act that names no page acts on the one page open (W7). Opens a window: run it on a machine nobody is using (the Desktop CI job).
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { checker, scratch, sleep, start, waitUntil } from "./lib.mjs";

const { check: told, verdict } = checker("walk");
let failed = 0;
const check = (ok, label) => (told(ok, label), (failed += ok ? 0 : 1));
const facts = {};
const requests = [];
let steps = [];
const chunk = (delta, finish = null) => `data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", model: "m", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
const model = createServer((req, res) => {
	let raw = "";
	req.on("data", (d) => (raw += d));
	req.on("end", async () => {
		const body = JSON.parse(raw || "{}");
		requests.push(body);
		const result = String(body.messages?.findLast((m) => m.role === "tool")?.content ?? "");
		const step = (await Promise.resolve(steps.shift()?.(result)).catch((e) => ((facts.thrown = String(e?.message ?? e).slice(0, 600)), (steps = []), "Done."))) ?? "Done.";
		res.writeHead(200, { "content-type": "text/event-stream" });
		if (typeof step === "string") return res.end(`${chunk({ role: "assistant", content: step })}${chunk({}, "stop")}data: [DONE]\n\n`);
		const [name, input] = step;
		res.end(`${chunk({ role: "assistant", tool_calls: [{ index: 0, id: `c${requests.length}`, type: "function", function: { name, arguments: JSON.stringify(input) } }] })}${chunk({}, "tool_calls")}data: [DONE]\n\n`);
	});
});
await new Promise((ok) => model.listen(0, "127.0.0.1", ok));
const origin = `http://127.0.0.1:${model.address().port}`;
// the page: thirty entries before its Delete button; Delete goes to a page that answers slowly, so its click is seen running
const site = createServer((req, res) => {
	if (req.url === "/gone") return void setTimeout(() => (res.writeHead(200, { "content-type": "text/html" }), res.end("<title>Gone</title><p>Deleted.</p>")), 3_000);
	res.writeHead(200, { "content-type": "text/html" });
	res.end(`<title>Drafts</title><h1>Drafts</h1><ul>${Array.from({ length: 30 }, (_, i) => `<li><a href="#d${i}">Draft ${i + 1}</a></li>`).join("")}</ul><form action="/gone"><button>Delete</button></form>`);
});
await new Promise((ok) => site.listen(0, "127.0.0.1", ok));
const PAGE = `http://127.0.0.1:${site.address().port}/drafts`;
const SITE = `127.0.0.1:${site.address().port}`;
const home = scratch("walk-home");
writeFileSync(join(home, "config.json"), JSON.stringify({ model: "mock", models: { mock: { kind: "openai-compat", model: "mock-1", baseUrl: `${origin}/v1`, apiKeyEnv: "MOCK_ENDPOINT_KEY", contextWindow: 200_000 } } }));
writeFileSync(join(home, "auth.json"), JSON.stringify({ version: 1, credentials: { [`endpoint:${origin}`]: { type: "api-key", key: "sk-mock-0000", savedAt: 1 } } }));
delete process.env.MOCK_ENDPOINT_KEY;
const workspace = realpathSync(scratch("walk-work"));
const app = await start({ home, workspace, env: { KISO_DESKTOP_BROWSER: "1", KISO_WEB_MODE: "default", KISO_WEB_MIN_FG_MS: "0" } });
await waitUntil(() => app.eval(`window.__kiso !== undefined && document.querySelector('[data-act="new"]') !== null`).catch(() => false), 30_000);

/** the open card's title and lines, as the person reads them; null when none is open */
const card = () => app.eval(`(() => { const c = document.querySelector('[data-kind=ask]'); return c === null ? null : { title: c.querySelector(".h").textContent, lines: [...c.querySelectorAll("pre > div")].map((d) => d.textContent), running: window.__kiso.state.turns.at(-1)?.phase === "running" }; })()`);
const answer = (act) => app.eval(`document.querySelector('[data-kind=ask] [data-act=${act}]').click()`);
/** With KISO_DESKTOP_SHOTS, the window as the person sees it into that folder: its views laid over the window's ground */
const SHOTS = process.env.KISO_DESKTOP_SHOTS;
async function snap(name) {
	if (SHOTS === undefined) return;
	mkdirSync(SHOTS, { recursive: true });
	const { size, parts } = await app.main(`(async () => { const w = electron.BaseWindow.getAllWindows()[0], [cw] = w.getContentSize(); const parts = []; for (const v of w.contentView.children) { const b = v.getBounds(); if (b.width > 0 && b.x < cw && v.getVisible?.() !== false) parts.push({ b, d: (await v.webContents.capturePage()).toDataURL() }); } return { size: w.getContentSize(), parts }; })()`);
	const png = await app.eval(`(async () => { const c = Object.assign(document.createElement("canvas"), { width: ${size[0]} * 2, height: ${size[1]} * 2 }); const g = c.getContext("2d"); g.scale(2, 2); g.fillStyle = "#eceef3"; g.fillRect(0, 0, ${size[0]}, ${size[1]}); for (const p of ${JSON.stringify(parts)}) { const i = new Image(); i.src = p.d; await i.decode(); g.drawImage(i, p.b.x, p.b.y, p.b.width, p.b.height); } return c.toDataURL("image/png").split(",")[1]; })()`);
	writeFileSync(join(SHOTS, `walk-${name}.png`), Buffer.from(png, "base64"));
}
let cards = 0;
/** the card that comes, answered on the page as the person would */
async function asked(act) {
	let seen = null;
	await waitUntil(async () => (seen = await card()) !== null, 20_000);
	// main's word comes over its own channel: the card is read once it can hold it
	await sleep(300);
	seen = (await card()) ?? seen;
	await snap(`card-${++cards}`);
	await answer(act);
	await waitUntil(async () => (await card()) === null, 10_000);
	return seen;
}
const ID = /\be\d+\b|\bt[0-9a-f]{16}\b/;
let page = "";
let snapshot = "";
const deleteOf = (said) => /\[(e\d+)\] button "Delete"/.exec(said)?.[1];
steps = [
	() => ["browser", { action: "open", target: PAGE }],
	(said) => {
		page = /Page (t\w+)/.exec(said)?.[1] ?? "";
		snapshot = /Snapshot (s\d+)/.exec(said)?.[1] ?? "";
		facts.deleteLine = said.split("\n").findIndex((l) => /button "Delete"/.test(l));
		facts.target = deleteOf(said);
		return ["browser", { action: "click", page, snapshot, target: facts.target }];
	},
	(said) => ((facts.denied = said), ["browser", { action: "click", snapshot, target: facts.target }]),
	(said) => ((facts.clicked = said), "Deleted."),
];
// the line of what runs now, read while the run lasts
const lines = new Set();
let reading = true;
void (async () => {
	while (reading) {
		const now = await app.eval(`document.querySelector('[data-kind=live]')?.textContent ?? ""`).catch(() => "");
		if (now !== "") lines.add(now);
		await sleep(40);
	}
})();
// sent from the page, so the conversation is the one on screen and its cards are answered there as the person would
await app.send("Delete the drafts on that page.");
const open = await asked("allow");
facts.open = open;
const first = await asked("deny");
const second = await asked("allow");
const done = await waitUntil(async () => steps.length === 0 && (await app.eval(`window.__kiso.state.turns.at(-1)?.phase`)) === "ended", 60_000, 200);
reading = false;
await sleep(300);
check(done && facts.thrown === undefined, `the run ended (${facts.thrown ?? ""})`);
check(facts.deleteLine > 12, `Delete stands past the twelfth line of the answer that showed it (line ${facts.deleteLine})`);
check(first?.running === true && first.title === `Allow Kiso to use ${SITE}?`, `with the run in progress, the card of the click names the site (${JSON.stringify(first)})`);
check(JSON.stringify(first?.lines) === JSON.stringify(['Click "Delete"']), `and the button by its name, as main read it (W1: ${JSON.stringify(first?.lines)})`);
check(first !== null && !ID.test(JSON.stringify(first)) && second !== null && !ID.test(JSON.stringify(second)), "no card shows an entry's id or the page's");
const denial = facts.denied ?? "";
check(denial.includes("The person declined this step. Do not ask for it again: go on without it, or ask the person in your answer."), `after Deny the model reads that it is not to ask it again (W6: ${denial.slice(0, 200)})`);
check(JSON.stringify(second?.lines) === JSON.stringify(['Click "Delete"']) && second?.title === `Allow Kiso to use ${SITE}?`, `an act that names no page is asked about on the one open page (W7: ${JSON.stringify(second)})`);
check(/^Clicked e\d+\./.test(facts.clicked ?? ""), `and it runs there, not refused for its missing page (${(facts.clicked ?? "").split("\n")[0]})`);
const live = [...lines];
check(live.includes("Clicking Delete"), `the line of what runs now says what it clicks (W4: ${JSON.stringify(live)})`);
check(!live.some((l) => ID.test(l)), "and never an entry's id or the page's");
await app.quit(true);
await app.exited;
for (const s of [model, site]) (s.close(), s.closeAllConnections());
if (failed > 0) console.log(`FACTS ${JSON.stringify(facts)}`);
verdict();
