// The model's `browser` tool in the whole app, with a scripted model behind a real provider's wire: what the request says of the tool,
// a file of the folder, servers the conversation's commands run, a port the person is asked about, two conversations, full access, and
// nothing left after a quit. Then the switch off: the same first request as the app without the tool, byte for byte but for the tool, and
// the terminal's the same with the switch and without.
// Opens a window: run it on a machine nobody is using.
import { spawn } from "node:child_process";
import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DESCRIPTION, PARAMETERS } from "../../../../packages/browser/dist/tool.js";
import { launch } from "../../../web/scripts/proofs/lib.mjs";
import { alive, below, checker, freePort, scratch, sleep, start, waitUntil } from "./lib.mjs";

const { check, verdict } = checker("browser-tool");
const SERVER = fileURLToPath(new URL("./pages-app/server.mjs", import.meta.url));

// ── the scripted model: each request takes the next step, given what the last tool answered ──
const requests = [];
let steps = [];
const chunk = (delta, finish = null) => `data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", model: "m", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
const model = createServer((req, res) => {
	let raw = "";
	req.on("data", (d) => (raw += d));
	req.on("end", () => {
		const body = JSON.parse(raw || "{}");
		requests.push({ raw, body });
		const result = String(body.messages?.findLast((m) => m.role === "tool")?.content ?? "");
		const step = steps.shift()?.(result) ?? "Done.";
		res.writeHead(200, { "content-type": "text/event-stream" });
		if (typeof step === "string") return res.end(`${chunk({ role: "assistant", content: step })}${chunk({}, "stop")}data: [DONE]\n\n`);
		const [name, input] = step;
		res.end(`${chunk({ role: "assistant", tool_calls: [{ index: 0, id: `c${requests.length}`, type: "function", function: { name, arguments: JSON.stringify(input) } }] })}${chunk({}, "tool_calls")}data: [DONE]\n\n`);
	});
});
await new Promise((ok) => model.listen(0, "127.0.0.1", ok));
const origin = `http://127.0.0.1:${model.address().port}`;
function home() {
	const dir = scratch("tool-home");
	writeFileSync(join(dir, "config.json"), JSON.stringify({ model: "mock", models: { other: { kind: "openai-compat", model: "mock-2", baseUrl: `${origin}/v1`, apiKeyEnv: "MOCK_ENDPOINT_KEY", contextWindow: 200_000 }, mock: { kind: "openai-compat", model: "mock-1", baseUrl: `${origin}/v1`, apiKeyEnv: "MOCK_ENDPOINT_KEY", contextWindow: 200_000 } } }));
	writeFileSync(join(dir, "auth.json"), JSON.stringify({ version: 1, credentials: { [`endpoint:${origin}`]: { type: "api-key", key: "sk-mock-0000", savedAt: 1 } } }));
	return dir;
}
delete process.env.MOCK_ENDPOINT_KEY;
const browser = (input) => () => ["browser", input];
const shell = (command, more = {}) => () => ["shell", { command, ...more }];
/** each run's tool answers, in order */
const answersOf = (body) => body.messages.filter((m) => m.role === "tool").map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content)));

const workspace = realpathSync(scratch("tool-work"));
const outside = realpathSync(scratch("tool-outside"));
writeFileSync(join(workspace, "made.html"), `<title>Made</title><link rel="stylesheet" href="made.css"><h1>Made here</h1>`);
writeFileSync(join(workspace, "made.css"), "h1 { color: red }");
writeFileSync(join(workspace, "notes.txt"), "x");
writeFileSync(join(outside, "secret.html"), "<h1>Not yours</h1>");
symlinkSync(join(outside, "secret.html"), join(workspace, "link.html"));
symlinkSync(outside, join(workspace, "dir"));
mkdirSync(join(workspace, ".hidden"));
writeFileSync(join(workspace, ".hidden", "a.html"), "<h1>Hidden</h1>");

/** runs a conversation's turn through the page's own door, and waits for its end; `asked` answers each question */
async function turn(app, id, script, asked = true) {
	steps = script;
	const post = (action, body) => app.eval(`fetch("/v1/sessions/${id}/${action}", { method: "POST", headers: { "content-type": "application/json" }, body: ${JSON.stringify(JSON.stringify(body))} }).then((r) => r.text())`);
	const state = () => app.eval(`fetch("/v1/sessions/${id}/state").then((r) => r.json())`);
	const from = requests.length;
	const reply = await post("run", { input: "go" });
	/** the browser's own; a command's is said yes to and not counted */
	const questions = [];
	const answered = new Set();
	const done = await waitUntil(async () => {
		const now = await state();
		if (now === undefined) return false; // not read this time: asked again
		for (const q of now.pendingApprovals ?? []) if (!answered.has(q.decisionId)) (q.name === "browser" && questions.push(q), answered.add(q.decisionId), await post("approve", { decisionId: q.decisionId, allow: asked }));
		return steps.length === 0 && now.running === false && requests.length > from;
	}, 90_000, 200);
	if (!done) console.log(`(the turn did not end: ${reply} ${JSON.stringify(await state()).slice(0, 600)})`);
	const last = requests.at(-1).body;
	return { answers: answersOf(last), questions, last };
}

const PORTS = [await freePort(), await freePort(), await freePort()];
const stranger = createServer((_req, res) => res.writeHead(200, { "content-type": "text/html" }).end("<title>Stranger</title><h1>Stranger</h1>"));
await new Promise((ok) => stranger.listen(0, "127.0.0.1", ok));
const strange = `http://localhost:${stranger.address().port}/`;
const node = JSON.stringify(process.execPath);
const modelViews = (app) => app.main(`electron.webContents.getAllWebContents().filter((w) => w.session !== electron.session.defaultSession).map((w) => w.getURL())`);

{
	const app = await start({ home: home(), workspace, env: { KISO_DESKTOP_BROWSER: "1", KISO_WEB_MODE: "default", KISO_WEB_MIN_FG_MS: "0" } });
	const front = await app.main("electron.BaseWindow.getAllWindows().filter((w) => w.isVisible()).length");
	let kept = "";
	const one = await turn(app, "one", [
		browser({ action: "open", target: "made.html" }),
		(said) => ((kept = /Page (t\w+)/.exec(said)?.[1] ?? "none"), ["browser", { action: "look", page: kept, width: 390, picture: false }]),
		browser({ action: "open", target: join(workspace, "made.html"), picture: false }),
		browser({ action: "open", target: "link.html" }),
		browser({ action: "open", target: "dir/secret.html" }),
		browser({ action: "open", target: join(outside, "secret.html") }),
		browser({ action: "open", target: "../secret.html" }),
		browser({ action: "open", target: ".hidden/a.html" }),
		browser({ action: "open", target: "notes.txt" }),
		browser({ action: "open", target: "none.html" }),
		browser({ action: "open", target: app.origin }),
	]);
	const spec = requests[0].body.tools.find((t) => t.function.name === "browser").function;
	check(spec.description === DESCRIPTION && JSON.stringify(spec.parameters) === JSON.stringify(PARAMETERS), "the request offers the tool, word for word");
	check(one.answers[0].includes('"Made", loaded') && one.answers[0].includes('heading 1 "Made here"') && one.answers[0].includes("served from its file"), `a file of the folder opens (${one.answers[0].split("\n")[0]})`);
	check(!one.answers[0].includes("Kiso refused"), "with its own stylesheet");
	check(JSON.stringify(one.last.messages).includes("data:image/jpeg;base64,"), "and its picture is in the next request");
	check(one.answers[1].includes("390 x 800"), "a look by the id it gave");
	check(one.answers[2].includes('"Made", loaded'), "the same file by its whole path");
	for (const [i, what] of [[3, "a link out of the folder"], [4, "a file below a linked folder"], [5, "a whole path outside"], [6, "a path that climbs out"], [7, "a hidden folder's file"], [8, "a file that is no page"], [9, "a file that is not there"], [10, "Kiso's own address"]]) check(/was not opened|refused|never opens|could not be opened|404|No |not/.test(one.answers[i]) && !/^Page/.test(one.answers[i]) && !/Not yours|Hidden/.test(one.answers[i]), `${what} is refused (${one.answers[i]})`);
	check(one.questions.length === 0, "none of it asked the person");

	const two = await turn(app, "two", [
		shell(`${node} ${JSON.stringify(SERVER)} ${PORTS[0]}`, { background: true }),
		shell("sleep 1"),
		browser({ action: "open", target: `localhost:${PORTS[0]}/long`, picture: false }),
		browser({ action: "look", page: kept }),
		browser({ action: "close", page: kept }),
	]);
	check(two.answers[2].includes('"Long", loaded') && two.questions.length === 0, `a server its background task runs opens without a question (${two.answers[2].split("\n")[0]})`);
	check([3, 4].every((i) => /There is no page/.test(two.answers[i])) && !two.answers[2].includes("made.html"), "and it cannot see, look at or close the other conversation's page");

	const three = await turn(app, "three", [
		shell(`${node} ${JSON.stringify(SERVER)} ${PORTS[1]}`, { foregroundMs: 1_500 }),
		browser({ action: "open", target: `http://127.0.0.1:${PORTS[1]}/`, picture: false }),
		browser({ action: "open", target: `http://127.0.0.1:${PORTS[0]}/`, picture: false }),
		browser({ action: "open", target: strange, picture: false }),
		browser({ action: "open", target: strange, picture: false }),
	]);
	check(/^Page/.test(three.answers[1]) && three.answers[1].includes('"Home"'), `a server in a command that went on in the background is the conversation's too (${three.answers[0].slice(0, 120).replace(/\n/g, " ")} | ${three.answers[1].split("\n")[0]})`);
	check(three.questions.length === 2 && /^Page/.test(three.answers[2]) && three.answers[3].includes("Stranger") && three.answers[4].includes("Stranger"), `another conversation's server and a stranger's are asked about, once each (${three.questions.length} questions)`);

	const left = await turn(app, "left", [
		shell(`${node} ${JSON.stringify(SERVER)} ${PORTS[2]} >/dev/null 2>&1 &`),
		shell("sleep 1"),
		browser({ action: "open", target: `localhost:${PORTS[2]}`, picture: false }),
		browser({ action: "close", page: "t1", width: 400 }),
	]);
	check(left.answers[2].includes('"Home", loaded') && left.questions.length === 0, `a server that a command left running with \`&\` is the conversation's (${left.answers[2].split("\n")[0]})`);
	check(/`close` does not take `width`/.test(left.answers[3]), `a field of another action is refused by name (${left.answers[3]})`);

	// another model: the conversation's agent is made again (twice: before a use, and before the archive below, with no use after)
	const remade = (model) => app.eval(`fetch("/desk/settings", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ session: "left", profile: "${model}" }) }).then((r) => r.status)`);
	const page = /Page (t\w+)/.exec(left.answers[2])[1];
	const status = await remade("other");
	const after = await turn(app, "left", [browser({ action: "look", page, picture: false }), browser({ action: "open", target: `localhost:${PORTS[2]}/long`, picture: false })]);
	const [seen, opened] = after.answers.slice(-2);
	check(status === 200 && after.last.model === "mock-2" && seen.includes('"Home", loaded') && opened.includes('"Long", loaded') && after.questions.length === 0, `its agent made again with another model: the page and the left server are still its own (${status}, ${after.last.model}, ${seen.split("\n")[0]})`);
	await remade("mock");

	const four = await turn(app, "four", [browser({ action: "open", target: strange })], false);
	check(four.questions.length === 1 && !four.answers[0].includes("Stranger"), `a no is a no, and the yes of one conversation is not another's (${four.answers[0].slice(0, 120)})`);

	// ── a script of the model's asks whenever a command would ──
	const setMode = (session, mode) => app.eval(`fetch("/desk/settings", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ session: "${session}", mode: "${mode}" }) }).then((r) => r.status)`);
	const script = (expression) => (said) => ["browser", { action: "eval", page: /Page (t\w+)/.exec(said)?.[1] ?? evalPage, expression }];
	let evalPage = "none";
	const started = await turn(app, "eval", [browser({ action: "open", target: "made.html", picture: false }), script("document.title += '+'; document.title")]);
	evalPage = /Page (t\w+)/.exec(started.answers[0])[1];
	check(started.questions.length === 1 && started.answers[1].includes('"Made+"'), "the file opens without a question, its script asks");
	const twice = await turn(app, "eval", [script("document.title"), script("document.title")]);
	check(twice.questions.length === 2 && twice.answers.slice(-2).every((a) => a.includes('"Made+"')), `Default: each script asks, and runs with a yes (${twice.questions.length} questions; ${twice.answers.at(-1).split("\n")[1]})`);
	check(JSON.stringify(twice.questions[0]).includes("document.title"), "the question shows the script");
	const denied = await turn(app, "eval", [script("document.title = 'no'")], false);
	check(denied.questions.length === 1 && !denied.answers.at(-1).includes("Its value"), "with a no it does not run");
	for (const [mode, asks, runs] of [["accept-edits", 1, true], ["manual", 1, true], ["plan", 0, false], ["full-access", 0, true]]) {
		const status = await setMode("eval", mode);
		const t = await turn(app, "eval", [script("document.title")]);
		check(status === 200 && t.questions.length === asks && t.answers.at(-1).includes('"Made+"') === runs, `${mode}: ${t.questions.length} questions, ${runs ? "it runs" : "it is refused"} (${t.answers.at(-1).slice(0, 80).replace(/\n/g, " ")})`);
	}
	const throws = await turn(app, "eval", [script("throw new Error('x')")]);
	check(/It threw: Error: x/.test(throws.answers.at(-1)) && /may have taken effect/.test(throws.answers.at(-1)), "a script that throws: the model reads that it may have taken effect");
	await turn(app, "eval", [browser({ action: "close", page: evalPage })]);

	const act = (session, what) => app.eval(`fetch("/desk/work", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ session: "${session}", act: "${what}" }) }).then(async (r) => r.status + " " + (await r.text()))`);
	const open = (await modelViews(app)).length;
	const put = await act("left", "archive");
	check(await waitUntil(async () => (await modelViews(app)).length === open - 2, 5_000), `an archived conversation's pages are closed, the others stay (${put})`);

	// ── the window nobody sees ──
	const windows = () => app.main(`electron.BaseWindow.getAllWindows().map((w) => ({ seen: w.isVisible(), focus: w.isFocused(), can: w.isFocusable(), listed: !w.excludedFromShownWindowsMenu, size: w.contentView.children.length }))`);
	const unseen = async (when) => { const all = await windows(); const its = all.filter((w) => !w.listed); check(all.length === 2 && its.length === 1 && !its[0].seen && !its[0].focus && !its[0].can && its[0].size > 0, `${when}: the pages' window is not shown, not listed and cannot be typed into${all.length === 2 ? "" : ` (${JSON.stringify(all)})`}`); return all.find((w) => w.listed)?.seen; };
	await unseen("with pages open");
	// macOS making the app active shows its window again (main.ts): were that to happen in between, the line below says so
	await app.main(`(globalThis.active = 0, electron.app.on("did-become-active", () => globalThis.active++), electron.BaseWindow.getAllWindows().find((w) => !w.excludedFromShownWindowsMenu).close(), 0)`);
	await sleep(800);
	check((await unseen("the window closed")) === false && alive(app.pid), `closing the window hides it and the app goes on, as before (made active ${await app.main("globalThis.active")} times since)`);
	await app.main(`(electron.app.emit("activate"), 0)`);
	await sleep(800);
	check((await unseen("the Dock icon pressed")) === true, "the app's own window comes back");
	await app.main(`(electron.Menu.sendActionToFirstResponder("arrangeInFront:"), electron.app.hide(), 0)`);
	await sleep(800);
	await app.main("(electron.app.show(), 0)");
	await sleep(800);
	await unseen("Bring All to Front, then the app hidden and shown");

	const shown = await app.main("electron.BaseWindow.getAllWindows().filter((w) => w.isVisible()).length");
	check(shown === 1 && (await modelViews(app)).length >= 4, `the person sees Kiso's one window (${shown} now, ${front} at the start), with ${(await modelViews(app)).length} pages open`);
	// a background task outlives the app by design (ADR-0058): its runner and what that runs are not counted
	const all = below(app.pid);
	const tasksOf = new Set(all.filter((p) => p.command.includes("task-runner")).flatMap((p) => [p.pid, ...below(p.pid).map((q) => q.pid)]));
	const kids = all.map((p) => p.pid).filter((pid) => !tasksOf.has(pid));
	await app.quit(true);
	await app.exited;
	await sleep(1_500);
	const stay = kids.filter(alive);
	check(kids.length > 4 && stay.length === 0, `after a quit with pages open none of its ${kids.length} processes is left (${stay.join(", ")})`);
	const answer = (port) => fetch(`http://127.0.0.1:${port}/hits`).then(() => true, () => false);
	console.log(`(the background task's server ${(await answer(PORTS[0])) ? "goes on" : "ended"}, the promoted command's ${(await answer(PORTS[1])) ? "goes on" : "ended"})`);
}
{
	const app = await start({ home: home(), workspace, env: { KISO_DESKTOP_BROWSER: "1", KISO_WEB_MODE: "full-access" } });
	const full = await turn(app, "full", [browser({ action: "open", target: strange }), browser({ action: "open", target: "made.html", picture: false }), browser({ action: "open", target: app.origin })]);
	check(full.questions.length === 0 && full.answers[0].includes('"Stranger", loaded') && /^Page/.test(full.answers[1]) && /Kiso's own address/.test(full.answers[2]), `full access: a stranger's port and a file open without a question, Kiso's own address does not (${full.questions.length} questions ${JSON.stringify(full.questions).slice(0, 300)} | ${full.answers.map((a) => a.split("\n")[0]).join(" | ")})`);
	const stood = /Page (t\w+)/.exec(full.answers[0])[1];
	await app.eval(`fetch("/desk/settings", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ session: "full", mode: "default" }) }).then((r) => r.status)`);
	const reach = () => app.main(`electron.webContents.getAllWebContents().find((w) => w.getURL() === ${JSON.stringify(strange)}).executeJavaScript('fetch("/x", { cache: "no-store" }).then(() => "reached", () => "refused")')`);
	check(await waitUntil(async () => (await reach()) === "refused", 4_000), "full access left, with no use of the tool since: the page no longer reaches the stranger's server");
	const no = await turn(app, "full", [browser({ action: "look", page: stood })], false);
	check(no.questions.length === 1 && !no.answers.at(-1).includes("Stranger"), `a look at it asks, and a no is a no (${no.answers.at(-1).slice(0, 60)})`);
	const yes = await turn(app, "full", [browser({ action: "look", page: stood }), browser({ action: "open", target: strange })]);
	check(yes.questions.length === 1 && yes.answers.slice(-2).every((a) => a.includes('"Stranger", loaded')), `with a yes it is seen, and the port is asked about once (${yes.questions.length})`);
	const host = app.host();
	process.kill(host, "SIGKILL");
	check(await waitUntil(async () => (await modelViews(app)).length === 0, 10_000), "the host killed: its pages are closed");
	await app.quit(true);
	await app.exited;
}

// ── what the person sees of it: the page's card, read from the tool's own answers, and its Open ──
{
	const app = await start({ home: home(), workspace, env: { KISO_DESKTOP_BROWSER: "1", KISO_WEB_MODE: "full-access" } });
	writeFileSync(join(workspace, "broken.html"), `<title>Broken</title><h1>Broken</h1><img src="https://pictures.example.com/a.png"><script>console.error("No rows"); draw();</script>`);
	const broken = await turn(app, "card", [browser({ action: "open", target: strange }), browser({ action: "open", target: "broken.html", width: 390 })]);
	check(await waitUntil(() => app.eval(`(document.querySelector('[data-work="card"]')?.click(), document.querySelector("[data-kind=page-card]") !== null)`), 20_000), `the conversation shows a card (${broken.answers[1].split("\n")[0]})`);
	// its texts, not innerText: that is empty while Chromium has not drawn the turn (content-visibility), as in a window behind others
	const says = async () => (await app.eval(`(() => { const all = [], walk = document.createTreeWalker(document.querySelector("[data-kind=page-card]"), NodeFilter.SHOW_TEXT); while (walk.nextNode()) all.push(walk.currentNode.data); return all.join(" "); })()`)).replace(/\s+/g, " ");
	check((await waitUntil(() => app.eval(`[...document.querySelectorAll("[data-kind=page-card] .tn-img")].map((i) => i.naturalWidth > 0).join() === "true,true"`), 10_000)) && /^Broken 2 console errors · 1 refused address broken\.html 390 wide/.test(await says()), `with the two pictures and what is wrong (${await says()})`);
	const own = () => app.main(`electron.webContents.getAllWebContents().map((w) => w.getURL()).filter((u) => u === ${JSON.stringify(strange)}).length`);
	check((await app.count("[data-kind=panel]")) === 0 && (await own()) === 1, "and nothing opened by itself in the person's tabs");
	// the person went to another app between the press and the answer: Kiso does not come back to the front
	await app.main(`(globalThis.active = 0, electron.app.on("did-become-active", () => globalThis.active++), electron.app.hide(), 0)`);
	await waitUntil(() => app.main("electron.app.isHidden()"), 5_000);
	await app.eval(`(document.querySelector("[data-kind=page-card] .tn").click(), true)`);
	await waitUntil(() => app.eval(`document.querySelector("[data-kind=page-card]").dataset.open === "true"`), 5_000);
	await app.eval(`(document.querySelector("[data-act=page-open]").click(), true)`);
	check(await waitUntil(async () => (await own()) === 2, 15_000), "Open: the same address, in a view of the person's own beside the model's");
	await sleep(1_000);
	check((await app.main("electron.app.isHidden()")) === true && (await app.main("globalThis.active")) === 0, "and the app, hidden, stays behind the others");
	await app.main("(electron.app.show(), 0)");
	check(await waitUntil(() => app.eval(`document.querySelector("[data-kind=anew]")?.innerText.startsWith("Loaded anew in your own tab") === true`), 5_000), "the tab says that it was loaded anew");
	await app.quit(true);
	await app.exited;
}

// ── the request's bytes ──
/** the first request of a conversation, with what differs by itself put aside: the home's own path */
async function first(open) {
	const from = requests.length;
	const dir = home();
	const end = await open(dir);
	await waitUntil(() => requests.length > from, 30_000);
	await end();
	return requests[from].raw.replaceAll(dir, "HOME").replaceAll(realpathSync(dir), "HOME");
}
const inApp = (env) => async (dir) => { const app = await start({ home: dir, workspace, env }); steps = []; await app.eval(`fetch("/v1/sessions/same/run", { method: "POST", headers: { "content-type": "application/json" }, body: '{"input":"go"}' }).then((r) => r.text())`); return async () => { await app.quit(true); await app.exited; }; };
const inWeb = async (dir) => { const host = await launch({ data: dir, workspace, env: { KISO_WEB_MODE: "full-access", KISO_DESKTOP_BROWSER: "1" } }); steps = []; await fetch(`${host.origin}/v1/sessions/same/run`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${host.token}` }, body: '{"input":"go"}' }); return async () => { host.child.kill("SIGTERM"); await new Promise((ok) => host.child.once("exit", ok)); }; };
/** the terminal, which never reads the variable: its first request, with it and without */
const inTerminal = (flag) => async (dir) => {
	steps = [];
	const child = spawn(process.execPath, [fileURLToPath(new URL("../../../cli/dist/index.js", import.meta.url)), "-p", "go"], { cwd: workspace, env: { PATH: process.env.PATH, HOME: dir, KISO_HOME: dir, ...(flag === undefined ? {} : { KISO_DESKTOP_BROWSER: flag }) }, stdio: "ignore" });
	await new Promise((ok) => child.once("exit", ok));
	return async () => undefined;
};
const term = [await first(inTerminal(undefined)), await first(inTerminal("1"))];
check(term[0] === term[1] && !term[0].includes('"browser"'), `the terminal sends the same request with the variable and without it, and no such tool (${Buffer.byteLength(term[0])} bytes)`);
const off = await first(inApp({ KISO_DESKTOP_BROWSER: "0" }));
const unset = await first(inApp({ KISO_DESKTOP_BROWSER: undefined }));
const on = await first(inApp({ KISO_DESKTOP_BROWSER: "1" }));
const web = await first(inWeb);
if (process.env.KISO_PROOF_SAVE) writeFileSync(process.env.KISO_PROOF_SAVE, JSON.stringify({ off, web }));
const without = (raw) => { const body = JSON.parse(raw); body.tools = body.tools.filter((t) => t.function.name !== "browser"); return body; };
check(!off.includes('"browser"'), `off, by 0: no such tool (${Buffer.byteLength(off)} bytes)`);
check(unset === on, "on by default: with no variable the request is the one with 1, byte for byte");
check(web === off, `\`kiso web\` sends the app's request byte for byte, whatever the variable says there (${Buffer.byteLength(web)} bytes)`);
check(on !== off && JSON.stringify(without(on)) === JSON.stringify(JSON.parse(off)), `on: the tool, and no other byte of the request changed (${Buffer.byteLength(on) - Buffer.byteLength(off)} bytes more)`);

for (const port of PORTS) await fetch(`http://127.0.0.1:${port}/end`).catch(() => undefined);
stranger.close();
model.close();
model.closeAllConnections();
verdict();
