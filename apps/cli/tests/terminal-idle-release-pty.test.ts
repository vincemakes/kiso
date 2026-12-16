/**
 * ADR-0067 in the terminal: an idle terminal lets its session go, another kiso process continues it, and the terminal goes on from
 * there. Real terminals, a real second kiso, and a loopback model in its own process that answers with the model's name and says
 * what it was asked.
 */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { isolatedEnv, stripANSI } from "../../../tests/helpers/isolated-cli.mjs";
import { TITLE_PROMPT } from "@vincemakes/kiso-runtime/internal";
import { CLI, ptySteps, type PtyStep } from "./helpers/pty.js";

const STUB = `
import { createServer } from "node:http";
import { writeFileSync } from "node:fs";
const [portFile, logFile, marker] = process.argv.slice(2);
let n = 0;
const server = createServer((req, res) => {
	let body = "";
	req.on("data", (c) => (body += c));
	req.on("end", () => {
		const p = JSON.parse(body);
		if (body.includes(marker)) { // the session's title, slower than its first turn
			writeFileSync(logFile + ".title", "asked");
			setTimeout(() => {
				res.writeHead(200, { "content-type": "text/event-stream" });
				res.end("data: " + JSON.stringify({ id: "t", object: "chat.completion.chunk", created: 0, model: p.model, choices: [{ index: 0, delta: { role: "assistant", content: "Coastal Trip" }, finish_reason: "stop" }] }) + "\\n\\ndata: [DONE]\\n\\n");
			}, 3000);
			return;
		}
		const text = (c) => (typeof c === "string" ? c : c.map((b) => b.text ?? "<image>").join(" "));
		const users = p.messages.filter((m) => m.role === "user").map((m) => text(m.content));
		const last = users.at(-1) ?? "";
		n += 1;
		writeFileSync(logFile, JSON.stringify({ model: p.model, effort: p.reasoning_effort ?? null, users }) + "\\n", { flag: "a" });
		res.writeHead(200, { "content-type": "text/event-stream" });
		const chunk = (delta, finish) => res.write("data: " + JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 0, model: p.model, choices: [{ index: 0, delta, finish_reason: finish }], ...(finish !== null ? { usage: { prompt_tokens: 900, completion_tokens: 40, total_tokens: 940 } } : {}) }) + "\\n\\n");
		const end = () => { res.write("data: [DONE]\\n\\n"); res.end(); };
		const call = /CALL (\\{.*\\})/.exec(last);
		if (call !== null && p.messages.at(-1).role !== "tool") {
			chunk({ role: "assistant", tool_calls: [{ index: 0, id: "call-" + n, type: "function", function: { name: "shell", arguments: call[1] } }] }, null);
			chunk({}, "tool_calls");
			return end();
		}
		if (body.includes("## Current work")) {
			chunk({ role: "assistant", content: ["## Next steps", "## Current work"].map((h) => h + "\\nnothing").join("\\n\\n") }, null);
			chunk({}, "stop");
			return end();
		}
		chunk({ role: "assistant", content: "ANSWER-" + n + "-" + p.model + " " }, null);
		if (last.includes("HANG")) return; // a request that never ends
		setTimeout(() => { chunk({}, "stop"); end(); }, last.includes("SLOW") ? 4000 : 50);
	});
});
server.listen(0, "127.0.0.1", () => writeFileSync(portFile, String(server.address().port)));
`;

interface Asked {
	readonly model: string;
	readonly effort: string | null;
	readonly users: readonly string[];
}

let stub: ChildProcess | null = null;
afterEach(() => void stub?.kill());

async function world(): Promise<{ env: NodeJS.ProcessEnv; dir: string; log: string; asked: () => Asked[]; other: (prompt: string, ...flags: string[]) => string[]; idle: PtyStep; askedFile: string }> {
	const dir = mkdtempSync(join(tmpdir(), "kiso-idle-term-"));
	writeFileSync(join(dir, "stub.mjs"), STUB);
	const portFile = join(dir, "port");
	const askedFile = join(dir, "asked");
	stub = spawn(process.execPath, [join(dir, "stub.mjs"), portFile, askedFile, JSON.stringify(TITLE_PROMPT).slice(1, 41)], { stdio: "ignore" });
	for (let i = 0; i < 100 && !(existsSync(portFile) && readFileSync(portFile, "utf8") !== ""); i++) await new Promise((r) => setTimeout(r, 50));
	const { env, dirs } = isolatedEnv({ TB_KEY: "k-test", KISO_WT: dir });
	const profile = (model: string): object => ({ kind: "openai-compat", model, apiKeyEnv: "TB_KEY", baseUrl: `http://127.0.0.1:${readFileSync(portFile, "utf8")}/v1` });
	writeFileSync(join(dirs.home, "config.json"), JSON.stringify({ model: "aa", models: { aa: profile("model-a"), bb: profile("model-b") } }));
	mkdirSync(join(dir, "work"));
	const sessions = join(dirs.home, "sessions");
	return {
		env: env as NodeJS.ProcessEnv,
		dir: join(dir, "work"),
		askedFile,
		log: join(sessions, "s1.jsonl"),
		asked: () => readFileSync(askedFile, "utf8").split("\n").filter((l) => l !== "").map((l) => JSON.parse(l) as Asked),
		other: (prompt, ...flags) => [process.execPath, CLI, "resume", ...flags, "s1", prompt],
		// let go: the lock file is the empty marker
		idle: { file: join(sessions, "s1.lock"), is: "" },
	};
}

describe("ADR-0067: the terminal hands its session off while it is idle", () => {
	it("another kiso continues the idle session; its turn is on screen at the first key, and the line goes on from it", async () => {
		const w = await world();
		const r = ptySteps(
			["--mode", "bypass", "chat", "s1"],
			w.env,
			[
				{ wait: "/mode to switch" },
				{ send: "first question\r" },
				{ wait: "ANSWER-1-model-a" },
				w.idle,
				{ run: w.other("from the other process") },
				{ send: "s" },
				{ wait: "Continued in another kiso process" },
				{ wait: "ANSWER-2-model-a" },
				{ send: "econd question\r" },
				{ wait: "ANSWER-3-model-a" },
				w.idle,
				{ send: "exit\r" },
			],
			{ cwd: w.dir },
		);
		const out = stripANSI(r.raw);
		expect(out).not.toContain("Not sent");
		expect(w.asked().at(-1)!.users).toEqual(["first question", "from the other process", "second question"]);
	}, 120_000);

	const first = (w: { idle: PtyStep }): PtyStep[] => [{ wait: "/mode to switch" }, { send: "first question\r" }, { wait: "ANSWER-1-model-a" }, w.idle];

	it("lines entered on an older screen are given back in order, not sent", async () => {
		const w = await world();
		ptySteps(
			["--mode", "bypass", "chat", "s1"],
			w.env,
			[
				...first(w),
				{ run: w.other("from the other process") },
				{ send: "yes, do it\rand then this\r" },
				{ wait: "Continued in another kiso process" },
				{ wait: "Not sent" },
				{ wait: "and then this" },
				w.idle,
				{ send: "\r" },
				{ wait: "ANSWER-3-model-a" },
				w.idle,
				{ send: "exit\r" },
			],
			{ cwd: w.dir },
		);
		expect(w.asked().map((a) => a.users.at(-1))).toEqual(["first question", "from the other process", "yes, do it\nand then this"]);
	}, 120_000);

	it("the model chosen here is kept when the other process ran on another one", async () => {
		const w = await world();
		const r = ptySteps(
			["--mode", "bypass", "chat", "s1"],
			w.env,
			[...first(w), { send: "/model bb\r" }, { wait: "takes effect" }, w.idle, { run: w.other("from the other process", "--model", "aa") }, { send: "s" }, { wait: "Continued in another" }, { send: "econd\r" }, { wait: "ANSWER-3-model-b" }, w.idle, { send: "exit\r" }],
			{ cwd: w.dir },
		);
		expect(w.asked().map((a) => a.model)).toEqual(["model-a", "model-a", "model-b"]);
		expect(stripANSI(r.raw), "nothing changed for the person, so nothing is announced").not.toContain("binding changed");
	}, 120_000);

	it("with no model chosen here, a model the other process ran on is treated as by a fresh resume, and said", async () => {
		const w = await world();
		const r = ptySteps(
			["--mode", "bypass", "chat", "s1"],
			w.env,
			[...first(w), { run: w.other("from the other process", "--model", "bb") }, { send: "s" }, { wait: "Continued in another" }, { send: "econd\r" }, { wait: "ANSWER-3-" }, w.idle, { send: "exit\r" }],
			{ cwd: w.dir },
		);
		expect(w.asked().map((a) => a.model)).toEqual(["model-a", "model-b", "model-a"]);
		expect(stripANSI(r.raw)).toContain("binding changed");
	}, 120_000);

	it("while another process works in it, a line and a model switch are refused; the line comes back and goes when that is over", async () => {
		const w = await world();
		const r = ptySteps(
			["--mode", "bypass", "chat", "s1"],
			w.env,
			[
				...first(w),
				{ start: w.other("SLOW question") },
				{ file: w.askedFile, has: "SLOW question" },
				{ send: "too early\r" },
				{ wait: "This session is running in another kiso process (pid " },
				{ wait: "You can continue here" },
				{ wait: "too early" },
				{ send: "\x15/model bb\r" },
				{ wait: "This session is running in another kiso process" },
				{ wait: "still on aa" },
				w.idle,
				{ send: "n" },
				{ wait: "Continued in another" },
				{ send: "ow\r" },
				{ wait: "ANSWER-3-model-a" },
				w.idle,
				{ send: "exit\r" },
			],
			{ cwd: w.dir },
		);
		expect(w.asked().map((a) => a.users.at(-1))).toEqual(["first question", "SLOW question", "now"]);
		expect(stripANSI(r.raw), "half a turn is never drawn as one that stopped").not.toContain("no reply recorded");
	}, 120_000);

	it("the other process died in the middle of a run: its turn is shown, its run is finished here, and the line is given back", async () => {
		const w = await world();
		// Esc waits for the recovered run's answer: "esc stop" shows before its request has left, and a run stopped first asks nothing
		ptySteps(
			["--mode", "bypass", "chat", "s1"],
			w.env,
			[...first(w), { start: w.other("HANG please") }, { file: w.askedFile, has: "HANG please" }, { file: w.log, has: "ANSWER-2" }, { kill: true }, { send: "my line\r" }, { wait: "HANG please" }, { wait: "Not sent" }, { wait: "ANSWER-3-model-a" }, { send: "\x1b" }, { wait: "[aborting run]" }, w.idle, { send: "\r" }, { wait: "ANSWER-4-model-a" }, w.idle, { send: "exit\r" }],
			{ cwd: w.dir },
		);
		expect(w.asked().map((a) => a.users.at(-1))).toEqual(["first question", "HANG please", "HANG please", "my line"]);
	}, 120_000);

	it("opened while another process works in it: says which one, recovers nothing, and writes nothing", async () => {
		const w = await world();
		const run = (args: readonly string[]) => spawn(args[0]!, args.slice(1), { cwd: w.dir, env: { ...process.env, ...w.env }, stdio: "ignore" });
		const asked = (text: string) => expect.poll(() => w.asked().some((a) => a.users.at(-1) === text), { timeout: 15_000 }).toBe(true);
		const other = run([process.execPath, CLI, "resume", "s1", "HANG please"]);
		try {
			await asked("HANG please");
			await expect.poll(() => readFileSync(w.log, "utf8").includes("ANSWER-1"), { timeout: 15_000 }).toBe(true);
			const before = readFileSync(w.log, "utf8");
			ptySteps(["--mode", "bypass", "chat", "s1"], w.env, [{ wait: `This session is running in another kiso process (pid ${other.pid})` }, { wait: "/mode to switch" }, { send: "mine\r" }, { wait: "This session is running in another kiso process" }, { wait: "mine" }, { send: "\x15exit\r" }], { cwd: w.dir });
			expect(readFileSync(w.log, "utf8")).toBe(before);
			expect(w.asked().length, "its open run is not resumed here").toBe(1);
		} finally {
			other.kill("SIGKILL");
		}
	}, 120_000);

	it("lines typed behind a command that brings in the new turns go back too, and run once, on the model now shown", async () => {
		const w = await world();
		ptySteps(
			["--mode", "bypass", "chat", "s1"],
			w.env,
			[...first(w), { run: w.other("from the other process") }, { send: "/model bb\rtyped while it loads\r" }, { wait: "Continued in another" }, { wait: "Not sent" }, { wait: "takes effect" }, w.idle, { send: "\r" }, { wait: "ANSWER-3-model-b" }, w.idle, { send: "exit\r" }],
			{ cwd: w.dir },
		);
		expect(w.asked().map((a) => a.users.at(-1))).toEqual(["first question", "from the other process", "typed while it loads"]);
	}, 120_000);

	const CUT_OFF = 'CALL {"command":"sleep 3"}';
	/** what another process is told that wants to write now */
	const claimNow = (w: { log: string }): readonly string[] => [
		process.execPath,
		"--input-type=module",
		"-e",
		`import { claimSession, SessionStore } from ${JSON.stringify(new URL("../../../packages/runtime/dist/internal.js", import.meta.url).href)};
const store = new SessionStore(${JSON.stringify(join(w.log, ".."))});
console.log((await claimSession(store, "s1", store.load("s1").length)).kind);`,
	];
	const resolved = (w: { log: string }) => readFileSync(w.log, "utf8").split("\n").filter((l) => l !== "").map((l) => (JSON.parse(l) as { event: { type: string; resolution?: string } }).event).flatMap((e) => (e.type === "tool_execution_resolved" ? [e.resolution] : []));

	it("the other process died inside a command: the question is asked here, and nobody else can answer it meanwhile", async () => {
		const w = await world();
		const r = ptySteps(
			["--mode", "bypass", "chat", "s1"],
			w.env,
			[
				...first(w),
				{ start: w.other(CUT_OFF, "--mode", "bypass") },
				{ file: w.log, has: "tool_execution_started" },
				{ kill: true },
				{ send: "my line\r" },
				{ wait: "Not sent" },
				{ wait: "rerun it?" },
				{ run: claimNow(w) },
				{ send: "1\r" }, // the habitual Enter after a choice is the panel's, never the draft's
				{ wait: "ANSWER-3-model-a" },
				w.idle,
				{ send: "\r" },
				{ wait: "ANSWER-4-model-a" },
				w.idle,
				{ send: "exit\r" },
			],
			{ cwd: w.dir },
		);
		expect(r.runs.map((x) => x.out.trim())).toEqual(["held"]);
		expect(resolved(w)).toEqual(["rerun"]);
	}, 120_000);

	it("kiso resume holds the session before it asks the same question", async () => {
		const w = await world();
		const other = spawn(process.execPath, [CLI, "resume", "--mode", "bypass", "s1", CUT_OFF], { cwd: w.dir, env: { ...process.env, ...w.env }, stdio: "ignore" });
		await expect.poll(() => existsSync(w.log) && readFileSync(w.log, "utf8").includes("tool_execution_started"), { timeout: 15_000 }).toBe(true);
		other.kill("SIGKILL");
		const r = ptySteps(["resume", "s1"], w.env, [{ wait: "rerun it?" }, { run: claimNow(w) }, { send: "1" }, { wait: "ANSWER-2-model-a" }], { cwd: w.dir });
		expect(r.runs.map((x) => x.out.trim())).toEqual(["held"]);
		expect(resolved(w)).toEqual(["rerun"]);
	}, 120_000);

	it("kiso resume and kiso -p on a session busy elsewhere say so on stderr and fail, though its last turn completed", async () => {
		const w = await world();
		const env = { ...process.env, ...w.env };
		const once = (...args: string[]) => spawnSync(process.execPath, [CLI, ...args], { cwd: w.dir, env, encoding: "utf8", timeout: 60_000 });
		expect(once("-p", "first question", "s1").status).toBe(0);
		const [node, ...claim] = claimNow(w);
		const holder = spawn(node!, [...claim.slice(0, -1), `${claim.at(-1)!}\nsetInterval(() => {}, 1000);`], { cwd: w.dir, stdio: ["ignore", "pipe", "ignore"] });
		try {
			await new Promise((r) => holder.stdout.once("data", r));
			const before = readFileSync(w.log, "utf8");
			for (const args of [["-p", "second question", "s1"], ["resume", "s1", "second question"], ["resume", "s1"]]) {
				const r = once(...args);
				expect(r.stderr, args.join(" ")).toContain(`This session is running in another kiso process (pid ${holder.pid}). You can continue here when that process is idle.`);
				expect(r.stderr).not.toContain("locked by another writer");
				expect(r.status, args.join(" ")).toBe(1);
			}
			expect(readFileSync(w.log, "utf8"), "nothing written").toBe(before);
			expect(w.asked()).toHaveLength(1);
		} finally {
			holder.kill("SIGKILL");
		}
		expect(once("-p", "second question", "s1").status, "and goes on once it is free").toBe(0);
	}, 120_000);

	const size = (file: string): PtyStep => ({ run: [process.execPath, "-p", `require("node:fs").statSync(${JSON.stringify(file)}).size`] });
	const titled = async () => {
		const w = await world();
		const { KISO_AUTO_TITLE: _, ...env } = w.env;
		return { w, env, lock: join(w.log, "..", "s1.lock"), name: { file: join(w.log, "..", "s1.meta.json"), has: "Coastal Trip" } };
	};

	it("the session stays held while its title is asked: the title is written by the process that holds it", async () => {
		const { w, env, lock, name } = await titled();
		const r = ptySteps(
			["--mode", "bypass", "chat", "s1"],
			env,
			[{ wait: "/mode to switch" }, { send: "first question\r" }, { wait: "ANSWER-1-model-a" }, { wait: "took " }, { file: `${w.askedFile}.title`, has: "asked" }, { run: ["sleep", "0.7"] }, size(lock), name, w.idle, { send: "exit\r" }],
			{ cwd: w.dir },
		);
		expect(Number(r.runs[1]!.out), "held after the turn, while the title is on its way").toBeGreaterThan(0);
	}, 120_000);

	it("a session left for another one while its title is asked is let go once the title is in", async () => {
		const { w, env, name } = await titled();
		ptySteps(["--mode", "bypass", "chat", "s1"], env, [{ wait: "/mode to switch" }, { send: "first question\r" }, { wait: "ANSWER-1-model-a" }, { wait: "took " }, { send: "/clear\r" }, name, w.idle, { send: "exit\r" }], { cwd: w.dir });
	}, 120_000);

	it("after a replacement every entry that writes works on the new object", async () => {
		const w = await world();
		const replace = (n: number): PtyStep[] => [w.idle, { run: w.other(`other ${n}`) }];
		const r = ptySteps(
			["--mode", "default", "chat", "s1"],
			w.env,
			[
				...first(w),
				// a turn, with a queued one behind it
				...replace(1),
				{ send: "a" },
				{ wait: "Continued in another" },
				{ send: " turn SLOW\r" },
				{ wait: "ANSWER-3" },
				{ wait: "took " },
				// an approval
				...replace(2),
				{ send: "C" },
				{ wait: "Continued in another" },
				{ send: "ALL {\"command\":\"echo APPROVED-HERE\"}\r" },
				{ wait: "needs you" },
				{ send: "1" },
				{ wait: "ANSWER-6" },
				// a name, a model, a compaction: each the FIRST write after a replacement
				...replace(3),
				{ send: "/name renamed here\r" },
				{ wait: "renamed here" },
				{ send: "/model bb\r" },
				{ wait: "Continued in another" },
				{ wait: "takes effect" },
				...replace(4),
				{ send: "/compact\r" },
				{ wait: "Continued in another" },
				{ wait: "COMPACTED" },
				// a task that ends wakes the new object
				...replace(5),
				{ send: "C" },
				{ wait: "Continued in another" },
				{ send: "ALL {\"command\":\"sleep 2; echo TASK-OVER\",\"background\":true}\r" },
				{ wait: "needs you" },
				{ send: "1" },
				{ file: w.askedFile, has: "TASK-OVER" },
				w.idle,
				{ send: "exit\r" },
			],
			{ cwd: w.dir, timeout: 60 },
		);
		const out = stripANSI(r.raw);
		expect(out).not.toContain("run failed");
		expect(out).not.toContain("could not be taken up");
		const seqs = readFileSync(w.log, "utf8").split("\n").filter((l) => l !== "").map((l) => (JSON.parse(l) as { event: { seq: number } }).event.seq);
		expect(seqs, "one unbroken log").toEqual(seqs.map((_, i) => i));
	}, 180_000);
});
