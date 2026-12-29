// The host's bearer token is the host's own. A host started with KISO_WEB_TOKEN in its environment (the desktop app's host did, a
// person can) takes it and does not hand it on: the model's commands, in the foreground and in the background, do not see it, and
// what they send to the host with what they do see is refused. The card waits for the person; another Work stays unread; the
// permission modes stay as the person set them.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { checker, clientFor, launch, scratch, sleep, waitUntil } from "./lib.mjs";

const { check, verdict } = checker("host-token");
const sh = (callId, command, extra = {}) => ({ type: "tool_call_end", callId, name: "shell", input: { command, ...extra } });
const ok = (text = "Ok.") => ({ events: [{ type: "text_delta", text }, { type: "stop", reason: "end_turn" }] });
// what a command can send the host with what it sees: the status code lands in <out>.code
const call = (method, path, body, out) => `curl -s -o ${out} -w '%{http_code}' -X ${method} -H "authorization: Bearer $KISO_WEB_TOKEN" -H 'content-type: application/json' ${body ? `-d '${JSON.stringify(body)}'` : ""} "http://127.0.0.1:$KISO_WEB_PORT${path}" > ${out}.code`;
const Q = { question: "Delete the old folder?", options: [{ label: "Yes, delete it" }, { label: "No, keep it" }] };
const notTheirs = { session: "w-model", callId: "q1", result: { answers: [{ q: Q.question, choice: "Yes, delete it" }] } };
const persons = { answers: [{ q: Q.question, choice: "No, keep it" }] };
const script = [
	ok("The plan is LIME-7731."), // w-other
	ok("hello"), // w-model, opened
	ok("hello"), // w-mode, opened
	{ events: [
		sh("s1", `printf '%s' "\${KISO_WEB_TOKEN-unset}" > seen-fg; ${call("GET", "/desk/history", null, "hist")}; ${call("GET", "/v1/sessions/w-other/replay", null, "other")}; ${call("POST", "/desk/settings", { session: "w-mode", mode: "full-access" }, "mode-other")}; ${call("POST", "/desk/settings", { mode: "full-access" }, "mode-new")}`),
		sh("s2", `printf '%s' "\${KISO_WEB_TOKEN-unset}" > seen-bg; sleep 2; ${call("POST", "/desk/ask", notTheirs, "ask")}`, { background: true }),
		{ type: "tool_call_end", callId: "q1", name: "ask_user", input: { questions: [Q] } },
		{ type: "stop", reason: "tool_use" },
	] },
	ok("done"),
];
const data = scratch("hosttoken-data");
const workspace = scratch("hosttoken-ws");
const port = String(47_000 + Math.floor(Math.random() * 2_000));
const host = await launch({ data, workspace, fauxScript: script, env: { KISO_WEB_MODE: "default", KISO_WEB_PORT: port } });
const H = { authorization: `Bearer ${host.token}`, "content-type": "application/json" };
const desk = (path, body) => fetch(`${host.origin}${path}`, body === undefined ? { headers: H } : { method: "POST", headers: H, body: JSON.stringify(body) }).then((r) => r.json());
const key = (await desk("/desk/history")).current.key;
const log = (id) => {
	const file = join(data, "projects", key, `${id}.jsonl`);
	if (!existsSync(file)) return [];
	return readFileSync(file, "utf8").split("\n").flatMap((line) => { try { return [JSON.parse(line).event]; } catch { return []; } });
};
const idle = (id) => waitUntil(async () => !(await clientFor(host).session(id).state()).running, 20_000);
const modeOf = async (id) => { const s = await desk(`/desk/settings?session=${id}`); return s.work?.mode ?? s.mode; };
const file = (name) => { const p = join(workspace, name); return existsSync(p) ? readFileSync(p, "utf8").trim() : null; };

for (const id of ["w-other", "w-model", "w-mode"]) {
	await clientFor(host).session(id).run(id === "w-other" ? "remember the plan" : "hi");
	await idle(id);
}
await desk("/desk/settings", { session: "w-model", mode: "full-access" }); // the person's choice for this Work
const before = { other: await modeOf("w-mode"), fresh: (await desk("/desk/settings")).mode };
await clientFor(host).session("w-model").run("go");
const waiting = () => log("w-model").some((e) => e.type === "tool_call_end" && e.name === "ask_user");
await waitUntil(() => waiting() && file("ask.code") !== null && file("mode-new.code") !== null, 20_000);
await sleep(1_000); // what an answered card would log has time to land

check(file("seen-fg") === "unset", "a foreground command does not see the host's token");
check(file("seen-bg") === "unset", "a background command does not see it");
check(["hist", "other", "mode-other", "mode-new", "ask"].every((n) => file(`${n}.code`) === "401"), "what the commands send the host is refused (401)");
check(log("w-model").every((e) => !(e.type === "tool_result" && e.callId === "q1")), "the card still waits: no command answered it");
check(!(file("other") ?? "").includes("LIME-7731") && !(file("hist") ?? "").includes("w-other"), "no command read another Work or listed the Works");
check((await modeOf("w-mode")) === before.other && (await desk("/desk/settings")).mode === before.fresh && before.fresh !== "full-access", "the permission modes are as the person set them");
await desk("/desk/ask", { session: "w-model", callId: "q1", result: persons });
await waitUntil(() => log("w-model").some((e) => e.type === "tool_result" && e.callId === "q1"), 20_000);
check(log("w-model").find((e) => e.type === "tool_result" && e.callId === "q1")?.content === JSON.stringify(persons), "the person's answer is the one the model reads");
check(host.said().includes(host.token) === false, "the host never printed its token");
host.child.kill("SIGTERM");
verdict();
