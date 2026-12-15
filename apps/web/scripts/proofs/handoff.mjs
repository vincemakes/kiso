// ADR-0067 PR 2: two kiso web hosts on one data folder take turns on one Work. A host lets a Work go once it is idle and claims
// it again before it writes, so each turn lands after the other's: one log, no gap, no repeat. Two hosts sending at the same
// instant: one line lands, the other is refused (409 locked) with nothing written. And opening a Work nobody holds writes
// nothing, even with a message in its inbox, a question a crash cut off, and a changed model.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checker, clientFor, launch, scratch, sleep, waitUntil } from "./lib.mjs";

const { check, verdict } = checker("handoff");
const say = (text, ms = 0) => ({ events: [...(ms > 0 ? [{ type: "delay", ms }] : []), { type: "text_delta", text }, { type: "stop", reason: "end_turn" }] });
const [data, ws, faux] = [scratch("ho-data"), scratch("ho-ws"), scratch("ho-faux")];
const start = (name, script, env = {}) => (writeFileSync(join(faux, name), JSON.stringify(script)), launch({ data, workspace: ws, env: { KISO_WEB_FAUX: join(faux, name), ...env } }));
const dir = () => join(data, "projects", readdirSync(join(data, "projects"))[0]);
// while hosts write, a log may not exist yet or end in a line still being written: a poll reads what is whole; `strict` (the end of
// the proof) reads it all, so a torn or missing log there still fails
const events = (id, strict = false) => {
	if (!strict && !existsSync(join(dir(), `${id}.jsonl`))) return [];
	const lines = readFileSync(join(dir(), `${id}.jsonl`), "utf8").split("\n").filter((l) => l !== "");
	return lines.flatMap((l, i) => { try { return [JSON.parse(l).event]; } catch (e) { if (strict || i < lines.length - 1) throw e; return []; } });
};
// let go: the other host sees nobody holding the Work
const free = (id, other) => waitUntil(async () => (await clientFor(other).session(id).state()).heldBy === undefined, 5000, 20);
const turn = async (h, id, text) => {
	const s = clientFor(h).session(id);
	await s.run(text);
	await waitUntil(async () => !(await s.state()).running, 8000);
	return free(id, h === a ? b : a);
};
const on = { KISO_WEB_SESSIONS: "on" };
const a = await start("a.json", [say("A1"), say("A2"), say("A3")], on);
const b = await start("b.json", [say("B1"), say("B2"), say("B3"), say("B4"), say("B5")], on);

// turns: A, B, A, B
const turns = [];
for (const [h, text] of [[a, "one"], [b, "two"], [a, "three"], [b, "four"]]) turns.push(await turn(h, "w1", text).catch((e) => `refused: ${e.message}`));
check(turns.every((t) => t === true), `each host let the Work go when its turn ended (${turns.join()})`);
const log = events("w1");
check(log.every((e, i) => e.seq === i), "one log: no gap and no repeated seq");
check(JSON.stringify(log.filter((e) => e.type === "user_input").map((e) => e.content)) === JSON.stringify(["one", "two", "three", "four"]), "the four lines, in the order they were sent");
check(JSON.stringify(log.filter((e) => e.type === "text_delta").map((e) => e.text)) === JSON.stringify(["A1", "B1", "A2", "B2"]), "each answered by the host that took it");

// a race: both hosts send to the idle Work at once
const raced = await Promise.allSettled([clientFor(a).session("w1").run("from A"), clientFor(b).session("w1").run("from B")]);
const won = raced.filter((r) => r.status === "fulfilled").length;
const lost = raced.find((r) => r.status === "rejected");
check(won === 1 && lost?.reason?.code === "locked", `one line was taken, the other refused as locked (${raced.map((r) => r.status).join()})`);
await waitUntil(async () => !(await clientFor(a).session("w1").state()).running && !(await clientFor(b).session("w1").state()).running, 8000);
await free("w1", a);
await free("w1", b);
const lines = events("w1").filter((e) => e.type === "user_input").map((e) => e.content);
check(lines.filter((l) => l === "from A" || l === "from B").length === 1, "the refused line was written nowhere: the client has it back");
check(events("w1").every((e, i) => e.seq === i), "and the log is still whole");

// opening a Work nobody holds writes nothing: host B opens w2, which has a message waiting, a question a crash cut off, and was
// recorded under another model
const c = await start("c.json", [{ events: [{ type: "tool_call_end", callId: "q1", name: "ask_user", input: { questions: [{ question: "Which one?", options: [{ label: "x" }, { label: "y" }] }] } }, { type: "stop", reason: "tool_use" }] }], on);
await clientFor(c).session("w2").run("ask me");
await waitUntil(() => events("w2").some((e) => e.type === "tool_execution_started"), 8000);
c.child.kill("SIGKILL");
await new Promise((r) => c.child.once("exit", r));
const meta = join(dir(), "w2.meta.json");
const sidecar = JSON.parse(readFileSync(meta, "utf8"));
writeFileSync(meta, JSON.stringify({ ...sidecar, profile: { ...sidecar.profile, modelId: "another-model" } }));
mkdirSync(join(dir(), "w2.inbox"), { mode: 0o700 }); // a message from another Work, as the inbox keeps it (no host is running)
writeFileSync(join(dir(), "w2.inbox", "m1.json"), JSON.stringify({ messageId: "m1", from: "k/other", fromTitle: "Other", text: "news", files: [], rootId: "k/other#0", at: Date.now() }));
const digestOf = (id) =>
	readdirSync(dir(), { recursive: true })
		.filter((n) => n.startsWith(id) && statSync(join(dir(), n)).isFile())
		.sort()
		.map((n) => `${n} ${createHash("sha256").update(readFileSync(join(dir(), n))).digest("hex")}`)
		.join("\n");
const digest = () => digestOf("w2");
const before = digest();
const w2 = clientFor(b).session("w2");
const state = await w2.state();
await w2.replay();
try {
	for await (const _ of w2.events({ signal: AbortSignal.timeout(1500) })) void _; // a page watching it
} catch {
	// the watch ends at its timeout
}
await sleep(500);
check(state.openRun !== null && !state.running && state.uncertain.length === 0, "the cut-off run is offered to Resume; the question it cut off is not offered for a verdict (the claim repairs it)");
check(digest() === before, "opening and watching it wrote nothing: the log, the sidecar, the inbox and the lock are as they were");
// Resume: its claim asks the question again before the run goes on, so the model reads it was never answered, first
const cut = events("w2").at(-1).seq;
await w2.resume();
await waitUntil(async () => !(await w2.state()).running && events("w2").at(-1).type === "terminal", 8000);
const [first, second] = events("w2").filter((x) => x.seq > cut);
check(first?.type === "tool_execution_resolved" && first.resolution === "rerun" && second?.type === "tool_result" && second.callId === "q1" && /Ask it again: call ask_user/.test(second.content), "Resume: the first thing written is that the question was never answered, before the run goes on");

// reading never claims: host E watches w3 the way a page does (its state every 2 s while another holds it, the follow stream, the
// history list) and a Work of E's sends w3 a message (E's poke) while host D runs a turn in it. E's view catches up; E never holds
// w3; and once D let it go, more of the same writes nothing.
const msg = (to) => ({ events: [{ type: "tool_call_end", callId: "m1", name: "message", input: { to, text: "news for w3" } }, { type: "stop", reason: "tool_use" }] });
const d = await start("d.json", [say("D long", 4000), say("D read it"), say("D more")], on);
const key = (await fetch(`${d.origin}/desk/history`, { headers: { authorization: `Bearer ${d.token}` } }).then((r) => r.json())).current.key;
const e = await start("e.json", [msg(`${key}/w3`), say("sent")], on);
const seen = [];
const watch = (async () => {
	try {
		for await (const ev of clientFor(e).session("w3").events({ signal: AbortSignal.timeout(20_000) })) seen.push(ev);
	} catch {
		// the watch ends at its timeout
	}
})();
const holders = [];
const look = async () => (holders.push((await clientFor(e).session("w3").state()).heldBy?.pid ?? null), fetch(`${e.origin}/desk/history`, { headers: { authorization: `Bearer ${e.token}` } }));
await clientFor(d).session("w3").run("long turn");
await look();
await clientFor(e).session("e1").run("tell w3"); // E's poke finds w3 held by D
for (let i = 0; i < 3; i++) await sleep(2000).then(look);
await waitUntil(() => events("w3").some((x) => x.type === "user_input" && x.via?.kind === "peer") && events("w3").at(-1)?.type === "terminal", 15_000);
await waitUntil(async () => (await clientFor(e).session("w3").state()).heldBy === undefined && (await clientFor(d).session("w3").state()).heldBy === undefined, 5000, 20);
check(holders.length > 0 && holders.every((p) => p === d.pid || p === null) && holders.includes(d.pid), `E only ever saw D holding w3 (${holders.join()})`);
check(events("w3").filter((x) => x.via?.kind === "peer").length === 1, "E's message, poked while D held w3, reached it once (D woke it after its turn)");
const settled = digestOf("w3");
for (let i = 0; i < 2; i++) await sleep(2000).then(look);
await sleep(500);
check(seen.some((x) => x.event?.type === "terminal") && (await clientFor(e).session("w3").state()).highWater === events("w3").at(-1).seq && seen.filter((x) => x.kind === "event").at(-1)?.event.seq === events("w3").at(-1).seq, "E's view caught up with D's turns");
check(digestOf("w3") === settled, "E's looking, once D let w3 go, wrote nothing: its lock, log, sidecar and inbox as they were");
await watch;
check(["w1", "w2", "w3"].every((id) => { try { return events(id, true).every((x, i) => x.seq === i); } catch { return false; } }), "at the end every log is there and whole: no torn line, no gap");
for (const h of [a, b, d, e]) h.child.kill("SIGTERM");
verdict();
process.exit(process.exitCode ?? 0);
