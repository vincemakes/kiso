// Finding 64: a session a one-off command line run made (marked in its sidecar) is in no row of the sidebar's list, nor in the
// model's list_sessions; it opens by its id as before, and a line sent to it in kiso web lists it.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { launch, clientFor, scratch, checker, waitUntil } from "./lib.mjs";

const { check, verdict } = checker("one-off");
const say = (text) => ({ events: [{ type: "text_delta", text }, { type: "stop", reason: "end_turn" }] });
const list = (callId) => ({ events: [{ type: "tool_call_end", callId, name: "list_sessions", input: {} }, { type: "stop", reason: "tool_use" }] });
const data = scratch("oneoff-data");
const workspace = scratch("oneoff-ws");
let app = await launch({ data, workspace, fauxScript: [say("Listed one."), say("Hidden one.")] });
const rows = async () => (await fetch(`${app.origin}/desk/history`, { headers: { authorization: `Bearer ${app.token}` } }).then((r) => r.json())).works.map((w) => w.id).sort();
const done = async (s, text) => (await s.run(text), await waitUntil(async () => !(await s.state()).running, 8000));
const key = (await fetch(`${app.origin}/desk/history`, { headers: { authorization: `Bearer ${app.token}` } }).then((r) => r.json())).current.key;
const meta = join(data, "projects", key, "oo-hidden.meta.json");
await done(clientFor(app).session("oo-shown"), "shown task");
await done(clientFor(app).session("oo-hidden"), "hidden task");
check(await waitUntil(async () => (await rows()).includes("oo-hidden"), 10_000), "a session made in kiso web is a row");
const tenants = JSON.parse(readFileSync(meta, "utf8"));
app.child.kill("SIGTERM");
await new Promise((r) => app.child.once("exit", r));
writeFileSync(meta, JSON.stringify({ ...tenants, oneOff: true })); // as a `kiso -p` run leaves it
app = await launch({ data, workspace, fauxScript: [list("l1"), say("Listed."), say("Answered.")] }); // a host that opens it afresh
check(await waitUntil(async () => (await rows()).includes("oo-shown"), 10_000), "the other stays");
await new Promise((r) => setTimeout(r, 1500));
check(!(await rows()).includes("oo-hidden"), "once marked, it is in no row");
await done(clientFor(app).session("oo-shown"), "which sessions are there");
const result = readFileSync(join(data, "projects", key, "oo-shown.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l).event).find((e) => e.type === "tool_result" && e.callId === "l1");
check(result !== undefined && !/hidden task/.test(result.content), "the model's list_sessions does not name it");
check((await clientFor(app).session("oo-hidden").state()).running === false, "it opens by its id");
await done(clientFor(app).session("oo-hidden"), "a line from the person");
check(await waitUntil(async () => (await rows()).includes("oo-hidden"), 10_000) && JSON.parse(readFileSync(meta, "utf8")).oneOff === undefined, "a line sent in the web lists it, and the mark is gone");
app.child.kill("SIGKILL");
verdict();
