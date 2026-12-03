/**
 * finding #42 — a run driven by ANOTHER process. A real child process runs a
 * turn on the same store (and so holds the session's write lock) while this
 * process serves it. The claims: the snapshot says who holds it and offers no
 * verdict; opening it here writes nothing; its new events reach a subscriber;
 * run, resume and the other writes are refused with `locked` instead of being
 * accepted and lost; once the writer is gone the session works here again; and
 * a follow timer exists only while someone watches a session not running here.
 */

import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { defineTool, type Event } from "@vincemakes/kiso-core";
import { createFauxProvider } from "@vincemakes/kiso-evals";
import type { SessionState, WireError } from "@vincemakes/kiso-protocol";
import { createAgent, SessionStore } from "@vincemakes/kiso-runtime";
import { createSessionService } from "../src/index.js";
import { createHttpHandler } from "../src/http.js";

const dist = (pkg: string): string => JSON.stringify(new URL(`../../${pkg}/dist/index.js`, import.meta.url).href);

/** The other process: one turn that waits inside a tool for a line on stdin, then answers and exits. */
const WRITER = (dir: string, id: string): string => `
import { defineTool } from ${dist("core")};
import { createFauxProvider } from ${dist("evals")};
import { createAgent, SessionStore } from ${dist("runtime")};
const store = new SessionStore(${JSON.stringify(dir)});
const go = new Promise((resolve) => process.stdin.once("data", resolve));
const wait = defineTool({ name: "wait", description: "wait", parameters: { type: "object" }, execute: async () => { process.stdout.write("WAITING\\n"); await go; return { content: "ok", isError: false }; } });
const agent = createAgent({ model: "faux", store, tools: [wait], adapter: createFauxProvider([
	{ events: [{ type: "tool_call_end", callId: "c1", name: "wait", input: {} }, { type: "stop", reason: "tool_use" }] },
	{ events: [{ type: "text_delta", text: "finished elsewhere" }, { type: "stop", reason: "end_turn" }] },
]) });
const session = await agent.session({ id: ${JSON.stringify(id)} });
for await (const event of session.run("from the other process")) {}
await store.closeAll();
process.exit(0);
`;

const children: ChildProcess[] = [];
const servers: Server[] = [];
const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
	for (const c of children.splice(0)) c.kill("SIGKILL");
	for (const s of servers.splice(0)) {
		s.closeAllConnections();
		await new Promise<void>((r) => s.close(() => r()));
	}
	for (const close of closers.splice(0)) await close();
	vi.restoreAllMocks();
});

async function writer(dir: string, id = "s"): Promise<{ readonly pid: number; readonly finish: () => Promise<void>; readonly kill: () => Promise<void> }> {
	const child = spawn(process.execPath, ["--input-type=module", "-e", WRITER(dir, id)], { stdio: ["pipe", "pipe", "inherit"] });
	children.push(child);
	const gone = new Promise<void>((r) => child.once("exit", () => r()));
	await new Promise<void>((resolve, reject) => {
		child.stdout!.on("data", (d: Buffer) => d.toString().includes("WAITING") && resolve());
		child.once("exit", (code) => reject(new Error(`the writer exited ${code} before waiting`)));
	});
	return { pid: child.pid!, finish: () => (child.stdin!.write("go\n"), gone), kill: () => (child.kill("SIGKILL"), gone) };
}

/** `model`: another than the writer's, so that opening the session here would record a new profile revision. */
async function host(model = "faux") {
	const dir = mkdtempSync(join(tmpdir(), "kiso-external-"));
	const store = new SessionStore(dir);
	let opened = 0;
	const wait = defineTool({ name: "wait", description: "wait", parameters: { type: "object" }, execute: async () => ({ content: "ok", isError: false }) });
	const service = createSessionService({
		store,
		followMs: 25,
		open: async () => {
			opened += 1;
			return createAgent({ model, store, tools: [wait], adapter: createFauxProvider([{ events: [{ type: "text_delta", text: "here" }, { type: "stop", reason: "end_turn" }] }, { events: [{ type: "text_delta", text: "here again" }, { type: "stop", reason: "end_turn" }] }]) });
		},
	});
	const handler = createHttpHandler(service, { authorize: () => true, keepaliveMs: 0 });
	const server = createServer((req, res) => void handler.handle(req, res));
	servers.push(server);
	closers.push(async () => (await service.close(), await store.closeAll()));
	await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
	const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/v1/sessions/s`;
	const state = async (): Promise<SessionState> => (await fetch(base)).json() as Promise<SessionState>;
	const post = async (action: string, body: object = {}) => {
		const res = await fetch(`${base}/${action}`, { method: "POST", body: JSON.stringify(body) });
		return { status: res.status, body: (await res.json()) as WireError & Record<string, unknown> };
	};
	return { dir, store, service, base, state, post, opened: () => opened };
}

const until = async (pred: () => boolean | Promise<boolean>, ms = 10_000): Promise<void> => {
	for (const end = Date.now() + ms; !(await pred()); await new Promise((r) => setTimeout(r, 20))) if (Date.now() > end) throw new Error("timed out");
};
/** Every file of the session directory but the locks, by content, named with "/" on every platform. */
const digest = (dir: string): string[] =>
	(readdirSync(dir, { recursive: true }) as string[])
		.map((n) => n.split(sep).join("/"))
		.filter((n) => !n.includes(".lock") && statSync(join(dir, n)).isFile())
		.sort()
		.map((n) => `${n} ${createHash("sha256").update(readFileSync(join(dir, n))).digest("hex")}`);

describe("a run driven by another process (finding #42)", () => {
	it("is reported as held elsewhere, followed, refused for writes, and usable once the writer is done", async () => {
		const h = await host();
		const other = await writer(h.dir);
		const files = digest(h.dir);

		const seen: Event[] = [];
		const unsubscribe = await h.service.subscribe("s", -1, (e) => seen.push(e));
		const snapshot = await h.state();
		expect(snapshot).toMatchObject({ running: false, heldBy: { pid: other.pid }, uncertain: [], pendingApprovals: [] });
		expect(snapshot.openRun).not.toBeNull();
		expect(seen.map((e) => e.type)).toContain("tool_execution_started");

		for (const [action, body] of [["resume", {}], ["run", { input: "hi" }], ["run", { input: "hi", resumeFirst: true }], ["approve", { decisionId: "d", allow: true }], ["uncertain", { executionId: "x", resolution: "rerun" }]] as const) {
			const reply = await h.post(action, body);
			expect([action, reply.status, reply.body.code]).toEqual([action, 409, "locked"]);
			expect(reply.body.message).toContain(`pid ${other.pid}`);
		}
		expect((await h.post("abort")).body).toEqual({ kind: "idle" });
		expect(await h.service.rewind("s").then(() => "taken", (e: Error) => e.message)).toContain(`pid ${other.pid}`);

		// opening and watching it wrote nothing and built no session here
		expect(h.opened()).toBe(0);
		expect(digest(h.dir)).toEqual(files);

		const before = seen.length;
		await other.finish();
		await until(() => seen.some((e) => e.type === "terminal"));
		expect(seen.length).toBeGreaterThan(before);
		expect(seen.map((e) => e.seq)).toEqual(seen.map((_, i) => i));
		const after = await h.state();
		expect(after.heldBy).toBeUndefined();
		expect(after.openRun).toBeNull();

		expect((await h.post("run", { input: "now here" })).status).toBe(202);
		await until(() => seen.filter((e) => e.type === "terminal").length === 2);
		expect(seen.map((e) => e.seq)).toEqual(seen.map((_, i) => i));
		unsubscribe();
	}, 30_000);

	it("leaves every file of the session directory byte for byte while another process holds it", async () => {
		const h = await host("faux-other"); // opening it here would write a new profile revision
		const other = await writer(h.dir);
		for (const [name, text] of [["s.inbox/m1.json", "{}"], ["s.tasks/t1/journal.jsonl", "{}\n"]] as const) {
			mkdirSync(join(h.dir, name, ".."), { recursive: true });
			writeFileSync(join(h.dir, name), text);
		}
		const files = digest(h.dir);
		expect(files.map((f) => f.split(" ")[0])).toEqual(expect.arrayContaining(["s.jsonl", "s.meta.json", "s.inbox/m1.json", "s.tasks/t1/journal.jsonl"]));
		await h.state();
		const unsubscribe = await h.service.subscribe("s", -1, () => {});
		await h.state();
		await new Promise((r) => setTimeout(r, 100)); // some looks of the follow timer
		await fetch(h.base + "/replay");
		await h.service.pendingApprovals("s");
		await h.service.uncertainExecutions("s");
		unsubscribe();
		await h.state();
		expect(digest(h.dir)).toEqual(files);
		expect(h.opened()).toBe(0);
		await other.kill();
	}, 30_000);

	it("asks the store who holds the session once per snapshot", async () => {
		const h = await host();
		const other = await writer(h.dir);
		const asked = vi.spyOn(h.store, "holder");
		await h.state();
		expect(asked).toHaveBeenCalledTimes(1);
		await other.kill(); // an open run, no holder: the snapshot reads the uncertain executions too
		asked.mockClear();
		expect((await h.state()).uncertain).toHaveLength(1);
		expect(asked).toHaveBeenCalledTimes(1);
	}, 30_000);

	it("rebuilds a session this process had opened before the other one wrote it", async () => {
		const h = await host();
		await h.state(); // opened here while still empty
		const other = await writer(h.dir);
		expect((await h.state()).heldBy).toEqual({ pid: other.pid });
		await other.finish();
		const reply = await h.post("run", { input: "after them" });
		expect(reply.status).toBe(202);
		await until(() => h.store.load("s").filter((r) => r.event.type === "terminal").length === 2);
	}, 30_000);

	it("reads as interrupted again, and resumes here, when the writer is killed", async () => {
		const h = await host();
		const other = await writer(h.dir);
		expect((await h.state()).heldBy).toEqual({ pid: other.pid });
		await other.kill();
		const snapshot = await h.state();
		expect(snapshot.heldBy).toBeUndefined();
		expect(snapshot.openRun).not.toBeNull();
		expect(snapshot.uncertain.map((u) => u.callId)).toEqual(["c1"]);
	}, 30_000);

	it("keeps a follow timer only while someone watches a session that is not running here", async () => {
		const h = await host();
		const live = new Set<unknown>();
		const { setInterval: start, clearInterval: stop } = globalThis;
		vi.spyOn(globalThis, "setInterval").mockImplementation(((fn: () => void, ms?: number) => {
			const t = start(fn, ms);
			if (ms === 25) live.add(t);
			return t;
		}) as typeof setInterval);
		vi.spyOn(globalThis, "clearInterval").mockImplementation((t) => (live.delete(t), stop(t as NodeJS.Timeout)));
		await h.state();
		expect(live.size).toBe(0);
		const one = await h.service.subscribe("s", -1, () => {});
		const two = await h.service.subscribe("s", -1, () => {});
		expect(live.size).toBe(1);
		const run = await h.service.run("s", "go");
		expect(live.size).toBe(0);
		await run.done;
		await until(() => live.size === 1);
		one();
		expect(live.size).toBe(1);
		two();
		expect(live.size).toBe(0);
	});
});
