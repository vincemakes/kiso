// What the person sees in the conversation while the desktop app's `computer` tool uses an app on their Mac (owner, 2026-12-29), in a
// browser with a stand-in for the app's bridge (as hand-over does): `kiso web` has no such tool, so its steps and its open question are
// written into a Work's log as the desktop app writes them. One question per app, with three choices (two for a look-only app); a step that
// is asked every time says it in a title and one sentence, with no mono block; the picture card's key is Show; an app's own words are
// text, never markup; one-line notes; and Settings' Your apps. Without the bridge none of it is drawn. Screenshots go outside the repository.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checker, clientFor, launch, launchApp, pageUrl, png, scratch, sleep, startChrome, waitUntil } from "./lib.mjs";

const { check, verdict } = checker("app-cards");
const data = scratch("apps-data"), workspace = scratch("apps-ws");
const COPY = "/copies/0a1b2c3d4e5f6a7b/Budget 2027.numbers";
const looked = (more = "") => `${more}Page a3 of Numbers, snapshot s-1.\n<<app 0a1b2c Numbers>>\ne1 button "Bold"\ne2 button "Delete"\n<</app 0a1b2c>>`;
/** the run's steps, as apps/desktop/src/computer/use.ts answers them; then a step that is asked, left open */
const STEPS = {
	c1: { input: { action: "open", app: "Numbers", file: "~/Documents/Budget 2027.numbers" }, text: looked(`A copy of ~/Documents/Budget 2027.numbers is open: ${COPY}. The person's own file is not touched; put the copy in its place with a command when the work is done.\n`) },
	c2: { input: { action: "click", page: "a3", snapshot: "s-1", target: "e1" }, text: "Done (pressed). Look to see what changed." },
	c3: { input: { action: "look", page: "a3" }, text: looked() },
	c4: { input: { action: "look", page: "a3" }, text: looked() },
	k1: { input: { action: "open", app: "Mail" } },
};
const step = (callId) => ({ events: [{ type: "tool_call_end", callId, name: callId === "k1" ? "shell" : "list_dir", input: callId === "k1" ? { command: "touch x" } : {} }, { type: "stop", reason: "tool_use" }] });
const seed = await launch({ data, workspace, env: { KISO_WEB_MODE: "default" }, fauxScript: [step("c1"), step("c2"), step("c3"), { events: [{ type: "text_delta", text: "The copy is ready." }, { type: "stop", reason: "end_turn" }] }, step("c4"), step("k1")] });
const s = clientFor(seed).session("apps");
await s.run("Fill in March");
await waitUntil(async () => !(await s.state()).running, 15_000);
await s.run("Send it to Sam").catch(() => undefined);
const projects = join(data, "projects");
const logOf = () => join(projects, readdirSync(projects).find((d) => readdirSync(join(projects, d)).includes("apps.jsonl")) ?? "", "apps.jsonl");
await waitUntil(() => { try { return readFileSync(logOf(), "utf8").includes("permission_requested"); } catch { return false; } }, 15_000);
seed.child.kill("SIGKILL");
await new Promise((r) => seed.child.once("exit", r));
// the look's picture: a drawn sheet of made-up figures with a Delete button where the ring goes (frame 100,50,80,30 in its 640x400)
const chrome = await startChrome();
const sheet = await chrome.open("about:blank");
await sheet.cdp("Emulation.setDeviceMetricsOverride", { width: 640, height: 400, deviceScaleFactor: 1, mobile: false });
const figures = [["", "Jan", "Feb", "Mar"], ["Rent", "1,200", "1,200", "1,200"], ["Food", "410", "385", "432"], ["Travel", "96", "140", "88"], ["Books", "35", "52", "41"], ["Total", "1,741", "1,777", "1,761"]];
const html = `<body style="margin:0;font:13px -apple-system,Helvetica,sans-serif;background:#fff;color:#222"><div style="height:30px;background:#ececec;border-bottom:1px solid #d0d0d0"></div><div style="position:absolute;left:100px;top:50px;width:80px;height:30px;box-sizing:border-box;border:1px solid #bbb;border-radius:6px;background:#fafafa;display:flex;align-items:center;justify-content:center">Delete</div><div style="position:absolute;left:200px;top:50px;width:80px;height:30px;box-sizing:border-box;border:1px solid #bbb;border-radius:6px;background:#fafafa;display:flex;align-items:center;justify-content:center"><b>Bold</b></div><table style="position:absolute;left:20px;top:100px;border-collapse:collapse;width:600px">${figures.map((r, i) => `<tr>${r.map((c, j) => `<td style="border:1px solid #dcdcdc;padding:6px 10px;height:22px;text-align:${j ? "right" : "left"};${i === 0 || j === 0 ? "background:#f4f6f9;font-weight:600;" : ""}${i === 5 ? "font-weight:600;" : ""}${i === 3 && j === 3 ? "outline:2px solid #3b82f6;outline-offset:-2px;" : ""}">${c}</td>`).join("")}</tr>`).join("")}</table></body>`;
await sheet.cdp("Page.navigate", { url: `data:text/html,${encodeURIComponent(html)}` });
await sleep(500);
const picture = (await sheet.cdp("Page.captureScreenshot", { format: "png", clip: { x: 0, y: 0, width: 640, height: 400, scale: 1 } })).data;
await sheet.close();
writeFileSync(logOf(), readFileSync(logOf(), "utf8").split("\n").map((line) => {
	if (!/"type":"(tool_result|tool_call_end|permission_requested)"/.test(line)) return line;
	const r = JSON.parse(line), of = STEPS[r.event.callId];
	if (r.event.type !== "tool_result") Object.assign(r.event, { name: "computer", input: of.input });
	else r.event.content = [{ type: "text", text: of.text }, ...(r.event.callId === "c2" ? [] : [{ type: "image", sourceType: "base64", mediaType: "image/png", data: picture }])];
	return JSON.stringify(r);
}).join("\n"));

const STUB = `(() => {
	const heard = [];
	window.__calls = [];
	window.__emit = (e) => heard.forEach((f) => f(e));
	const settings = (on) => ({ on: true, next: on, permitted: window.__permitted === true, allowed: [{ work: "x/apps", app: "Numbers", bundle: "com.apple.iWork.Numbers", level: "use" }, { work: "x/apps", app: "Preview", bundle: "com.apple.Preview", level: "look" }] });
	let next = true;
	window.kisoBrowser = { listen: (f) => void heard.push(f), call: async (c) => (window.__calls.push(c), c.op === "computer-settings" ? settings(next) : c.op === "computer-switch" ? settings((next = c.on)) : {}) };
})();`;
await chrome.close();
const app = await launchApp({ data, workspace, env: { KISO_WEB_SESSION: "apps" }, fauxScript: [] });
await app.cdp("Page.enable", {});
await app.cdp("Page.addScriptToEvaluateOnNewDocument", { source: STUB });
await app.cdp("Page.navigate", { url: "about:blank" });
await app.cdp("Page.navigate", { url: pageUrl(app.host(), { session: "apps" }) });
await waitUntil(() => app.evaluate("window.__kiso !== undefined && window.__calls !== undefined"), 30_000);
await app.cdp("Emulation.setDeviceMetricsOverride", { width: 1200, height: 900, deviceScaleFactor: 2, mobile: false });
const q = app.evaluate;
const ICON = `data:image/png;base64,${png(32, 32, [[60, 170, 90], [60, 170, 90]]).toString("base64")}`;
const NUMBERS = { app: "Numbers", bundle: "com.apple.iWork.Numbers" };
const MAIL = { app: 'Mail <img src=x onerror="window.__pwned = 1">', bundle: "com.apple.mail" };
const emit = (named, more = {}) => q(`(window.__emit(${JSON.stringify({ type: "computer", work: "x/apps", named, icons: { [NUMBERS.bundle]: ICON, [MAIL.bundle]: "javascript:alert(1)" }, held: {}, ...more })}), true)`);
const ask = () => q(`(() => { const a = document.querySelector("[data-kind=ask]"); return a === null ? null : { kind: a.dataset.app ?? "", title: a.querySelector(".h").innerText, say: a.querySelector(".cu-say")?.innerText ?? "", keys: [...a.querySelectorAll("button")].map((b) => b.innerText), pre: a.querySelector("pre") !== null, img: a.querySelector(".h img")?.getAttribute("src") ?? "" }; })()`);
await waitUntil(() => q(`document.querySelector("[data-kind=ask]") !== null`), 20_000);
const plain = await ask();
check(plain !== null && !plain.pre && plain.kind === "grant" && plain.title === "Let Kiso use Mail?" && plain.keys.length === 3, `before main says anything of the call (a reload, a late event), the question is said from the call's own input, never as code (${JSON.stringify(plain)})`);

await emit([{ call: "c1", ...NUMBERS, act: "open", level: "look", copy: "Budget 2027.numbers" }, { call: "k1", ...MAIL, act: "open", level: "look" }]);
let a = await waitUntil(async () => (await ask())?.kind === "grant", 5_000) && (await ask());
check(a.title.startsWith("Let Kiso look at Mail <img src=x") && a.title.endsWith("…?") && a.keys.join("|") === "Allow looking|Don't allow" && !a.pre, `a look-only app: its own question, two choices, no mono block (${JSON.stringify(a)})`);
check(a.say.startsWith("Mail <img") && a.say.includes("is look only") && a.say.endsWith("stay in this conversation."), `one sentence (${a.say})`);
check((await q(`document.querySelectorAll("[data-kind=ask] img:not(.cu-app)").length === 0 && window.__pwned === undefined`)) && a.img === "", "an app's name is text, never markup; an icon that is not a picture main made is not used");
await app.shotBoth("app-cards-1-look-only");
await emit([{ call: "c1", ...NUMBERS, act: "open", level: "use" }, { call: "k1", ...NUMBERS, act: "open", level: "use" }]);
a = await waitUntil(async () => (await ask())?.keys.length === 3, 5_000) && (await ask());
check(a.title === "Let Kiso use Numbers?" && a.keys.join("|") === "Allow in this conversation|Look only|Don't allow" && a.img === ICON && !a.pre, `once per app: three choices, with the app's own icon (${JSON.stringify(a)})`);
await app.shotBoth("app-cards-2-question");
await emit([{ call: "k1", ...NUMBERS, act: "click", name: "Delete", why: 'its name says "Delete", on a document that is not Kiso\'s copy' }]);
a = await waitUntil(async () => (await ask())?.kind === "step", 5_000) && (await ask());
check(a.title === 'Allow Kiso to click "Delete" in Numbers?' && a.keys.join("|") === "Allow once|Deny" && !a.pre && a.say === 'Kiso asks every time before a step like this: its name says "Delete", on a document that is not Kiso\'s copy.', `a step asked every time, with no picture: the title and one sentence say it (${JSON.stringify(a)})`);
await emit([{ call: "k1", ...NUMBERS, act: "click", name: "Delete", why: "x", picture: { call: "c4", width: 640, height: 400, window: [640, 400] }, frame: [100, 50, 80, 30] }]);
const ring = await waitUntil(() => q(`document.querySelector("[data-kind=ask] [data-field=app-picture] img")?.naturalWidth === 640`), 10_000) && (await q(`(() => { const r = document.querySelector("[data-kind=ask] .cu-ring"); return r === null ? null : [r.style.left, r.style.top, r.style.width, r.style.height].join(); })()`));
check(ring === "15.625%,12.5%,12.5%,7.5%" && (await ask()).say === "" && !(await ask()).pre, `with the look's picture: the control ringed where it is, and no sentence (${ring})`);
await app.shotBoth("app-cards-3b-always-asks-picture");
await emit([{ call: "k1", ...NUMBERS, act: "click", name: "Delete", why: "x", picture: { call: "c4", width: 640, height: 400 }, frame: [100, 50, 80, 30] }]);
check(await waitUntil(() => q(`document.querySelector("[data-kind=ask] [data-field=app-picture]") !== null && document.querySelector("[data-kind=ask] .cu-ring") === null`), 5_000), "with no window size, the picture and no ring");
const rings = () => q(`[...document.querySelectorAll("[data-kind=ask] .cu-ring")].map((r) => [r.classList.contains("cu-at") ? "dot" : "box", r.style.left, r.style.top].join(" ")).join(" | ")`);
await emit([{ call: "k1", ...NUMBERS, act: "click", why: "x", picture: { call: "c4", width: 640, height: 400 }, at: [320, 100] }]);
check(await waitUntil(async () => (await rings()) === "dot 50% 25%", 5_000), `a click at a point: a small ring there, in the picture's pixels, with no window size (${await rings()})`);
await emit([{ call: "k1", ...NUMBERS, act: "drag", why: "x", picture: { call: "c4", width: 640, height: 400, window: [320, 200] }, ends: [{ frame: [16, 20, 32, 10] }, { at: [480, 300] }] }]);
check(await waitUntil(async () => (await rings()) === "box 5% 10% | dot 75% 75%", 5_000) && (await ask()).title === "Allow Kiso to drag in Numbers?", `a drag: both ends, in order (${await rings()})`);
await app.shotBoth("app-cards-3c-drag");
await emit([{ call: "k1", ...NUMBERS, act: "open", copy: "/plans/Plan.numbers", outside: true }]);
a = await waitUntil(async () => (await ask())?.title.startsWith("Let Kiso open a copy"), 5_000) && (await ask());
check(a.title === "Let Kiso open a copy of Plan.numbers in Numbers?" && a.keys.join("|") === "Allow once|Deny" && a.say.startsWith("It is outside this conversation's folder."), `a file outside the folder, for an app already allowed: a yes or a no for that file (${JSON.stringify(a)})`);
check(await q(`[...document.querySelectorAll("[data-kind=ask] button")].every((b) => b.disabled)`), "the run was cut off: nothing can be answered");
await app.shotBoth("app-cards-3-always-asks");

const card = () => q(`(() => { const c = document.querySelector("[data-kind=page-card]"); return c === null ? null : { name: c.querySelector(".pg-name b").innerText, at: c.querySelector(".pg-at").innerText, keys: [...c.querySelectorAll(".pg-row > .pill")].map((b) => b.dataset.act), icon: c.querySelector(".pg-name img")?.getAttribute("src") ?? "" }; })()`);
await emit([{ call: "c1", ...NUMBERS, act: "open" }, { call: "c3", ...NUMBERS, act: "look" }]);
const c = await waitUntil(async () => (await card())?.icon === ICON, 10_000) && (await card());
check(c.name === "Budget 2027.numbers" && c.at.trim() === "Numbers" && c.keys.join() === "app-show", `the picture card: the copy's name, the app, and Show, never Open (${JSON.stringify(c)})`);
check(await waitUntil(() => q(`[...document.querySelectorAll("[data-kind=page-card] .tn-img")].every((i) => i.complete && i.naturalWidth === 640)`), 10_000), "with the pictures each look took");
await q(`(document.querySelector("[data-act=app-show]").click(), true)`);
check(await waitUntil(() => q(`window.__calls.some((x) => x.op === "computer-show" && x.work === "x/apps" && x.page === "a3")`), 3_000), "Show asks main to bring the app's window up, by its page");
const quiet = await q(`[...document.querySelectorAll("[data-kind=group] .lab")].map((l) => l.innerText).join(" | ")`);
check(quiet === "Looked at an app 2 times, used an app | Looked at an app 2 times", `the run's line says it in words, not by the tool's name (${quiet})`);
await app.shotBoth("app-cards-4-picture-card");

await emit([{ call: "c2", ...NUMBERS, act: "open", refused: "it runs code" }], { gone: "screenRecording" });
check(await waitUntil(() => q(`document.querySelector("[data-kind=app-refused]")?.innerText === "Kiso doesn't use Numbers: it runs code."`), 5_000), "an app Kiso may not use: one line");
check((await q(`document.querySelector("[data-kind=app-gone]")?.innerText ?? ""`)).startsWith("Kiso can't use apps: Screen Recording is off for Kiso Computer."), "a permission macOS took away: one line, with Turn on");
await q(`(document.querySelector("[data-act=app-turn-on]").click(), true)`);
check(await waitUntil(() => q(`window.__calls.some((x) => x.op === "computer-setup")`), 3_000), "Turn on opens the permission guide");
await app.shotBoth("app-cards-5-notes");

await q(`(document.querySelector("[data-act=settings]").click(), true)`);
await app.click("[data-settings-page=general]");
check(await waitUntil(() => q(`document.querySelector("[data-act=apps]") !== null`), 10_000), "Settings, General: Your apps");
const rows = await q(`[...document.querySelectorAll("[data-app]")].map((r) => r.innerText.replace(/\\s+/g, " ").trim()).join(" | ")`);
check(rows === "Numbers Can use Take back | Preview Look only Take back", `each app allowed now, and Take back (${rows})`);
check((await q(`document.body.innerText`)).includes("sending and deleting are asked every time, and paying is left to you"), "the owner's words for what is always asked");
await q(`(document.querySelector("[data-app='com.apple.Preview'] button").click(), true)`);
check(await waitUntil(() => q(`window.__calls.some((x) => x.op === "revoke-app" && x.bundle === "com.apple.Preview" && x.work === "x/apps")`), 3_000), "Take back takes that app back in that conversation");
await q(`(document.querySelector("[data-act=apps]").click(), true)`);
check(await waitUntil(() => q(`document.body.innerText.includes("Takes effect when Kiso starts again.")`), 3_000) && (await q(`window.__calls.some((x) => x.op === "computer-switch" && x.on === false)`)), "the switch is kept, and says when it takes effect");
check(await q(`document.body.innerText.includes("paying is left to you. Takes effect when Kiso starts again.")`), "the owner's sentence stays, with when it takes effect after it was changed");
await app.shotBoth("app-cards-6-settings");
await q(`(window.__permitted = true, document.querySelector("[data-act=apps]").click(), true)`);
check(await waitUntil(() => q(`document.body.innerText.includes("Accessibility and Screen Recording are on for Kiso Computer.") && document.querySelector("[data-act=apps-setup]") === null`), 3_000), "with both permissions on, it says so and has nothing to press");

// a browser, with no bridge: nothing of this is drawn
const plainTab = await app.chrome.open(pageUrl(app.host(), { session: "apps" }));
await waitUntil(() => plainTab.evaluate(`document.querySelector("[data-kind=ask]") !== null`), 20_000);
check((await plainTab.evaluate(`document.querySelector("[data-kind=ask] pre") === null && document.querySelector("[data-kind=ask] [data-field=at-mac]")?.innerText === "Answer this on your Mac, in Kiso." && document.querySelectorAll("[data-kind=ask] button").length === 0`)) === true, "without the desktop app's bridge (a phone), an app's question has no Allow: it says it is answered at the Mac");
await plainTab.evaluate(`(document.querySelector("[data-act=settings]").click(), true)`);
await sleep(800);
check((await plainTab.evaluate(`document.querySelector("[data-act=apps]") === null && document.querySelector("[data-act=apps-setup]") === null`)) === true, "and Settings has no Your apps");
await plainTab.close();
await app.close();
verdict();
