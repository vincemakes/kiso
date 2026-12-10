/**
 * 0.60: recall hygiene.
 *
 *  1. `RecallOptions` is a root name (F-0590-1): a host imports it from the package root and passes
 *     `{ project: true, excludeFromProjectRecall }` as `AgentDefinition.recall`.
 *  2. The agent's live-session map (recall's live-log read) is evicted: an entry leaves when its session is closed
 *     (`store.close(id)` or `agent.close()`) and no run of it is in flight; a close during a run evicts when the run
 *     settles. A session that is open and settled stays, and recall still reads its live log.
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { describe, expect, expectTypeOf, it } from "vitest";
import { createFauxProvider, type FauxTurn } from "@vincemakes/kiso-evals";
import { createAgent as createAgentFromPackage, SessionStore as PackageSessionStore, type AgentDefinition, type RecallOptions } from "@vincemakes/kiso-runtime";
import { createAgent, SessionStore } from "../src/index.js";
import { agentLiveSessionCount } from "../src/agent.js";
import { sessionCloseListenerCount } from "../src/store.js";

/** The engine's collector, when it can be exposed in this process (it is not a test-runner flag here). */
function exposeGc(): (() => void) | undefined {
	setFlagsFromString("--expose-gc");
	const gc = runInNewContext("gc") as unknown;
	return typeof gc === "function" ? (gc as () => void) : undefined;
}

const say = (t: string): FauxTurn => ({ events: [{ type: "text_delta", text: t }, { type: "stop", reason: "end_turn" }] });
const call = (callId: string, input: unknown): FauxTurn => ({ events: [{ type: "tool_call_end", callId, name: "recall", input }, { type: "stop", reason: "tool_use" }] }) as FauxTurn;
const store = () => new SessionStore(mkdtempSync(join(tmpdir(), "kiso-live-sessions-")));

describe("RecallOptions is importable from the package root (F-0590-1)", () => {
	it("a host builds the object form and passes it as AgentDefinition.recall", async () => {
		const options: RecallOptions = { project: true, excludeFromProjectRecall: (sessionId: string) => sessionId === "deleted" };
		expectTypeOf(options).toMatchTypeOf<NonNullable<AgentDefinition["recall"]>>();
		expectTypeOf<RecallOptions["excludeFromProjectRecall"]>().toEqualTypeOf<((sessionId: string) => boolean) | undefined>();
		const packageStore = new PackageSessionStore(mkdtempSync(join(tmpdir(), "kiso-live-sessions-")));
		const agent = createAgentFromPackage({ model: "m", store: packageStore, tools: [], recall: options, adapter: createFauxProvider([say("ok")]) });
		const s = await agent.session({ id: "host" });
		for await (const ev of s.run("hi")) void ev;
		expect(s.log.all.some((e) => e.type === "terminal")).toBe(true);
		await agent.close();
	});
});

describe("the agent's live-session map is evicted (0.60)", () => {
	it("N sessions opened, settled and closed: the map returns to 0; only the still-open ones stay", async () => {
		const st = store();
		const N = 6;
		const agent = createAgent({ model: "m", store: st, tools: [], recall: true, adapter: createFauxProvider(Array.from({ length: N }, (_, i) => say(`ok ${i}`))) });
		const ids = Array.from({ length: N }, (_, i) => `s${i}`);
		for (const id of ids) {
			const s = await agent.session({ id });
			for await (const ev of s.run(`hello ${id}`)) void ev;
		}
		// settled but not closed: still open, so still held
		expect(agentLiveSessionCount(agent)).toBe(N);
		for (const id of ids.slice(0, N - 2)) await st.close(id);
		expect(agentLiveSessionCount(agent)).toBe(2);
		for (const id of ids.slice(N - 2)) await st.close(id);
		expect(agentLiveSessionCount(agent)).toBe(0);
		await agent.close();
	});

	it("a close that lands during a run evicts when the run settles, not before", async () => {
		const st = store();
		const agent = createAgent({ model: "m", store: st, tools: [], recall: true, adapter: createFauxProvider([say("ok")]) });
		const s = await agent.session({ id: "running" });
		const run = s.run("hello")[Symbol.asyncIterator]();
		await run.next(); // the run has begun: its slot is held
		const closing = st.close("running");
		expect(agentLiveSessionCount(agent)).toBe(1);
		await run.return?.(); // the run settles (abandoned): its finally ends it
		expect(agentLiveSessionCount(agent)).toBe(0);
		await closing.catch(() => undefined);
		await agent.close();
	});

	it("agent.close() evicts every idle session; a reopened id replaces the old entry and is evicted by its own close", async () => {
		const st = store();
		const agent = createAgent({ model: "m", store: st, tools: [], recall: { project: false }, adapter: createFauxProvider([say("a"), say("b")]) });
		const a = await agent.session({ id: "a" });
		for await (const ev of a.run("one")) void ev;
		await agent.session({ id: "b" }); // opened, never run, never written
		await agent.session({ id: "a" }); // the latest object under "a" replaces the first
		expect(agentLiveSessionCount(agent)).toBe(2);
		await agent.close();
		expect(agentLiveSessionCount(agent)).toBe(0);
	});

	it("recall still reads the live log of an open session after other sessions were evicted", async () => {
		const st = store();
		const agent = createAgent({ model: "m", store: st, tools: [], recall: true, adapter: createFauxProvider([say("x"), say("y"), call("r1", { query: "pelican-77" }), say("found")]) });
		const other = await agent.session({ id: "other" });
		for await (const ev of other.run("unrelated")) void ev;
		await st.close("other");
		const s = await agent.session({ id: "live" });
		for await (const ev of s.run("the code word is pelican-77")) void ev;
		expect(agentLiveSessionCount(agent)).toBe(1);
		for await (const ev of s.run("what was the code word?")) void ev;
		const result = s.log.all.find((e) => e.type === "tool_result") as { content: string; isError: boolean } | undefined;
		expect(result?.isError).toBe(false);
		expect(result?.content).toContain("the code word is pelican-77");
		expect(agentLiveSessionCount(agent)).toBe(1);
		await agent.close();
		expect(agentLiveSessionCount(agent)).toBe(0);
	});

	it("N agents on one store: each close() removes its store listener, and a closed agent never retires again", async () => {
		const st = store();
		const N = 5;
		const agents = Array.from({ length: N }, () => createAgent({ model: "m", store: st, tools: [], recall: true, adapter: createFauxProvider([]) }));
		expect(sessionCloseListenerCount(st)).toBe(N);
		for (const a of agents) await a.close();
		expect(sessionCloseListenerCount(st)).toBe(0);
		// a closed agent that opens a session again holds it, and the store's close of it no longer reaches that agent
		const closed = agents[0]!;
		await closed.session({ id: "after-close" });
		expect(agentLiveSessionCount(closed)).toBe(1);
		await st.close("after-close");
		expect(agentLiveSessionCount(closed)).toBe(1);
		// an agent without recall never listens
		createAgent({ model: "m", store: st, tools: [], adapter: createFauxProvider([]) });
		expect(sessionCloseListenerCount(st)).toBe(0);
	});

	it("an agent the host drops without close() is not kept alive by the store, and its listener goes", async () => {
		const gc = exposeGc();
		if (gc === undefined) return; // the engine refused to expose gc: nothing to measure here
		const st = store();
		let ref: WeakRef<object> | undefined;
		(() => {
			const dropped = createAgent({ model: "m", store: st, tools: [], recall: true, adapter: createFauxProvider([]) });
			ref = new WeakRef(dropped);
		})();
		expect(sessionCloseListenerCount(st)).toBe(1);
		for (let i = 0; i < 20 && ref!.deref() !== undefined; i++) {
			await new Promise((r) => setTimeout(r, 10));
			gc();
		}
		expect(ref!.deref()).toBeUndefined();
		// collected: the listener leaves at the store's next close at the latest (the finalizer may already have removed it)
		await st.close("any");
		expect(sessionCloseListenerCount(st)).toBe(0);
	});

	it("an agent without recall holds nothing", async () => {
		const st = store();
		const agent = createAgent({ model: "m", store: st, tools: [], adapter: createFauxProvider([say("ok")]) });
		const s = await agent.session({ id: "plain" });
		for await (const ev of s.run("hi")) void ev;
		expect(agentLiveSessionCount(agent)).toBe(0);
		await agent.close();
	});
});
