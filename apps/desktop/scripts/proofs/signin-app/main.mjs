// Electron's main for scripts/proofs/signin.mjs: a call of the model's that met a sign-in on an outside site waits until the person gives
// the page back, and answers with the page then (ADR-0069 Amendment 3). The real web host, the real browser tool, and pages.js over the real
// tabs and the outside partition's real proxy, in this one process (host-process.ts and main.ts split them in two); a scripted model
// behind a provider's wire; a public site served here as outside-app serves its own. The C round's C2-T-4 and C2-T-2, replayed: the person
// signs in 2 s after the hand-over and gives the page back, while the model would have gone on. Prints ok/FAIL lines; the exit code is the
// verdict.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { createServer as plain } from "node:http";
import { createServer } from "node:https";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { app, BaseWindow, WebContentsView } from "electron";
import { waitsOn } from "../../../../../packages/browser/dist/live.js";
import { ModelPages } from "../../../../../packages/browser/dist/pages.js";
import { dialing } from "../../../../../packages/browser/dist/proxy.js";
import { BrowserTabs } from "../../../../../packages/browser/dist/tabs.js";
import { BrowserTools } from "../../../../../packages/browser/dist/tool.js";
import { checker, sleep, waitUntil } from "../../../../web/scripts/proofs/lib.mjs";
import { setNames } from "../../../../../packages/browser/dist/names.js";
import { KISO } from "../../../dist/browser/names.js";

setNames(KISO);

const { check, verdict } = checker("sign-in wait");
process.on("unhandledRejection", (e) => (console.log(`FAIL the proof threw: ${e?.stack ?? e}`), app.exit(1)));
app.commandLine.appendSwitch("use-mock-keychain");
app.commandLine.appendSwitch("ignore-certificate-errors");
app.enableSandbox();
if (process.platform === "darwin") app.setActivationPolicy("accessory");
app.on("window-all-closed", () => undefined);

const dir = mkdtempSync(join(tmpdir(), "kiso-signin-"));
execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", join(dir, "k.pem"), "-out", join(dir, "c.pem"), "-days", "1", "-subj", "/CN=proof.test"], { stdio: "ignore" });
const tls = { key: readFileSync(join(dir, "k.pem")), cert: readFileSync(join(dir, "c.pem")) };

// the site: a sign-in page, and a page whose link goes to one
const FORM = `<form method="post"><input name="user"><input type="password" name="pw"><button>Sign in</button></form>`;
const shop = createServer(tls, (req, res) => {
	res.writeHead(200, { "content-type": "text/html" });
	const path = req.url.split("?")[0];
	if (path === "/home") return res.end(`<title>Shop</title><h1>Shop</h1><a href="/login">Your orders</a>`);
	res.end(`<title>Sign in</title><p>LOGIN-PAGE-WORDS</p>${FORM}`);
});
await new Promise((ok) => shop.listen(0, "127.0.0.1", ok));
dialing.current = {
	lookup: async (name) => (name === "shop.test" ? ["93.184.216.20"] : Promise.reject(new Error("ENOTFOUND"))),
	connect: (_address, _port) => connect(shop.address().port, "127.0.0.1"),
};

// the model: each request takes the next step, which reads the request; a step is words, or the calls of one response
const requests = [];
let steps = [];
const chunk = (delta, finish = null) => `data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", model: "m", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
const model = plain((req, res) => {
	let raw = "";
	req.on("data", (d) => (raw += d));
	req.on("end", async () => {
		const body = JSON.parse(raw || "{}");
		requests.push(Date.now());
		const step = (await Promise.resolve(steps.shift()?.(body)).catch((e) => (console.log(`FAIL a step threw: ${e?.stack ?? e}`), "Done."))) ?? "Done.";
		res.writeHead(200, { "content-type": "text/event-stream" });
		if (typeof step === "string") return res.end(`${chunk({ role: "assistant", content: step })}${chunk({}, "stop")}data: [DONE]\n\n`);
		const calls = step.map(([name, input], index) => ({ index, id: `c${requests.length}-${index}`, type: "function", function: { name, arguments: JSON.stringify(input) } }));
		res.end(`${chunk({ role: "assistant", tool_calls: calls })}${chunk({}, "tool_calls")}data: [DONE]\n\n`);
	});
});
await new Promise((ok) => model.listen(0, "127.0.0.1", ok));
const origin = `http://127.0.0.1:${model.address().port}`;
/** the result of each tool call in a request, by the name of the tool */
const results = (body) => body.messages.filter((m) => m.role === "tool").slice(-2).map((m) => String(m.content));

const home = mkdtempSync(join(tmpdir(), "kiso-signin-home-"));
const workspace = realpathSync(mkdtempSync(join(tmpdir(), "kiso-signin-work-")));
mkdirSync(home, { recursive: true });
writeFileSync(join(home, "config.json"), JSON.stringify({ model: "mock", models: { mock: { kind: "openai-compat", model: "mock-1", baseUrl: `${origin}/v1`, apiKeyEnv: "MOCK_ENDPOINT_KEY", contextWindow: 200_000 } } }));
writeFileSync(join(home, "auth.json"), JSON.stringify({ version: 1, credentials: { [`endpoint:${origin}`]: { type: "api-key", key: "sk-mock-0000", savedAt: 1 } } }));
Object.assign(process.env, { KISO_HOME: home, KISO_WEB_DATA: home, KISO_WEB_WORKSPACE: workspace, KISO_WEB_MODE: "full-access", KISO_WEB_FOLLOWUP: "off", KISO_AUTO_TITLE: "off", KISO_WEB_MIN_FG_MS: "0", KISO_NO_UPDATE_CHECK: "1" });
delete process.env.MOCK_ENDPOINT_KEY;
const { startFromEnv } = await import("@vincemakes/kiso-web/dist/main/env.js");

void app.whenReady().then(proof);

async function proof() {
	const window = new BaseWindow({ width: 900, height: 700, show: false, closable: false });
	window.showInactive();
	const kiso = new WebContentsView();
	window.contentView.addChildView(kiso);
	await kiso.webContents.loadURL("about:blank");
	const heard = [];
	// what kiso's page hears, and the host, of a conversation waiting for a sign-in: as main.ts wires it
	const hosted = {};
	const signIns = waitsOn((work, on) => hosted.host?.browserWaits(work, on));
	const tabs = new BrowserTabs(window, kiso, () => new Set(), (event) => (heard.push({ ...event, at: Date.now() }), signIns(event)), () => undefined);
	const pages = new ModelPages(tabs, () => new Set(), () => undefined, async () => ({ listeners: new Map(), processes: new Map() }));
	// main's half of the tool, as main.ts wires it, and the host's
	const tools = new BrowserTools((m) => {
		if (m.type === "browser") void pages.answer(m.work, m.call, m.commands, m.full, m.id).then((reply) => tools.answer(m.id, reply));
		else if (m.type === "cancel") pages.cancel(m.id);
		else if (m.type === "commands") pages.commands(m.work, m.commands, m.full);
		else pages.end(m.work);
	}, KISO);
	const token = "proof-token-0000";
	const host = (hosted.host = await startFromEnv({ port: 0, token, browser: tools.for }));
	/** the conversation's row, as the list and the phone read it */
	const rowState = (id) => fetch(`${host.origin}/desk/history`, { headers: { authorization: `Bearer ${token}` } }).then((r) => r.json()).then((h) => h.works.find((w) => w.id === id)?.state ?? null, () => null);
	const api = (session, action, body) => fetch(`${host.origin}/v1/sessions/${session}/${action}`, { method: body === undefined ? "GET" : "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
	/** a run of the conversation, the site's card allowed as the person would; done when it has ended */
	const run = async (session, input) => {
		await api(session, "run", { input });
		const answered = new Set();
		return waitUntil(async () => {
			const now = await api(session, "state").then((r) => r.json()).catch(() => undefined);
			if (now === undefined) return false;
			for (const q of now.pendingApprovals ?? []) if (!answered.has(q.decisionId)) (answered.add(q.decisionId), await api(session, "approve", { decisionId: q.decisionId, allow: true }));
			return steps.length === 0 && now.running === false;
		}, 60_000, 200);
	};
	/** the page the person was handed, once they have it, and when */
	const handed = async () => {
		const had = await waitUntil(() => heard.some((e) => e.type === "model" && e.holder !== "agent"), 20_000);
		const event = heard.find((e) => e.type === "model" && e.holder !== "agent");
		return had ? event : undefined;
	};
	/** the requests to the model from the hand-over to the return */
	const between = (from, to) => requests.filter((at) => at >= from && at <= to).length;
	/** the person signs in (the field goes, their page says so) and, a moment later, presses Return control */
	const signIn = async (tab) => {
		await sleep(2_000);
		await tabs.get(tab).view.webContents.executeJavaScript(`document.body.innerHTML = "<h1>SIGNED-IN-WORDS</h1><p>Order 1042</p>"; 1`);
		await sleep(1_000);
	};

	// ── C2-T-4's order: the page is handed over at the sign-in; the person signs in 2 s later and gives it back ──
	let waited;
	let fourth;
	steps = [
		() => [["browser", { action: "open", target: "https://shop.test/login", picture: false }]],
		(body) => ((fourth = results(body).at(-1)), "Done."),
	];
	const ran = run("c2t4", "Find my last order on shop.test.");
	const held4 = await handed();
	check(held4 !== undefined, "the sign-in page is handed to the person");
	if (held4 !== undefined) {
		check(await waitUntil(async () => (await rowState("c2t4")) === "waiting", 5_000, 100), `while the person has the page, the conversation's row waits, as for an approval (${await rowState("c2t4")})`);
		check(heard.some((e) => e.type === "model" && e.tab === held4.tab && e.holder === "human" && e.waits === true), "and kiso's page hears the page waiting for a sign-in");
		await signIn(held4.tab);
		heard.length = 0;
		const back = Date.now();
		tabs.take(held4.tab, true);
		waited = between(held4.at, back) === 0;
		const after = await rowState("c2t4");
		check(after !== "waiting", `control returned: the row no longer waits (${after})`);
	}
	check(await ran, "the run ends");
	check(waited === true, `no request went to the model while the page was the person's (${requests.length} in all)`);
	check(fourth?.includes("SIGNED-IN-WORDS") === true && !/shows a sign-in|LOGIN-PAGE-WORDS/.test(fourth ?? ""), `the call's answer is the page as the person left it: ${String(fourth).slice(0, 200)}`);

	// ── C2-T-2's order: an act lands on a sign-in while a command of the same response runs; the person signs in and gives it back ──
	let second;
	let at;
	steps = [
		() => [["browser", { action: "open", target: "https://shop.test/home", picture: false }]],
		(body) => {
			at = results(body).at(-1);
			const page = /Page (t\w+)/.exec(at)?.[1];
			const snapshot = /Snapshot (s\d+)/.exec(at)?.[1];
			const target = /\[(e\d+)\] link "Your orders"/.exec(at)?.[1];
			return [["shell", { command: "sleep 1 && echo SHELL-DONE" }], ["browser", { action: "click", page, snapshot, target }]];
		},
		(body) => ((second = results(body)), "Done."),
	];
	const ran2 = run("c2t2", "Look at my orders on shop.test.");
	const held2 = await handed();
	check(held2 !== undefined, `the click's sign-in hands the page over (${String(at).slice(0, 120)})`);
	let waited2;
	if (held2 !== undefined) {
		await signIn(held2.tab);
		const back = Date.now();
		tabs.take(held2.tab, true);
		waited2 = between(held2.at, back) === 0;
	}
	check(await ran2, "the run ends");
	check(waited2 === true, "no request went to the model while the page was the person's, though the command of the same response had ended");
	check(second?.[0]?.includes("SHELL-DONE") === true, `the command of the same response ran to its end: ${String(second?.[0]).slice(0, 80)}`);
	check(/^The person took over t\w+ as it ended: what it did stands\.\n/.test(second?.[1] ?? "") && second[1].includes("SIGNED-IN-WORDS") && !/Look again once it is given back/.test(second[1]), `the click's answer: what it did stands, then the page as the person left it: ${String(second?.[1]).slice(0, 200)}`);

	await host.stopRuns().catch(() => undefined);
	await host.close(2_000).catch(() => undefined);
	pages.stop();
	model.close();
	shop.close();
	verdict();
	app.exit(process.exitCode ?? 0);
}
