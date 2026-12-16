/**
 * ADR-0067 (9.2, 9.4): the session's half of the idle predicate, and a task wake whose run never started.
 *
 * - `sessionQuiet` is false while anything of the session would start a run or deliver a notice if it were let go: a task not
 *   ended, a wake starting, a message in the inbox a wake would carry. A notice that waits for the person's next line (wake off),
 *   a held message, and a spent chain's message do not count: the next process to claim reads the same journal and inbox.
 * - A wake refused (another process holds the session) gives its notice back: the next run carries it, once. Before, the notice
 *   stayed "in flight" in no list of this process and no run ever carried it.
 * - Opening a session whose binding changed writes nothing (the drift revision waits for the first write).
 */
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createFauxProvider, type FauxScript } from "@vincemakes/kiso-evals";
import type { Event } from "@vincemakes/kiso-core";
import { createAgent, SessionStore, type Run } from "../src/index.js";
import { ChainBudget, deliveringTasks, sessionQuiet, untoldTasks } from "../src/internal.js";
import { writeMessage, type PeerMessage } from "../src/inbox.js";
import { buildProfile, profilePath, writeProfile } from "../src/profile.js";
import { ToolRegistry } from "@vincemakes/kiso-core";
import { appendRecord } from "../src/tasks/journal.js";
import { TaskManager, type TaskBackend } from "../src/tasks/manager.js";

const END = { events: [{ type: "text_delta" as const, text: "ok" }, { type: "stop" as const, reason: "end_turn" as const }] };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const tasksNotices = (events: readonly Event[]) => events.filter((e) => e.type === "user_input" && e.via?.kind === "tasks");

function fakeBackend(): TaskBackend {
	let pid = 100;
	return {
		async spawn({ dir }) {
			pid += 1;
			appendRecord(join(dir, "journal.jsonl"), { type: "runner_started", ts: Date.now(), pid, startedAt: `start-${pid}` });
			appendRecord(join(dir, "journal.jsonl"), { type: "command_started", ts: Date.now() });
		},
		identify: (p, startedAt) => (startedAt === `start-${p}` ? "verified" : "gone"),
		signalStop: () => {},
	};
}
const end = (m: TaskManager, id: string) => appendRecord(join(m.root, id, "journal.jsonl"), { type: "terminal", ts: Date.now(), exitCode: 0, signal: null });

async function setup(script: FauxScript) {
	const dir = mkdtempSync(join(tmpdir(), "kiso-quiet-"));
	const manager = new TaskManager({ root: join(dir, "s.tasks"), backend: fakeBackend(), pollMs: 10 });
	const session = await createAgent({ model: "faux", store: new SessionStore(dir), tools: [], adapter: createFauxProvider(script) }).session({ id: "s" });
	return { dir, session, manager };
}
async function drain(run: Run): Promise<Event[]> {
	const out: Event[] = [];
	for await (const ev of run) out.push(ev);
	return out;
}

describe("ADR-0067 (9.4): a task wake whose run never started", () => {
	it("gives its notice back: the next run carries it, exactly once", async () => {
		const { session, manager } = await setup([END, END]);
		await drain(session.run("first")); // the session exists on disk
		let tries = 0;
		session.useTasks(manager, { windowMs: 20, onWake: () => ((tries += 1), Promise.reject(new Error("another process holds the session"))) });
		const t = await manager.start({ command: "a", cwd: "/", executionId: "ex-a" });
		end(manager, t.id);
		for (let i = 0; i < 100 && tries === 0; i++) await sleep(10);
		await sleep(20);
		expect(tries, "the wake was tried once and refused").toBe(1);
		expect(sessionQuiet(session), "the notice waits for the next run (no wake): it does not hold the session").toBe(true);
		const untold = () => untoldTasks(manager.list(), session.log.all);
		expect([deliveringTasks(session), untold()], "and a host can say so to the person").toEqual([false, [t.id]]);
		const events = await drain(session.run("next"));
		expect(untold(), "told").toEqual([]);
		expect(tasksNotices(events), "the next run carries the notice").toHaveLength(1);
		const later = await drain(session.run("again"));
		expect(tasksNotices(later), "and only once").toHaveLength(0);
		manager.close();
	});
});

describe("untoldTasks: the journal minus the receipts, with no delivery attached", () => {
	it("names an end nobody was here for; not a task still running, nor one a tool result reported", async () => {
		const { session, manager } = await setup([END]);
		await drain(session.run("first"));
		const [gone, reported, running] = [await manager.start({ command: "a", cwd: "/" }), await manager.start({ command: "b", cwd: "/" }), await manager.start({ command: "c", cwd: "/" })];
		end(manager, gone.id);
		end(manager, reported.id);
		appendRecord(join(manager.root, reported.id, "journal.jsonl"), { type: "result_claimed", ts: Date.now(), transition: "exited", executionId: "ex" });
		expect(running.id).not.toBe(gone.id);
		expect(untoldTasks(manager.list(), session.log.all)).toEqual([gone.id]);
		manager.close();
	});
});

describe("ADR-0067 (9.2): sessionQuiet", () => {
	it("is false while a task of the session has not ended, and while its end is waking a run", async () => {
		const { session, manager } = await setup([END, END]);
		await drain(session.run("first"));
		const woke: string[] = [];
		session.useTasks(manager, { windowMs: 20, onWake: (w) => void woke.push(w.content) });
		expect(sessionQuiet(session), "nothing pending").toBe(true);
		const t = await manager.start({ command: "a", cwd: "/", executionId: "ex-a" });
		expect(sessionQuiet(session), "a task not ended").toBe(false);
		end(manager, t.id);
		for (let i = 0; i < 100 && woke.length === 0; i++) await sleep(10);
		expect(woke, "the end woke a run").toHaveLength(1);
		expect(sessionQuiet(session), "a wake asked for and its run not begun").toBe(false);
		expect(deliveringTasks(session), "its notice is on its way, not waiting for the person").toBe(true);
		manager.close();
	});

	it("is false while a message waits that a wake would carry; a held message and a spent chain do not count", async () => {
		const { dir, session } = await setup([END]);
		await drain(session.run("first"));
		const msg = (id: string, rootId: string, held?: true): PeerMessage => ({ messageId: id, from: "k/o", fromTitle: "O", text: id, files: [], rootId, at: 1, ...(held ? { held } : {}) });
		const stop = session.usePeers({ root: dir, onWake: () => Promise.reject(new Error("not now")), mayWake: (rootId) => rootId !== "k/spent#0", wouldWake: (rootId) => rootId !== "k/spent#0" });
		await sleep(10);
		await writeMessage(dir, "s", msg("h", "k/a#0", true));
		await writeMessage(dir, "s", msg("sp", "k/spent#0"));
		expect(sessionQuiet(session), "held, and spent: nothing would wake").toBe(true);
		await writeMessage(dir, "s", msg("m", "k/b#0"));
		expect(sessionQuiet(session), "a message a wake would carry").toBe(false);
		stop();
	});

	it("a look spends none of the chain's wakes: twenty looks, then one wake, and the budget shows 1", async () => {
		const { dir, session } = await setup([END]);
		await drain(session.run("first"));
		const budget = new ChainBudget(mkdtempSync(join(tmpdir(), "kiso-quiet-chains-")));
		const woke: string[] = [];
		const stop = session.usePeers({ root: dir, onWake: (w) => void woke.push(w.content), mayWake: (r) => budget.take(r), wouldWake: (r) => budget.left(r) });
		await sleep(10);
		await writeMessage(dir, "s", { messageId: "m", from: "k/o", fromTitle: "O", text: "m", files: [], rootId: "k/o#0", at: 1 });
		for (let i = 0; i < 20; i++) expect(sessionQuiet(session), "the message would start a run").toBe(false);
		expect(budget.spent("k/o#0"), "twenty looks").toBe(0);
		expect(session.pokePeers()).toBe("woke");
		expect([woke.length, budget.spent("k/o#0")], "one wake, one spent").toEqual([1, 1]);
		stop();
	});

	it("a host that gave no way to ask without spending is never asked to spend by a look", async () => {
		const { dir, session } = await setup([END]);
		await drain(session.run("first"));
		let asked = 0;
		const stop = session.usePeers({ root: dir, onWake: () => undefined, mayWake: () => ((asked += 1), true) });
		await sleep(10);
		await writeMessage(dir, "s", { messageId: "m", from: "k/o", fromTitle: "O", text: "m", files: [], rootId: "k/o#0", at: 1 });
		expect(sessionQuiet(session), "taken as: it would start a run").toBe(false);
		expect(asked).toBe(0);
		stop();
	});
});

describe("ADR-0067 (9.6): opening a session whose binding changed writes nothing", () => {
	it("the profile is byte-identical after open; the first write records the new revision", async () => {
		const dir = mkdtempSync(join(tmpdir(), "kiso-quiet-open-"));
		const store = new SessionStore(dir);
		await store.append("o", "r1", { seq: 0, type: "user_input", content: "hi" } as never);
		await store.append("o", "r1", { seq: 1, type: "terminal", outcome: { kind: "completed" } } as never);
		await store.closeAll();
		writeProfile(dir, "o", buildProfile({ revision: 2, modelId: "recorded-x", provider: null, registry: new ToolRegistry() }));
		const before = readFileSync(profilePath(dir, "o"));
		const session = await createAgent({ model: "faux-y", store: new SessionStore(dir), tools: [], adapter: createFauxProvider([END]) }).session({ id: "o" });
		expect(session.driftAcknowledgement, "the change is known").not.toBeNull();
		expect(readFileSync(profilePath(dir, "o")).equals(before), "nothing written at open").toBe(true);
		await drain(session.run("go"));
		expect(JSON.parse(readFileSync(profilePath(dir, "o"), "utf8")).profile.revision, "the first write records it").toBe(3);
	});
});
