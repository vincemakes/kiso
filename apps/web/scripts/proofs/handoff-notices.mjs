// ADR-0067 PR 2 (9.4): a task's end and a message from another Work each reach their Work exactly once, however often the Work
// changes hosts after. Host A: a message wakes an idle Work nobody holds (the host claims it for the wake), and a command that
// outlives its wait keeps its Work until it ends and wakes it. Then three hand-offs, B, A, B, on each Work: the host that claims
// it reads the task journal and the inbox afresh, and finds both already delivered.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checker, clientFor, launch, scratch, waitUntil } from "./lib.mjs";

const { check, verdict } = checker("handoff-notices");
const ok = { events: [{ type: "text_delta", text: "ok" }, { type: "stop", reason: "end_turn" }] };
const call = (name, input) => ({ events: [{ type: "tool_call_end", callId: `c-${name}`, name, input }, { type: "stop", reason: "tool_use" }] });
const [data, ws, faux] = [scratch("hn-data"), scratch("hn-ws"), scratch("hn-faux")];
const env = (name) => ({ KISO_WEB_FAUX: join(faux, name), KISO_WEB_SESSIONS: "on", KISO_WEB_TASK_WAKE: "on", KISO_WEB_MODE: "full-access", KISO_WEB_MIN_FG_MS: "0" });
writeFileSync(join(faux, "a.json"), JSON.stringify([ok, call("message", { to: "receiver task", text: "the API changed" }), ok, ok, call("shell", { command: "sleep 4; echo built", foregroundMs: 60_000 }), ok, ok, ...Array(6).fill(ok)]));
writeFileSync(join(faux, "b.json"), JSON.stringify(Array(8).fill(ok)));
const [a, b] = [await launch({ data, workspace: ws, env: env("a.json") }), await launch({ data, workspace: ws, env: env("b.json") })];
const dir = () => join(data, "projects", readdirSync(join(data, "projects"))[0]);
// while hosts write, a log may not exist yet or end in a line still being written: a poll reads what is whole; `strict` (the end of
// the proof) reads it all, so a torn or missing log there still fails
const events = (id, strict = false) => {
	if (!strict && !existsSync(join(dir(), `${id}.jsonl`))) return [];
	const lines = readFileSync(join(dir(), `${id}.jsonl`), "utf8").split("\n").filter((l) => l !== "");
	return lines.flatMap((l, i) => { try { return [JSON.parse(l).event]; } catch (e) { if (strict || i < lines.length - 1) throw e; return []; } });
};
const idle = async (id) => {
	for (const h of [a, b]) await waitUntil(async () => !(await clientFor(h).session(id).state()).running, 10_000);
	await waitUntil(async () => (await clientFor(a).session(id).state()).heldBy === undefined && (await clientFor(b).session(id).state()).heldBy === undefined, 10_000, 20);
};
const turn = async (h, id, text) => (await clientFor(h).session(id).run(text), await idle(id));
const via = (id, kind) => events(id).filter((e) => e.type === "user_input" && e.via?.kind === kind);

await turn(a, "rcv", "receiver task");
await turn(a, "snd", "sender task");
check(await waitUntil(() => via("rcv", "peer").length > 0, 10_000), "the message woke the idle receiver: host A claimed it for the wake");
await idle("rcv");
// Send now's detach (#624) is the holder's: asked of host B, which only looks at the Work A runs a command in, it moves nothing and
// B never holds it; asked of A, the command becomes a task, and A keeps the Work until the task's end is delivered, then lets go once
const detach = (h) => fetch(`${h.origin}/desk/background`, { method: "POST", headers: { authorization: `Bearer ${h.token}`, "content-type": "application/json" }, body: JSON.stringify({ session: "tsk" }) }).then((r) => r.json());
await clientFor(a).session("tsk").run("build it");
await waitUntil(() => events("tsk").some((x) => x.type === "tool_execution_started"), 10_000);
const fromB = await detach(b);
check(fromB.moved?.length === 0 && (await clientFor(b).session("tsk").state()).heldBy?.pid === a.pid && !events("tsk").some((x) => x.type === "tool_result"), "Send now on a host that only looks moves nothing, and that host never holds the Work");
check((await detach(a)).moved?.length === 1, "on the holder it moves the command to the background");
await waitUntil(() => events("tsk").some((x) => x.type === "terminal"), 10_000);
check(via("tsk", "tasks").length === 0 && (await clientFor(b).session("tsk").state()).heldBy?.pid === a.pid, "the run ended with the task still running: the holder keeps the Work");
check(await waitUntil(() => via("tsk", "tasks").length > 0, 15_000), "the command became a task, held its Work, and its end woke it");
await idle("tsk");
const turns = [];
for (const h of [b, a, b]) for (const id of ["rcv", "tsk"]) turns.push(await turn(h, id, `hand-off to ${h === a ? "A" : "B"}`).then(() => "ok", (e) => e.message));
check(turns.every((t) => t === "ok"), `three hand-offs on each Work, every turn taken (${turns.join()})`);
check(via("rcv", "peer").length === 1, `the message reached its Work once (${via("rcv", "peer").length})`);
check(via("tsk", "tasks").length === 1, `the task's end reached its Work once (${via("tsk", "tasks").length})`);
check(["rcv", "tsk"].every((id) => events(id).every((e, i) => e.seq === i)), "both logs whole");
check(["rcv", "snd", "tsk"].every((id) => { try { return events(id, true).every((x, i) => x.seq === i); } catch { return false; } }), "at the end every log is there and whole: no torn line, no gap");
for (const h of [a, b]) h.child.kill("SIGTERM");
verdict();
process.exit(process.exitCode ?? 0);
