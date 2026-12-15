// Finding #56 (ADR-0057 Amendment): in kiso web a steer waits for the running command. A line steered while a foreground command
// runs leaves the command alone: its result reaches the model whole, no background task is made, and the line is read after it.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { launch, clientFor, scratch, checker, waitUntil } from "./lib.mjs";

const { check, verdict } = checker("steer-waits");
const call = (callId, name, input) => ({ events: [{ type: "tool_call_end", callId, name, input }, { type: "stop", reason: "tool_use" }] });
const end = (text) => ({ events: [{ type: "text_delta", text }, { type: "stop", reason: "end_turn" }] });
const data = scratch("sw-data");
const host = await launch({ data, workspace: scratch("sw-ws"), env: { KISO_WEB_MODE: "full-access", KISO_WEB_MIN_FG_MS: "0" }, fauxScript: [call("c1", "shell", { command: "echo begun; sleep 4; echo finished" }), end("Heard you.")] });
const s = clientFor(host).session("sw");
const wire = [];
const ctl = new AbortController();
void (async () => {
	for await (const ev of s.events({ signal: ctl.signal })) if (ev.kind === "event") wire.push(ev.event);
})().catch(() => undefined);
await s.run("run the slow command");
check(await waitUntil(() => wire.some((e) => e.type === "tool_call_end"), 10_000), "the command is running");
const t0 = Date.now();
await s.steer("also check the logs");
check(await waitUntil(async () => !(await s.state()).running, 20_000), "the run ends");
// what the model is given: the session's own log (the wire carries no tool output)
const key = (await fetch(`${host.origin}/desk/history`, { headers: { authorization: `Bearer ${host.token}` } }).then((r) => r.json())).current.key;
const log = readFileSync(join(data, "projects", key, "sw.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l).event);
const result = log.findIndex((e) => e.type === "tool_result");
const steer = log.findIndex((e) => e.type === "user_input" && JSON.stringify(e.content).includes("also check the logs"));
const text = JSON.stringify(log[result]?.content ?? "");
check(text.includes("finished") && !text.includes("moved to the background") && !text.includes("background task"), `the command's result reaches the model whole, and no background task was made (${text.slice(0, 60)})`);
check(steer > result && result >= 0, "the steer is read after the command's result");
check(Date.now() - t0 >= 3_000, "the steer waited for the command to end");
ctl.abort();
host.child.kill("SIGTERM");
verdict();
