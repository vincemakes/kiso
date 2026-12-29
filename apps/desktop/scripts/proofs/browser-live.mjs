// The model's page, live in the Workbench, in the whole app, with a scripted model behind a real provider's wire. Its tab comes in beside
// the one the person reads, and takes neither the front nor the focus. In front, it is the model's own view, drawn smaller: the model
// fills a form of three fields there, its clicks land where they should, and its picture is as large as when nobody sees it. The person
// takes the page over in the middle: the model's next call waits and sends nothing; given back, the model reads that its snapshot is
// stale and looks again. While it is theirs, their own click and typing at the drawn size land in the field they aimed at, and kiso's
// page loaded again shows the tab theirs, with Return control. Submitted, the page's planted fault is in the answer. At 390 wide the
// page is drawn whole at its ratio, and typing lands too. Taken over once more, Stop ends the waiting call and the run. Opens a window:
// run it on a machine nobody is using (the Desktop CI job), with its display awake: an asleep one draws no frame, and the views stay unplaced.
import { realpathSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { checker, scratch, sleep, start, waitUntil } from "./lib.mjs";

const { check: told, verdict } = checker("browser-live");
let failed = 0;
const check = (ok, label) => (told(ok, label), (failed += ok ? 0 : 1));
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
		// a step that throws ends the run, and is said at the checks, so they all still run
		const step = await Promise.resolve(steps.shift()?.(result)).catch((e) => ((facts.thrown = String(e?.message ?? e).slice(0, 600)), (steps = []), "Done.")) ?? "Done.";
		res.writeHead(200, { "content-type": "text/event-stream" });
		if (typeof step === "string") return res.end(`${chunk({ role: "assistant", content: step })}${chunk({}, "stop")}data: [DONE]\n\n`);
		const [name, input] = step;
		res.end(`${chunk({ role: "assistant", tool_calls: [{ index: 0, id: `c${requests.length}`, type: "function", function: { name, arguments: JSON.stringify(input) } }] })}${chunk({}, "tool_calls")}data: [DONE]\n\n`);
	});
});
await new Promise((ok) => model.listen(0, "127.0.0.1", ok));
const origin = `http://127.0.0.1:${model.address().port}`;
const home = scratch("live-home");
writeFileSync(join(home, "config.json"), JSON.stringify({ model: "mock", models: { mock: { kind: "openai-compat", model: "mock-1", baseUrl: `${origin}/v1`, apiKeyEnv: "MOCK_ENDPOINT_KEY", contextWindow: 200_000 } } }));
writeFileSync(join(home, "auth.json"), JSON.stringify({ version: 1, credentials: { [`endpoint:${origin}`]: { type: "api-key", key: "sk-mock-0000", savedAt: 1 } } }));
delete process.env.MOCK_ENDPOINT_KEY;
const workspace = realpathSync(scratch("live-work"));
// the planted fault: the handler reads a field that is not there
writeFileSync(join(workspace, "order.html"), `<title>Order</title><h1>Order for Saturday</h1>
<form id="f"><label>Name <input id="name"></label><label>Phone <input id="phone" type="tel"></label><label>Pickup <input id="time"></label>
<button>Place order</button></form><p id="out"></p>
<script>document.getElementById("f").addEventListener("submit", (e) => { e.preventDefault(); document.getElementById("out").textContent = "Ordered for " + document.getElementById("nmae").value; });</script>`);

const page = (said) => /Page (t\w+)/.exec(said)?.[1];
const snap = (said) => /Snapshot (s\d+)/.exec(said)?.[1];
const entry = (said, role, name) => new RegExp(`\\[(e\\d+)\\] ${role} "${name}"`).exec(said)?.[1];
let at = { page: "", snapshot: "", outline: "" };
const keep = (said) => (/^Page t/.test(said) ? (at = { page: page(said), snapshot: snap(said), outline: said }) : snap(said) !== undefined && (at = { ...at, snapshot: snap(said), outline: `${at.outline}\n${said}` }));
const act = (action, more) => (said) => (keep(said), ["browser", { action, page: at.page, snapshot: at.snapshot, ...(typeof more === "function" ? more(at.outline) : more) }]);

const app = await start({ home, workspace, env: { KISO_DESKTOP_BROWSER: "1", KISO_WEB_MODE: "default", KISO_WEB_MIN_FG_MS: "0" } });
await waitUntil(() => app.eval(`window.__kiso !== undefined && document.querySelector('[data-act="new"]') !== null`).catch(() => false), 30_000);
const post = (action, body) => app.eval(`fetch("/v1/sessions/live/${action}", { method: "POST", headers: { "content-type": "application/json" }, body: ${JSON.stringify(JSON.stringify(body))} }).then((r) => r.text())`);
const state = () => app.eval(`fetch("/v1/sessions/live/state").then((r) => r.json())`);
const click = (q) => app.eval(`(() => { const el = document.querySelector(${JSON.stringify(q)}); el?.click(); return el !== null; })()`);
const holder = () => app.eval(`document.querySelector('.kisopage')?.dataset.holder ?? null`);
/** the model's view, if it stands in the person's window: its bounds there */
const shown = () => app.main(`(() => { const w = electron.BaseWindow.getAllWindows().find((w) => w.isVisible()); const v = w?.contentView.children.find((v) => v.webContents?.getURL?.().includes("order.html")); return v === undefined ? null : v.getBounds(); })()`);
/** `body` run in main on the model's view (`v`, its page `page`) in the same call that finds it in the person's window, once it is there:
 *  it is put there by kiso's page at its next frame (siteview.ts), after a reload of kiso's page only then. `{ value, ms }`, or null after 10 s. */
async function onView(body) {
	const since = Date.now();
	do {
		const got = await app.main(`(async () => { const v = electron.BaseWindow.getAllWindows().find((w) => w.isVisible())?.contentView.children.find((v) => v.webContents?.getURL?.().includes("order.html")); if (v === undefined) return null; const page = v.webContents; return { value: await (async () => { ${body} })() }; })()`);
		if (got !== null) return { ...got, ms: Date.now() - since };
		await sleep(50);
	} while (Date.now() - since < 10_000);
	return null;
}
const where = () => app.main(`electron.BaseWindow.getAllWindows().map((w) => [w.isVisible(), w.contentView.children.map((v) => v.webContents?.getURL?.() ?? "")])`);
/** the field `id`'s box in the model's page, and the page's width */
const FIELD = (id) => `return { W: await page.executeJavaScript("innerWidth"), r: JSON.parse(await page.executeJavaScript('JSON.stringify(document.getElementById(${JSON.stringify(id)}).getBoundingClientRect())')) };`;
/** The person's own click on a field of the model's view, at where it is drawn, and their typing: what has the focus then, and the field's value. */
/** Where Kiso's pointer stands over the model's view, against the field the model acted on there, both in kiso's page's pixels. */
async function aimed(id) {
	await waitUntil(() => app.eval(`document.querySelector(".kp-pointer") !== null`), 5_000);
	const got = await onView(FIELD(id));
	if (got === null) return { on: false, why: "the model's view is not in the person's window", where: await where() };
	const { W, r } = got.value;
	// the answer can come before kiso's page has moved the pointer, which then glides there: on two of main's runs (2026-12-25) it still stood
	// on the field before. It has 5 s; `sent` is where the page was told to put it
	const read = async () => {
		const { hole, tip, sent } = await app.eval(`(() => { const r = (q) => document.querySelector(q).getBoundingClientRect().toJSON(); return { hole: r(".kp-hole"), tip: r(".kp-pointer"), sent: document.querySelector(".kp-pointer").style.left }; })()`);
		const k = hole.width / W;
		const field = { left: hole.left + r.left * k, top: hole.top + r.top * k, right: hole.left + r.right * k, bottom: hole.top + r.bottom * k };
		return { on: tip.left >= field.left && tip.left <= field.right && tip.top >= field.top && tip.top <= field.bottom, tip: [Math.round(tip.left), Math.round(tip.top)], field: [field.left, field.top, field.right, field.bottom].map(Math.round), sent };
	};
	const since = Date.now();
	await waitUntil(async () => (await read()).on, 5_000, 50);
	return { ...(await read()), ms: Date.now() - since };
}
const person = async (id, text) => (await onView(`
	const drawn = v.getBounds().width / (await page.executeJavaScript("innerWidth"));
	const r = JSON.parse(await page.executeJavaScript('JSON.stringify(document.getElementById(${JSON.stringify(id)}).getBoundingClientRect())'));
	const x = Math.round((r.x + r.width / 2) * drawn), y = Math.round((r.y + r.height / 2) * drawn);
	for (const type of ["mouseDown", "mouseUp"]) page.sendInputEvent({ type, x, y, button: "left", clickCount: 1 });
	await new Promise((ok) => setTimeout(ok, 200));
	for (const c of ${JSON.stringify(text)}) page.sendInputEvent({ type: "char", keyCode: c });
	await new Promise((ok) => setTimeout(ok, 200));
	return page.executeJavaScript('[document.activeElement?.id ?? "", document.getElementById(${JSON.stringify(id)}).value]');
`))?.value ?? ["no view", await where()];
/** The person opens the conversation from the sidebar, once its run has made it, and its Workbench. */
const bench = async () =>
	(await waitUntil(() => app.eval(`(document.querySelector('[data-work="live"]')?.click(), document.querySelector('[data-act="workbench"]') !== null)`), 20_000)) &&
	(await click('[data-act="workbench"]')) &&
	(await waitUntil(() => app.eval(`document.querySelector('.ptab') !== null`), 10_000));
// the person reads the folder's changes; the composer has the focus. This is the model's first request's: the run has made the conversation
async function reading() {
	facts.bench = await bench();
	facts.read = await app.eval(`document.querySelector('.ptab.on')?.dataset.what`);
	await app.eval(`document.querySelector("textarea")?.focus()`);
}

/** Taken over, the person comments on the Phone field at its drawn place: the outline over it, and a pin. */
async function commented() {
	await click('.kisopage [data-act="annotate"]');
	if (!(await waitUntil(() => app.eval(`document.querySelector(".kisopage .annot") !== null`), 3_000))) return "no layer";
	// after kiso's page loaded again the view comes back at its next frame: on main's run of 2026-12-26 (51883948484) it was not back yet here
	const got = await onView(FIELD("phone"));
	if (got === null) return `the model's view was not in the person's window within 10 s: ${JSON.stringify(await where())}`;
	facts.backIn = got.ms;
	const { W, r } = got.value;
	const hole = await app.eval(`document.querySelector(".kp-hole").getBoundingClientRect().toJSON()`);
	const k = hole.width / W;
	const [x, y] = [hole.left + (r.left + r.width / 2) * k, hole.top + (r.top + r.height / 2) * k];
	const on = (type) => app.eval(`document.querySelector(".kisopage .annot").dispatchEvent(new (${type === "click" ? "MouseEvent" : "PointerEvent"})("${type}", { bubbles: true, clientX: ${x}, clientY: ${y} }))`);
	await on("pointermove");
	await waitUntil(() => app.eval(`document.querySelector(".kisopage [data-field=outline]") !== null`), 3_000);
	const o = await app.eval(`document.querySelector(".kisopage [data-field=outline]")?.getBoundingClientRect().toJSON() ?? null`);
	await on("click");
	await waitUntil(() => app.eval(`document.querySelector(".kisopage [data-field=comment]") !== null`), 3_000);
	await app.eval(`(() => { const el = document.querySelector(".kisopage [data-field=comment]"); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(el, "Digits only."); el.dispatchEvent(new Event("input", { bubbles: true })); document.querySelector(".kisopage [data-act=comment-save]").click(); })()`);
	const pinned = await waitUntil(() => app.eval(`document.querySelectorAll(".kisopage .an-pin").length === 1`), 3_000);
	const fits = o !== null && Math.abs(o.left - (hole.left + r.left * k)) < 3 && Math.abs(o.width - r.width * k) < 3;
	return [fits, pinned, await app.eval(`document.querySelector("[data-attachment=comments]")?.textContent ?? ""`)].join("|");
}

const facts = {};
steps = [
	async () => (await reading(), ["browser", { action: "open", target: "order.html", picture: true }]),
	async (said) => {
		facts.tab = await waitUntil(() => app.eval(`document.querySelector('.ptab[data-what="kiso"]') !== null`), 10_000);
		facts.front = await app.eval(`document.querySelector('.ptab.on')?.dataset.what`);
		facts.focus = await app.eval(`document.activeElement?.tagName`);
		await click('.ptab[data-what="kiso"]');
		facts.bounds = await waitUntil(shown, 10_000).then(shown);
		return act("type", (o) => ({ target: entry(o, "textbox", "Name"), text: "Test Customer" }))(said);
	},
	() => ["browser", { action: "look", page: at.page, picture: true }],
	act("type", (o) => ({ target: entry(o, "textbox", "Phone"), text: "555 0134" })),
	async (said) => {
		facts.aimed = await aimed("phone");
		facts.annotAgent = await app.eval(`[document.querySelector('.kisopage [data-act="annotate"]')?.disabled, document.querySelector('.kisopage [data-act="annotate"]')?.title].join()`);
		await click('[data-act="take-over"]');
		facts.taken = await waitUntil(async () => (await holder()) === "human", 5_000);
		facts.veil = await app.count(".kp-veil");
		// the person's own click and typing land where they are drawn
		facts.typed = await person("time", "10:15");
		// kiso's page loads again while the person has the page: the tab is back, theirs, with Return control
		await app.eval("location.reload()").catch(() => undefined);
		await waitUntil(() => app.eval(`window.__kiso !== undefined && document.querySelector('[data-act="new"]') !== null`).catch(() => false), 30_000);
		if (!(await app.eval(`document.querySelector('.ptab[data-what="kiso"]') !== null`))) await bench();
		await waitUntil(() => app.eval(`document.querySelector('.ptab[data-what="kiso"]') !== null`), 10_000);
		await click('.ptab[data-what="kiso"]');
		facts.reloaded = await waitUntil(async () => (await holder()) === "human" && (await app.count('[data-act="give-back"]')) === 1, 10_000);
		facts.annotated = await commented();
		const sent = requests.length;
		// the model's next call, under the snapshot of before: it waits; meanwhile nothing goes to the model
		setTimeout(async () => ((facts.waited = requests.length === sent), await click('[data-act="give-back"]')), 1_500);
		return act("type", (o) => ({ target: entry(o, "textbox", "Pickup"), text: "09:30" }))(said);
	},
	async (said) => ((facts.stale = said), (facts.annotGiven = await app.eval(`[document.querySelectorAll(".kisopage .annot").length, document.querySelector('.kisopage [data-act="annotate"]')?.disabled, document.querySelector("[data-attachment=comments]")?.textContent ?? ""].join("|")`)), ["browser", { action: "look", page: at.page, picture: false }]),
	act("type", (o) => ({ target: entry(o, "textbox", "Pickup"), text: "09:30" })),
	act("click", (o) => ({ target: entry(o, "button", "Place order") })),
	(said) => ((facts.submit = said), ["browser", { action: "look", page: at.page, width: 390, picture: true }]),
	// the same form at 390 wide, drawn to fit its own ratio
	act("type", (o) => ({ target: entry(o, "textbox", "Name"), text: "Small Screen" })),
	async (said) => {
		facts.narrow = said;
		facts.narrowBounds = (await onView("return v.getBounds();"))?.value ?? null;
		facts.narrowAimed = await aimed("name");
		await click('[data-act="take-over"]');
		await waitUntil(async () => (await holder()) === "human", 5_000);
		facts.narrowPerson = await person("phone", "9");
		facts.before = requests.length;
		setTimeout(() => void click('[data-act="stop-run"]'), 1_000);
		return act("click", (o) => ({ target: entry(o, "button", "Place order") }))(said);
	},
];
await post("run", { input: "Place a test order on the page and tell me if anything breaks." });
const answered = new Set();
const done = await waitUntil(async () => {
	const now = await state();
	if (now === undefined) return false; // not read this time: asked again
	for (const q of now.pendingApprovals ?? []) if (!answered.has(q.decisionId)) (answered.add(q.decisionId), await post("approve", { decisionId: q.decisionId, allow: true }));
	return steps.length === 0 && now.running === false;
}, 120_000, 200);
await sleep(1_000);
const answers = requests.at(-1).messages.filter((m) => m.role === "tool").map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content)));
/** a picture's width and height, from a PNG's header or a JPEG's frame */
const sized = (b) => {
	if (b[0] === 0x89) return [b.readUInt32BE(16), b.readUInt32BE(20)];
	for (let i = 2; i + 9 < b.length; i += 2 + b.readUInt16BE(i + 2)) if (b[i + 1] >= 0xc0 && b[i + 1] <= 0xc3) return [b.readUInt16BE(i + 7), b.readUInt16BE(i + 5)];
	return [];
};
const pictures = [...JSON.stringify(requests.at(-1).messages).matchAll(/data:image\/(?:png|jpeg);base64,([A-Za-z0-9+/=]{40,})/g)].map((m) => sized(Buffer.from(m[1], "base64")));
check(done && facts.thrown === undefined, `the run ended (${answers.length} answers${facts.thrown === undefined ? "" : `; a step threw: ${facts.thrown}`})`);
check(facts.bench === true, "the person opened the Workbench on the conversation");
check(facts.tab === true && facts.read !== undefined && facts.front === facts.read && facts.focus === "TEXTAREA", `the page's tab came in beside: in front stayed ${facts.front} (was ${facts.read}), the focus in ${facts.focus}`);
check(facts.bounds != null && facts.bounds.width > 0 && facts.bounds.width < 1280, `in front, the model's own view stands in the person's window, drawn smaller (${JSON.stringify(facts.bounds)})`);
const [, name, , phone] = answers;
check(/^Typed into e\d+\./.test(name) && /textbox "Name" = "Test Customer"/.test(name) && !/It holds/.test(name), `drawn smaller, typing lands in the field it names (${name?.split("\n")[0]})`);
check(/^Typed into e\d+\./.test(phone) && /textbox "Phone" = "555 0134"/.test(phone), "and the next one too");
check(pictures.length >= 3 && pictures.slice(0, -1).every(([w, h]) => w === 1280 && h === 800) && JSON.stringify(pictures.at(-1)) === "[390,800]", `the model's picture is as large shown as unseen, and 390 wide when asked (${JSON.stringify(pictures)})`);
check(facts.aimed?.on === true, `Kiso's pointer stands on the real field it typed into, over the real view at 1280 (${JSON.stringify(facts.aimed)})`);
check(facts.taken === true && facts.veil === 0, `Take over gives the person the page, with nothing of Kiso's over it (${facts.veil} veils)`);
check(facts.waited === true, "while the person has it, the model's call waits and nothing goes to the model");
check(/^STALE_SNAPSHOT: The person had control of the page since s\d+/.test(facts.stale ?? ""), `given back, the model's old snapshot is stale (${facts.stale?.split("\n")[0]})`);
check(/^Clicked e\d+\./.test(facts.submit ?? "") && /TypeError/.test(facts.submit ?? ""), `submitted, the planted fault is in the answer (${(/.*TypeError.*/.exec(facts.submit ?? "") ?? [""])[0]})`);
check(JSON.stringify(facts.typed) === '["time","10:15"]', `the person's own click and typing, at the drawn size, land in the field they aimed at (${JSON.stringify(facts.typed)})`);
check(facts.reloaded === true, "kiso's page loaded again while the person had the page: the tab is back, theirs, with Return control, and it works");
check(facts.annotAgent === "true,Take over to comment", `while Kiso has its page, Annotate is off, and says how to have it (${facts.annotAgent})`);
check(/^true\|true\|1 comment · /.test(facts.annotated ?? ""), `taken over, a comment outlines the field at its drawn size and pins it (${facts.annotated}; the view was back in ${facts.backIn} ms)`);
check(/^0\|true\|1 comment · /.test(facts.annotGiven ?? ""), `given back, Annotate ends and the comment waits in the composer (${facts.annotGiven})`);
check(/^Typed into e\d+\./.test(facts.narrow ?? "") && /textbox "Name" = "Small Screen"/.test(facts.narrow ?? ""), `at 390 wide the model's typing lands too (${facts.narrow?.split("\n")[0]})`);
check(facts.narrowBounds != null && Math.abs(facts.narrowBounds.width / facts.narrowBounds.height - 390 / 800) < 0.02, `and it is drawn whole, at its ratio (${JSON.stringify(facts.narrowBounds)})`);
check(facts.narrowAimed?.on === true, `and at 390 (${JSON.stringify(facts.narrowAimed)})`);
check(JSON.stringify(facts.narrowPerson) === '["phone","555 01349"]', `and so does the person's (${JSON.stringify(facts.narrowPerson)})`);
check(requests.length === facts.before + 1 || requests.length === facts.before, `Stop while the person had the page ended the waiting call and the run (${requests.length - facts.before} more requests)`);
await app.quit(true);
await app.exited;
model.close();
model.closeAllConnections();
// a failure on a machine nobody watches is read from its log
if (failed > 0) console.log(`FACTS ${JSON.stringify(facts)}`);
verdict();
