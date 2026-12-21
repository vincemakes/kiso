// The stream model and the answer's markdown. A real host run (default tier, two approvals, a command that moves to the
// background) is fed to the reducer input by input, then the pure pieces: hold-back, parse, the edit diff, notices.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { launch, clientFor, scratch, checker, sleep, waitUntil } from "./lib.mjs";
import { initialState, reduce, split, folded } from "../../dist/renderer/state/model.js";
import { isInterrupted, isLive } from "../../dist/renderer/state/live.js";
import { holdBack, parse, render } from "../../dist/renderer/state/markdown.js";
import { editDiff } from "../../dist/renderer/state/diff.js";
import { noticesOf } from "../../dist/renderer/state/notice.js";
import { waitLine, waitOf } from "../../dist/renderer/state/wait.js";
import { peerOf } from "../../dist/renderer/state/peers.js";
import { clock, span } from "../../dist/renderer/i18n/index.js";

const { check, verdict } = checker("model");
const call = (callId, name, input) => ({ type: "tool_call_end", callId, name, input });
const use = (i, o, c) => ({ type: "usage", inputTokens: i, outputTokens: o, cacheRead: c, cacheWrite: null, known: true });
const think = (text) => ({ type: "thinking", text });
const ANSWER = "## Done\n\nThe steps are now **three** and `npm test` passes.\n\n- Install Node\n- Run `npm ci`";
const workspace = scratch("model-ws");
writeFileSync(join(workspace, "README.md"), "Step one\nStep two\nStep three\nStep four\nStep five\n");
const host = await launch({ data: scratch("model-data"), workspace, env: { KISO_WEB_MIN_FG_MS: "0" }, fauxScript: [
	{ events: [think("First I will read the file. "), think("It is short.\n\n"), think("Then I will change the steps.\n\n"), think("And run the tests."), { type: "text_delta", text: "Reading first." }, call("c1", "read_file", { path: "README.md" }), use(1000, 50, 0), { type: "stop", reason: "tool_use" }] },
	{ events: [call("c2", "edit_file", { path: "README.md", edits: [{ oldText: "Step one\nStep two\nStep three\nStep four\nStep five", newText: "Step one\nStep two\nStep three" }] }), use(1200, 60, 1000), { type: "stop", reason: "tool_use" }] },
	{ events: [call("c3", "shell", { command: "sleep 3; echo tests-passed", foregroundMs: 500 }), use(1300, 40, 1100), { type: "stop", reason: "tool_use" }] },
	{ events: [...ANSWER.match(/.{1,7}/gs).map((text) => ({ type: "text_delta", text })), use(1500, 90, 1300), { type: "stop", reason: "end_turn" }] },
] });
const s = clientFor(host).session("model");
const inputs = [];
const ctl = new AbortController();
const reader = (async () => {
	for await (const ev of s.events({ signal: ctl.signal })) inputs.push(ev.kind === "event" ? { kind: "event", event: ev.event } : { kind: "frame", name: ev.event, data: ev.data });
})();
await s.run("shorten the install steps and run the tests");
const answered = new Set();
await waitUntil(async () => {
	for (const p of (await s.state()).pendingApprovals) if (!answered.has(p.decisionId)) (answered.add(p.decisionId), await sleep(150), await s.approve(p.decisionId, true));
	return inputs.some((x) => x.kind === "frame" && x.name === "tasks" && x.data.tasks.some((t) => t.label.startsWith("exited")));
}, 20_000, 50);
ctl.abort();
await reader;
host.child.kill("SIGTERM");

const state = initialState();
const folds = inputs.map((x) => {
	reduce(state, x);
	return state.turns[0] && folded(state.turns[0], undefined);
});
const turn = state.turns[0];
const { process: proc, answer, openAsks } = split(turn);
const isTerminal = (x) => x.kind === "event" && x.event.type === "terminal";
const lastText = inputs.map((x) => x.kind === "event" && x.event.type === "text_delta").lastIndexOf(true);
check(state.turns.length === 1 && turn.phase === "ended" && turn.outcome === "completed", "one turn, ended: completed");
check(folds.indexOf(true) === inputs.findIndex(isTerminal) && folds.indexOf(true) > lastText, "the process folds at the terminal, after the last answer text, never while the answer streams");
check(proc.map((i) => i.kind).join() === "thinking,text,step,step,ask,step,ask" && answer?.text === ANSWER && openAsks.length === 0, `the process holds thinking, narration, three steps and two approvals; the answer is the trailing text: ${proc.map((i) => i.kind).join()}`);
check(["First I will read the file.", "Then I will change the steps.", "And run the tests."].every((p) => turn.items[0].text.includes(p)) && turn.items[0].endedAt >= turn.items[0].startedAt, "the thinking holds its whole text, with a start and an end");
const steps = turn.items.filter((i) => i.kind === "step");
check(steps.every((x) => x.status === "done" && x.endedAt >= x.startedAt), "every step is done and timed");
check(steps[0].output.head[0] === "Step one" && editDiff(steps[1].input).filter((l) => l.kind === "del").length === 2, "the read step has its first lines; the edit step has its diff");
check(steps[2].taskId === "t1" && state.tasks.find((t) => t.id === "t1")?.label === "exited 0", "the long command became task t1, and the task row ended exited 0");
check(turn.footer?.fresh === 1600 && turn.footer?.output === 240 && Math.abs(turn.footer.cacheRate - 68) < 0.5, `the footer: ${JSON.stringify(turn.footer)}`);
const again = initialState();
inputs.forEach((x) => reduce(again, x));
const mid = initialState();
inputs.slice(0, inputs.findIndex((x) => x.kind === "event" && x.event.type === "permission_requested") + 1).forEach((x) => reduce(mid, x));
check(JSON.stringify(again.turns) === JSON.stringify(state.turns), "the same inputs give the same turns");
check(split(mid.turns[0]).openAsks.length === 1 && mid.turns[0].items.some((i) => i.kind === "step" && i.status === "waiting"), "between request and decision the approval is open and its step waits");

// a runtime notice inside a live run is a quiet line; the interrupted-run state follows the host's snapshot
const n = initialState();
[{ type: "user_input", seq: 0, content: "go" }, { type: "user_input", seq: 1, content: '<kiso-task id="t1" status="exited" code="0" duration="8s"/>\nRuntime notice - not the user.', source: "system" }].forEach((event) => reduce(n, { kind: "event", event }));
check(n.turns.length === 1 && n.turns[0].items[0]?.kind === "notice" && n.turns[0].items[0].text === "Background task finished" && n.turns[0].items[0].name === "" && n.turns[0].items[0].tone === "", "a system notice is a line in the run, not a new turn");
reduce(n, { kind: "snapshot", state: { sessionId: "x", running: false, highWater: 1, openRun: "r1", pendingApprovals: [], uncertain: [] } });
check(isInterrupted(n) && !isLive(n), "a running turn the host no longer runs is interrupted");
const v = initialState();
[{ type: "user_input", seq: 0, content: "go" }, { type: "text_delta", seq: 1, text: "part" }, { type: "tool_call_end", seq: 2, callId: "k", name: "shell", input: {} }, { type: "draft_voided", seq: 3, voidFromSeq: 0, reason: "x" }].forEach((event) => reduce(v, { kind: "event", event }));
check(v.turns[0].items.length === 0, "draft_voided removes the draft text and the call that never ran");

check(holdBack("a **bo") === "a " && holdBack("run `npm te") === "run " && holdBack("text *") === "text ", "an unclosed **, backtick or lone * is withheld with what follows it");
check(holdBack("a **b** and `c`") === "a **b** and `c`" && holdBack("```js\nconst a = **b") === "```js\nconst a = **b" && holdBack("```\nx ** y\n```\nthen `z") === "```\nx ** y\n```\nthen ", "closed markers are kept; an open fence withholds nothing; markers in a closed fence do not count");
const blocks = parse(ANSWER);
check(blocks.map((b) => b.t).join() === "h,p,ul" && blocks[1].inline.some((x) => x.t === "b") && blocks[1].inline.some((x) => x.t === "code"), "the answer parses to heading, paragraph, list with inline bold and code nodes");
const tb = parse("| a | b | c |\n|:--|:-:|--:|\n| `x|y` | **z** | a \\| b |\n| 1 |")[0];
check(tb.t === "table" && tb.align.join() === "left,center,right" && JSON.stringify(tb.rows[0][0]) === '[{"t":"code","text":"x|y"}]' && tb.rows[0][1][0].t === "b" && tb.rows[0][2][0].text === "a | b" && tb.rows[1].length === 3, "a table: alignment, inline code (with a pipe) in a cell, bold, an escaped pipe stays text, a short row is padded");
check(parse("| a | b |\nno delimiter")[0].t === "p" && parse("| a | b |\n|---|")[0].t === "p", "a header with no delimiter row, or one of another width, is a paragraph");
check(parse("> one **b**\n> two\n\n---\n~~old~~ new").map((b) => b.t).join() === "quote,hr,p" && parse("> x")[0].children[0].t === "p" && parse("~~old~~")[0].inline[0].t === "s", "a blockquote, a horizontal rule, strikethrough");
check(holdBack("| a | b |\n|---|---|\n| 1 | 2") === "| a | b |\n|---|---|\n" && holdBack("| a | b |\n|--") === "" && holdBack("Here:\n| a | b |\n|---|---|") === "Here:\n" && holdBack("a\n-") === "a\n" && holdBack("a\n12.") === "a\n" && holdBack("| a |\n|---|\n| 1 |") === "| a |\n|---|\n| 1 |" && holdBack("a ~~b") === "a ", "streaming: a row with no closing pipe, a header until the line under it is whole, a lone list marker and an open ~~ are withheld; a whole row is shown");
const TABLE = "Here:\n\n| Name | Size |\n|:--|--:|\n| `a.txt` | 12 |\n| b.txt | 7 |\n\nDone.";
const forms = [...TABLE].map((_, i) => render(TABLE.slice(0, i + 1), true));
const firstTable = forms.findIndex((f) => f.some((b) => b.t === "table"));
check(firstTable > 0 && forms.slice(firstTable).every((f) => f.some((b) => b.t === "table")) && !forms.some((f) => JSON.stringify(f).includes("--") || f.some((b) => b.t === "p" && JSON.stringify(b).includes('"text":"|'))) && JSON.stringify(forms.at(-1)) === JSON.stringify(render(TABLE, false)), "every prefix while streaming: the delimiter and the header are never paragraph text, a table once drawn stays a table, and the last live form equals the final render");
check(JSON.stringify(render("<script>alert(1)</script> **x", true)).includes('"text":"<script>alert(1)</script>"') && parse("```sh\nnpm ci\nnpm test\n```")[0].text === "npm ci\nnpm test", "markup stays text; a fenced block keeps its lines");
// #### is a heading; an image is its alt text as a link, never fetched; an escaped dot or hash is plain text
check(parse("#### Four")[0].level === 4 && parse("##### Five")[0].t === "p" && parse("![a cat](https://x.test/c.png)")[0].inline[0].t === "link" && parse("![a cat](https://x.test/c.png)")[0].inline[0].text === "a cat" && parse("1\\. not a list \\# nor a heading")[0].inline[0].text === "1. not a list # nor a heading", "####, an image as its alt text, and an escaped dot or hash");
// lists: levels, a continued item, numbering that survives a break, tasks, code under an item
const li = (t) => parse(t)[0].items;
check(li("- a\n  - b\n    - c\n- d").length === 2 && li("- a\n  - b\n    - c\n- d")[0].children[0].items[0].children[0].t === "ul" && li("1. foo\n  - under a numbered item\n2. bar")[0].children[0].t === "ul", "a sub-list keeps its level, under a bullet or a number, however far it is indented");
check(li("- one\n  continues\n- two")[0].inline.map((x) => x.text).join("") === "one continues" && parse("1. a\n```\nx\n```\n2. b").map((b) => b.t + (b.start ?? "")).join() === "ol1,code,ol2" && li("- a\n\n- b").length === 2, "an indented line continues its item, a list resumes at its own number after a code block, a blank line between items keeps one list");
check(li("- [ ] a\n- [x] b").map((i) => i.task).join() === "false,true" && li("1. Run:\n   ```sh\n   x\n   ```")[0].children[0].t === "code" && holdBack("- [") === "" && holdBack("- [x] ") === "" && holdBack("- [x] ok") === "- [x] ok", "task boxes and a code block under an item; a task box is withheld until its text starts");
// finding G6: a sender's title that holds quotes is drawn whole, in a message and in a completion notice
{
	const via = (event) => ({ kind: "peer", event, from: "k/2026-11-20T10-00-00-ab12", messageId: "m1" });
	const msg = peerOf(1, via("message"), 'Message from the session "Fix the "login" bug" (k/2026-11-20T10-00-00-ab12):\n\nhello\n\nFrom another session, not the person: x');
	const done = peerOf(2, via("completion"), 'The session "Say "hi"" (k/2026-11-20T10-00-00-ab12), which this session started, ended a turn:\n\nfinished.\n\nok');
	check(msg?.title === 'Fix the "login" bug' && msg?.body === "hello", "a message's sender title with quotes is whole");
	check(done?.title === 'Say "hi"' && done?.state === "finished" && done?.body === "ok", "a completion's child title with quotes is whole");
	check(peerOf(3, via("message"), "no header at all")?.title === "2026-11-20T10-00-00-ab12", "no header: the session id");
}
// finding #8: a turn's clock starts once; a steer, a task's notice or a peer line inside the run never restarts it
{
	const st = initialState();
	let seq = 0;
	const ev = (event, ts) => {
		seq += 1;
		reduce(st, { kind: "event", event: { seq, ...event } });
		reduce(st, { kind: "frame", name: "at", data: { seq, ts } });
	};
	const T0 = 1_700_000_000_000;
	ev({ type: "user_input", content: "a long job" }, T0);
	ev({ type: "user_input", content: "also check the logs" }, T0 + 5 * 60_000);
	for (let n = 0; n < 5; n += 1) ev({ type: "user_input", source: "system", content: `[kiso-task t${18 + n}] finished` }, T0 + (60 + n) * 60_000);
	ev({ type: "user_input", source: "system", via: { kind: "peer", event: "message", from: "k/2026-11-20T10-00-00-ab12", messageId: "m9" }, content: 'Message from the session "Peer" (k/2026-11-20T10-00-00-ab12):\n\nhi\n\nFrom another session, not the person: x' }, T0 + 80 * 60_000);
	ev({ type: "terminal", outcome: { kind: "completed" } }, T0 + 84 * 60_000 + 38_000);
	const t = st.turns[0];
	check(st.turns.length === 1 && t.startedAt === T0 && t.endedAt - t.startedAt === 84 * 60_000 + 38_000, "a run with a steer, five task notices and a peer line keeps its whole span (1 h 24 min 38 s)");
}
// finding #5: a task_stop names the task it stops, not its id
{
	const st = initialState();
	let seq = 0;
	const ev = (event) => reduce(st, { kind: "event", event: { seq: (seq += 1), ...event } });
	ev({ type: "user_input", content: "watch the build" });
	ev({ type: "tool_call_end", callId: "c1", name: "shell", input: { command: "npm run build -- --watch", description: "Watch the build" } });
	reduce(st, { kind: "frame", name: "tool_output", data: { callId: "c1", head: ["still running: it continues as background task t7"], lines: 1 } });
	ev({ type: "tool_call_end", callId: "c2", name: "task_stop", input: { id: "t7" } });
	ev({ type: "tool_call_end", callId: "c3", name: "task_stop", input: { id: "t99" } });
	const [, a, b] = st.turns[0].items;
	check(st.turns[0].items[0].taskId === "t7" && a.subject === "Watch the build" && b.subject === undefined, "a task_stop step carries its task's name; an unknown id keeps the id");
}
// a notice's lines: one for each receipt; a log from before the receipts is read by its tags
{
	const read = (raw, items) => noticesOf(raw, items && { kind: "tasks", items }, (id) => (id === "t1" ? "Build" : null)).map((l) => [l.text, l.name, l.code].filter(Boolean).join("/")).join("|");
	const old = '<kiso-task id="t1" status="failed" code="2" duration="8s"/>\ntail\n<kiso-task id="t2" kind="agent" role="scout" status="exited" reported="earlier"/>\n<kiso-task id="t3" kind="agent" role="writer" status="exited"/>\nIts answer.';
	check(read(old) === "Background task failed/Build/exit 2|Background agent finished/writer", `no receipts: each tag, but not one reported earlier (${read(old)})`);
	check(read(old, [{ taskId: "t1", transition: "failed" }]) === "Background task failed/Build/exit 2", "receipts: only what they name");
	check(read('<kiso-task id="t8" status="stopped" code="143"/>', [{ taskId: "t8", transition: "stopped" }]) === "Background task stopped", "a stopped task has no exit code, and an unknown id no name");
	check(read("Something else.\nMore.") === "Something else.", "a notice about no task keeps its first line");
}
// the waiting line: which words when, and whose figure the size is
{
	const wait = (over, bill) => waitLine(waitOf({ phase: "waiting", since: 0, attempt: 1, reason: null, contextTokens: 205_700, at: 100_000, ...over }, bill && { tokens: bill, from: "bill" }, 500_000), 500_000);
	check(wait({}, 377_700) === "Waiting for model · 377.7k context · 1m 40s" && wait({}, null) === "Waiting for model · ~205.7k context · 1m 40s", "the size is the last bill's; the estimate, with its ~, only without one");
	check(wait({ aliveAt: 56_000 }, 377_700) === "Still waiting · request active · 1m 40s" && wait({ aliveAt: 55_000 }, 377_700) === wait({}, 377_700), "active while a keep-alive came in the last 45 s, then today's words again");
	check(wait({ attempt: 2, reason: "no response" }) === "Retrying · no response · attempt 2 · 1m 40s total" && wait({ attempt: 2, reason: "no response", aliveAt: 99_000 }) === "Still waiting · request active · attempt 2 · 1m 40s total", "a second attempt says its number, active or not");
	const s = initialState();
	const wired = () => (reduce(s, { kind: "frame", name: "wait", data: { phase: "waiting", since: 0, attempt: 1, reason: null, contextTokens: 9_000, at: 0 } }), s.turns[0].wait);
	reduce(s, { kind: "event", event: { type: "user_input", seq: 0, content: "go" } });
	check(wired().contextTokens === 9_000 && wired().from === "estimate", "no bill yet: the estimate");
	reduce(s, { kind: "frame", name: "usage", data: { turn: {}, call: { fresh: 67_700, cacheRead: 310_000 }, window: null } });
	check(wired().contextTokens === s.context.tokens && wired().from === "bill", "a bill: the figure of the Context section");
	reduce(s, { kind: "event", event: { type: "summarized", seq: 1, coversToSeq: 0, summary: "x" } });
	check(wired().contextTokens === 9_000 && wired().from === "estimate", "a compaction since: that bill no longer describes the context");
	const bill = (cacheRead) => reduce(s, { kind: "frame", name: "usage", data: { turn: {}, call: { fresh: 0, cacheRead }, window: null } });
	const clear = () => reduce(s, { kind: "frame", name: "compaction", data: { outcome: "cleared", seq: 2, thinking: true, idleMs: 7_200_000, pre: 377_700, post: 150_200 } });
	(bill(377_700), clear(), clear());
	check(waitLine(wired(), Date.now()).startsWith("Waiting for model · ~150k context"), "a clear since, told once or twice: the figure of the clear's own line");
	(bill(150_000), clear());
	check(wired().contextTokens === 150_000 && wired().from === "bill", "the clear told again on a reconnect does not end the newer bill");
}
// finding #47: an hour or more has its hour (no day unit); below an hour nothing changes
const secs = (n) => n * 1000;
for (const [n, c, w] of [[0, "0:00", "0 s"], [59, "0:59", "59 s"], [60, "1:00", "1 min 0 s"], [3599, "59:59", "59 min 59 s"], [3600, "1:00:00", "1 h 0 min 0 s"], [3605, "1:00:05", "1 h 0 min 5 s"], [3739, "1:02:19", "1 h 2 min 19 s"], [90000, "25:00:00", "25 h 0 min 0 s"]])
	check(clock(secs(n)) === c && span(secs(n)) === w, `${n} s reads ${c} on a clock and ${w} in words: got ${clock(secs(n))} and ${span(secs(n))}`);
verdict();
