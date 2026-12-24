// Finding #55 in a browser tab: each Work has its own right side. A panel opened in Work A is not in Work B (B shows its rail); B's own
// panel is B's; back in A, A's panel is there at its width with the tab chosen in it; the rail closed in A stays open in B.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { checker, clientFor, launchApp, scratch, waitUntil } from "./lib.mjs";

const { check, verdict } = checker("sides-ui");
const say = (text) => ({ events: [{ type: "text_delta", text }, { type: "stop", reason: "end_turn" }] });
const ws = scratch("sd-ws");
writeFileSync(join(ws, "note.md"), "# Note\n");
const app = await launchApp({ data: scratch("sd-data"), workspace: ws, env: { KISO_WEB_SESSION: "alpha", KISO_WEB_MODE: "default" }, fauxScript: [say("alpha answers"), say("beta answers")] });
const h = clientFor(app.host());
for (const id of ["alpha", "beta"]) {
	await h.session(id).run(`question for ${id}`);
	await waitUntil(async () => !(await h.session(id).state()).running);
}
const q = (js) => app.evaluate(js);
const side = () => q(`JSON.stringify({ title: document.querySelector('header')?.textContent ?? '', rail: document.querySelector('.win').dataset.rail, mode: document.querySelector('.win').dataset.panel, kind: document.querySelector('[data-kind=panel]')?.dataset.panel ?? null, tab: document.querySelector('[data-panel-body=files] .fp')?.title ?? null })`).then(JSON.parse);
const settled = async (want) => {
	let s = await side();
	await waitUntil(async () => ((s = await side()), Object.entries(want).every(([k, v]) => (k === "title" ? s.title.includes(v) : s[k] === v))), 10_000);
	return s;
};
const open = async (id) => {
	await waitUntil(() => q(`[...document.querySelectorAll('aside button')].some((b) => b.textContent.includes('question for ${id}'))`), 10_000);
	await q(`[...document.querySelectorAll('aside button')].find((b) => b.textContent.includes('question for ${id}')).click()`);
	await waitUntil(async () => (await side()).title.includes(id) && (await app.count("[data-act=workbench]")) === 1, 10_000);
};
const panel = async (kind) => {
	if ((await app.count("[data-kind=panel]")) === 0) await app.click("[data-act=workbench]");
	if ((await app.count(`[data-open=${kind}]`)) === 0) await app.click("[data-act=tab-new]"); // the start page, or the "+" menu
	await waitUntil(async () => (await app.count(`[data-open=${kind}]`)) === 1);
	await app.click(`[data-open=${kind}]`);
};
await open("alpha");
let s = await settled({ title: "alpha", rail: "1", mode: "closed" });
check(s.kind === null, "a Work never seen: the rail open, no panel");
await panel("files");
await settled({ kind: "files" });
await waitUntil(async () => (await app.count('[data-entry="note.md"]')) === 1);
await app.click('[data-entry="note.md"]');
await app.click("[data-act=panel-full]");
s = await settled({ kind: "files", mode: "full", tab: "note.md" });
check(s.rail === "0", "in A: Files, full width, a file chosen in it");
await open("beta");
s = await settled({ title: "beta", rail: "1", mode: "closed" });
check(s.kind === null && s.rail === "1", `switched to B: no panel, the rail open (${JSON.stringify(s)})`);
await panel("changes");
s = await settled({ title: "beta", kind: "changes", mode: "half" });
check(s.kind === "changes" && s.mode === "half", "B opens its own panel, at its own width");
await open("alpha");
s = await settled({ title: "alpha", kind: "files", mode: "full", tab: "note.md" });
check(s.kind === "files" && s.mode === "full" && s.tab === "note.md", `back to A: A's panel, same width, same tab (${JSON.stringify(s)})`);
await app.click("[data-act=rail]");
await settled({ rail: "1", mode: "closed" });
await app.click("[data-act=rail]");
s = await settled({ title: "alpha", rail: "0", mode: "closed", kind: null });
check(s.rail === "0" && s.kind === null, "in A the overview key gives the rail back, then closes it");
await open("beta");
s = await settled({ title: "beta", kind: "changes" });
await app.click("[data-act=panel-close]");
s = await settled({ title: "beta", rail: "1", mode: "closed" });
check(s.rail === "1", "B's panel was still there, and closing it shows B's rail: A's closed rail is A's alone");
await open("alpha");
await app.click("[data-act=workbench]");
s = await settled({ title: "alpha", kind: "files", mode: "full", tab: "note.md" });
check(s.kind === "files" && s.tab === "note.md", "A's closed Workbench kept its tab: the header's key brings it back as it was");
await app.shot("sides-a-back");
await app.close();
verdict();
