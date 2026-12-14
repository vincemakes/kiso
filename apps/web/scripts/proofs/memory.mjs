// Project memory in the web (ADR-0065 Amendment 2). The person's doors: list, delete one, edit one, each behind the sign-in, an edit judged
// as a model's write is. The model's: the save rule in the first request, a note saved through write_file, a bad one refused, none of it in
// a delegated child. No Chrome: the doors over HTTP, the model a local endpoint that records what it is sent.
import { createServer } from "node:http";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { projectMemory } from "@vincemakes/kiso-code/policy";
import { launch, clientFor, scratch, checker, waitUntil } from "./lib.mjs";

const { check, verdict } = checker("memory");
const note = (type, body) => `---\ntype: ${type}\n---\n${body}\n`;
const chunk = (delta, finish = null) => `data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", model: "mock-1", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
const seen = [];
const replies = [];
const endpoint = createServer((req, res) => {
	let body = "";
	req.on("data", (d) => (body += d)).on("end", () => {
		seen.push(JSON.parse(body));
		const write = replies.shift();
		res.writeHead(200, { "content-type": "text/event-stream" });
		res.end((write === undefined ? chunk({ role: "assistant", content: "Done." }) + chunk({}, "stop") : chunk({ role: "assistant", tool_calls: [{ index: 0, id: `w${seen.length}`, type: "function", function: { name: "write_file", arguments: JSON.stringify(write) } }] }) + chunk({}, "tool_calls")) + "data: [DONE]\n\n");
	});
});
await new Promise((r) => endpoint.listen(0, "127.0.0.1", r));
/** A kiso home on that endpoint, and a repository to work in. */
const setup = (label) => {
	const home = realpathSync(scratch(`${label}-home`));
	const ws = realpathSync(scratch(`${label}-ws`));
	execFileSync("git", ["init", "-q"], { cwd: ws, env: Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_"))) });
	writeFileSync(join(ws, "AGENTS.md"), "Project rule: be brief.\n");
	writeFileSync(join(home, "config.json"), JSON.stringify({ model: "mock", models: { mock: { kind: "openai-compat", model: "mock-1", baseUrl: `http://127.0.0.1:${endpoint.address().port}/v1`, apiKeyEnv: "MOCK_MEMORY_KEY", contextWindow: 100_000 } } }));
	return { home, ws, ...projectMemory(home, ws) };
};
const start = ({ home, ws }, mode, env = {}) => launch({ data: home, workspace: ws, env: { MOCK_MEMORY_KEY: "k", KISO_WEB_MODE: mode, ...env } });
const { home, ws, dir, id } = setup("mem");
const host = await start({ home, ws }, "full-access");
const signed = { authorization: `Bearer ${host.token}` };
const door = (body, headers = signed, query = "", method = body === undefined ? "GET" : "POST") => fetch(`${host.origin}/desk/memory${query}`, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => ({})) }));
const tree = () => Object.fromEntries(readdirSync(dir).sort().map((f) => [f, readFileSync(join(dir, f), "utf8")]));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// the list
const empty = (await door()).body;
check(same(empty, { identity: join(ws, ".git"), proof: "git-dir", folder: dir, max: 40, notes: [], skipped: [] }) && !existsSync(dir), "no notes: the repository, how it was established, the folder and the cap; nothing is made on disk");
mkdirSync(dir, { recursive: true });
writeFileSync(join(dir, "repository.json"), JSON.stringify({ identity: id.identity, proof: id.proof }));
const doc = note("pointer", "Findings are in /srv/doc.\nOne file each.");
for (const [f, text] of [["findings.md", doc], ["tests.md", note("convention", "Run the unit pool first.")], ["bad.md", "no header"], ["Upper.md", note("pointer", "x")]]) writeFileSync(join(dir, f), text);
const listed = (await door()).body;
check(same(listed.notes.map((n) => [n.file, n.type, n.body, n.text, typeof n.modified]), [["findings.md", "pointer", "Findings are in /srv/doc.\nOne file each.", doc, "number"], ["tests.md", "convention", "Run the unit pool first.", tree()["tests.md"], "number"]]), "each note with its type, its text and when it changed");
check(same(listed.skipped, [{ file: "Upper.md", reason: "bad name" }, { file: "bad.md", reason: "bad header" }]), "what is not a note is listed as not loaded, with the reason");

// an edit meets the model's own check
const before = tree();
const save = (file, text, was = doc) => door({ save: file, text, was });
const key = `ghp_${"a1B2c3D4e5".repeat(4).slice(0, 36)}`;
const refusals = await Promise.all([save("findings.md", "Findings moved."), save("findings.md", note("pointer", "x".repeat(742))), save("findings.md", note("pointer", `key ${key}`)), save("findings.md", "---\ntype: pointer\ntitle: t\n---\nx\n"), save("findings.md", note("pointer", "y"), "an older text")]);
check(refusals.every((r) => r.status === 409) && same(refusals.map((r) => /three lines|742 characters; the limit is 600|holds a credential|changed since/.exec(r.body.message)?.[0]), ["three lines", "742 characters; the limit is 600", "holds a credential", "three lines", "changed since"]) && same(tree(), before), `an edit with no header, too long, with a credential, with a second header field or over a newer text: refused with the reason, nothing changed (${refusals.map((r) => r.status)})`);
check(!JSON.stringify(refusals).includes(key), "the refusal does not repeat the credential");
const names = ["../repository.json", "a/findings.md", "..", "a/../findings.md", "Upper.md", "findings", "repository.json", `${dir}/findings.md`, "findings.md\0", "", 7];
const named = await Promise.all(names.flatMap((n) => [save(n, note("pointer", "y")), door({ forget: n })]));
check(named.every((r) => r.status === 400) && (await door({})).status === 400 && (await door({ save: "findings.md", text: "x" })).status === 400 && same(tree(), before), `a name that is not a note's: 400 to save and to delete, nothing touched (${names.length} names)`);

// the guard every door has
const guarded = await Promise.all([{}, { ...signed, origin: "http://127.0.0.1:9" }].flatMap((h) => [door(undefined, h), door({ forget: "tests.md" }, h), door({ save: "findings.md", text: note("pointer", "y"), was: doc }, h)]));
check(same(guarded.map((r) => r.status), [401, 401, 401, 403, 403, 403]) && same(tree(), before), `signed out, then from another origin, to list, delete and edit (${guarded.map((r) => r.status)})`);
check((await door(undefined, signed, "?key=nope")).status === 404 && (await door(undefined, signed, "", "PUT")).status === 405, "an unknown folder is 404, another method 405");

// a link is neither edited nor followed
const outside = join(scratch("mem-outside"), "target.md");
writeFileSync(outside, doc);
symlinkSync(outside, join(dir, "linked.md"));
const link = await save("linked.md", note("pointer", "y"));
check(link.status === 409 && (await door()).body.skipped.some((s) => s.file === "linked.md" && s.reason === "not a file"), `a note that is a link is not loaded and not edited (${link.status})`);
check((await door({ forget: "linked.md" })).status === 200 && readFileSync(outside, "utf8") === doc && same(tree(), before), "deleting it removes the link; what it pointed at stays");

// an edit and a delete, each of one note
const next = note("convention", "Findings are in /srv/new.");
const saved = await save("findings.md", next);
check(saved.status === 200 && saved.body.notes[0].type === "convention" && same(tree(), { ...before, "findings.md": next }), "an edit replaces that note and nothing else; the answer is the new list");
const forgot = await door({ forget: "tests.md" });
const { "tests.md": _, ...rest } = { ...before, "findings.md": next };
check(forgot.status === 200 && same(tree(), rest) && (await door({ forget: "tests.md" })).status === 404, "a delete removes exactly one file; again is 404");

// the model: the rule in its first request, its write through the same check
const RULE = "Save a note with write_file only when";
const systemOf = (r) => r.messages.filter((m) => m.role === "system").map((m) => m.content).join("");
const run = async (h, session, writes = []) => {
	replies.push(...writes);
	const from = seen.length;
	const s = clientFor(h).session(session);
	await s.run("Remember: findings are in /srv/new.");
	await waitUntil(async () => { const now = await s.state(); return !now.running || now.pendingApprovals.length > 0; }, 10_000);
	return { requests: seen.slice(from), state: await s.state(), s };
};
const was = tree();
const bad = await run(host, "bad", [{ path: join(dir, "from-model.md"), content: "no header" }]);
const system = systemOf(bad.requests[0]);
check(system.includes("=== Project memory") && system.includes("- [convention] findings.md") && system.includes(RULE) && !system.includes("/srv/new"), "the first request lists the notes by type and name and carries the save rule, and no note's text");
check(/was not saved . a note starts with three lines/.test(JSON.stringify(bad.requests.at(-1).messages.at(-1))) && same(tree(), was), "write_file with a text that is no note: refused with the reason, nothing written");
await run(host, "good", [{ path: join(dir, "from-model.md"), content: note("pointer", "Findings are in /srv/new.") }]);
check((await door()).body.notes.some((n) => n.file === "from-model.md" && n.body === "Findings are in /srv/new."), "write_file with a valid one: saved, and in the list");
const parts = await (await fetch(`${host.origin}/desk/context`, { headers: signed })).json();
check(parts.instructions === Buffer.byteLength("\n\n=== Project instructions (AGENTS.md) ===\nProject rule: be brief.\n"), `the Context breakdown counts the instruction file alone as project instructions (${parts.instructions} bytes)`);
host.child.kill("SIGTERM");

// Amendment 3: in the asking tier a note is saved without asking; any other write into kiso's own folder still waits
const asks = await start({ home, ws }, "default");
const unasked = await run(asks, "ask", [{ path: join(dir, "unasked.md"), content: note("pointer", "x") }]);
check(unasked.state.pendingApprovals.length === 0 && existsSync(join(dir, "unasked.md")), "in the asking tier a note is saved without waiting for the person");
const other = await run(asks, "ask-other", [{ path: join(dir, "not-a-note.txt"), content: "x" }]);
check(other.state.pendingApprovals.length === 1 && !existsSync(join(dir, "not-a-note.txt")), "and a write there that is not a note still waits");
asks.child.kill("SIGTERM");

// with no note: a host that can save carries the rule, a delegated child's request is the one without memory
const bare = setup("mem-bare");
const own = await start(bare, "full-access");
const first = systemOf((await run(own, "a")).requests[0]);
own.child.kill("SIGTERM");
const child = await start(bare, "full-access", { KISO_SUBAGENT_DEPTH: "1" });
const tried = await run(child, "b", [{ path: join(bare.dir, "x.md"), content: note("pointer", "x") }]);
child.child.kill("SIGTERM");
const without = systemOf(tried.requests[0]);
const at = first.indexOf("\n\n\n=== Project memory");
const section = first.slice(at, first.indexOf("never ask first.", at) + "never ask first.".length);
check(at > 0 && section.includes("(no notes yet)") && section.includes(RULE) && first.replace(section, "") === without && !without.includes("Project memory"), `no notes: the rule's section is the only difference from a delegated child's prompt (${section.length - bare.dir.length} characters and the folder's path)`);
check(!existsSync(bare.dir), "and a delegated child's write_file saves no note");
endpoint.close();
verdict();
