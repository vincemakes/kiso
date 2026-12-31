// What the person sees in the conversation while the desktop app's `computer` tool uses an app on their Mac (owner, 2026-12-29), in a
// browser with a stand-in for the app's bridge (as hand-over does). The host runs with a stand-in `computer` extension in the shape the
// desktop app hands it (apps/desktop/src/computer-tool.ts), so the run is live: its steps run, and its last step waits on a question
// whose keys can be pressed. One question per app, with three choices (two for a look-only app); a step that is asked every time says
// it in a title and one sentence, with no mono block; the picture card's key is Show; an app's own words are text, never markup; one-line
// notes; and Settings' Your apps. Without the bridge none of it is drawn. Screenshots go outside the repository.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checker, clientFor, launchApp, pageUrl, scratch, sleep, startChrome, waitUntil } from "./lib.mjs";

const { check, verdict } = checker("app-cards");
const data = scratch("apps-data"), workspace = scratch("apps-ws"), wrapper = scratch("apps-host");
const COPY = "/copies/0a1b2c3d4e5f6a7b/Budget 2027.numbers";
const looked = (more = "") => `${more}Page a3 of Numbers, snapshot s-1.\n<<app 0a1b2c Numbers>>\ne1 button "Bold"\ne2 button "Delete"\n<</app 0a1b2c>>`;
/** the run's steps, as apps/desktop/src/computer/use.ts answers them; the last one is asked, and left open */
const STEPS = {
	c1: { input: { action: "open", app: "Numbers", file: "~/Documents/Budget 2027.numbers" }, text: looked(`A copy of ~/Documents/Budget 2027.numbers is open: ${COPY}. The person's own file is not touched; put the copy in its place with a command when the work is done.\n`), picture: true },
	c2: { input: { action: "click", page: "a3", snapshot: "s-1", target: "e1" }, text: "Done (pressed). Look to see what changed." },
	c3: { input: { action: "look", page: "a3" }, text: looked(), picture: true },
	c4: { input: { action: "look", page: "a3" }, text: looked(), picture: true },
	k1: { input: { action: "open", app: "Mail" }, text: "Not answered in this proof." },
	// beside the app, the mock-ups' run: a copy opened, cells typed into, a look, a long typing (the run live, asking nothing), then a
	// click that is asked every time, denied
	o1: { input: { action: "open", app: "Numbers", file: "~/Documents/Budget 2027.numbers" }, text: looked(`A copy of ~/Documents/Budget 2027.numbers is open: ${COPY}. The person's own file is not touched.\n`), picture: true },
	t1: { input: { action: "type", page: "a3", snapshot: "s-1", target: "e4", text: "610" }, text: "Done (typed). Look to see what changed." },
	l1: { input: { action: "look", page: "a3" }, text: looked(), picture: true },
	t2: { input: { action: "type", page: "a3", snapshot: "s-1", target: "e6", text: "45" }, text: "Done (typed). Look to see what changed.", wait: 20_000 },
	k2: { input: { action: "click", page: "a3", snapshot: "s-1", target: "e2" }, text: "Not allowed." },
};
// and sixteen cells more, quickly, so that the live group is long (20 rows) when the question comes
const CELLS = Array.from({ length: 16 }, (_, i) => `E${i + 2}`);
for (const [i, cell] of CELLS.entries()) STEPS[`f${i + 1}`] = { input: { action: "type", page: "a3", snapshot: "s-1", target: `e${i + 10}`, text: String(100 + i) }, text: "Done (typed). Look to see what changed." };
const step = (callId) => ({ events: [{ type: "tool_call_end", callId, name: "computer", input: STEPS[callId].input }, { type: "stop", reason: "tool_use" }] });

// drawn in Chrome before the host starts: the look's picture, a sheet of made-up figures with a Delete button where the ring goes (frame
// 100,50,80,30 in its 640x400), and an app icon that is no real app's: a green tile with a white grid
const chrome = await startChrome();
const draw = async (w, h, html, clear = false) => {
	const tab = await chrome.open("about:blank", { kiso: false });
	await tab.cdp("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 1, mobile: false });
	if (clear) await tab.cdp("Emulation.setDefaultBackgroundColorOverride", { color: { r: 0, g: 0, b: 0, a: 0 } });
	await tab.cdp("Page.navigate", { url: `data:text/html,${encodeURIComponent(html)}` });
	await sleep(500);
	const shot = (await tab.cdp("Page.captureScreenshot", { format: "png", clip: { x: 0, y: 0, width: w, height: h, scale: 1 } })).data;
	await tab.close();
	return shot;
};
const figures = [["", "Jan", "Feb", "Mar"], ["Rent", "1,200", "1,200", "1,200"], ["Food", "410", "385", "432"], ["Travel", "96", "140", "88"], ["Books", "35", "52", "41"], ["Total", "1,741", "1,777", "1,761"]];
const key = (left, label) => `<div style="position:absolute;left:${left}px;top:50px;width:80px;height:30px;box-sizing:border-box;border:1px solid #bbb;border-radius:6px;background:#fafafa;display:flex;align-items:center;justify-content:center">${label}</div>`;
const picture = await draw(640, 400, `<body style="margin:0;font:13px -apple-system,Helvetica,sans-serif;background:#fff;color:#222"><div style="height:30px;background:#ececec;border-bottom:1px solid #d0d0d0"></div>${key(100, "Delete")}${key(200, "<b>Bold</b>")}<table style="position:absolute;left:20px;top:100px;border-collapse:collapse;width:600px">${figures.map((r, i) => `<tr>${r.map((c, j) => `<td style="border:1px solid #dcdcdc;padding:6px 10px;height:22px;text-align:${j ? "right" : "left"};${i === 0 || j === 0 ? "background:#f4f6f9;font-weight:600;" : ""}${i === 5 ? "font-weight:600;" : ""}${i === 3 && j === 3 ? "outline:2px solid #3b82f6;outline-offset:-2px;" : ""}">${c}</td>`).join("")}</tr>`).join("")}</table></body>`);
const tile = (from, to, inner) => `<body style="margin:0;background:transparent"><div style="position:absolute;left:6px;top:6px;width:52px;height:52px;border-radius:12px;background:linear-gradient(${from},${to});box-shadow:0 1px 2px rgba(0,0,0,.25)">${inner}</div></body>`;
const ICON = `data:image/png;base64,${await draw(64, 64, tile("#5fd068", "#20a33a", `<div style="position:absolute;left:12px;top:13px;width:28px;height:26px;border:2.5px solid #fff;border-radius:3px;background:repeating-linear-gradient(#fff 0 2px,transparent 2px 9px),repeating-linear-gradient(90deg,#fff 0 2px,transparent 2px 10px)"></div>`), true)}`;
const VIEWER = `data:image/png;base64,${await draw(64, 64, tile("#7cc0ff", "#2f7fe0", `<div style="position:absolute;left:14px;top:12px;width:24px;height:28px;background:#fff;border-radius:2px"></div><div style="position:absolute;left:18px;top:20px;width:16px;height:3px;background:#2f7fe0;box-shadow:0 6px 0 #2f7fe0,0 12px 0 #2f7fe0"></div>`), true)}`;
// a made-up app of the person's own build, signed ad hoc: an orange tile with a pencil stroke
const SKETCH = `data:image/png;base64,${await draw(64, 64, tile("#ffb15c", "#f0761f", `<div style="position:absolute;left:12px;top:23px;width:30px;height:6px;background:#fff;border-radius:3px;transform:rotate(-35deg)"></div>`), true)}`;
await chrome.close();
writeFileSync(join(data, "..", "apps-picture.png"), Buffer.from(picture, "base64"));

// the host, as the desktop app starts it in its own process: kiso web's own startFromEnv, given a `computer` extension
mkdirSync(join(wrapper, "dist/main"), { recursive: true });
writeFileSync(join(wrapper, "dist/main/headless.js"), `import { readFileSync } from "node:fs";
import { startFromEnv } from ${JSON.stringify(new URL("../../dist/main/env.js", import.meta.url).href)};
const steps = ${JSON.stringify(STEPS)}, picture = readFileSync(${JSON.stringify(join(data, "..", "apps-picture.png"))});
const computer = () => ({
	name: "computer",
	approvals: [{ decide: async ({ name }, ctx) => (name !== "computer" ? { action: "abstain" } : ctx.callId === "k1" || ctx.callId === "k2" ? { action: "ask" } : { action: "allow" }) }],
	tools: [{ name: "computer", description: "Use an app on this Mac.", parameters: { type: "object", properties: {}, additionalProperties: true }, execute: async (_, ctx) => (await new Promise((r) => setTimeout(r, steps[ctx.callId]?.wait ?? 0)), { content: steps[ctx.callId]?.text ?? "Done.", isError: false, ...(steps[ctx.callId]?.picture ? { pictures: [{ bytes: picture }] } : {}) }) }],
});
const host = await startFromEnv({ port: 0, browser: computer });
process.stdout.write("READY " + JSON.stringify({ origin: host.origin, port: host.port, pid: process.pid, openRuns: [], connect: host.origin + "/#c=" + host.connectCode() }) + "\\n");
process.on("SIGTERM", () => void host.close(5_000).then(() => process.exit(0)));
`);

const STUB = `(() => {
	const heard = [];
	window.__calls = [];
	window.__emit = (e) => heard.forEach((f) => f(e));
	const settings = (on) => ({ on: true, next: on, permitted: window.__permitted === true, allowed: [{ work: "x/apps", app: "Numbers", bundle: "com.apple.iWork.Numbers", level: "use", icon: ${JSON.stringify(ICON)} }, { work: "x/apps", app: "Preview", bundle: "com.apple.Preview", level: "look", icon: ${JSON.stringify(VIEWER)} }] });
	let next = true;
	window.kisoBrowser = { listen: (f) => void heard.push(f), call: async (c) => (window.__calls.push(c), c.op === "computer-settings" ? settings(next) : c.op === "computer-switch" ? settings((next = c.on)) : {}) };
})();`;
const app = await launchApp({ data, workspace, env: { KISO_WEB_MODE: "default" }, pkg: { dir: wrapper }, fauxScript: [step("c1"), step("c2"), step("c3"), { events: [{ type: "text_delta", text: "The copy is ready." }, { type: "stop", reason: "end_turn" }] }, step("c4"), step("k1"), { events: [{ type: "text_delta", text: "Not sent." }, { type: "stop", reason: "end_turn" }] }, step("o1"), step("t1"), step("l1"), step("t2"), ...CELLS.map((_, i) => step(`f${i + 1}`)), step("k2"), { events: [{ type: "text_delta", text: "I added March to the copy and left the sheet Drafts where it was, as you said no to deleting it." }, { type: "stop", reason: "end_turn" }] }] });
const s = clientFor(app.host()).session("apps");
await s.run("Fill in March");
await waitUntil(async () => !(await s.state()).running, 15_000);
void s.run("Send it to Sam").catch(() => undefined);
await app.cdp("Page.enable", {});
await app.cdp("Page.addScriptToEvaluateOnNewDocument", { source: STUB });
await app.cdp("Page.navigate", { url: "about:blank" });
await app.cdp("Page.navigate", { url: pageUrl(app.host(), { session: "apps" }) });
await waitUntil(() => app.evaluate("window.__kiso !== undefined && window.__calls !== undefined"), 30_000);
await app.cdp("Emulation.setDeviceMetricsOverride", { width: 1200, height: 900, deviceScaleFactor: 2, mobile: false });
const q = app.evaluate;
const NUMBERS = { app: "Numbers", bundle: "com.apple.iWork.Numbers" }, PREVIEW = { app: "Preview", bundle: "com.apple.Preview" };
const DOODLE = { app: "Doodle Pad", bundle: "dev.example.doodlepad" };
const MAIL = { app: 'Mail <img src=x onerror="window.__pwned = 1">', bundle: "com.apple.mail" };
const emit = (named, more = {}) => q(`(window.__emit(${JSON.stringify({ type: "computer", work: "x/apps", named, icons: { [NUMBERS.bundle]: ICON, [PREVIEW.bundle]: VIEWER, [MAIL.bundle]: "javascript:alert(1)", [DOODLE.bundle]: SKETCH }, held: {}, ...more })}), true)`);
const ask = () => q(`(() => { const a = document.querySelector("[data-kind=ask]"); return a === null ? null : { kind: a.dataset.app ?? "", title: a.querySelector(".h").innerText, say: a.querySelector(".cu-say")?.innerText ?? "", keys: [...a.querySelectorAll("button")].map((b) => b.innerText), pre: a.querySelector("pre") !== null, img: a.querySelector(".h img")?.getAttribute("src") ?? "" }; })()`);
await waitUntil(() => q(`document.querySelector("[data-kind=ask]") !== null`), 20_000);
const plain = await ask();
check(plain !== null && !plain.pre && plain.kind === "grant" && plain.title === "Let Kiso use Mail?" && plain.keys.length === 3, `before main says anything of the call (a reload, a late event), the question is said from the call's own input, never as code (${JSON.stringify({ ...plain, ...(plain?.img ? { img: plain.img.slice(0, 22) } : {}), ...(plain?.icon ? { icon: plain.icon.slice(0, 22) } : {}) })})`);

// until main names the call its app's level is not known (Mail is look-only): no yes that would then mean less is offered
const keysOn = () => q(`[...document.querySelectorAll("[data-kind=ask] button")].filter((b) => !b.disabled).map((b) => b.dataset.act).join()`);
check((await keysOn()) === "look,deny", `before main names the call, Allow in this conversation waits; Look only and Don't allow can be pressed (${await keysOn()})`);
await emit([{ call: "c1", ...NUMBERS, act: "open", level: "look", copy: "Budget 2027.numbers" }, { call: "k1", ...MAIL, act: "open", level: "look" }]);
check(await waitUntil(async () => (await keysOn()) === "allow,deny", 3_000), "named look-only: its two keys, both pressable");
let a = await waitUntil(async () => (await ask())?.kind === "grant", 5_000) && (await ask());
check(a.title.startsWith("Let Kiso look at Mail <img src=x") && a.title.endsWith("…?") && a.keys.join("|") === "Allow looking|Don't allow" && !a.pre, `a look-only app: its own question, two choices, no mono block (${JSON.stringify({ ...a, ...(a?.img ? { img: a.img.slice(0, 22) } : {}), ...(a?.icon ? { icon: a.icon.slice(0, 22) } : {}) })})`);
check(a.say.startsWith("Mail <img") && a.say.includes("is look only") && a.say.endsWith("stay in this conversation."), `one sentence (${a.say})`);
check((await q(`document.querySelectorAll("[data-kind=ask] img:not(.cu-app)").length === 0 && window.__pwned === undefined`)) && a.img === "", "an app's name is text, never markup; an icon that is not a picture main made is not used");
await emit([{ call: "k1", ...PREVIEW, act: "open", level: "look" }]);
a = await waitUntil(async () => (await ask())?.title === "Let Kiso look at Preview?", 5_000) && (await ask());
check(a.keys.join("|") === "Allow looking|Don't allow" && a.img === VIEWER, `look only, with the app's icon (${JSON.stringify({ ...a, ...(a?.img ? { img: a.img.slice(0, 22) } : {}), ...(a?.icon ? { icon: a.icon.slice(0, 22) } : {}) })})`);
check(await q(`[...document.querySelectorAll("[data-kind=ask] button")].every((b) => !b.disabled)`), "the run is live: its keys can be pressed");
await app.shotBoth("app-cards-1-look-only");
await emit([{ call: "c1", ...NUMBERS, act: "open", level: "use" }, { call: "k1", ...NUMBERS, act: "open", level: "use" }]);
a = await waitUntil(async () => (await ask())?.keys.length === 3, 5_000) && (await ask());
check(a.title === "Let Kiso use Numbers?" && (await q(`document.querySelector("[data-kind=ask] [data-field=adhoc]") === null`)) && a.keys.join("|") === "Allow in this conversation|Look only|Don't allow" && a.img === ICON && !a.pre, `once per app: three choices, with the app's own icon (${JSON.stringify({ ...a, ...(a?.img ? { img: a.img.slice(0, 22) } : {}), ...(a?.icon ? { icon: a.icon.slice(0, 22) } : {}) })})`);
await app.shotBoth("app-cards-2-question");
// an app signed ad hoc: the same question, and the owner's line under it (main's ADHOC_LINE, word for word)
const ADHOC = "This app has no developer signature, so macOS can't tell who made it. Allow it only if you built it or trust it.";
await emit([{ call: "c1", ...NUMBERS, act: "open", level: "use" }, { call: "k1", ...DOODLE, act: "open", level: "use", adhoc: true, no: "NO-REASON" }]);
check(await waitUntil(() => q(`document.querySelector("[data-kind=ask] [data-field=adhoc]")?.innerText === ${JSON.stringify(ADHOC)}`), 5_000) && ((x) => x.title === "Let Kiso use Doodle Pad?" && x.img === SKETCH && x.keys.join("|") === "Allow in this conversation|Look only|Don't allow")(await ask()), "an app signed ad hoc (a made-up one of the person's own build): its name, its icon, the same three choices, and the line that says so");
await app.shotBoth("app-cards-2b-adhoc");
await emit([{ call: "k1", ...NUMBERS, act: "click", name: "Delete", why: 'its name says "Delete", on a document that is not Kiso\'s copy' }]);
a = await waitUntil(async () => (await ask())?.kind === "step", 5_000) && (await ask());
check(a.title === 'Allow Kiso to click "Delete" in Numbers?' && a.keys.join("|") === "Allow once|Deny" && !a.pre && a.say === 'Kiso asks every time before a step like this: its name says "Delete", on a document that is not Kiso\'s copy.', `a step asked every time, with no picture: the title and one sentence say it (${JSON.stringify({ ...a, ...(a?.img ? { img: a.img.slice(0, 22) } : {}), ...(a?.icon ? { icon: a.icon.slice(0, 22) } : {}) })})`);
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
await emit([{ call: "k1", ...NUMBERS, act: "open", copy: "/plans/Plan.numbers", outside: true }]);
a = await waitUntil(async () => (await ask())?.title.startsWith("Let Kiso open a copy"), 5_000) && (await ask());
check(a.title === "Let Kiso open a copy of Plan.numbers in Numbers?" && a.keys.join("|") === "Allow once|Deny" && a.say.startsWith("It is outside this conversation's folder."), `a file outside the folder, for an app already allowed: a yes or a no for that file (${JSON.stringify({ ...a, ...(a?.img ? { img: a.img.slice(0, 22) } : {}), ...(a?.icon ? { icon: a.icon.slice(0, 22) } : {}) })})`);
check(await q(`[...document.querySelectorAll("[data-kind=ask] button")].every((b) => !b.disabled) && !document.body.innerText.includes("stopped before it finished")`), "still live: nothing says the run stopped");

const card = () => q(`(() => { const c = document.querySelector("[data-kind=page-card]"); return c === null ? null : { name: c.querySelector(".pg-name b").innerText, at: c.querySelector(".pg-at").innerText, keys: [...c.querySelectorAll(".pg-row > .pill")].map((b) => b.dataset.act), icon: c.querySelector(".pg-name img")?.getAttribute("src") ?? "" }; })()`);
await emit([{ call: "c1", ...NUMBERS, act: "open" }, { call: "c3", ...NUMBERS, act: "look" }]);
const c = await waitUntil(async () => (await card())?.icon === ICON, 10_000) && (await card());
check(c.name === "Budget 2027.numbers" && c.at.trim() === "Numbers" && c.keys.join() === "app-show", `the picture card: the copy's name, the app, and Show, never Open (${JSON.stringify({ ...c, ...(c?.img ? { img: c.img.slice(0, 22) } : {}), ...(c?.icon ? { icon: c.icon.slice(0, 22) } : {}) })})`);
check(await waitUntil(() => q(`[...document.querySelectorAll("[data-kind=page-card] .tn-img")].every((i) => i.complete && i.naturalWidth === 640)`), 10_000), "with the pictures each look took");
await q(`(document.querySelector("[data-act=app-show]").click(), true)`);
check(await waitUntil(() => q(`window.__calls.some((x) => x.op === "computer-show" && x.work === "x/apps" && x.page === "a3")`), 3_000), "Show asks main to bring the app's window up, by its page");
const quiet = await q(`[...document.querySelectorAll("[data-kind=group] .lab")].map((l) => l.innerText).join(" | ")`);
check(quiet === "Looked at an app 2 times, used an app | Looked at an app 2 times", `the run's line says it in words, not by the tool's name (${quiet})`);
await app.shotBoth("app-cards-4-picture-card");

await emit([{ call: "c2", ...NUMBERS, act: "open", refused: "it runs code" }], { gone: "screenRecording" });
check(await waitUntil(() => q(`document.querySelector("[data-kind=app-refused]")?.innerText === "Kiso doesn't use Numbers: it runs code."`), 5_000), "an app Kiso may not use: one line");
check((await q(`document.querySelector("[data-kind=app-gone]")?.innerText ?? ""`)).startsWith("Kiso can't use apps: Screen Recording is off for Kiso Computer Use."), "a permission macOS took away: one line, with Turn on");
await q(`(document.querySelector("[data-act=app-turn-on]").click(), true)`);
check(await waitUntil(() => q(`window.__calls.some((x) => x.op === "computer-setup")`), 3_000), "Turn on opens the permission guide");

await q(`(document.querySelector("[data-act=settings]").click(), true)`);
await app.click("[data-settings-page=general]");
check(await waitUntil(() => q(`document.querySelector("[data-act=apps]") !== null`), 10_000), "Settings, General: Your apps");
const rows = await q(`[...document.querySelectorAll("[data-app]")].map((r) => r.innerText.replace(/\\s+/g, " ").trim()).join(" | ")`);
check(rows === "Numbers Can use Take back | Preview Look only Take back", `each app allowed now, and Take back (${rows})`);
check((await q(`document.body.innerText`)).includes("sending and deleting are asked every time, and paying is left to you"), "the owner's words for what is always asked");
check(await waitUntil(() => q(`document.querySelectorAll("[data-app] img").length === 2`), 3_000), "with each app's icon");
await q(`(window.__permitted = true, document.querySelector("[data-act=apps]").click(), true)`);
await waitUntil(() => q(`document.body.innerText.includes("Takes effect when Kiso starts again.")`), 3_000);
await q(`(document.querySelector("[data-act=apps]").click(), true)`);
check(await waitUntil(() => q(`document.body.innerText.includes("Accessibility and Screen Recording are on for Kiso Computer Use.") && document.querySelector("[data-act=apps-setup]") === null && !document.body.innerText.includes("Takes effect")`), 3_000), "with both permissions on, it says so and has nothing to press; switched off and on again, nothing waits on a restart");
await app.shotBoth("app-cards-6-settings");
await q(`(window.__permitted = false, true)`);
await q(`(document.querySelector("[data-app='com.apple.Preview'] button").click(), true)`);
check(await waitUntil(() => q(`window.__calls.some((x) => x.op === "revoke-app" && x.bundle === "com.apple.Preview" && x.work === "x/apps")`), 3_000), "Take back takes that app back in that conversation");
await q(`(document.querySelector("[data-act=apps]").click(), true)`);
check(await waitUntil(() => q(`document.body.innerText.includes("Takes effect when Kiso starts again.")`), 3_000) && (await q(`window.__calls.some((x) => x.op === "computer-switch" && x.on === false)`)), "the switch is kept, and says when it takes effect");
check(await q(`document.body.innerText.includes("paying is left to you. Takes effect when Kiso starts again.")`), "the owner's sentence stays, with when it takes effect after it was changed");

// a browser, with no bridge: nothing of this is drawn
const plainTab = await app.chrome.open(pageUrl(app.host(), { session: "apps" }));
await waitUntil(() => plainTab.evaluate(`document.querySelector("[data-kind=ask]") !== null`), 20_000);
check((await plainTab.evaluate(`document.querySelector("[data-kind=ask] pre") === null && document.querySelector("[data-kind=ask] [data-field=at-mac]")?.innerText === "Answer this on your Mac, in Kiso." && document.querySelectorAll("[data-kind=ask] button").length === 0`)) === true, "without the desktop app's bridge (a phone), an app's question has no Allow: it says it is answered at the Mac");
await plainTab.evaluate(`(document.querySelector("[data-act=settings]").click(), true)`);
await sleep(800);
check((await plainTab.evaluate(`document.querySelector("[data-act=apps]") === null && document.querySelector("[data-act=apps-setup]") === null`)) === true, "and Settings has no Your apps");
await plainTab.close();
// Don't allow on an ad hoc app's question: main's own sentence is what the model reads of the no
await app.cdp("Page.navigate", { url: "about:blank" });
await app.cdp("Page.navigate", { url: pageUrl(app.host(), { session: "apps" }) });
await waitUntil(() => q(`window.__kiso !== undefined && document.querySelector("[data-kind=ask]") !== null`), 20_000);
await emit([{ call: "k1", ...DOODLE, act: "open", level: "use", adhoc: true, no: "The person did not allow Doodle Pad, which has no developer signature." }]);
await waitUntil(() => q(`document.querySelector("[data-kind=ask] [data-field=adhoc]") !== null`), 5_000);
await q(`(document.querySelector("[data-kind=ask] [data-act=deny]").click(), true)`);
// what the model reads of the denied call is on the host's own log
const logged = () => readdirSync(data, { recursive: true }).some((f) => { try { return readFileSync(join(data, String(f)), "utf8").includes("The person did not allow Doodle Pad, which has no developer signature."); } catch { return false; } });
check(await waitUntil(async () => logged(), 8_000), "Don't allow sends main's sentence with the no, as the browser's steps send theirs");

// Kiso's window beside the app (apps/desktop/src/beside.ts, the owner's design of 2026-12-30), the mock-ups' scenes b1 to b5 in a third
// conversation: at work in the full window, the top row's key (b1); beside, the strip with Stop and Take over, the live group open with
// each app's row and its picture, the picture card standing aside (b2); the person has it, amber alone (b4); a step asked every time,
// the strip says Kiso waits (b3); the run ended: no strip, the window still beside (b5). The keys go the bar's way and change nothing
// here until main says so; outside beside the steps are as before.
await waitUntil(async () => !(await s.state()).running, 15_000);
const watch = clientFor(app.host()).session("watch");
void watch.run("Add March to my budget in Numbers, and chart the three months.").catch(() => undefined);
await waitUntil(async () => (await watch.state()).running, 10_000);
// Show each step while Kiso works is off, as it is by default (a part above turned it on)
await q(`(document.cookie = "kiso-steps=off; path=/; samesite=strict", true)`);
await app.cdp("Emulation.setDeviceMetricsOverride", { width: 1200, height: 900, deviceScaleFactor: 2, mobile: false });
await app.cdp("Page.navigate", { url: "about:blank" });
await app.cdp("Page.navigate", { url: pageUrl(app.host(), { session: "watch" }) });
await waitUntil(() => q(`window.__kiso !== undefined && document.querySelector("[data-kind=group]") !== null`), 20_000);
const sideKey = () => q(`document.querySelector("[data-act=beside]")?.innerText.replace(/\\s+/g, "") ?? ""`);
const strip = () => q(`(() => { const s = document.querySelector("[data-kind=strip]"); return s === null ? null : { state: s.dataset.state, text: s.innerText.replace(/\\s+/g, " ").trim(), amber: getComputedStyle(s).backgroundImage === "none" }; })()`);
const groups = () => q(`[...document.querySelectorAll("[data-kind=group]")].map((g) => (g.classList.contains("quiet") ? "quiet" : "each") + (g.dataset.folded === "true" ? " folded" : " open")).join()`);
const NAMED = [{ call: "o1", ...NUMBERS, act: "open", copy: "Budget 2027 (copy).numbers" }, { call: "t1", ...NUMBERS, act: "type", name: "D4" }, { call: "l1", ...NUMBERS, act: "look" }, { call: "t2", ...NUMBERS, act: "type", name: "D5" }, ...CELLS.map((name, i) => ({ call: `f${i + 1}`, ...NUMBERS, act: "type", name }))];
const hold = (holder, more = []) => q(`(window.__emit(${JSON.stringify({ type: "computer", work: "x/watch", named: [...NAMED, ...more], icons: { [NUMBERS.bundle]: ICON }, held: { a3: holder }, apps: { a3: NUMBERS.bundle } })}), true)`);
check((await sideKey()) === "" && (await strip()) === null, "no app held: no key to go beside, and no strip");
await waitUntil(() => q(`document.querySelector("[data-kind=step][data-tool=computer].running") !== null`), 15_000);
await hold("agent");
check(await waitUntil(async () => (await sideKey()) === "Watchbeside⌥⌘B", 5_000), `Kiso holds an app: the key in the top row (${await sideKey()})`);
const full = await groups();
check((await strip()) === null && full.endsWith("quiet folded"), `full window: no strip, and the live line as it always is (${full})`);
await app.shotBoth("app-cards-b1-full-window");
await q(`(document.querySelector("[data-act=beside]").click(), true)`);
check(await waitUntil(() => q(`window.__calls.some((x) => x.op === "beside")`), 3_000), "the key asks main for the window beside the app");
await app.cdp("Emulation.setDeviceMetricsOverride", { width: 380, height: 860, deviceScaleFactor: 2, mobile: false });
await q(`(window.__emit({ type: "beside", on: true }), true)`);
let st = await waitUntil(async () => (await strip())?.state === "use", 5_000) && (await strip());
check(st.text === "Kiso is using Numbers Stop Take over" && !st.amber && (await sideKey()) === "Fullwindow", `beside, while Kiso works: its words and both keys, in Kiso's colours, and Full window up top (${JSON.stringify(st)})`);
check(await q(`[...document.querySelectorAll(".hdr button")].map((b) => b.dataset.act ?? "").filter((a) => a === "rail" || a === "workbench").every((a) => getComputedStyle(document.querySelector("[data-act=" + a + "]")).display === "none")`), "beside, the top row has no overview or side panel key");
check(await waitUntil(() => q(`window.__calls.some((x) => x.op === "computer-strip" && x.work === "x/watch" && x.page === "a3")`), 3_000), "main hears which page the strip shows, so that its bar stands aside");
const stepRows = await q(`[...document.querySelectorAll("[data-kind=group]:last-of-type [data-kind=step]")].map((r) => r.querySelector(".s-row").innerText.replace(/\\s+/g, " ").trim() + (r.querySelector(".tn-img, .thumb img, img") ? " [picture]" : "")).join(" | ")`);
check((await groups()).endsWith("quiet open") && (stepRows.match(/\[picture\]/g) ?? []).length === 2 && (await q(`document.querySelector("[data-kind=page-card]") === null`)), `beside, the live group stands open, each look's row with its picture, and the picture card stands aside (${stepRows})`);
check(await q(`(() => { const card = document.querySelector("[data-kind=group]:last-of-type .tn")?.closest("[data-kind=step]").getBoundingClientRect(), tn = document.querySelector("[data-kind=group]:last-of-type .tn").getBoundingClientRect(); return card.right - tn.right < 24; })()`), "beside, a row's picture stands at the card's right edge");
check(await q(`(() => { const c = document.querySelector("[data-kind=composer]").getBoundingClientRect(), s = document.querySelector("[data-kind=strip]").getBoundingClientRect(); return c.bottom <= s.top; })()`), "the composer stands above the strip");
await app.shotBoth("app-cards-b2-beside-working");
await q(`(document.querySelector("[data-act=strip-take]").click(), true)`);
check(await waitUntil(() => q(`window.__calls.some((x) => x.op === "computer-press" && x.press === "take" && x.page === "a3" && x.work === "x/watch")`), 3_000) && (await strip()).state === "use", "Take over goes the bar's way, and nothing changes here until main says who holds it");
await hold("human");
st = await waitUntil(async () => (await strip())?.state === "human", 5_000) && (await strip());
check(st.text === "You have control · Kiso waits Return control" && st.amber, `the person has it: amber, and one key (${JSON.stringify(st)})`);
const waitWords = () => q(`[document.querySelector("[data-kind=group]:last-of-type [data-kind=live]")?.innerText ?? "", [...document.querySelectorAll("[data-kind=group]:last-of-type [data-kind=step].running")].map((r) => r.querySelector(".s-row").innerText.replace(/\\s+/g, " ").trim()).join()]`);
const ww = await waitUntil(async () => (await waitWords())[1] === "Waiting for you in Numbers", 3_000) && (await waitWords());
check(ww && ww[0] === "Waiting for you in Numbers", `while the person has it, nothing is said to be typed: the head and the row say Kiso waits for them, with no time going on (${JSON.stringify(await waitWords())})`);
await app.shotBoth("app-cards-b4-beside-you-have-control");
await q(`(document.querySelector("[data-act=strip-give]").click(), true)`);
check(await waitUntil(() => q(`window.__calls.some((x) => x.op === "computer-press" && x.press === "give")`), 3_000), "Return control goes the bar's way");
await hold("agent", [{ call: "k2", ...NUMBERS, act: "click", name: "Delete", why: 'its name says "Delete", on a document that is not Kiso\'s copy', picture: { call: "l1", width: 640, height: 400, window: [640, 400] }, frame: [100, 50, 80, 30] }]);
st = await waitUntil(async () => (await strip())?.state === "ask", 30_000) && (await strip());
check(st.text === "Kiso is waiting for you Stop" && !st.amber, `a step asked every time: the strip says Kiso waits, with Stop (${JSON.stringify(st)})`);
a = await waitUntil(async () => (await ask())?.kind === "step", 5_000) && (await ask());
check(a.title === 'Allow Kiso to click "Delete" in Numbers?' && a.keys.join("|") === "Allow once|Deny", `the question in the narrow window, as in the full one (${a.title})`);
await waitUntil(() => q(`document.querySelector("[data-kind=ask] [data-field=app-picture] img")?.naturalWidth === 640`), 10_000);
const view = await q(`(() => { const sc = document.querySelector(".scroll"), v = sc.getBoundingClientRect(), foot = document.querySelector("[data-kind=composer]").getBoundingClientRect().top, rows = document.querySelectorAll("[data-kind=group]:last-of-type [data-kind=step]"), a = document.querySelector("[data-kind=ask]").getBoundingClientRect(); return { rows: rows.length, scrolled: sc.scrollTop > 0, ask: a.top >= v.top && a.top < foot, newest: rows[rows.length - 1].getBoundingClientRect().bottom > v.top }; })()`);
check(view.rows >= 20 && view.scrolled && view.ask && view.newest, `a long live group (20 rows) at 380 points: the window has followed it down, the newest row and the question in view, the person not having scrolled (${JSON.stringify(view)})`);
await app.shotBoth("app-cards-b3-beside-question");
await q(`(document.querySelector("[data-act=strip-stop]").click(), true)`);
check(await waitUntil(() => q(`window.__calls.some((x) => x.op === "computer-press" && x.press === "stop")`), 3_000), "Stop goes the bar's way");
await q(`(document.querySelector("[data-kind=ask] [data-act=deny]").click(), true)`);
check(await waitUntil(async () => !(await watch.state()).running, 15_000) && (await waitUntil(async () => (await strip()) === null, 5_000)) && (await sideKey()) === "Fullwindow", "the run ended: no strip, and the window stays beside until the person says");
check(await waitUntil(() => q(`document.querySelector("[data-kind=page-card]") !== null`), 5_000), "and the picture card is back, as drawn");
await app.shotBoth("app-cards-b5-beside-ended");
await q(`(window.__emit({ type: "beside", on: false }), true)`);
await app.cdp("Emulation.setDeviceMetricsOverride", { width: 1200, height: 900, deviceScaleFactor: 2, mobile: false });
check(await waitUntil(async () => (await strip()) === null && (await sideKey()) === "Watchbeside⌥⌘B", 5_000), "back to the full window: the key to go beside again");
check(await waitUntil(() => q(`window.__calls.at(-1)?.op === "computer-strip" && window.__calls.at(-1).page === ""`), 3_000), "and every bar under the app is back");
await app.close();
verdict();
