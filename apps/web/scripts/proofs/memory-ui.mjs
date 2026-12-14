// Memory (ADR-0065 Amendment 4): the rail has the row only while there is something to show: not before the first note, at once when the
// model saves one, not after the last is deleted. The row opens a dialog in the middle of the window, the list beside the note; an edit
// that is not a note is refused in place and the file stays, an unsaved one is not closed over, Delete and its confirm remove one note.
import { mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { projectMemory } from "@vincemakes/kiso-code/policy";
import { checker, launchApp, scratch, sleep, waitUntil } from "./lib.mjs";

const { check, verdict } = checker("memory-ui");
const [home, ws] = [realpathSync(scratch("mu-home")), realpathSync(scratch("mu-ws"))];
const { dir } = projectMemory(home, ws);
mkdirSync(dir, { recursive: true });
const say = (text) => ({ events: [{ type: "text_delta", text }, { type: "stop", reason: "end_turn" }] });
const tree = () => JSON.stringify(readdirSync(dir).filter((f) => f.endsWith(".md")).sort().map((f) => [f, readFileSync(join(dir, f), "utf8")]));
const app = await launchApp({ data: home, workspace: ws, env: { KISO_WEB_SESSION: "mu" }, fauxScript: [say("Hi."), { events: [{ type: "tool_call_end", callId: "w", name: "write_file", input: { path: join(dir, "english-only.md"), content: "---\ntype: convention\n---\nCommits are in English.\n" } }, { type: "stop", reason: "tool_use" }] }, say("Saved.")] });
const field = (f) => app.text(`[data-field=memory-${f}]`);
const listed = () => app.evaluate("[...document.querySelectorAll('[data-note]')].map((n) => n.dataset.note).join()");
const rows = () => app.count("[data-act=memory]");
const esc = () => app.evaluate(`void document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`);
const turn = async (text, n) => (await app.evaluate(`window.__kiso.send(${JSON.stringify(text)})`), await waitUntil(async () => (await app.count("[data-kind=footer]")) === n, 30_000));
await turn("hi", 1);
await sleep(500);
check((await app.count("[data-field=env-where]")) === 1 && (await rows()) === 0, "no notes: the Environment group has no Memory row");
await turn("remember: English", 2);
check(await waitUntil(async () => (await rows()) === 1, 3_000), "the model saves the first note: the row is there, with no reload");
writeFileSync(join(dir, "findings-location.md"), "---\ntype: pointer\n---\nFindings are in /srv/doc.\n");
await app.click("[data-act=memory]");
check((await waitUntil(async () => (await listed()) === "english-only.md,findings-location.md")) && (await field("count")) === "2 of 40", "the row opens the dialog, which reads the folder again: both notes, 2 of 40");
// the box slides up 4 px as it opens: measured once it has come to rest
const at = await app.evaluate(`Promise.all(document.querySelector(".mem").getAnimations().map((a) => a.finished)).then(() => { const b = (q) => document.querySelector(q).getBoundingClientRect(), d = b(".mem"), l = b(".mem-list"), n = b(".mem-note"); return { off: [(d.left + d.right - innerWidth) / 2, (d.top + d.bottom - innerHeight) / 2], beside: l.right <= n.left && Math.abs(l.top - n.top) < 2, panel: document.querySelectorAll(".panel").length }; })`);
check(at.off.every((px) => Math.abs(px) <= 2) && at.beside && at.panel === 0, `it is in the middle of the window, the list beside the note, and no panel opened (${JSON.stringify(at)})`);
await app.click("[data-note='findings-location.md']");
check(await waitUntil(async () => (await field("body")) === "Findings are in /srv/doc."), "selecting a note shows its text");
const before = tree();
await app.click("[data-act=memory-edit]");
await waitUntil(async () => (await app.count("[data-field=memory-edit]")) === 1);
await app.evaluate(`(() => { const t = document.querySelector('[data-field=memory-edit]'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(t, 'no header'); t.dispatchEvent(new Event('input', { bubbles: true })); })()`);
await app.click("[data-act=memory-save]");
check((await waitUntil(async () => /^Not saved: a note starts with three lines/.test((await field("refused")) ?? ""))) && tree() === before, "an edit that is not a note: the reason is shown, the file is as it was");
await esc();
check((await waitUntil(async () => (await app.count("[data-kind=memory-leave-dialog]")) === 1)) && (await app.count("[data-field=memory-edit]")) === 1, "Escape over an unsaved edit asks first");
await app.click("[data-act=memory-leave-cancel]");
check((await app.evaluate("document.querySelector('[data-field=memory-edit]')?.value")) === "no header", "and to stay keeps what was typed");
await app.click("[data-act=memory-cancel]");
const forget = async () => {
	await waitUntil(async () => (await app.count("[data-act=memory-delete]")) === 1);
	await app.click("[data-act=memory-delete]");
	await waitUntil(async () => (await app.count("[data-kind=memory-dialog]")) === 1);
	await app.click("[data-act=memory-confirm]");
};
await forget();
check((await waitUntil(async () => (await listed()) === "english-only.md")) && tree() === JSON.stringify(JSON.parse(before).slice(0, 1)), "Delete and its confirm remove that note and no other");
await forget();
check(await waitUntil(async () => ((await field("empty")) ?? "").startsWith("No notes yet") && tree() === "[]"), "with none left the dialog says there are no notes");
await esc();
check((await waitUntil(async () => (await app.count("[data-kind=memory]")) === 0)) && (await rows()) === 0, "Escape closes it, and the row is gone");
await app.close();
verdict();
process.exit(process.exitCode ?? 0);
