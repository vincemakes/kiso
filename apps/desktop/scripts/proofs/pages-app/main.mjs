// Electron's main for scripts/proofs/pages.mjs: browser/pages.js, main's half of the model's tool, over the real tabs, the real process
// table and servers that are processes of their own. Every sentence checked here is one the model reads.
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { app, BaseWindow, dialog, nativeImage, WebContentsView } from "electron";
import { readSystem } from "../../../../../packages/browser/dist/owner.js";
import { ModelPages } from "../../../../../packages/browser/dist/pages.js";
import { BrowserTabs } from "../../../../../packages/browser/dist/tabs.js";
import { checker, sleep, waitUntil } from "../../../../web/scripts/proofs/lib.mjs";
import { setNames } from "../../../../../packages/browser/dist/names.js";
import { KISO } from "../../../dist/browser/names.js";

setNames(KISO);

const { check, verdict } = checker("pages");
process.on("unhandledRejection", (e) => (console.log(`FAIL the proof threw: ${e?.stack ?? e}`), app.exit(1)));
app.commandLine.appendSwitch("use-mock-keychain");
app.enableSandbox();
// the proof runs on a desk someone works at: it never takes the keyboard, and a Cmd+W meant for another window cannot end it
if (process.platform === "darwin") app.setActivationPolicy("accessory");
// someone closed the window or quit the app: the proof is not over
app.on("before-quit", () => (console.log("FAIL the app was told to quit before its end"), app.exit(1)));
const children = new Set();
process.on("exit", () => children.forEach((c) => c.kill("SIGKILL")));

/** A server as a command runs it: a process of its own, `port` 0 for any. */
async function serve(port = 0, other = "") {
	const child = spawn(process.execPath, [fileURLToPath(new URL("./server.mjs", import.meta.url)), String(port), String(other)], { env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" }, stdio: ["ignore", "pipe", "inherit"] });
	children.add(child);
	const at = Number(await new Promise((ok) => child.stdout.once("data", (d) => ok(String(d)))));
	const ended = new Promise((ok) => child.once("exit", ok));
	return { pid: child.pid, port: at, url: (path = "/") => `http://127.0.0.1:${at}${path}`, hits: async () => (await fetch(`http://127.0.0.1:${at}/hits`)).json(), stop: async () => (child.kill("SIGKILL"), await ended) };
}
const VIEW = { width: 1280, scroll: 0, picture: true };
const idOf = (reply) => /^Page (t\w+):/.exec(reply.text)?.[1];
/** the colour in the middle of a picture's row, as "red" or "blue" */
const colour = (picture, y) => {
	const image = nativeImage.createFromBuffer(Buffer.from(picture));
	const { width } = image.getSize();
	const [b, , r] = image.toBitmap().subarray((y * width + (width >> 1)) * 4);
	return r > b ? "red" : "blue";
};

void app.whenReady().then(proof);

/** the native dialogs Electron was asked for: none of them opens here */
const dialogs = [];
dialog.showMessageBox = async (...given) => (dialogs.push(given.at(-1).message), { response: 0 });

async function proof() {
	const window = new BaseWindow({ width: 900, height: 700, show: false, closable: false });
	window.showInactive();
	window.on("close", () => console.log("FAIL the proof's window was closed"));
	const page = new WebContentsView();
	window.contentView.addChildView(page);
	await page.webContents.loadURL("about:blank");
	const kiso = await serve();
	const other = await serve();
	const mine = await serve(0, other.port);
	let pages;
	const tabs = new BrowserTabs(window, page, () => new Set([kiso.port]), () => undefined, (e) => pages.heard(e));
	/** what the system answers, when a check says other than the truth */
	let system = readSystem;
	pages = new ModelPages(tabs, () => new Set([kiso.port]), () => kiso.pid, () => system());
	const open = (work, url, commands, more = {}, full = false) => pages.answer(work, { op: "open", url, file: false, allowed: false, ...VIEW, ...more }, commands.map((pid) => ({ pid })), full);
	const look = (work, id, commands, more = {}, full = false) => pages.answer(work, { op: "look", page: id, allowed: false, ...VIEW, ...more }, commands.map((pid) => ({ pid })), full);
	const run = (work, id, expression, commands = [mine.pid], full = false) => pages.answer(work, { op: "eval", page: id, expression }, commands.map((pid) => ({ pid })), full);
	const close = (work, id) => pages.answer(work, { op: "close", page: id }, []);

	// ── the conversation's own server ──
	const home = await open("one", mine.url(), [mine.pid]);
	const first = idOf(home);
	check(home.error === undefined && first !== undefined && home.text.includes(`${mine.url()} "Home", loaded`), `its own server opens without a question (${home.text.split("\n")[0]})`);
	check(home.text.includes('heading 1 "Hello"') && home.text.includes("text: Some text .") && home.text.includes('button "Save" (disabled)'), "with its outline");
	check(!home.text.includes("hunter2") && home.text.includes('textbox "Password"'), "a password in a field is not in it");
	const size = nativeImage.createFromBuffer(Buffer.from(home.picture)).getSize();
	check(size.width === 1280 && size.height === 800, `and a picture of ${size.width} x ${size.height}, ${home.picture.length} bytes`);
	check((await look("one", first, [mine.pid], { picture: false })).picture === undefined, "no picture when none is wanted");
	check((await look("one", first, [mine.pid], { width: 390 })).text.includes("390 x 800"), "a narrower width is taken");

	// ── a page 20 screens long, a phone's width ──
	const long = await open("one", mine.url("/long"), [mine.pid]);
	const longId = idOf(long);
	if (process.env.KISO_PROOF_TRACE) console.error(long.text);
	check(long.text.includes("the page is 16000 high") && colour(long.picture, 400) === "red" && long.text.includes('"Screen 20"'), "a page 20 screens long: the first screen in the picture, all of it in the outline");
	const down = await look("one", longId, [mine.pid], { scroll: 800 * 11 });
	check(down.text.includes("from 8800 down") && colour(down.picture, 5) === "blue" && colour(down.picture, 795) === "blue", "`scroll` shows its twelfth screen");
	const past = await look("one", longId, [mine.pid], { scroll: 99_999 });
	check(past.text.includes("from 15200 down") && past.text.includes("cannot be scrolled to 99999"), "and past the end says where it stands");
	const phone = await open("one", mine.url("/phone"), [mine.pid], { width: 390 });
	check(phone.text.includes('"wide 390"') && nativeImage.createFromBuffer(Buffer.from(phone.picture)).getSize().width === 390, "a phone's width reaches the page");
	const same = [];
	for (const scroll of [0, 300]) same.push(await pages.answer("one", { op: "look", page: idOf(phone), allowed: false, scroll, picture: true }, [{ pid: mine.pid }]));
	check(same.every((r) => r.text.includes("shows 390 x 800") && r.text.includes('"wide 390"') && nativeImage.createFromBuffer(Buffer.from(r.picture)).getSize().width === 390), "two looks that name no width keep the phone's, and say it");
	const wider = await look("one", idOf(phone), [mine.pid], { width: 700, picture: false });
	const still = await pages.answer("one", { op: "look", page: idOf(phone), allowed: false, scroll: 0, picture: false }, [{ pid: mine.pid }]);
	check(wider.text.includes("would show 700 x 800") && still.text.includes("would show 700 x 800"), "and then the last one given");
	await close("one", idOf(phone));
	check((await close("one", longId)).text === `Closed ${longId}.` && /no page .* now: it was closed/.test((await look("one", longId, [mine.pid])).text), "a closed page is gone, in words");

	// ── a page that moves, in the window nobody sees ──
	const moves = await open("one", mine.url("/moves"), [mine.pid]);
	const counts = (reply) => /frames (\d+) ticks (\d+)/.exec(reply.text).slice(1).map(Number);
	const [f0, k0] = counts(moves);
	const at = Date.now();
	const later = await look("one", idOf(moves), [mine.pid]);
	const [f1, k1] = counts(later);
	check(f1 - f0 > 10 && k1 - k0 > 5, `animation frames and timers run there (${f1 - f0} frames and ${k1 - k0} ticks in ${Date.now() - at} ms)`);
	check(moves.text.includes("turned") && colour(moves.picture, 700) === "blue", "and a transition of 200 ms is over in the first picture");
	await close("one", idOf(moves));

	// ── a page that writes to its server while loading ──
	const writes = await open("one", mine.url("/writes"), [mine.pid]);
	check(writes.error === undefined && (await mine.hits()).filter((h) => h === "POST /write").length === 3, "a page that writes to its own server while it loads is served, each write once");
	await look("one", idOf(writes), [mine.pid]);
	check((await mine.hits()).filter((h) => h === "POST /write").length === 3 && (await mine.hits()).filter((h) => h === "GET /writes").length === 1, "and a look does not load it again");
	await close("one", idOf(writes));

	// ── refusals ──
	const refused = async (url, words, commands = [mine.pid]) => {
		const reply = await open("one", url, commands);
		check(reply.error !== undefined && words.test(reply.text) && reply.picture === undefined, `refused: ${url.slice(0, 60)} (${reply.text.split("\n")[0]})`);
	};
	await refused(other.url(), /not started by a command this conversation runs, and nobody was asked/);
	await refused("https://example.com/", /example\.com was not allowed in this conversation, and nobody was asked/);
	await refused("http://192.168.1.1/", /is a private address/);
	await refused(`http://localhost.:${mine.port}/`, /is a private address/);
	for (const url of ["javascript:alert(1)", "file:///etc/hosts", "data:text/html,x", "chrome://version", "no address"]) await refused(url, /not an HTML file of the folder or an http address/);
	await refused(`http://a:b@127.0.0.1:${mine.port}/`, /user name or a password/);
	await refused(kiso.url(), /Kiso's own address/);
	await refused("http://127.0.0.1:1/", /Nothing answers/);
	await refused(mine.url("/down"), /no page \(a download is refused\)/);
	check((await other.hits()).length === 0 && (await kiso.hits()).length === 0, "and none of them was reached");
	const reaches = await open("one", mine.url("/reaches"), [mine.pid]);
	check(/outside this computer:\n- \d\d:\d\d:\d\d https:\/\/example\.com\/a\.png/.test(reaches.text) && new RegExp(`not a server this conversation started:\\n- \\S+ http://127.0.0.1:${other.port}/data`).test(reaches.text) && !reaches.text.includes("secret"), "what a page was refused is said, without its query");
	await close("one", idOf(reaches));
	const missing = await open("one", mine.url("/missing"), [mine.pid]);
	check(missing.text.includes("HTTP 404") && missing.text.includes("Not here"), "a 404 is a page, and says so");
	await close("one", idOf(missing));

	// ── what the page logged and asked for ──
	const logs = await open("one", mine.url("/logs"), [mine.pid], { picture: false });
	if (process.env.KISO_PROOF_TRACE) console.error(logs.text);
	const again = await look("one", idOf(logs), [mine.pid], { picture: false });
	const both = `${logs.text}\n${again.text}`;
	check(both.includes('error: it broke {id: 7, token: [hidden]}') && both.includes("warning: careful") && /error: Uncaught TypeError: [^]*\/logs/.test(both) && !both.includes("quiet"), "its errors and warnings are said, and no other message");
	check(/Requests that failed:\n(- .*\n)*- \d\d:\d\d:\d\d GET \/fails Fetch, 500/.test(both) && both.includes("GET /ok?page=2&token=[hidden] Fetch, 200") && both.includes("POST /again Fetch, 200") && /\/socket WebSocket/.test(both), "and its requests, what failed first");
	check(new RegExp(`not a server this conversation started:\\n- \\S+ http://127.0.0.1:${other.port}/data`).test(both) && both.split(`:${other.port}/data`).length === 1 + 2 * 1 && !both.includes("ERR_BLOCKED_BY_CLIENT") && (await other.hits()).length === 0, "with the record on, a refused address is still refused, and said once, as a refusal");
	check(!(await look("one", idOf(logs), [mine.pid], { picture: false })).text.includes("it broke"), "nothing is said twice");
	await close("one", idOf(logs));

	const t9 = Date.now();
	const huge = await open("one", mine.url("/huge"), [mine.pid], { picture: false });
	let sizes = huge.text;
	const lacks = () => Object.entries({ console: sizes.includes("error: (a text of 2000000 characters, too long to be read)"), page: sizes.includes("text: (a text of 2000000 characters"), address: /https:\/\/example\.com\/\(an-address-of-10000\d\d-characters\)/.test(sizes) }).flatMap(([part, said]) => (said ? [] : [part]));
	for (let i = 0; i < 6 && lacks().length > 0; i++) (await sleep(300), (sizes += `\n${(await look("one", idOf(huge), [mine.pid], { picture: false })).text}`)); // on a slow machine it is busy with its text for longer than a look waits, says so, and is looked at again
	check(lacks().length === 0 && !sizes.includes("zzz"), `a text of 2 MB is not kept, in the console, the page or an address (${Date.now() - t9} ms; not said: ${lacks().join(", ") || "none"}; the text itself: ${sizes.includes("zzz") ? "there" : "no"}; busy looks: ${sizes.split("does not answer").length - 1})`);
	await close("one", idOf(huge));

	// ── what is taken out ──
	const kept = await open("one", mine.url("/secrets?token=in-the-address&tab=2"), [mine.pid]);
	await sleep(300);
	const more = await look("one", idOf(kept), [mine.pid]);
	const words = `${kept.text}\n${more.text}`;
	if (process.env.KISO_PROOF_TRACE) console.error(words);
	const SECRETS = ["horse-battery-9", "4821", "4111", "zz-token", "in-the-shadow", "in-query", "header-value", "in-the-address"];
	check(SECRETS.every((s) => !words.includes(s)), `no secret of its fields, title, address, text, console, requests or message is said (${SECRETS.filter((s) => words.includes(s)).join(", ")})`);
	check(words.includes('"Signed in as [hidden]"') && words.includes("token=[hidden]&tab=2") && words.includes("One of 1:") && words.includes('textbox "City" = "Lisbon"') && words.includes("answered with Cancel: your word is [hidden]") && words.includes("sent [hidden] and [hidden]"), "the words around them stay, a \"1\" too");
	check(!words.includes("•") && !words.includes("Electron"), "neither how long a password is, nor Electron's own warnings");
	check(words.includes("It finds what it can, not all, and it does not clean the picture."), "and the answer says so, the picture included");
	const secret = await run("one", idOf(kept), `({ a: document.querySelector("input").value, text: p.textContent, password: "x", n: 1, inner: s.shadowRoot.querySelector("input").value })`);
	check(SECRETS.every((x) => !secret.text.includes(x)) && secret.text.includes('"n":1') && secret.text.includes("One of 1:"), `nor by a script (${secret.text.split("\n")[1]})`);
	const typed = await run("one", idOf(kept), `document.querySelector("input").value = "typed-just-now-1"; document.querySelector("input").value`);
	check(!typed.text.includes("typed-just-now"), "nor what the script itself wrote there");
	await close("one", idOf(kept));
	const plain = await open("one", mine.url("/plain"), [mine.pid], { picture: false });
	await sleep(300);
	const lines = [plain, await look("one", idOf(plain), [mine.pid], { picture: false }), await run("one", idOf(plain), `"jwt=plain-in-script " + document.querySelector("p").textContent`)].map((r) => r.text).join("\n");
	if (process.env.KISO_PROOF_TRACE) console.error(lines);
	check(!/plain[- ]in/.test(lines), "a secret written as name=value or name: value is not said, in a log, the text, a message or a script's answer");
	check(["token=[hidden]", "token count=12", "tokens: 420", "API key: [hidden]", "secret = '[hidden]'", "jwt=[hidden]"].every((s) => lines.includes(s)), "and the lines around them stay");
	await close("one", idOf(plain));

	// ── a script of the model's ──
	const evals = idOf(await open("one", mine.url(), [mine.pid], { picture: false }));
	const value = async (expression) => { const r = await run("one", evals, expression); return r.error === undefined ? r.text.split("\n").slice(1).join("\n") : `${r.error}: ${r.text}`; };
	for (const [expression, wanted] of [["1 + 1", "2"], [`"a"`, `"a"`], ["undefined", "undefined"], ["null", "null"], ["1n", "1n"], ["const a = 2; ({ a, b: [1] })", `{"a":2,"b":[1]}`], ["Promise.resolve({ x: 1 })", `{"x":1}`], [`await fetch("/again").then((r) => r.status)`, "200"], [`document.querySelector("button").disabled`, "true"], ["document.title", `"Home"`], ["() => 1", "It has no JSON value: function"]]) {
		const got = await value(expression);
		check(got === wanted, `eval ${expression}: ${got}`);
	}
	const big = await value(`"x".repeat(20000)`);
	check(Buffer.byteLength(big) < 8_300 && big.includes("cut: 20002 bytes in all"), "8 KB of a long value, and it says how long it is");
	check((await value(`"x".repeat(2000000)`)).includes("too much to be read") && (await value(`["x".repeat(2000000)]`)).includes("too much to be read"), "one that is far too long is not read at all");
	const threw = await run("one", evals, `document.title = "Changed"; throw new Error("on purpose")`);
	check(threw.error === "failed" && /It threw: Error: on purpose/.test(threw.text) && /may have taken effect/.test(threw.text) && (await value("document.title")) === `"Changed"`, "one that throws says that it may have taken effect, which it had");
	check((await run("one", evals, "const loop = {}; loop.a = loop; loop")).error === "failed", "a value that is no JSON is said");
	const writes5 = async () => (await mine.hits()).filter((h) => h === "POST /write").length;
	const was = await writes5();
	for (const [what, expression] of [["a promise that never ends", `fetch("/write", { method: "POST" }); new Promise(() => 0)`], ["a loop without end", `fetch("/write", { method: "POST" }); await new Promise((ok) => setTimeout(ok, 300)); for (;;);`]]) {
		const from = Date.now();
		const late = await run("one", evals, expression);
		check(late.error === "failed" && /did not end in 5 seconds/.test(late.text) && /does not run it again/.test(late.text) && Date.now() - from < 20_000, `${what}: ${late.text.split("\n")[0]} (${Date.now() - from} ms)`);
	}
	check((await writes5()) === was + 2, "each was run once");
	const logged = await run("one", (await open("one", mine.url(), [mine.pid], { picture: false }).then(idOf)), `console.error("by the script"); 1`);
	check(logged.text.includes("error: by the script"), "what the page logs meanwhile comes with the value");
	const goes = idOf(await open("one", mine.url(), [mine.pid], { picture: false }));
	const went = await run("one", goes, `location.href = "/long"; new Promise(() => 0)`);
	check(went.error === "failed" && /may have taken effect/.test(went.text), `a page that goes elsewhere meanwhile (${went.text.split("\n")[0]})`);
	const leaves = await run("one", goes, `location.href = "https://example.com/?a=1"; 1`);
	await sleep(300);
	check(leaves.error === undefined && (await look("one", goes, [mine.pid], { picture: false })).text.includes('"Long"'), "a script cannot take the page out of this computer");
	const foreign = await run("two", goes, "1");
	check(foreign.error === "refused" && /There is no page/.test(foreign.text), "nor can another conversation's script reach it");
	system = async () => null;
	const unproved = await run("one", goes, `fetch("/write", { method: "POST" })`);
	system = readSystem;
	check(unproved.error === "refused" && (await writes5()) === was + 2, "on a page that is not proved now it is not run");
	for (const t of tabs.modelTabs("one")) if (t.id !== first) await close("one", t.id);

	// ── room over all conversations ──
	{
		const ids = [];
		for (const [work, count] of [["r1", 5], ["r2", 6]]) for (let i = 0; i < count; i++) ids.push(idOf(await open(work, mine.url(), [mine.pid], { picture: false })));
		const all = () => ["one", "r1", "r2", "r3"].flatMap((w) => tabs.modelTabs(w)).length;
		check(all() === 12, "(twelve pages are open)");
		await look("one", first, [mine.pid], { picture: false });
		await look("r1", ids[0], [mine.pid], { picture: false });
		const busy = run("r1", ids[1], "new Promise((ok) => setTimeout(() => ok(7), 2500))");
		await sleep(700);
		const thirteenth = await open("r3", mine.url(), [mine.pid], { picture: false });
		check(thirteenth.error === undefined && all() === 12 && tabs.owner(ids[2]) === undefined && tabs.owner(ids[1]) !== undefined, "a thirteenth closes the page of another conversation that was used longest ago, and passes over one in use");
		check((await busy).text.includes("7"), "whose script goes on to its end");
		const next = await look("r1", ids[2], [mine.pid]);
		check(next.error === "refused" && /closed to make room: at most 12 pages/.test(next.text) && next.text.split(ids[2]).length === 2, `its conversation is told why (${next.text})`);
		await open("r3", mine.url(), [mine.pid], { picture: false });
		const told = await look("r1", ids[0], [mine.pid], { picture: false });
		check(told.text.includes(`Page ${ids[3]} was closed to make room`) && !(await look("r1", ids[0], [mine.pid], { picture: false })).text.includes(ids[3]), "or at its next use of another page, once");
		const holds = ["one", "r1", "r2"].flatMap((w) => tabs.modelTabs(w).map((t) => run(w, t.id, "new Promise((ok) => setTimeout(ok, 3500, 1))")));
		await sleep(900);
		const none = await open("r3", mine.url(), [mine.pid]);
		check(none.error === "refused" && /in use now/.test(none.text) && all() === 12, `every other page in use: it is refused, and none is closed (${none.text})`);
		check((await Promise.all(holds)).every((r) => r.error === undefined), "and each of those calls ends as it would have");
		check(["one", "r1", "r2", "r3"].flatMap((w) => tabs.modelTabs(w)).every((t) => t.use.calls === 0), "after them no page counts as in use");
		for (const w of ["r1", "r2", "r3"]) pages.end(w);
	}

	// ── a port the person allows ──
	const judged = await pages.answer("one", { op: "judge", url: other.url() }, [{ pid: mine.pid }]);
	check(judged.ask === true, "another program's port is the person's to allow");
	const yes = await open("one", other.url(), [mine.pid], { allowed: true });
	check(yes.error === undefined && (await pages.answer("one", { op: "judge", url: other.url("/long") }, [{ pid: mine.pid }])).ask === false, "allowed once, it is not asked again in this conversation");
	check((await pages.answer("two", { op: "judge", url: other.url() }, [])).ask === true, "and it is in another one");
	await close("one", idOf(yes));

	// ── Full access ──
	const judge = async (work, what, full) => (await pages.answer(work, { op: "judge", ...what }, [], full)).ask;
	check((await judge("full", { url: other.url() }, true)) === false, "in Full access nobody is asked about another program's port");
	const free = await open("full", other.url(), [], {}, true);
	const freeId = idOf(free);
	check(free.error === undefined && (await look("full", freeId, [], {}, true)).error === undefined, "it is opened, and looked at");
	for (const [url, words] of [[kiso.url(), /Kiso's own address/], [kiso.url().replace("127.0.0.1", "localhost"), /Kiso's own address/], ["https://example.com/", /was not allowed in this conversation/], [`http://a:b@127.0.0.1:${other.port}/`, /user name or a password/]]) {
		const no = await open("full", url, [], {}, true);
		check(no.error === "refused" && words.test(no.text), `refused there too: ${url} (${no.text})`);
	}
	const inFree = tabs.modelTabs("full")[0].page;
	const reachFree = () => inFree.executeJavaScript(`fetch("/again", { cache: "no-store" }).then(() => "reached", () => "refused")`);
	check((await reachFree()) === "reached" && (await judge("full", { page: freeId }, true)) === false, "its page reaches its server");
	pages.commands("full", [], false);
	check((await reachFree()) === "refused", "Full access left: the page's requests are refused at once");
	check((await judge("full", { page: freeId }, false)) === true && (await judge("full", { url: other.url() }, false)) === true, "a look at it is asked about, and so is the port");
	const unasked = await look("full", freeId, []);
	check(unasked.error === "refused" && /opened in Full access/.test(unasked.text) && unasked.picture === undefined, `without a yes it is refused (${unasked.text})`);
	check((await open("full", other.url(), [])).error === "refused", "and so is opening it");
	check((await look("full", freeId, [], { allowed: true })).error === undefined && (await reachFree()) === "reached" && (await judge("full", { page: freeId }, false)) === false, "with a yes it is looked at, and not asked about again");
	pages.end("full");

	// ── a file's page: its origin is the host's server ──
	const file = await pages.answer("files", { op: "open", url: `http://127.0.0.1:${kiso.port}/`, file: true, allowed: false, ...VIEW }, []);
	check(file.error !== undefined && /Kiso's own address/.test(file.text), "a file's address is never kiso's own port");

	// ── two conversations ──
	const two = await open("two", mine.url(), [mine.pid]);
	check(two.error === undefined && !two.text.includes(first), "a second conversation's list does not name the first one's page");
	const across = await Promise.all([look("two", first, [mine.pid]), close("two", first), look("one", idOf(two), [mine.pid])]);
	check(across.every((r) => r.error !== undefined && /There is no page/.test(r.text) && r.picture === undefined), "neither can look at, or close, the other's page");
	pages.end("two");
	check(tabs.modelTabs("two").length === 0 && tabs.modelTabs("one").length === 1, "one ends: its pages are closed, the other's are not");

	// ── pages that do not behave ──
	const t0 = Date.now();
	const waits = await open("one", mine.url("/waits"), [mine.pid]);
	check(waits.error === undefined && waits.text.includes("still loading") && waits.text.includes("Part of it") && waits.picture?.length > 0 && Date.now() - t0 < 20_000, `a page that never finishes loading is shown as it is (${Date.now() - t0} ms)`);
	await close("one", idOf(waits));
	const t1 = Date.now();
	const hangs = await open("one", mine.url("/hang"), [mine.pid]);
	check(hangs.error !== undefined && /no answer in 10 seconds/.test(hangs.text) && Date.now() - t1 < 20_000, `one whose server never answers ends too (${Date.now() - t1} ms: ${hangs.text.split("\n")[0]})`);
	const busy = await open("one", mine.url("/busy"), [mine.pid]);
	await sleep(2_000);
	const t2 = Date.now();
	const stuck = await look("one", idOf(busy), [mine.pid]);
	check(stuck.error !== undefined && /did not answer in 4 seconds: it may be very large, or busy\./.test(stuck.text) && Date.now() - t2 < 12_000, `a script without end is said, and not waited for (${Date.now() - t2} ms)`);
	check((await close("one", idOf(busy))).error === undefined, "and its page can be closed");
	const asks = await open("one", mine.url("/asks"), [mine.pid]);
	const asked = `${asks.text}\n${(await look("one", idOf(asks), [mine.pid])).text}`;
	check(asked.includes("(alert), answered with Cancel: read me") && asked.includes("(confirm)") && asked.includes('"false"'), "a message is answered with Cancel, and said");
	check(asked.includes("(confirm), answered with Cancel: sure?") && dialogs.length === 0, `no page of the model's opened a native dialog, this one's alert and confirm included (${dialogs.join(", ")})`);
	for (const [whose, opened] of [["the person's own page", () => tabs.openPerson(mine.url("/asks"))], ["a page the person opened from the conversation", () => tabs.openOutput("one", mine.url("/asks"))]]) {
		dialogs.length = 0;
		const { tab } = opened();
		await waitUntil(() => dialogs.length === 2, 5_000);
		check(dialogs.join() === "read me,sure?", `${whose} still shows both of its messages (${dialogs.join(", ")})`);
		tabs.close(tab);
	}
	await close("one", idOf(asks));
	const pops = await open("one", mine.url("/pops"), [mine.pid]);
	await sleep(1_000);
	check(/Also open[^]*- t\w+ http/.test((await look("one", idOf(pops), [mine.pid])).text) && tabs.modelTabs("one").length === 3, "a window a page opened is a page of the conversation");
	check(tabs.modelTabs("one").every((t) => t.use.calls === 0), "and it is not in use for ever");
	for (const t of tabs.modelTabs("one")) if (t.id !== first) await close("one", t.id);

	const crash = idOf(await open("one", mine.url(), [mine.pid]));
	tabs.modelTabs("one").find((t) => t.id === crash).page.forcefullyCrashRenderer();
	await waitUntil(() => tabs.owner(crash) === undefined, 5_000);
	const crashed = await look("one", crash, [mine.pid]);
	check(crashed.error !== undefined && /it crashed, and with it what was typed in it and where it stood\. Open it again/.test(crashed.text), `a crash is said (${crashed.text})`);
	const during = idOf(await open("one", mine.url(), [mine.pid]));
	const looking = look("one", during, [mine.pid]);
	await sleep(150);
	tabs.modelTabs("one").find((t) => t.id === during).page.forcefullyCrashRenderer();
	const mid = await looking;
	check(mid.error !== undefined && /crashed/.test(mid.text), `and one during a look (${mid.text.split("\n")[0]})`);
	for (let i = tabs.modelTabs("one").length; i < 6; i++) await open("one", mine.url(), [mine.pid], { picture: false });
	const seventh = await open("one", mine.url(), [mine.pid]);
	check(seventh.error !== undefined && /At most 6 pages/.test(seventh.text) && seventh.text.includes(first), "a seventh page is refused, with the six to choose from");
	for (const t of tabs.modelTabs("one")) if (t.id !== first) await close("one", t.id);

	// ── an answer of the system's that comes late ──
	{
		const page = tabs.modelTabs("one")[0].page;
		const reach = () => page.executeJavaScript(`fetch("/again", { cache: "no-store" }).then(() => "reached", () => "refused")`);
		const old = await readSystem();
		old.listeners.delete(mine.port);
		let release;
		system = () => ((system = readSystem), new Promise((ok) => (release = () => ok(old))));
		check(await waitUntil(() => release !== undefined, 10_000), "(the 2-second watch asks, and its answer waits)");
		check((await look("one", first, [mine.pid])).error === undefined && (await reach()) === "reached", "a look asks after it and is answered first");
		release();
		await sleep(50);
		check((await reach()) === "reached", "the older answer, when it comes, takes nothing away");
	}

	// ── a page longer than one outline, rows that only a root listens to, and targets covered, moving or folded ──
	const act = (id, snapshot, target, work = "one") => pages.answer(work, { op: "act", act: "click", page: id, snapshot, target, allowed: true }, [{ pid: mine.pid }]);
	const snapOf = (reply) => /Snapshot (s\d+)/.exec(reply.text)?.[1];
	const entryOf = (reply, role, name) => new RegExp(`\\[(e\\d+)\\] ${role} "${name}"`).exec(reply.text)?.[1];
	const shownOf = (id) => tabs.modelTabs("one").find((t) => t.id === id).page.executeJavaScript("out.textContent");
	const rows = await open("one", mine.url("/rows"), [mine.pid], { picture: false });
	const rowsId = idOf(rows);
	const on = /more entries left out: to read on, look with `target` (e\d+)\)/.exec(rows.text)?.[1];
	check(on !== undefined && !rows.text.includes('"Row 850"'), `a page of 900 rows is cut, and says where to read on: ${rows.text.match(/\(.*left out.*\)/)?.[0]}`);
	let further = rows;
	for (let i = 0; i < 3 && !further.text.includes('"Row 850"'); i++) {
		const from = /look with `target` (e\d+)\)/.exec(further.text)?.[1];
		further = await look("one", rowsId, [mine.pid], { picture: false, from });
	}
	const row850 = entryOf(further, "button", "Row 850");
	check(row850 !== undefined, "and read on, row 850 has an id");
	const pressed = await act(rowsId, snapOf(further), row850);
	check(pressed.error === undefined && (await shownOf(rowsId)) === "Pressed Row 850" && !/What changed in the outline:(\n[+-] .*Row (0|1|2)\b)/.test(pressed.text), `and it is clicked, its answer read from where its outline started (${pressed.text.split("\n").slice(0, 3).join(" | ")})`);
	const gone = await look("one", rowsId, [mine.pid], { picture: false, from: "e1" });
	check(gone.text.includes("e1 is no longer on the page: the outline starts at its top.") && gone.text.includes('"Row 0"'), "a start that is not on the page: from the top, and it says so");
	const appPage = await open("one", mine.url("/app"), [mine.pid], { picture: false });
	const order = /\[(e\d+)\] clickable "Order 1007 shipped"/.exec(appPage.text)?.[1];
	check(order !== undefined, `a row only a root listens to is an entry: ${appPage.text.match(/.*clickable.*/g)?.slice(0, 2).join(" | ")}`);
	const opened = order === undefined ? undefined : await act(idOf(appPage), snapOf(appPage), order);
	check(opened?.error === undefined && (await shownOf(idOf(appPage))) === "Opened Order 1007", `and it is clicked (${opened?.text.split("\n")[0]})`);
	const covers = await open("one", mine.url("/covers"), [mine.pid], { picture: false });
	const coversId = idOf(covers);
	const covering = tabs.modelTabs("one").find((t) => t.id === coversId).page;
	const tryOn = async (name, before) => { const at = await look("one", coversId, [mine.pid], { picture: false }); await before?.(); return act(coversId, snapOf(at), entryOf(at, "button", name)); };
	const header = await tryOn("Under the header", () => covering.executeJavaScript("scrollTo(0, 550)"));
	check(header.error === undefined && (await shownOf(coversId)) === "header", `a button under a fixed header is clicked once scrolled to the middle (${header.text.split("\n")[0]})`);
	const faded = await tryOn("Under a banner", () => covering.executeJavaScript("banner()"));
	check(faded.error === undefined && (await shownOf(coversId)) === "faded", `one under a banner that fades out is clicked once it has (${faded.text.split("\n")[0]})`);
	const boxed = await tryOn("Behind a box");
	check(boxed.text === "NOT_ACTIONABLE: e" + /e(\d+)/.exec(boxed.text)?.[1] + " is covered by something else at its centre, also when scrolled to the middle. Close what covers it (a banner or a dialog) or scroll, then look again. Nothing was done." && (await shownOf(coversId)) === "faded", `one covered for good says what to do: ${boxed.text}`);
	// what the page saw of itself while the act read it: its clock, the button's centre and its animation's time, every 50 ms
	const SAMPLE = `window.trace = []; window.tracer = setInterval(() => { const b = [...document.querySelectorAll("button")].find((x) => x.textContent === "Sliding"); const r = b.getBoundingClientRect(); trace.push([Math.round(performance.now()), Math.round(r.left + r.width / 2), Math.round(b.getAnimations()[0]?.currentTime ?? -1)]); }, 50)`;
	const slide = async () => { const said = await tryOn("Sliding", () => covering.executeJavaScript(SAMPLE)); return { said, trace: await covering.executeJavaScript("clearInterval(tracer); trace") }; };
	let slid = await slide();
	// a page whose animation stood still (its frames held back) is not ours to judge: once more; one that moved and was clicked is ours
	const stood = ({ trace }) => trace.length < 2 || new Set(trace.map(([, x]) => x)).size === 1;
	if (/^Clicked/.test(slid.said.text) && stood(slid)) (console.log(`the page stood still: ${JSON.stringify(slid.trace)}`), (slid = await slide()));
	console.log(`Sliding as the page saw itself during the act ([clock ms, centre x, animation ms]): ${JSON.stringify(slid.trace.slice(0, 40))}`);
	check(/^NOT_ACTIONABLE: e\d+ is still moving after a second\. Look again once it stands still\. Nothing was done\.$/.test(slid.said.text), `one that keeps moving says so: ${slid.said.text}${stood(slid) ? " (the page stood still)" : ""}`);
	// a hover that moves the button: what counts is what is under the point pressed (T2 of 2026-12-31)
	for (const [name, key] of [["Lifts", "lift"], ["Lifts slowly", "lifts"], ["Grows", "grow"], ["Jumps", "jump"]]) {
		const moved = await tryOn(name);
		check(moved.error === undefined && (await covering.executeJavaScript(`n.${key}`)) === 1, `${name} on hover: clicked once (${moved.text.split("\n")[0]})`);
	}
	const veiled = await tryOn("Veiled");
	check(/^NOT_ACTIONABLE: The pointer moved onto e\d+ and the page changed under it\. Nothing was pressed\. Look again\.$/.test(veiled.text) && (await covering.executeJavaScript("n.veiled")) === undefined, `one a hover covers is refused, nothing pressed: ${veiled.text}`);
	const folded = await tryOn("Folded");
	check(/^NOT_ACTIONABLE: e\d+ is not shown\. It may be in a menu or tab that is closed: open that first, then look again\. Nothing was done\.$/.test(folded.text), `one of no size says what to do: ${folded.text}`);
	// a link that wraps over two lines: its first box is clicked, not the middle of the box around both, which is other text
	const wraps = await look("one", coversId, [mine.pid], { picture: false });
	const wrapped = await act(coversId, snapOf(wraps), entryOf(wraps, "link", "aaaa bb"));
	check(wrapped.error === undefined && (await covering.executeJavaScript("n.wrap")) === 1, `a link that wraps is clicked once (${wrapped.text.split("\n")[0]})`);
	// a checkbox drawn in its label, the real one of no size: clicked on its label
	const boxes = await look("one", coversId, [mine.pid], { picture: false });
	const agreed = await act(coversId, snapOf(boxes), entryOf(boxes, "checkbox", "I agree"));
	check(agreed.error === undefined && (await covering.executeJavaScript("n.agree")) === 1, `a styled checkbox is ticked once, on its label (${agreed.text.split("\n")[0]})`);
	// a checkbox whose label is a link: the click would open the link, not tick the box
	const termsAt = await look("one", coversId, [mine.pid], { picture: false });
	const terms = await act(coversId, snapOf(termsAt), new RegExp('\\[(e\\d+)\\] checkbox "Terms of the shop"').exec(termsAt.text)?.[1]);
	check(/^NOT_ACTIONABLE: e\d+ is covered by something else at its centre/.test(terms.text) && (await covering.executeJavaScript("[n.terms, n['terms-box']]")).every((v) => v === undefined), `a checkbox whose label is a link is refused, and neither is pressed (${terms.text.split("\n")[0]})`);
	// a frame under the point: the click would land inside it, and frames are never acted on
	const framed = await tryOn("Framed");
	check(/^NOT_ACTIONABLE: e\d+ is covered by something else at its centre/.test(framed.text) && (await covering.executeJavaScript("n.framed")) === undefined, `one whose centre is a frame is refused, nothing pressed: ${framed.text.split("\n")[0]}`);
	for (const id of [rowsId, idOf(appPage), coversId]) await close("one", id);

	// ── the end of a permission ──
	const live = tabs.modelTabs("one")[0].page;
	const reach = () => live.executeJavaScript(`fetch("/again", { cache: "no-store" }).then(() => "reached", () => "refused")`);
	check((await reach()) === "reached", "the page reaches its server");
	system = async () => null;
	const silent = await look("one", first, [mine.pid]);
	check(silent.error !== undefined && /did not say whose server/.test(silent.text) && (await reach()) === "refused", "when the system does not answer, nothing is proved and nothing is let through");
	system = readSystem;
	check((await look("one", first, [mine.pid])).error === undefined && (await reach()) === "reached", "and when it does again, it is");
	system = async () => { const now = await readSystem(); return { ...now, processes: new Map([...now.processes].map(([pid, row]) => [pid, pid === mine.pid ? { ...row, started: "another time" } : row])) }; };
	const reused = await look("one", first, [mine.pid]);
	check(reused.error !== undefined && /no longer this conversation's/.test(reused.text) && (await reach()) === "refused", "a process number that came back with another start time is not the command");
	system = readSystem;
	await look("one", first, [mine.pid]);
	pages.commands("one", [], false);
	check((await reach()) === "refused", "a command that ended takes its server's permission with it at once");
	await look("one", first, [mine.pid]);
	check((await reach()) === "reached", "(it runs)");
	await mine.stop();
	const thief = await serve(mine.port);
	check(await waitUntil(async () => (await reach()) === "refused", 10_000), "a port taken by another program between two looks is refused before the next look");
	const before = (await thief.hits()).length;
	const taken = await look("one", first, [mine.pid]);
	check(taken.error !== undefined && /another program listens there now/.test(taken.text) && taken.picture === undefined && (await thief.hits()).length === before, `and at the look (${taken.text})`);
	check((await open("one", thief.url(), [mine.pid])).error !== undefined, "nor is it opened as the old one");
	console.log(`(what the new program was sent before the check saw it: ${JSON.stringify(await thief.hits())})`);
	await thief.stop();
	check(/its server has ended/.test((await look("one", first, [mine.pid])).text), "a server that ended is said to have");

	pages.stop();
	check(tabs.modelTabs("one").length === 0, "at the end no page is left");
	verdict();
	app.exit(process.exitCode ?? 0);
}
