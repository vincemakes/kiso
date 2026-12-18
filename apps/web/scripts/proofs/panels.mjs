// The preview's address rule and the dev-server discovery, from the page's own module: only http on localhost or 127.0.0.1,
// no credentials, never the app's own host; and what the changes panel derives from a run's edit and write calls.
import { readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checker, clientFor, launch, scratch, waitUntil } from "./lib.mjs";
import { initialState, reduce } from "../../dist/renderer/state/model.js";
import { changesOf, discoverUrls, previewUrl, writesOf } from "../../dist/renderer/state/panels.js";

const { check, verdict } = checker("panels");
const own = "47123";
const yes = ["localhost:5173", "http://localhost:5173/app?x=1", "127.0.0.1:3000/", "http://127.0.0.1:8080/a#b", "localhost"];
const no = ["https://localhost:5173", "http://example.com", "http://localhost.evil.com:5173", "http://127.0.0.1.evil.com:80", "http://evil.com/#localhost:5173", "http://user:pw@localhost:5173", "http://user@127.0.0.1:5173", "javascript:alert(1)", "file:///etc/passwd", "data:text/html,x", "http://0.0.0.0:5173", "http://[::1]:5173", "http://192.168.1.5:3000", `http://localhost:${own}/`, `127.0.0.1:${own}`, "", "not a url at all"];
check(yes.every((u) => previewUrl(u, own) !== null), `accepted: ${yes.length} local addresses`);
const leaked = no.filter((u) => previewUrl(u, own) !== null);
check(leaked.length === 0, `refused: ${no.length} others (https, other hosts and look-alikes, credentials, other schemes, this app's own port)${leaked.length ? ` — leaked ${JSON.stringify(leaked)}` : ""}`);
check(JSON.stringify(discoverUrls(["  VITE ready", "  Local:   http://localhost:5173/", "  Network: http://192.168.1.5:5173/", "see http://127.0.0.1:3000/docs, and https://x.com", `http://localhost:${own}/`, "http://localhost:5173/"], own)) === JSON.stringify(["http://localhost:5173/", "http://127.0.0.1:3000/docs"]), "a dev server's address is found in command output: local only, once, never this app's own");
const step = (id, name, input, status = "done") => ({ kind: "step", id, name, input, status });
const state = { turns: [{ items: [
	step("1", "edit_file", { path: "/work/README.md", edits: [{ oldText: "a\nb\nc", newText: "a\nB" }] }),
	{ ...step("2", "write_file", { path: "notes.txt", content: "one\ntwo" }), output: { created: true } },
	step("6", "write_file", { path: "old.txt", content: "x" }),
	step("3", "edit_file", { path: "README.md", edits: [{ oldText: "a", newText: "A" }] }),
	step("4", "edit_file", { path: "skipped.md", edits: [] }, "denied"),
	step("5", "shell", { command: "ls" }),
] }] };
const changes = changesOf(state, "/work");
check(changes.map((c) => c.path).join() === "README.md,notes.txt,old.txt" && changes[0].added === 2 && changes[0].removed === 3 && changes[1].created && changes[1].exact && changes[1].added === 2 && !changes[2].created && !changes[2].exact, "the run's changes: each written file once with its added and removed lines; a write over a file is not counted as exact; a denied or a shell step is no change");
check(writesOf(state, "/work", "README.md") === 2 && writesOf(state, "/work", "skipped.md") === 0, "a file's writes are counted by either way of naming it, a denied one not");
// a real turn, as panels-ui scripts it: what the model writes is counted from the log's own events, so its tab is read again
const data = scratch("panels-data");
const workspace = realpathSync(scratch("panels-ws"));
writeFileSync(join(workspace, "a.html"), "<h1>a</h1>");
const call = (callId, name, input) => ({ events: [{ type: "tool_call_end", callId, name, input }, { type: "stop", reason: "tool_use" }] });
const host = await launch({ data, workspace, env: { KISO_WEB_MODE: "full-access" }, fauxScript: [
	call("w1", "write_file", { path: "a.html", content: "<h1>unread</h1>" }),
	call("r", "read_file", { path: "a.html" }),
	call("w2", "write_file", { path: "a.html", content: "<h1>a again</h1>" }),
	call("w3", "write_file", { path: join(workspace, "abs.txt"), content: "one" }),
	{ events: [{ type: "text_delta", text: "Done." }, { type: "stop", reason: "end_turn" }] },
] });
const session = clientFor(host).session("panels");
await session.run("change them");
await waitUntil(async () => !(await session.state()).running, 8000);
const [log] = readdirSync(join(data, "projects")).map((k) => join(data, "projects", k, "panels.jsonl"));
const live = readFileSync(log, "utf8").trim().split("\n").reduce((built, line) => reduce(built, { kind: "event", event: JSON.parse(line).event }), initialState());
host.child.kill("SIGTERM");
check(readFileSync(join(workspace, "a.html"), "utf8") === "<h1>a again</h1>" && writesOf(live, workspace, "a.html") === 1 && writesOf(live, null, "a.html") === 1, "a write over a file the model has not read is refused and not counted; the write after a read is, before the folder's path is known too");
check(writesOf(live, workspace, "abs.txt") === 1 && writesOf(live, null, "abs.txt") === 0, "an absolute path in the folder's real spelling is counted once that path is known");
verdict();
