// The Memory panel (ADR-0065 Amendment 2): the rail's row opens it, the notes are listed, a selected one shows its text, an edit that is
// not a note is refused in place and the file stays, Delete and its confirm remove that note alone, and with none left it says so.
import { mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { projectMemory } from "@vincemakes/kiso-code/policy";
import { checker, launchApp, scratch, waitUntil } from "./lib.mjs";

const { check, verdict } = checker("memory-ui");
const [home, ws] = [realpathSync(scratch("mu-home")), realpathSync(scratch("mu-ws"))];
const { dir } = projectMemory(home, ws);
mkdirSync(dir, { recursive: true });
writeFileSync(join(dir, "english-only.md"), "---\ntype: convention\n---\nCommits are in English.\n");
writeFileSync(join(dir, "findings-location.md"), "---\ntype: pointer\n---\nFindings are in /srv/doc.\n");
const tree = () => JSON.stringify(readdirSync(dir).sort().map((f) => [f, readFileSync(join(dir, f), "utf8")]));
const app = await launchApp({ data: home, workspace: ws, env: { KISO_WEB_SESSION: "mu" }, fauxScript: [{ events: [{ type: "text_delta", text: "Hi." }, { type: "stop", reason: "end_turn" }] }] });
const field = (f) => app.text(`[data-field=memory-${f}]`);
const listed = () => app.evaluate("[...document.querySelectorAll('[data-note]')].map((n) => n.dataset.note).join()");
await app.evaluate(`window.__kiso.send("hi")`);
await waitUntil(async () => (await app.count("[data-act=memory]")) === 1);
await app.click("[data-act=memory]");
check((await waitUntil(async () => (await listed()) === "english-only.md,findings-location.md")) && (await field("count")) === "2 of 40", "the rail's Memory row opens the panel: both notes, 2 of 40");
await app.click("[data-note='findings-location.md']");
check(await waitUntil(async () => (await field("body")) === "Findings are in /srv/doc."), "selecting a note shows its text");
const before = tree();
await app.click("[data-act=memory-edit]");
await waitUntil(async () => (await app.count("[data-field=memory-edit]")) === 1);
await app.evaluate(`(() => { const t = document.querySelector('[data-field=memory-edit]'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(t, 'no header'); t.dispatchEvent(new Event('input', { bubbles: true })); })()`);
await app.click("[data-act=memory-save]");
check((await waitUntil(async () => /^Not saved: a note starts with three lines/.test((await field("refused")) ?? ""))) && tree() === before, "an edit that is not a note: the reason is shown, the file is as it was");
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
check(await waitUntil(async () => ((await field("empty")) ?? "").startsWith("No notes yet") && readdirSync(dir).length === 0), "with none left the panel says there are no notes");
await app.close();
verdict();
process.exit(process.exitCode ?? 0);
