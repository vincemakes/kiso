/**
 * Two clients on one session, each told the truth (findings RS-3, RS-4 and RS-5).
 *
 * RS-3: an approval takes one answer. The reply to every answer carries the verdict on the log, so the client whose answer
 * came second knows which one stood. RS-4: a steer's reply names the line, and a retract that names a line takes back that
 * one only; another client's waiting line is still admitted. RS-5: an action cut off by a crash takes one verdict. The reply to
 * every verdict names the one on the log, also when it comes late: while the run goes on (from another process: `idle-release.test.ts`).
 */

import { mkdtempSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { defineTool, type Event } from "@vincemakes/kiso-core";
import { createFauxProvider, type FauxScript } from "@vincemakes/kiso-evals";
import { createAgent, SessionStore } from "@vincemakes/kiso-runtime";
import { createHttpHandler } from "../src/http.js";
import { createSessionService, type SessionService } from "../src/index.js";

const call = (name: string, callId = "c1") => ({ events: [{ type: "tool_call_end" as const, callId, name, input: {} }, { type: "stop" as const, reason: "tool_use" as const }] });
const END = { events: [{ type: "text_delta" as const, text: "done" }, { type: "stop" as const, reason: "end_turn" as const }] };

function harness(script: FauxScript) {
	const store = new SessionStore(mkdtempSync(join(tmpdir(), "kiso-two-clients-")));
	const gates: (() => void)[] = [];
	const started: (() => void)[] = [];
	const ran: string[] = [];
	/** Resolves when the `slow` tool has started for the n-th time. */
	const begun = [0, 1].map((n) => new Promise<void>((r) => (started[n] = r)));
	const slow = defineTool({
		name: "slow",
		description: "waits for the test",
		parameters: { type: "object" },
		execute: async () => {
			const n = gates.length;
			await new Promise<void>((r) => (gates.push(r), started[n]!()));
			return { content: "ok", isError: false };
		},
	});
	const deploy = defineTool({ name: "deploy", description: "asks first", parameters: { type: "object" }, execute: async () => (ran.push("deploy"), { content: "ok", isError: false }) });
	const service = createSessionService({
		store,
		open: async () => createAgent({ model: "faux", store, tools: [slow, deploy], adapter: createFauxProvider(script), permissionPolicy: { rules: [{ tool: "slow", action: "allow" }, { tool: "deploy", action: "defer" }] } }),
	});
	return { store, service, begun, ran, release: (n = 0) => gates[n]!() };
}

async function asked(service: SessionService, id = "s"): Promise<string> {
	for (;;) {
		const [open] = await service.pendingApprovals(id);
		if (open !== undefined) return open.decisionId;
		await new Promise((r) => setTimeout(r, 2));
	}
}

const decided = (events: readonly Event[]) => events.filter((e) => e.type === "permission_decided").map((e) => (e as { decision: string }).decision);
const inputs = (events: readonly Event[]) => events.filter((e) => e.type === "user_input").map((e) => (e as { content: unknown }).content);

describe("RS-3: the reply to an approval carries the verdict on the log", () => {
	for (const [first, second, stood] of [[true, false, "approved"], [false, true, "denied"]] as const)
		it(`opposite answers at once (${first ? "allow" : "deny"} first): one decision, and both replies name it`, async () => {
			const h = harness([call("deploy"), END]);
			const run = await h.service.run("s", "ship");
			const id = await asked(h.service);
			const replies = await Promise.all([h.service.approve("s", id, first), h.service.approve("s", id, second)]);
			expect(replies).toEqual([{ needsResume: false, verdict: stood }, { needsResume: false, verdict: stood }]);
			await run.done;
			expect(decided(h.service.events("s"))).toEqual([stood]);
			expect(h.ran).toEqual(first ? ["deploy"] : []);
		});

	it("the verdict in a reply is already on the log when the reply is given", async () => {
		const h = harness([call("deploy"), END]);
		const run = await h.service.run("s", "ship");
		const id = await asked(h.service);
		const reply = await h.service.approve("s", id, true);
		expect([reply.verdict, decided(h.service.events("s"))]).toEqual(["approved", ["approved"]]);
		await run.done;
	});

	it("an answer long after the first, the run over: the verdict that stood, nothing written", async () => {
		const h = harness([call("deploy"), END]);
		const run = await h.service.run("s", "ship");
		const id = await asked(h.service);
		await h.service.approve("s", id, false);
		await run.done;
		const before = h.service.highWater("s");
		expect((await h.service.approve("s", id, true)).verdict).toBe("denied");
		expect(h.service.highWater("s")).toBe(before);
	});

	it("opposite answers with no run live (the process that asked is gone): one decision, both replies name it", async () => {
		const h = harness([END]);
		await h.store.append("s", "r1", { seq: 0, type: "user_input", content: "ship" });
		await h.store.append("s", "r1", { seq: 1, type: "tool_call_end", callId: "c1", name: "deploy", input: {} });
		await h.store.append("s", "r1", { seq: 2, type: "permission_requested", decisionId: "d1", callId: "c1", name: "deploy", input: {} });
		const replies = await Promise.all([h.service.approve("s", "d1", false), h.service.approve("s", "d1", true)]);
		expect(replies.map((r) => r.verdict)).toEqual(["denied", "denied"]);
		expect(decided(h.service.events("s"))).toEqual(["denied"]);
	});

	it("the run that asked was stopped: no verdict, though another run is live; the reply does not wait for it", async () => {
		const h = harness([call("deploy"), call("slow", "c2"), END]);
		const run = await h.service.run("s", "ship");
		const id = await asked(h.service);
		await h.service.abort("s", { force: true });
		await run.done;
		const next = await h.service.run("s", "go on");
		await h.begun[0];
		expect((await h.service.approve("s", id, true)).verdict).toBeNull();
		expect([h.ran, decided(h.service.events("s"))]).toEqual([[], []]);
		h.release();
		await next.done;
	});

	it("an answer and a stop at once: the reply comes, and says what the log says", async () => {
		const h = harness([call("deploy"), END]);
		const run = await h.service.run("s", "ship");
		const id = await asked(h.service);
		const [reply] = await Promise.all([h.service.approve("s", id, true), h.service.abort("s", { force: true })]);
		await run.done;
		expect(reply.verdict).toBe(decided(h.service.events("s"))[0] ?? null);
	});
});

describe("RS-4: a retract that names a line takes back that line only", () => {
	it("two clients, one line each: one takes its own back, the other's is admitted", async () => {
		const h = harness([call("slow"), END]);
		const run = await h.service.run("s", "go");
		await h.begun[0];
		const phone = h.service.steer("s", "from the phone");
		const desk = h.service.steer("s", "from the desk");
		expect(phone.line).not.toBe(desk.line);
		expect(h.service.retract("s", desk.line)).toEqual({ runId: run.runId, count: 1, items: ["from the desk"] });
		h.release();
		await run.done;
		expect(inputs(h.service.events("s"))).toEqual(["go", "from the phone"]);
	});

	it("the lines that stay keep their order and their names, and equal words are told apart", async () => {
		const h = harness([call("slow"), END]);
		const run = await h.service.run("s", "go");
		await h.begun[0];
		const [a, b, c, d] = ["yes", "two", "yes", "four"].map((text) => h.service.steer("s", text).line);
		expect(h.service.retract("s", c).count).toBe(1);
		expect(h.service.retract("s", c).count).toBe(0); // gone already; the first "yes" is another line
		expect(h.service.retract("s", b).items).toEqual(["two"]);
		expect([a, d].every((line) => typeof line === "string")).toBe(true);
		h.release();
		await run.done;
		expect(inputs(h.service.events("s"))).toEqual(["go", [{ type: "text", text: "yes" }, { type: "text", text: "four" }]]);
	});

	it("a line the run has already read is not taken back, and neither is one like it that still waits", async () => {
		const h = harness([call("slow"), call("slow", "c2"), END]);
		const run = await h.service.run("s", "go");
		await h.begun[0];
		const read = h.service.steer("s", "yes").line;
		h.release(0);
		await h.begun[1];
		h.service.steer("s", "yes");
		expect(h.service.retract("s", read)).toEqual({ runId: run.runId, count: 0, items: [] });
		h.release(1);
		await run.done;
		expect(inputs(h.service.events("s"))).toEqual(["go", "yes", "yes"]);
	});

	it("a name from an earlier run takes nothing back from this one", async () => {
		const h = harness([call("slow"), END, call("slow", "c2"), END]);
		const one = await h.service.run("s", "go");
		await h.begun[0];
		const old = h.service.steer("s", "first").line;
		h.release(0);
		await one.done;
		const two = await h.service.run("s", "again");
		await h.begun[1];
		h.service.steer("s", "second");
		expect(h.service.retract("s", old).count).toBe(0);
		h.release(1);
		await two.done;
		expect(inputs(h.service.events("s"))).toEqual(["go", "first", "again", "second"]);
	});

	it("with no line named, every waiting line comes back, in order, with its words", async () => {
		const h = harness([call("slow"), END]);
		const run = await h.service.run("s", "go");
		await h.begun[0];
		h.service.steer("s", "one");
		h.service.steer("s", [{ type: "text", text: "two" }]);
		expect(h.service.retract("s")).toEqual({ runId: run.runId, count: 2, items: ["one", [{ type: "text", text: "two" }]] });
		h.release();
		await run.done;
		expect(inputs(h.service.events("s"))).toEqual(["go"]);
	});
});

const resolved = (events: readonly Event[]) => events.flatMap((e) => (e.type === "tool_execution_resolved" ? [e.resolution] : []));
/** A run a dead process left, one action in it cut off: its result is unknown. */
async function cutOff(store: SessionStore, executions: readonly string[] = ["ex-1"]): Promise<void> {
	const events: object[] = [{ type: "user_input", content: "ship" }];
	for (const ex of executions) events.push({ type: "tool_call_end", callId: `c-${ex}`, name: "deploy", input: {} });
	for (const ex of executions) events.push({ type: "tool_execution_started", executionId: ex, callId: `c-${ex}`, name: "deploy", input: {} });
	for (const [seq, e] of events.entries()) await store.append("s", "r-dead", { seq, ...e } as Event);
}

describe("RS-5: the reply to a verdict on a cut-off action names the one on the log", () => {
	for (const [first, second] of [["abandoned", "rerun"], ["rerun", "abandoned"]] as const) {
		it(`opposite verdicts at once (${first} first): one on the log, and both replies name it`, async () => {
			const h = harness([END]);
			await cutOff(h.store);
			const replies = await Promise.all([h.service.resolveUncertain("s", "ex-1", first), h.service.resolveUncertain("s", "ex-1", second)]);
			expect(replies).toEqual([{ remaining: 0, resolution: first }, { remaining: 0, resolution: first }]);
			expect(resolved(h.service.events("s"))).toEqual([first]);
		});

		it(`the opposite verdict after the run is over (${first} first): the one that stood, nothing written`, async () => {
			const h = harness([END]);
			await cutOff(h.store);
			await h.service.resolveUncertain("s", "ex-1", first);
			await (await h.service.resume("s")).done;
			const before = h.service.highWater("s");
			expect(await h.service.resolveUncertain("s", "ex-1", second)).toEqual({ remaining: 0, resolution: first });
			expect([h.service.highWater("s"), resolved(h.service.events("s"))]).toEqual([before, [first]]);
		});
	}

	it("the same verdict twice: both replies name it, one is on the log", async () => {
		const h = harness([END]);
		await cutOff(h.store);
		const replies = await Promise.all([h.service.resolveUncertain("s", "ex-1", "rerun"), h.service.resolveUncertain("s", "ex-1", "rerun")]);
		expect(replies.map((r) => r.resolution)).toEqual(["rerun", "rerun"]);
		expect(resolved(h.service.events("s"))).toEqual(["rerun"]);
	});

	it("a late verdict counts the other actions still waiting", async () => {
		const h = harness([END]);
		await cutOff(h.store, ["ex-1", "ex-2"]);
		expect(await h.service.resolveUncertain("s", "ex-1", "rerun")).toEqual({ remaining: 1, resolution: "rerun" });
		expect(await h.service.resolveUncertain("s", "ex-1", "abandoned")).toEqual({ remaining: 1, resolution: "rerun" });
	});
});

describe("over HTTP", () => {
	let server: Server | null = null;
	afterEach(() => void (server?.closeAllConnections(), server?.close(), (server = null)));

	it("steer names the line, retract takes it, approve answers the verdict; a malformed line is refused and takes nothing back", async () => {
		const h = harness([call("slow"), call("deploy", "c2"), END]);
		const http = createHttpHandler(h.service, { authorize: () => true, keepaliveMs: 0 });
		server = createServer((req, res) => void http.handle(req, res));
		await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
		const post = async (action: string, body: unknown) => {
			const r = await fetch(`http://127.0.0.1:${(server!.address() as { port: number }).port}/v1/sessions/s/${action}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
			return { status: r.status, body: (await r.json()) as Record<string, unknown> };
		};
		const run = await h.service.run("s", "go");
		await h.begun[0];
		await post("steer", { input: "theirs" });
		const mine = await post("steer", { input: "mine" });
		expect(mine).toEqual({ status: 202, body: { runId: run.runId, line: expect.any(String) } });
		for (const line of ["", 1, null, ["x"]]) expect((await post("retract", { line })).status, JSON.stringify(line)).toBe(400);
		expect(await post("retract", { line: mine.body["line"] })).toEqual({ status: 200, body: { runId: run.runId, count: 1, items: ["mine"] } });
		h.release();
		const id = await asked(h.service);
		const both = await Promise.all([post("approve", { decisionId: id, allow: false }), post("approve", { decisionId: id, allow: true })]);
		const stood = decided(h.service.events("s"));
		expect(stood).toHaveLength(1);
		expect(both.map((r) => [r.status, r.body["verdict"]])).toEqual([[200, stood[0]], [200, stood[0]]]);
		await run.done;
		expect(inputs(h.service.events("s"))).toEqual(["go", "theirs"]);
	});

	it("a late opposite verdict while the run goes on is told the one that stood (200, not in_flight), and writes nothing", async () => {
		const h = harness([call("slow", "c9"), END]);
		await cutOff(h.store);
		const http = createHttpHandler(h.service, { authorize: () => true, keepaliveMs: 0 });
		server = createServer((req, res) => void http.handle(req, res));
		await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
		const verdict = async (executionId: string, resolution: string) => {
			const r = await fetch(`http://127.0.0.1:${(server!.address() as { port: number }).port}/v1/sessions/s/uncertain`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ executionId, resolution }) });
			return { status: r.status, body: (await r.json()) as Record<string, unknown> };
		};
		expect(await verdict("ex-1", "abandoned")).toEqual({ status: 200, body: { remaining: 0, resolution: "abandoned" } });
		const run = await h.service.resume("s");
		await h.begun[0];
		const before = h.service.highWater("s");
		const late = await verdict("ex-1", "rerun");
		expect([late.status, late.body["resolution"]]).toEqual([200, "abandoned"]);
		const executing = h.service.events("s").filter((e) => e.type === "tool_execution_started").at(-1) as unknown as { executionId: string };
		expect((await verdict(executing.executionId, "rerun")).body, "the call the run is executing takes no verdict").toMatchObject({ code: "in_flight" });
		expect(h.service.highWater("s")).toBe(before);
		h.release();
		await run.done;
		expect(resolved(h.service.events("s"))).toEqual(["abandoned"]);
	});
});
