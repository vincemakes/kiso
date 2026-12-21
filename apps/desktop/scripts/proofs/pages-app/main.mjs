// Electron's main for scripts/proofs/pages.mjs: browser/pages.js, main's half of the model's tool, over the real tabs, the real process
// table and servers that are processes of their own. Every sentence checked here is one the model reads.
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { app, BaseWindow, nativeImage, WebContentsView } from "electron";
import { readSystem } from "../../../dist/browser/owner.js";
import { ModelPages } from "../../../dist/browser/pages.js";
import { BrowserTabs } from "../../../dist/browser/tabs.js";
import { checker, sleep, waitUntil } from "../../../../web/scripts/proofs/lib.mjs";

const { check, verdict } = checker("pages");
process.on("unhandledRejection", (e) => (console.log(`FAIL the proof threw: ${e?.stack ?? e}`), app.exit(1)));
app.commandLine.appendSwitch("use-mock-keychain");
app.enableSandbox();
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

async function proof() {
	const window = new BaseWindow({ width: 900, height: 700, show: true });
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
	await refused("https://example.com/", /only this computer's own pages/);
	await refused("http://192.168.1.1/", /only this computer's own pages/);
	await refused(`http://localhost.:${mine.port}/`, /only this computer's own pages/);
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
	for (const [url, words] of [[kiso.url(), /Kiso's own address/], [kiso.url().replace("127.0.0.1", "localhost"), /Kiso's own address/], ["https://example.com/", /only this computer's own pages/], [`http://a:b@127.0.0.1:${other.port}/`, /user name or a password/]]) {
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
	check(waits.error === undefined && waits.text.includes("still loading") && waits.text.includes("Part of it") && waits.picture?.length > 0 && Date.now() - t0 < 14_000, `a page that never finishes loading is shown as it is (${Date.now() - t0} ms)`);
	await close("one", idOf(waits));
	const t1 = Date.now();
	const hangs = await open("one", mine.url("/hang"), [mine.pid]);
	check(hangs.error !== undefined && /no answer in 10 seconds/.test(hangs.text) && Date.now() - t1 < 12_000, `one whose server never answers ends too (${Date.now() - t1} ms: ${hangs.text.split("\n")[0]})`);
	const busy = await open("one", mine.url("/busy"), [mine.pid]);
	await sleep(2_000);
	const t2 = Date.now();
	const stuck = await look("one", idOf(busy), [mine.pid]);
	check(stuck.error !== undefined && /does not answer/.test(stuck.text) && Date.now() - t2 < 12_000, `a script without end is said, and not waited for (${Date.now() - t2} ms)`);
	check((await close("one", idOf(busy))).error === undefined, "and its page can be closed");
	const asks = await open("one", mine.url("/asks"), [mine.pid]);
	const asked = `${asks.text}\n${(await look("one", idOf(asks), [mine.pid])).text}`;
	check(asked.includes("(alert), answered with Cancel: read me") && asked.includes("(confirm)") && asked.includes('"false"'), "a message is answered with Cancel, and said");
	await close("one", idOf(asks));
	const pops = await open("one", mine.url("/pops"), [mine.pid]);
	await sleep(1_000);
	check(/Also open[^]*- t\w+ http/.test((await look("one", idOf(pops), [mine.pid])).text) && tabs.modelTabs("one").length === 3, "a window a page opened is a page of the conversation");
	for (const t of tabs.modelTabs("one")) if (t.id !== first) await close("one", t.id);

	const crash = idOf(await open("one", mine.url(), [mine.pid]));
	tabs.modelTabs("one").find((t) => t.id === crash).page.forcefullyCrashRenderer();
	await waitUntil(() => tabs.owner(crash) === undefined, 5_000);
	const crashed = await look("one", crash, [mine.pid]);
	check(crashed.error !== undefined && /it crashed\. Open it again/.test(crashed.text), `a crash is said (${crashed.text})`);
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
		check(await waitUntil(() => release !== undefined, 5_000), "(the 2-second watch asks, and its answer waits)");
		check((await look("one", first, [mine.pid])).error === undefined && (await reach()) === "reached", "a look asks after it and is answered first");
		release();
		await sleep(50);
		check((await reach()) === "reached", "the older answer, when it comes, takes nothing away");
	}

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
	check(await waitUntil(async () => (await reach()) === "refused", 5_000), "a port taken by another program between two looks is refused before the next look");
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
