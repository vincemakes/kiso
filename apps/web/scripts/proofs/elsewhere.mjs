// finding #42: a run another kiso process is driving. A second host on the same data is that process (it holds the Work's
// write lock). The page says where the run is, follows it, offers no Resume and no send, and writes nothing to the Work;
// once the run is over that process lets the Work go (ADR-0067), so within the page's refresh the box is gone and a line sent
// from this page lands, once, while the other process is still up; killed mid-run it reads as interrupted, and a Resume the
// host refuses says why. Screenshots go outside.
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { listing } from "../../dist/main/sessions-tool.js";
import { checker, clientFor, launch, launchApp, pageUrl, scratch, sleep, waitUntil } from "./lib.mjs";

const { check, verdict } = checker("elsewhere");
const data = scratch("else-data");
const workspace = scratch("else-ws");
const slow = [{ events: [{ type: "text_delta", text: "part one, " }, { type: "delay", ms: 12_000 }, { type: "text_delta", text: "part two" }, { type: "stop", reason: "end_turn" }] }];
const script = join(data, "other.json");
writeFileSync(script, JSON.stringify(slow));
const env = { KISO_WEB_MODE: "full-access" };
const say = (text) => ({ events: [{ type: "text_delta", text }, { type: "stop", reason: "end_turn" }] });
const app = await launchApp({ data, workspace, fauxScript: [say("sent here"), say("resumed here")], env: { ...env, KISO_WEB_SESSION: "ext" } });
const other = () => launch({ data, workspace, env: { ...env, KISO_WEB_FAUX: script } });
const gone = (h) => new Promise((r) => (h.child.exitCode !== null || h.child.signalCode !== null ? r() : h.child.once("exit", r)));
const key = (await fetch(`${app.host().origin}/desk/history`, { headers: { authorization: `Bearer ${app.host().token}` } }).then((r) => r.json())).current.key;
const project = join(data, "projects", key);
/** The Work's own files but its lock, by content. */
const files = (id) => readdirSync(project, { recursive: true }).filter((n) => n.startsWith(`${id}.`) && !n.includes(".lock") && statSync(join(project, n)).isFile()).sort().map((n) => `${n} ${createHash("sha256").update(readFileSync(join(project, n))).digest("hex")}`).join("\n");
const put = (tab, v) => tab.evaluate(`(() => { const t = document.querySelector('textarea'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(t, ${JSON.stringify(v)}); t.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);

// 1. the page is already open on the Work when the other process starts a run on it
await waitUntil(() => app.evaluate("window.__kiso !== undefined"));
let writer = await other();
await clientFor(writer).session("ext").run("go");
check(await waitUntil(async () => (await app.text("[data-kind=answer]")) === "part one,"), "the page follows what the other process writes");
check(await waitUntil(async () => ((await app.text("[data-kind=elsewhere]")) ?? "").includes(`pid ${writer.pid}`)), "it says the run is in another kiso process, naming the pid");
check((await app.count("[data-kind=resume]")) === 0 && (await app.count("[data-kind=verdicts]")) === 0 && (await app.count("[data-act=stop]")) === 0, "no interrupted card, no Resume, no verdict, no Stop");
await put(app, "not yet");
check(await waitUntil(async () => ((await app.text("[data-kind=held]")) ?? "").includes(`pid ${writer.pid}`)) && (await app.evaluate("document.querySelector('[data-act=send]').disabled")), "the box says why it cannot send yet");
const before = files("ext");
const second = await app.chrome.open(pageUrl(app.host(), { session: "ext" }));
check(await waitUntil(async () => (await second.count("[data-kind=elsewhere]")) === 1 && (await second.text("[data-kind=answer]")) === "part one,"), "a page opened mid-run shows the same");
await sleep(2_500);
check(before !== "" && files("ext") === before, "opening and watching it wrote nothing to the Work's files");
await second.close();
await app.front();
await app.shot("42-1-running-elsewhere");
check(await waitUntil(async () => (await app.text("[data-kind=answer]")) === "part one, part two" && (await app.count("[data-kind=footer]")) === 1, 30_000), "the result appears when the other process finishes");
check(await waitUntil(async () => (await app.count("[data-kind=elsewhere]")) === 0 && (await app.count("[data-kind=held]")) === 0 && !(await app.evaluate("document.querySelector('[data-act=send]').disabled")), 5_000), "the run is over: the other process let the Work go, and within the refresh the box sends again, with no reload");
await app.shot("42-2-finished-elsewhere");
await put(app, "a line from this page");
await app.click("[data-act=send]");
check(await waitUntil(async () => (await app.evaluate(`[...document.querySelectorAll("[data-kind=answer]")].at(-1)?.textContent`)) === "sent here", 20_000), "a line sent from this page runs here, with the other process still up");
const lines = readFileSync(join(project, "ext.jsonl"), "utf8").split("\n").filter((l) => l !== "").map((l) => JSON.parse(l).event);
check(lines.filter((e) => e.type === "user_input" && e.content === "a line from this page").length === 1 && lines.every((e, i) => e.seq === i), "it landed once, after the other process's run, in one log");
writer.child.kill("SIGTERM");
await gone(writer);

// 1b. the other process has no run, but a command of its own in the background keeps the Work: the box says that
writeFileSync(script, JSON.stringify([{ events: [{ type: "tool_call_end", callId: "c", name: "shell", input: { command: "sleep 6", background: true } }, { type: "stop", reason: "tool_use" }] }, say("started")]));
writer = await other();
await clientFor(writer).session("ext3").run("go");
await waitUntil(async () => !(await clientFor(writer).session("ext3").state()).running);
const third = await app.chrome.open(pageUrl(app.host(), { session: "ext3" }));
check(await waitUntil(async () => (await third.text("[data-kind=held]"))?.trim() === `A background command is still running in another kiso process (pid ${writer.pid}). You can send here once it ends.`, 4_000), "held by a background command: the box names it as the reason");
check((await third.count("[data-kind=elsewhere]")) === 0 && (await third.count("[data-field=task]")) === 0, "no run is claimed to be going, and its task is not listed as this host's");
check(await waitUntil(async () => (await third.count("[data-kind=held]")) === 0, 15_000), "the command over, the box sends again");
await third.close();
writer.child.kill("SIGTERM");
await gone(writer);
writeFileSync(script, JSON.stringify(slow));

// 1c. the sidebar says it too, for a Work this page never opened: a run elsewhere breathes, one that waits for the person there is amber, and
// a Work only held (its background command) says no more than that its run is over. To the model of a Work here it is "open elsewhere", as before
writeFileSync(script, JSON.stringify([...slow, { events: [{ type: "tool_call_end", callId: "a", name: "shell", input: { command: "echo asked" } }, { type: "stop", reason: "tool_use" }] }, say("done"), { events: [{ type: "tool_call_end", callId: "b", name: "shell", input: { command: "sleep 15", background: true } }, { type: "stop", reason: "tool_use" }] }, say("left running")]));
writer = await other();
const row = (id) => app.evaluate(`(() => { const r = document.querySelector('.item[data-work="${id}"]'), d = r?.querySelector(".dot"); return r === null ? "no row" : d === null ? "none" : d.className + " " + getComputedStyle(d).backgroundColor + " " + d.offsetWidth; })()`);
const model = async (id) => listing(await fetch(`${app.host().origin}/desk/history`, { headers: { authorization: `Bearer ${app.host().token}` } }).then((r) => r.json()), { key, sessionId: "ext" }, id, () => project).split("\n").slice(1).join();
const theme = (value) => app.cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value }] });
await clientFor(writer).session("row1").run("seen from here");
for (const [value, grey] of [["light", "rgb(125, 128, 138)"], ["dark", "rgb(162, 165, 176)"]]) {
	await theme(value);
	check(await waitUntil(async () => (await row("row1")) === `dot run ${grey} 7`, 8_000), `${value}: a run in another process shows its dot in the sidebar, with the Work never opened here (${await row("row1")})`);
	await app.shot(`42-5-row-elsewhere-${value}`);
}
check((await model("row1")).includes("open elsewhere (the terminal)"), `what a model here reads of it has not changed (${await model("row1")})`);
check(await waitUntil(async () => (await row("row1")).startsWith("dot blue"), 20_000), `its run over, it says finished and unread (${await row("row1")})`);
await fetch(`${writer.origin}/desk/settings`, { method: "POST", headers: { authorization: `Bearer ${writer.token}` }, body: JSON.stringify({ session: "row2", mode: "default" }) });
await clientFor(writer).session("row2").run("ask me there");
check(await waitUntil(async () => (await row("row2")).startsWith("dot amber"), 10_000), `a run that waits for an answer there waits here too (${await row("row2")})`);
check((await model("row2")).includes("open elsewhere (the terminal)"), "and to a model it is still open elsewhere");
// with the sidebar shut its key says it: amber while one waits, blue once it only finished; open, the rows say it (owner, 2026-12-25)
const keyDot = () => app.evaluate(`document.querySelector(".sidetoggle > .dot")?.className ?? "none"`);
const openDot = await keyDot();
await app.click("[data-act=sidebar]");
check(openDot === "none" && (await waitUntil(async () => (await keyDot()) === "dot amber", 3_000)), `the sidebar shut, its key says one waits for the person (open: ${openDot}, shut: ${await keyDot()})`);
await app.shot("42-6-key-dot");
const there = clientFor(writer).session("row2");
await there.approve((await there.state()).pendingApprovals[0].decisionId, true);
check(await waitUntil(async () => (await row("row2")).startsWith("dot blue"), 10_000), `answered there and done, it says finished (${await row("row2")})`);
check(await waitUntil(async () => (await keyDot()) === "dot blue", 3_000), `and the key says it is only finished now (${await keyDot()})`);
await app.click("[data-act=sidebar]");
await clientFor(writer).session("row3").run("leave a command");
await waitUntil(async () => !(await clientFor(writer).session("row3").state()).running);
check(await waitUntil(async () => (await row("row3")).startsWith("dot blue") && readFileSync(join(project, "row3.lock"), "utf8") !== "", 8_000) && (await sleep(3_500), (await row("row3")).startsWith("dot blue")), `held there with no run open, it is not said to be running (${await row("row3")})`);
await theme("light");
writer.child.kill("SIGTERM");
await gone(writer);
writeFileSync(script, JSON.stringify(slow));

// 2. the other process is killed mid-run
writer = await other();
await clientFor(writer).session("ext2").run("go");
const tab = await app.chrome.open(pageUrl(app.host(), { session: "ext2" }));
check(await waitUntil(async () => (await tab.count("[data-kind=elsewhere]")) === 1), "a second Work, running elsewhere");
check(await waitUntil(async () => (await row("ext2")).startsWith("dot run"), 8_000), "and it is so in the other page's sidebar");
writer.child.kill("SIGKILL");
await gone(writer);
await tab.front();
check(await waitUntil(async () => (await tab.count("[data-kind=resume]")) === 1 && (await tab.count("[data-kind=elsewhere]")) === 0), "killed: within a few seconds it reads as interrupted, with Resume");
check(await waitUntil(async () => (await row("ext2")) === "none", 8_000), "and the sidebar's dot is gone: a lock left by a dead process holds nothing");
await tab.shot("42-3-killed-resume");
await tab.evaluate(`window.__refuse = 1; const f = window.fetch; window.fetch = (u, o) => (o?.method === "POST" && /\\/resume(\\?|$)/.test(String(u)) && window.__refuse-- > 0 ? Promise.resolve(new Response(JSON.stringify({ code: "locked", message: "This session is running in another kiso process (pid 4242). You can continue here when that process is idle." }), { status: 409 })) : f(u, o)); true`);
await tab.click("[data-act=resume]");
check(await waitUntil(async () => /pid 4242/.test((await tab.text("[data-kind=message]")) ?? "") && !(await tab.evaluate("document.querySelector('[data-act=resume]').disabled"))), "a refused Resume says who holds the Work, and the button works again");
await tab.shot("42-4-resume-refused");
await tab.click("[data-act=resume]");
check(await waitUntil(async () => (await tab.text("[data-kind=answer]")) === "resumed here" && (await tab.count("[data-kind=footer]")) === 1, 20_000), "Resume then finishes it here");
await tab.close();
await app.close();
verdict();
