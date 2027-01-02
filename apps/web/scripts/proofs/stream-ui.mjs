// The stream, drawn: the scripted run of the approved mock (thinking that pages, a read, an edit that asks, a command that
// moves to the background, an answer in markdown) watched in a browser tab's DOM. A MutationObserver in the page samples
// what a person could have seen at every change. Screenshots go outside the repository.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { scratch, checker, launchApp, waitUntil, sleep } from "./lib.mjs";
import { READING } from "../../dist/renderer/state/reading.js";

const { check, verdict } = checker("stream-ui");
const P = ["First I will read the README to see what the install section says.", "Then I will cut it down to three steps and keep the line about needing no key.", "Last I will run the tests and report."];
const THINK = `${P[0]} It is short.\n\n${P[1]} That is the plan.\n\n${P[2]}`;
const ANSWER = "## Done\n\nThe install section is now **three steps**, and `npm test` passes: 12 tests.\n\n- Install Node 22\n- Run `npm ci`\n- Run `npm start`\n\nThe line about needing no key is still there.\n\n| Step | Command | Note |\n|:--|:--|--:|\n" + ["Install", "Run `npm ci`", "Start"].map((c, i) => `| ${i + 1} | ${c} | ${"packages_runtime_src_a_long_name_that_cannot_wrap".repeat(5)} |`).join("\n");
const slow = (text, size, ms, type) => text.match(new RegExp(`[\\s\\S]{1,${size}}`, "g")).flatMap((chunk) => [{ type, text: chunk }, { type: "delay", ms }]);
const call = (callId, name, input) => ({ type: "tool_call_end", callId, name, input });
const use = (i, o, c) => ({ type: "usage", inputTokens: i, outputTokens: o, cacheRead: c, cacheWrite: null, known: true });
const OLD = "1. Pick a package manager\n2. Clone the repository\n3. Install Node\n4. Install the packages\n5. Run the app";
const stop = { type: "stop", reason: "tool_use" };
const workspace = scratch("ui-ws");
writeFileSync(join(workspace, "README.md"), `# kiso\n\n${OLD}\n\nNo key needed on the first run.\n`);
const app = await launchApp({ data: scratch("ui-data"), workspace, env: { KISO_WEB_MODE: "default", KISO_WEB_MIN_FG_MS: "0", KISO_WEB_SESSION: "ui" }, fauxScript: [
	{ events: [...slow(THINK, 14, 25, "thinking"), { type: "text_delta", text: "Reading the `README.md` first." }, call("c1", "read_file", { path: "README.md" }), use(1000, 80, 0), stop] },
	{ events: [call("c2", "edit_file", { path: "README.md", edits: [{ oldText: OLD, newText: "1. Install Node 22\n2. Run npm ci\n3. Run npm start" }] }), use(1300, 60, 1000), stop] },
	{ events: [call("c3", "shell", { command: "sleep 4; echo 12 tests passed", foregroundMs: 800 }), use(1400, 40, 1300), stop] },
	// the answer: small deltas, then the rest in one burst of hundreds of characters
	{ events: [...slow(ANSWER.slice(0, 90), 6, 20, "text_delta"), { type: "text_delta", text: ANSWER.slice(90) }, use(1500, 120, 1400), { type: "stop", reason: "end_turn" }] },
	{ events: [...slow("Nothing to run for this, the answer is in what I read.", 9, 300, "thinking"), { type: "text_delta", text: "Yes." }, { type: "stop", reason: "end_turn" }] },
	{ events: [call("c4", "read_file", { path: join(workspace, "missing/notes.txt") }), stop] },
	{ events: [{ type: "text_delta", text: "Not there." }, { type: "stop", reason: "end_turn" }] },
	// narration with a table, a heading and a table too wide for the column, then a step and the answer
	{ events: [{ type: "text_delta", text: "## Plan\n\n| Step | Note |\n|---|---|\n| 1 | read |\n\nAfter the table: " + "w".repeat(300) + " and `" + "c".repeat(300) + "`.\n\n> Quoted line.\n\n| A | B |\n|---|---|\n| 1 | " + "wide_name_that_cannot_wrap".repeat(12) + " |" }, call("c4", "read_file", { path: "README.md" }), use(900, 50, 0), stop] },
	{ events: [{ type: "text_delta", text: "Read." }, { type: "stop", reason: "end_turn" }] },
] });
// every frame: how much answer text is drawn, how many live indicators, and whether the process header is covered by anything
await app.evaluate(`window.__frames = []; (function f() {
	const ph = document.querySelector('.ph'), r = ph?.getBoundingClientRect(), top = document.querySelector('.scroll')?.getBoundingClientRect().top ?? 0, at = r && r.height > 0 && r.top >= top ? document.elementFromPoint(r.left + 40, r.top + r.height / 2) : null;
	window.__frames.push({ n: [...document.querySelectorAll('[data-kind=answer] > :not(.tbl)')].reduce((sum, e) => sum + e.textContent.length, 0), lives: document.querySelectorAll('[data-kind=live]').length, carets: [...document.querySelectorAll('.caret *')].filter((e) => getComputedStyle(e, '::after').animationName === 'bl').length, early: !!document.querySelector('[data-kind=footer]') && [...document.querySelectorAll('[data-kind=answer]')].some((a) => a.dataset.settled !== 'true'), live: !!window.__kiso?.state.turns.at(-1)?.phase.startsWith('run'), covered: at !== null && !ph.contains(at), st: Math.round(document.querySelector('.scroll')?.scrollTop ?? 0), sh: document.querySelector('.scroll')?.scrollHeight ?? 0, read: window.__read ? Math.round(window.__read.getBoundingClientRect().top) : null });
	requestAnimationFrame(f);
})(); true`);
const sc = (js) => app.evaluate(`(() => { const el = document.querySelector('.scroll'); ${js} })()`);
await app.evaluate(`window.__snaps = []; new MutationObserver(() => {
	const q = (s) => document.querySelector(s);
	window.__snaps.push({ answer: q('[data-kind=answer]')?.textContent ?? null, folded: q('[data-kind=process]')?.dataset.folded ?? null, asks: document.querySelectorAll('[data-kind=ask]').length,
		live: !!q('.think.thinking'), delim: [...document.querySelectorAll('[data-kind=answer] p')].some((p) => p.textContent.includes('|:--')), row: q('.think .th-h')?.textContent ?? null, full: q('.think .th-text')?.textContent ?? null, footer: q('[data-kind=footer]') !== null, place: q('textarea')?.placeholder ?? null });
}).observe(document.getElementById('root'), { subtree: true, childList: true, characterData: true, attributes: true }); true`);
await app.evaluate(`window.__kiso.send("Shorten the install steps in README.md, then run the tests")`);
let approved = 0;
const shot = {};
for (let i = 0; i < 600 && !(await app.text("[data-kind=footer]")); i++) {
	if (!shot.think && (await app.count(".think.thinking"))) (shot.think = true, await sleep(200), await app.shot("1-thinking"));
	if (await app.count("[data-act=allow]")) (await sleep(400), await app.shot(`2-approval-${approved}`), await app.click("[data-act=allow]"), (approved += 1), await sleep(250));
	if (!shot.bg && (await app.count(".bgtag"))) (shot.bg = true, await app.shot("3-background-step"));
	// the person scrolls up to the answer's first lines while it still streams: from here the view must not move for them
	if (!shot.up && ((await app.text("[data-kind=answer]")) ?? "").length > 40) (shot.up = await sc(`el.scrollTop = el.scrollHeight - el.clientHeight - 250; el.dispatchEvent(new Event('scroll')); window.__read = [...el.querySelectorAll('${READING}')].find((e) => e.getBoundingClientRect().top >= el.getBoundingClientRect().top); return { top: window.__read.getBoundingClientRect().top, room: el.scrollHeight - el.clientHeight, what: window.__read.className || window.__read.tagName }`)), await sleep(300), await app.shot("5-scrolled-up-latest-pill");
	await sleep(40);
}
await sleep(1500);
const held = await sc("return { top: window.__read.getBoundingClientRect().top, pill: document.querySelectorAll('[data-act=latest]').length }");
// where it moved, if it did: the frames around the largest jump of the block being read (scroll top, scroll height, its top)
const moved = JSON.parse(await app.evaluate("JSON.stringify(window.__frames.filter((f) => f.read !== null))")).map((f, i, all) => ({ i, d: i === 0 ? 0 : Math.abs(f.read - all[i - 1].read), f })).sort((a, b) => b.d - a.d)[0];
check(shot.up.room > 300 && Math.abs(held.top - shot.up.top) <= 2 && held.pill === 1 && (await app.evaluate("document.querySelector('[data-kind=process]').dataset.folded")) === "true", `scrolled up while it streamed: the block they were reading (${shot.up.what}) stayed where it was through the rest of the stream and the fold at the end (${shot.up.top.toFixed(0)} -> ${held.top.toFixed(0)} px), and a Latest pill shows${moved?.d > 2 ? `; largest jump ${moved.d} px at ${JSON.stringify(moved.f)}` : ""}`);
// the view never snaps (no single frame carries more than 80% of a move back up: a snap is all of it in one): a fold that left the view in the room below the last line glides back; idle keeps no room
const room = "el.querySelector('.col > [aria-hidden=true]').offsetHeight", pills = "document.querySelectorAll('[data-act=latest]').length", endE = `return { blank: el.scrollHeight - el.scrollTop - el.clientHeight, room: ${room}, pill: ${pills} }`, jump = async (n0) => { const up = (await app.evaluate(`window.__frames.slice(${n0}).map((f, i, a) => (i ? a[i - 1].st - f.st : 0))`)).filter((d) => d > 0), all = up.reduce((x, d) => x + d, 0); return all < 2 ? 0 : Math.round((Math.max(...up) / all) * 100); }, wheelDown = async (from) => { const n0 = from ?? (await app.evaluate("window.__frames.length")); for (let i = 0, b, a; i < 80 && (i === 0 || a > b + 1); i++) (b = await sc("const t = el.scrollTop; el.scrollTop = t + 60; el.dispatchEvent(new Event('scroll')); return t")), await sleep(30), (a = await sc("return el.scrollTop")); await sleep(1000); return { jump: await jump(n0), ...(await sc(endE)) }; };
const scrollUp = () => sc("el.scrollTop = el.scrollTop - 300; el.dispatchEvent(new Event('scroll')); return 0").then(() => sleep(300)).then(() => sc(`return { room: ${room}, pill: ${pills} }`));
await sc("const t = Object.assign(document.createElement('div'), { id: 'fold' }), s = el.querySelector('.col > [aria-hidden=true]'); t.style.height = '300px'; s.style.height = '400px'; el.querySelector('.col').insertBefore(t, s); return 0"), await sleep(150), await sc(`el.scrollTop = el.scrollHeight - ${room} - el.clientHeight - 100; el.dispatchEvent(new Event('scroll')); return 0`), await sleep(200); const n1 = await app.evaluate("window.__frames.length"); await sc("document.getElementById('fold').remove(); return 0"), await sleep(400); const shown = await sc(`return el.scrollTop + el.clientHeight - (el.scrollHeight - ${room})`), fold = { ...(await wheelDown(n1)), shown }, idleUp = await scrollUp(), idleDown = await wheelDown();
check(fold.shown > 50 && fold.jump <= 80 && fold.blank < 2 && fold.room === 0 && fold.pill === 0, `a fold under the view left blank room below the last line (${fold.shown} px shown); scrolling down went back to the content's end without a snap (its largest frame carried ${fold.jump}% of the way back), no blank left (${fold.blank} px, room ${fold.room} px), no pill`);
check(idleUp.room === 0 && idleUp.pill === 1 && idleDown.jump <= 80 && idleDown.blank < 2 && idleDown.pill === 0, `on a finished run: scrolling up keeps no room below (${idleUp.room} px) and shows the pill; scrolling down stops at the last line, no snap (largest frame ${idleDown.jump}% of any move back), no blank (${idleDown.blank} px), the pill gone`), await scrollUp();
await app.click("[data-act=latest]");
check(await waitUntil(() => sc("return el.scrollHeight - el.scrollTop - el.clientHeight < 2 && document.querySelectorAll('[data-act=latest]').length === 0")), "the pill takes the view to the latest and goes");
// at the end, the content shrinks and grows past its height before one scroll event, which Safari sends before its resize observers (a turn drawn at its real height, then a picture in it; here a block at the end): the page's move, not the person's
const clamp = await sc("const t = Object.assign(document.createElement('div'), { id: 'clamp' }); t.style.height = '300px'; el.querySelector('.col').insertBefore(t, el.querySelector('.col > [aria-hidden=true]')); return 0").then(() => sleep(300)).then(() => sc("const t = el.querySelector('#clamp'); t.style.height = '0'; void el.scrollTop; t.style.height = '600px'; el.dispatchEvent(new Event('scroll')); return 0")).then(() => sleep(400)).then(() => sc(`const r = [${pills}, Math.round(el.scrollHeight - el.scrollTop - el.clientHeight)].join(); el.querySelector('#clamp').remove(); return r`));
check(clamp === "0,0", `content that shrank and grew back past its height before one scroll event: the view stays at the end, no pill (pill, px below: ${clamp})`);
await app.shot("4-folded-with-answer");
const snaps = JSON.parse(await app.evaluate("JSON.stringify(window.__snaps)"));
check(approved === 2, "two approvals were asked and answered through the cards");
check(snaps.some((s) => s.live && /^Thinking\d+s$/.test(s.row ?? "")) && !snaps.some((s) => P.some((p) => (s.row ?? "").includes(p.slice(0, 16)))) && snaps.every((s) => s.full === null), "while the model thinks its folded row says Thinking and the seconds, none of the text (owner 2026-11-03); closed, its text is not in the page");
const streaming = snaps.filter((s) => s.answer !== null && s.place === "Add a line, or press Esc to stop…");
check(streaming.length > 5 && streaming.every((s) => s.folded === "false"), `the process stayed open through ${streaming.length} samples of the streaming answer`);
check(snaps.at(-1).folded === "true" && snaps.at(-1).footer && snaps.at(-1).asks === 0, "when the run ended the process folded, the footer appeared and no approval was left");
check(snaps.every((s) => s.answer === null || (!s.answer.includes("**") && (s.answer.match(/`/g) ?? []).length % 2 === 0 && !s.answer.endsWith("*"))) && new Set(snaps.map((s) => s.answer?.length)).size > 8, "the answer grew in small steps and never showed an unclosed ** or backtick");
check(snaps.filter((s) => s.asks > 0).every((s) => s.folded === "false"), "while an approval card was open the process was not folded");
// the wide table: it scrolls inside its own box, and nothing between it and the page scrolls sideways
const wide = await app.evaluate(`(() => { const t = document.querySelector('[data-kind=answer] [data-kind=table]'); const up = []; for (let e = t?.parentElement; e; e = e.parentElement) up.push(e.scrollWidth - e.clientWidth); return JSON.stringify({ rows: t?.querySelectorAll('tbody tr').length, inner: t ? t.scrollWidth - t.clientWidth : -1, up: Math.max(...up), code: t?.querySelectorAll('td code').length, right: t ? getComputedStyle(t.querySelector('th:last-child')).textAlign : null }); })()`).then(JSON.parse);
check(wide.rows === 3 && wide.code === 1 && wide.right === "right" && wide.inner > 0 && wide.up <= 0 && !snaps.some((s) => s.delim), `a wide table is drawn (3 rows, code in a cell, right-aligned column), scrolls inside its own box (${wide.inner} px) and the page never scrolls sideways (${wide.up} px); its delimiter row never showed as text`);
check(snaps.some((s) => s.place === "Add a line, or press Esc to stop…") && snaps.at(-1).place === "Ask Kiso to do something…", "the input box changes its placeholder while a run is live, and back");
await app.click(".ph");
await sleep(900);
await app.shot("5-process-open");
const text = (q) => app.evaluate(`JSON.stringify([...document.querySelectorAll(${JSON.stringify(q)})].map(d => d.className + ':' + d.textContent))`).then(JSON.parse);
const edit = await text(".step[data-tool=edit_file] .s-lines > div");
check((await text(".step .s-verb")).map((v) => v.split(":")[1]).join() === "Read,Edit,Run", "three steps: Read, Edit, Run");
check(edit.filter((l) => l.startsWith("d:")).length === 5 && edit.filter((l) => l.startsWith("a:")).length === 3, "the edit step shows its diff: 5 removed, 3 added");
check((await text(".step[data-tool=read_file] .s-lines > div"))[0] === ":# kiso", "the read step shows the first lines of the file");
check(await waitUntil(async () => / · finished · /.test((await app.text(".step[data-tool=shell] .s-req")) ?? ""), 8000) && (await app.count(".step[data-tool=shell] .bgtag")) === 1, "the command that moved to the background shows its tag, its task and its end");
check(/^Thought for \d+ s$/.test(await app.text(".think .lab")), "the thinking row ends as Thought for N s");
await app.click(".th-h");
await sleep(700);
await app.shot("6-thinking-open");
check((await app.text(".th-text")) === THINK && (await app.evaluate("document.querySelector('.think').classList.contains('open')")), "opening the thinking row shows its whole text");
check(/^\d+ s · .* in · .* out · \d+% cache( · \d+ tok\/s)?$/.test(await app.text("[data-kind=footer]")), "the footer: duration, tokens in and out, cache rate");
const frames = JSON.parse(await app.evaluate("JSON.stringify(window.__frames)"));
const jumps = frames.slice(1).map((f, i) => f.n - frames[i].n);
// (a table row is drawn whole once its closing pipe has arrived: rows are held back, not paced, so the pace is measured on the prose)
check(Math.max(...jumps) <= 30 && frames.at(-1).n === (await app.evaluate("[...document.querySelectorAll('[data-kind=answer] > :not(.tbl)')].reduce((s, e) => s + e.textContent.length, 0)")), `the answer's text, a burst of ${ANSWER.length - 90} characters included, appeared at most ${Math.max(...jumps)} characters a frame (cap 30), over ${jumps.filter((j) => j > 0).length} frames`);
check(frames.every((f) => f.lives <= 1) && frames.some((f) => f.live && f.lives === 1), "one live indicator at a time, never two");
check(frames.every((f) => f.carets <= 1) && frames.some((f) => f.carets === 1) && !frames.some((f) => f.early), "one caret at a time while text streams, and no footer before its answer is drawn to the end");
check(!frames.some((f) => f.covered), `nothing was ever drawn over the process header, in ${frames.length} frames (opening and folding included)`);
check((await app.evaluate("document.querySelector('.say [data-chip]')?.dataset.chip")) === "README.md" && !(await app.text(".say")).includes("`"), "narration gets inline markdown, no backticks: the file in inline code is a chip");
const off = JSON.parse(await app.evaluate(`JSON.stringify([...document.querySelectorAll('.say [data-chip]')].map((el) => { const at = (n, a, b) => { const r = document.createRange(); r.setStart(n, a); r.setEnd(n, b); return r.getClientRects()[0].bottom; }; const own = [...el.childNodes].filter((n) => n.nodeType === 3).at(-1), prev = el.previousSibling; return Math.abs(at(own, 0, 1) - at(prev, prev.length - 1, prev.length)); }))`));
check(off.length === 1 && off[0] <= 1, `the chip in the narration sits on the text's baseline (off by ${off[0]?.toFixed(1)} px)`);
const chev = (q) => app.evaluate(`(() => { const b = document.querySelector('${q}'), c = b.querySelector('.chev'); return [b.getAttribute('aria-expanded'), getComputedStyle(c).transform, !!(c.compareDocumentPosition(b.querySelector('.lab')) & 2), getComputedStyle(c).opacity].join(); })()`);
const turned = "true,matrix(0, 1, -1, 0, 0, 0),true,1";
check((await chev(".th-h")) === turned && (await chev(".ph")) === turned, "open rows: the chevron follows the label, turned down, aria-expanded true (process and thinking)");
await app.click(".th-h");
await app.click(".ph");
await sleep(500);
check((await chev(".th-h")) === "false,none,true,1" && (await chev(".ph")) === "false,none,true,1", "folded rows: the chevron points right and shows without a hover, aria-expanded false");
// a second run with no tool steps, the sidebar open: its label has no step count, and its row stops spinning within a second of the end
await app.click("[data-act=sidebar]");
await app.evaluate(`window.__kiso.send("is that all?")`);
const row = () => app.evaluate("document.querySelector('.item[data-work=ui]')?.dataset.state ?? null");
// the row's state and its spinner are read together: the run is short, and the spinner goes with it
let spinner = null;
check(await waitUntil(async () => (spinner = await app.evaluate("(() => { const r = document.querySelector('.item[data-work=ui]'), s = r?.querySelector('.dot.run')?.getBoundingClientRect(), t = r?.querySelector('.tt').getBoundingClientRect(); return r?.dataset.state === 'running' && s ? { right: s.left >= t.right - 1 } : null; })()")) !== null, 10_000, 50), "the sidebar row spins while the run works");
check(spinner?.right === true, "the spinner sits at the right of the row, after its title");
await waitUntil(async () => (await app.count("[data-kind=footer]")) === 2, 20_000);
const ended = Date.now();
check((await waitUntil(async () => (await row()) === "idle", 1000, 50)) && Date.now() - ended <= 1000, `the row stops spinning ${Date.now() - ended} ms after the run's end (at most 1,000)`);
check((await app.evaluate("[...document.querySelectorAll('[data-kind=process]')].at(-1).querySelectorAll('.ph, .think').length")) === 1 && (await app.count(".ph")) === 1, "a run with no tool steps has no group line, only its thinking row");
// the footer and the reply's actions come in a commit of their own once the answer is drawn to its end, and the pinned view catches up
// in that frame's resize observer, before it paints: the end is read over a frame, not once between the two commits (a view that
// never catches up is still short after the wait)
const bottom = () => sc("return el.scrollHeight - el.scrollTop - el.clientHeight");
check(await waitUntil(async () => (await bottom()) < 2, 1000, 25), `a run the person followed at the bottom ends at the bottom, fold included (${await bottom()} px above it)`);
await app.shot("6-zero-steps-sidebar-idle");
// a step that fails on a path in the Work's folder: its message once, in red, with the folder's paths relative and its root by name, here and in the rail
await app.evaluate(`window.__kiso.send("read the notes")`);
await waitUntil(async () => (await app.count("[data-kind=footer]")) === 3, 20_000);
await app.evaluate("[...document.querySelectorAll('[data-kind=group] .ph')].at(-1).click()"); // folded, its rows are not in the page
const failed = await app.evaluate("JSON.stringify({ out: document.querySelectorAll('.step.failed .s-out').length, err: document.querySelector('.step.failed .s-err')?.textContent, obj: document.querySelector('.step.failed .s-obj')?.textContent })").then(JSON.parse);
const name = workspace.split("/").pop();
check(failed.out === 0 && failed.err.includes("missing/notes.txt") && !failed.err.includes("/folders/") && failed.obj === "missing/notes.txt" && (!failed.err.includes("root") || failed.err.includes(name)), `a failed step shows its message once, in red, without the folder's absolute path: ${failed.err}`);
// narration is drawn like the answer: a table has borders and headers over their text, a wide one scrolls in its own box, a heading is body size
await app.evaluate(`window.__kiso.send("show the plan " + "u".repeat(300))`);
await waitUntil(async () => (await app.count("[data-kind=footer]")) === 4, 20_000);
await app.evaluate("[...document.querySelectorAll('[data-kind=process]')].at(-1).querySelector('.ph')?.click(); true");
await sleep(500);
const say = await app.evaluate(`(() => { const s = [...document.querySelectorAll('.say')].at(-1), cs = (e) => getComputedStyle(e), th = s.querySelector('th'), w = s.querySelectorAll('.tbl')[1], sc = document.querySelector('.scroll'); return JSON.stringify({ border: cs(s.querySelector('td')).borderTopWidth, card: cs(s.querySelector('.tbl')).boxShadow !== 'none', align: cs(th).textAlign, scroll: cs(w).overflowX, wide: w.scrollWidth > w.clientWidth, h: cs(s.querySelector('h2')).fontSize, quote: cs(s.querySelector('blockquote > p')).marginTop, me: [...document.querySelectorAll('.me')].at(-1).scrollWidth > [...document.querySelectorAll('.me')].at(-1).clientWidth + 1, gap: Math.round(s.querySelector('p').getBoundingClientRect().top - s.querySelector('.tbl').getBoundingClientRect().bottom), side: sc.scrollWidth > sc.clientWidth, chev: [...document.querySelectorAll('.rail .r-chev')].map((c) => Math.round(c.getBoundingClientRect().width) + 'x' + Math.round(c.getBoundingClientRect().height)).join() }); })()`).then(JSON.parse);
check(say.border === "1px" && say.card && say.align === "left" && say.scroll === "auto" && say.wide && say.h === "14.5px" && say.gap >= 8 && say.quote === '0px' && !say.side && !say.me && say.chev !== '' && say.chev.split(',').every((c) => c === '15x15'), `narration markdown: the table a card with lines between its rows, left headers, a wide table scrolls in its box, body-size heading, ${say.gap} px after a table, no sideways page scroll with a 300-character word and code in it and in the person's message; with the sidebar open every rail chevron stays 15x15 ${JSON.stringify(say)}`);
// the first message does not sit against the header: room above it, at the top of the stream
const room0 = await sc("el.scrollTop = 0; return Math.round(document.querySelector('.me').getBoundingClientRect().top - el.getBoundingClientRect().top)");
check(room0 >= 20, `the first message has ${room0} px above it at the top of the stream (at least 20)`);
// the stream shows where the person is in it: a thin scroll bar, with the column still centered over the composer
const bar = await app.evaluate("(() => { const m = (e) => Math.round(e.getBoundingClientRect().left + e.getBoundingClientRect().width / 2); return getComputedStyle(document.querySelector('.scroll')).scrollbarWidth + ' ' + (m(document.querySelector('.col')) - m(document.querySelector('.comp'))); })()");
check(bar === "thin 0", `the stream has a scroll bar (${bar.split(" ")[0]}) and its column stays centered over the composer (off by ${bar.split(" ")[1]} px)`);
await app.shot("7-narration-table");
// the same, in a page's first second with no touch at all (a conversation opened just after the page loaded): still the page's move.
// A script on the new document opens the Work and does it the moment its turns are drawn; it stands in for the page's clock, which reads 500 ms then and moves on from there, however long the runner took
await app.cdp("Page.enable", {}), await app.cdp("Page.addScriptToEvaluateOnNewDocument", { source: `const real = performance.now.bind(performance); let at = null; performance.now = () => (at === null ? Math.min(real(), 500) : 500 + real() - at); let opened = false; new MutationObserver((_, mo) => { const row = document.querySelector('.item[data-work=ui]'); if (!opened && row) (opened = true), row.click(); const el = document.querySelector('.scroll'), col = el?.querySelector('.col'); if (!col?.querySelector('[data-turn]')) return; mo.disconnect(); const t = Object.assign(document.createElement('div'), { id: 'clamp' }); t.style.height = '300px'; col.insertBefore(t, col.querySelector(':scope > [aria-hidden=true]')); requestAnimationFrame(() => requestAnimationFrame(() => { at = real(), (t.style.height = '0'); void el.scrollTop; t.style.height = '600px'; el.dispatchEvent(new Event('scroll')); window.__fresh = Math.round(performance.now()) + '/' + Math.round(at); })); }).observe(document, { subtree: true, childList: true })` });
await app.evaluate("location.reload(), true"), await waitUntil(() => app.evaluate("window.__fresh !== undefined").catch(() => false), 10_000, 20), await sleep(400);
const fresh = await sc(`return [window.__fresh, ${pills}, Math.round(el.scrollHeight - el.scrollTop - el.clientHeight)].join()`);
check(/^\d+\/\d+,0,0$/.test(fresh), `the same in the page's first second, untouched: it stays at the end, no pill (page's ms/real ms, pill, px below: ${fresh})`);
await app.close();
verdict();
