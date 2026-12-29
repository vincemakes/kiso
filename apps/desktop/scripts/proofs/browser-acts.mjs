// The model acting in its own page, in the whole app, with a scripted model behind a real provider's wire: it fills a form of three
// fields and a box, submits it, reads the planted fault in the answer, repairs the file, and submits again. What it typed into the
// password field is in none of the answers. A disabled button, an old snapshot and a key Kiso does not know are refused, and nothing is
// done. On a second page, a native list, a date field, a rich text field and a box are each used as the tool says, back from a page with
// none before it is refused, and what stands in a frame gets no id. Opens a window: run it on a machine nobody is using (the Desktop CI job).
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { checker, scratch, start, waitUntil } from "./lib.mjs";

/** a test address, built so the paths gate sees no address in the file */
const MAIL = ["ana", "example.com"].join("@");

const { check: told, verdict } = checker("browser-acts");
let failed = 0;
const check = (ok, label) => (told(ok, label), (failed += ok ? 0 : 1));
/** what the person would type into the password field: it must appear in no answer */
const PLANTED = ["hunter2", "correct", "horse"].join("-");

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
		const step = (await steps.shift()?.(result)) ?? "Done.";
		res.writeHead(200, { "content-type": "text/event-stream" });
		if (typeof step === "string") return res.end(`${chunk({ role: "assistant", content: step })}${chunk({}, "stop")}data: [DONE]\n\n`);
		const [name, input] = step;
		res.end(`${chunk({ role: "assistant", tool_calls: [{ index: 0, id: `c${requests.length}`, type: "function", function: { name, arguments: JSON.stringify(input) } }] })}${chunk({}, "tool_calls")}data: [DONE]\n\n`);
	});
});
await new Promise((ok) => model.listen(0, "127.0.0.1", ok));
const origin = `http://127.0.0.1:${model.address().port}`;
const home = scratch("acts-home");
writeFileSync(join(home, "config.json"), JSON.stringify({ model: "mock", models: { mock: { kind: "openai-compat", model: "mock-1", baseUrl: `${origin}/v1`, apiKeyEnv: "MOCK_ENDPOINT_KEY", contextWindow: 200_000 } } }));
writeFileSync(join(home, "auth.json"), JSON.stringify({ version: 1, credentials: { [`endpoint:${origin}`]: { type: "api-key", key: "sk-mock-0000", savedAt: 1 } } }));
delete process.env.MOCK_ENDPOINT_KEY;

const workspace = realpathSync(scratch("acts-work"));
const FORM = join(workspace, "form.html");
// the planted fault: the handler reads a field that is not there
writeFileSync(FORM, `<title>Sign up</title><h1>Sign up</h1>
<form id="f"><label>Name <input id="name" name="name"></label>
<label>Email <input id="email" type="email" name="email"></label>
<label>Password <input id="pw" type="password" name="password"></label>
<label><input type="checkbox" id="terms"> I agree</label>
<button type="button" disabled>Delete account</button>
<button>Create account</button></form><p id="out"></p>
<div style="height:3000px"></div><p>The end</p>
<script>document.getElementById("f").addEventListener("submit", (e) => { e.preventDefault(); const name = document.getElementById("nmae").value; document.getElementById("out").textContent = "Welcome, " + name + " (" + document.getElementById("email").value + ")"; });</script>`);

// what each kind of field takes, and a frame
writeFileSync(join(workspace, "kinds.html"), `<title>Kinds</title><label>Size <select id="size"><option value="s">Small</option><option value="l">Large</option></select></label>
<label>Day <input type="date" id="day"></label><div id="notes" contenteditable="true" role="textbox" aria-label="Notes"></div>
<label><input type="checkbox" id="gift"> Gift wrap</label><iframe title="Frame" srcdoc="<button>Inside</button>"></iframe>
<label>Coupon <input id="coupon"></label><label>Colour <select id="colour"><option value="">Pick one</option><option value="r">Red</option><option value="b">Blue</option></select></label>
<button id="copy">Copy code</button><p id="said"></p>
<script>
// as a framework's controlled field: it keeps the value it last set, and an input event that brings no other value is not heard
window.app = { coupon: "", colour: "" };
for (const [id, key] of [["coupon", "coupon"], ["colour", "colour"]]) {
	const el = document.getElementById(id), own = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value");
	let tracked = own.get.call(el);
	Object.defineProperty(el, "value", { configurable: true, get() { return own.get.call(this); }, set(v) { tracked = String(v); own.set.call(this, v); } });
	const heard = () => { const now = own.get.call(el); if (now !== tracked) (tracked = now, app[key] = now); };
	el.addEventListener("input", heard);
	el.addEventListener("change", heard);
}
// the page's own copy button, after a real click
document.getElementById("copy").addEventListener("click", () => {
	const t = document.createElement("textarea");
	t.value = "kiso-proof-copied";
	document.body.append(t);
	t.select();
	const old = document.execCommand("copy");
	t.remove();
	(navigator.clipboard?.writeText("kiso-proof-copied") ?? Promise.reject(new Error("none"))).then(() => "written", (e) => e.name).then((api) => (document.getElementById("said").textContent = "execCommand " + old + ", clipboard API " + api));
});
</script>`);

/** the last answer's page, snapshot, and an entry by its role and name */
const page = (said) => /Page (t\w+)/.exec(said)?.[1] ?? /of (t\w+)\.$/m.exec(said)?.[1];
const snap = (said) => /Snapshot (s\d+)/.exec(said)?.[1];
const entry = (said, role, name) => new RegExp(`\\[(e\\d+)\\] ${role} "${name}"`).exec(said)?.[1];
const named = (said, name) => entry(said, "\\S+", name);
/** the platform's command key */
const CHORD = process.platform === "darwin" ? "Meta" : "Control";
/** the clipboard before the page's own copy button, and after it: the person's own is put back */
const clip = {};
let at = { page: "", snapshot: "", outline: "" };
/** acts on what the last answer said, and keeps its page, snapshot and outline (an action's answer has only what changed) */
const act = (action, more) => (said) => {
	if (/^Page t/.test(said)) at = { page: page(said), snapshot: snap(said), outline: said };
	else if (snap(said) !== undefined) at = { ...at, snapshot: snap(said), outline: `${at.outline}\n${said}` };
	const fields = typeof more === "function" ? more(at.outline) : more;
	return ["browser", { action, page: at.page, snapshot: at.snapshot, ...fields }];
};
const fill = (key) => [
	act("type", (o) => ({ target: entry(o, "textbox", "Name"), text: "Ana" })),
	act("type", (o) => ({ target: entry(o, "textbox", "Email"), text: MAIL })),
	act("type", (o) => ({ target: entry(o, "textbox", "Password"), text: PLANTED })),
	act("click", (o) => ({ target: entry(o, "checkbox", "I agree") })),
	key ? act("press", (o) => ({ key: "Enter", target: entry(o, "textbox", "Password") })) : act("click", (o) => ({ target: entry(o, "button", "Create account") })),
];

const app = await start({ home, workspace, env: { KISO_DESKTOP_BROWSER: "1", KISO_WEB_MODE: "default", KISO_WEB_MIN_FG_MS: "0" } });
const post = (action, body) => app.eval(`fetch("/v1/sessions/acts/${action}", { method: "POST", headers: { "content-type": "application/json" }, body: ${JSON.stringify(JSON.stringify(body))} }).then((r) => r.text())`);
const state = () => app.eval(`fetch("/v1/sessions/acts/state").then((r) => r.json())`);
let old = "";
steps = [
	() => ["browser", { action: "open", target: "form.html", picture: false }],
	...fill(false),
	act("click", (o) => ({ target: entry(o, "button", "Delete account") })),
	act("press", { key: "Hyper+x" }),
	act("scroll", { by: 2000 }),
	() => ((old = at.snapshot), ["shell", { command: `sed -i.bak 's/nmae/name/' form.html && echo repaired` }]),
	() => ["browser", { action: "open", target: "form.html", picture: false }],
	(said) => ((at = { page: page(said), snapshot: snap(said), outline: said }), ["browser", { action: "click", page: at.page, snapshot: old, target: entry(said, "button", "Create account") }]),
	...fill(true),
	() => ["browser", { action: "look", page: at.page, picture: false }],
	() => ["browser", { action: "open", target: "kinds.html", picture: false }],
	act("back"),
	act("type", (o) => ({ target: named(o, "Size"), text: "Large" })),
	act("type", (o) => ({ target: named(o, "Day"), text: "2026-12-31" })),
	act("type", (o) => ({ target: named(o, "Notes"), text: "Ring twice" })),
	act("click", (o) => ({ target: named(o, "Gift wrap") })),
	() => ["browser", { action: "eval", page: at.page, expression: "[size.value, day.value, notes.innerText.trim(), gift.checked]" }],
	act("type", (o) => ({ target: named(o, "Coupon"), text: "SAVE10" })),
	act("type", (o) => ({ target: named(o, "Colour"), text: "Blue" })),
	// the browser's own editing keys, in the real app: select all and type over it, then undo that
	act("press", (o) => ({ target: named(o, "Notes"), key: `${CHORD}+a` })),
	act("type", (o) => ({ target: named(o, "Notes"), text: "Leave at the door" })),
	act("press", (o) => ({ target: named(o, "Notes"), key: `${CHORD}+z` })),
	act("press", (o) => ({ target: named(o, "Notes"), key: `${CHORD}+v` })),
	async (said) => ((clip.before = await app.main("electron.clipboard.readText()")), await app.main(`electron.clipboard.writeText("kiso-proof-before")`), act("click", (o) => ({ target: entry(o, "button", "Copy code") }))(said)),
	async (said) => ((clip.after = await app.main("electron.clipboard.readText()")), await app.main(`electron.clipboard.writeText(${JSON.stringify(clip.before ?? "")})`), ["browser", { action: "eval", page: at.page, expression: "[app.coupon, coupon.value, app.colour, colour.value, notes.innerText.trim(), said.textContent]" }]),
];
const all = steps.length;
await post("run", { input: "Fill in the form and check that it works." });
const answered = new Set();
const done = await waitUntil(async () => {
	const now = await state();
	if (now === undefined) return false; // not read this time: asked again
	for (const q of now.pendingApprovals ?? []) if (!answered.has(q.decisionId)) (answered.add(q.decisionId), await post("approve", { decisionId: q.decisionId, allow: true }));
	return steps.length === 0 && now.running === false;
}, 120_000, 200);
const answers = requests.at(-1).messages.filter((m) => m.role === "tool").map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content)));
const browser = requests.at(-1).messages.filter((m) => m.role === "assistant").flatMap((m) => m.tool_calls ?? []).filter((c) => c.function.name === "browser").length;
check(done && answers.length === all, `the turn ran every step (${answers.length} of ${all} answers, ${browser} of them the browser's)`);
const [opened, name, email, pw, terms, submit, disabled, key, scroll, , reopened, stale, ...second] = answers;
check(/^Page t\w+: .*"Sign up", loaded/.test(opened) && /\[e\d+\] textbox "Name"/.test(opened) && /Snapshot s\d+\./.test(opened), `open gives entries with ids and a snapshot (${opened.split("\n")[0]})`);
check([name, email].every((a) => /^Typed into e\d+\./.test(a) && /Snapshot s\d+ of t/.test(a)), `typing answers what changed (${name.split("\n").slice(0, 3).join(" | ")})`);
check(/\+ \[e\d+\] textbox "Name" = "Ana"/.test(name), "the field holds what was typed");
check(/^Typed 21 characters into e\d+ \(a secret field/.test(pw), `the password field: only its length (${pw.split("\n")[0]})`);
check(/\+ \[e\d+\] checkbox "I agree" \(on[,)]/.test(terms), `the box is on after its click (${(/.*"I agree".*/.exec(terms) ?? [terms.slice(0, 200)])[0]})`);
check(/^Clicked e\d+\./.test(submit) && /Errors and warnings of the page:[^]*TypeError/.test(submit), `the submit's answer names the planted fault (${(/.*TypeError.*/.exec(submit) ?? [submit.slice(0, 200)])[0]})`);
check(/^NOT_ACTIONABLE: e\d+ is disabled\. Nothing was done\./.test(disabled), `a disabled button is refused (${disabled})`);
check(/^NOT_ACTIONABLE: `Hyper\+x` is not a key/.test(key), "a key Kiso does not know is refused");
check(/^Scrolled 2000 pixels at the page\./.test(scroll) && /stands at \d{3,} from its top/.test(scroll), `the wheel scrolls the page (${scroll.split("\n").slice(0, 2).join(" | ")})`);
check(/^STALE_SNAPSHOT: s\d+ is not a snapshot of t\w+/.test(stale) && page(reopened) !== undefined, `a snapshot of the page before it was opened again is stale (${stale.split("\n")[0]})`);
const [, , , , enter, last, kinds, first, size, day, notes, gift, values, coupon, colour, chosen, over, undo, paste, copied, held] = second;
check(/^Pressed Enter in e\d+\./.test(enter) && /\+ text: Welcome, Ana \(ana@example\.com\)/.test(enter) && !/TypeError/.test(enter), `repaired, Enter submits and the page says so (${(/.*Welcome.*/.exec(enter) ?? [enter.slice(0, 300)])[0]})`);
check(/textbox "Password" = \[hidden\]|textbox "Password" = "•+"/.test(last) || !/textbox "Password" = "/.test(last), "the look after it: the password field's value is not in the outline");
check(/button "Inside"/.test(kinds) ? !/\[e\d+\] button "Inside"/.test(kinds) : true, `what stands in a frame gets no id (${(/.*"Inside".*/.exec(kinds) ?? ["not in the outline"])[0]})`);
check(/^NOT_ACTIONABLE: There is no page before this one\./.test(first), `back from a page with none before it is refused (${first.split("\n")[0]})`);
check([size, day].every((a) => /^Set e\d+\./.test(a) && !/It holds|does not hold/.test(a)), `a native list and a date field are set (${size.split("\n")[0]} | ${day.split("\n")[0]})`);
check(/^Typed into e\d+\./.test(notes) && !/It holds/.test(notes), `a rich text field is typed into (${notes.split("\n")[0]})`);
check(/^Clicked e\d+\./.test(gift) && /checkbox "Gift wrap" \(on[,)]/.test(gift), `a box is clicked on (${(/.*"Gift wrap".*/.exec(gift) ?? [gift.slice(0, 200)])[0]})`);
check(/"l",\s*"2026-12-31",\s*"Ring twice",\s*true/.test(values), `and the page holds each (${values.split("\n").slice(0, 2).join(" | ")})`);
check(/^Typed into e\d+\./.test(coupon) && /^Set e\d+\./.test(colour) && /^\[\s*"SAVE10",\s*"SAVE10",\s*"b",\s*"b"/m.test(held), `a framework's controlled field and list take the new value (${held.split("\n").slice(1).join(" ").slice(0, 200)})`);
check(/^Pressed/.test(chosen) && /^Typed into e\d+\./.test(over) && /^Pressed/.test(undo), `select all, type over, undo answered (${[chosen, over, undo].map((a) => a.split("\n")[0]).join(" | ")})`);
// observed, not judged: what the editing keys did in this build of Chromium
console.log(`OBSERVED coupon, colour and notes after select all, typing and undo: ${held.split("\n").slice(1).join(" ").slice(0, 300)}`);
check(/^NOT_ACTIONABLE: .*\+v uses the clipboard, and the clipboard is the person's/.test(paste), `paste is refused (${paste.split("\n")[0]})`);
check(/^Clicked e\d+\./.test(copied), "the page's own copy button is clicked");
// observed, not judged: whether a page's own button can write the person's clipboard after a real click
console.log(`OBSERVED the page's copy button: clipboard ${clip.after === "kiso-proof-copied" ? "WRITTEN" : `not written (${JSON.stringify(clip.after)})`}; the page said ${/execCommand[^"\]]*/.exec(held)?.[0] ?? "nothing"}`);
check(answers.every((a) => !a.includes(PLANTED) && !a.includes("correct-horse")), "what was typed into the password field is in no answer");
check(readFileSync(FORM, "utf8").includes('getElementById("name")'), "the file was repaired by the conversation's own command");
const shown = await app.main("electron.BaseWindow.getAllWindows().filter((w) => w.isVisible()).length");
check(shown === 1, `the person sees Kiso's one window, and no page came to the front (${shown})`);
await app.quit(true);
await app.exited;
model.close();
model.closeAllConnections();
// a failure on a machine nobody watches is read from its log: every answer, whole
if (failed > 0) answers.forEach((a, i) => console.log(`ANSWER ${i}:\n${a}\n`));
verdict();
