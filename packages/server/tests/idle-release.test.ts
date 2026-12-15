/**
 * ADR-0067 (9.1, 9.2, 9.4): the service lets an idle session go, and claims it again before any write.
 *
 * A real child process is "the other process": it runs one turn on the same store and exits. Before this, the service held a
 * session it had written to until it exited, so the child's turn was refused (the session was locked by the host).
 */
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { defineTool, type Event } from "@vincemakes/kiso-core";
import { createFauxProvider, type FauxScript } from "@vincemakes/kiso-evals";
import { createAgent, SessionStore } from "@vincemakes/kiso-runtime";
import { createSessionService, type SessionServiceOptions } from "../src/index.js";

const dist = (pkg: string): string => JSON.stringify(new URL(`../../${pkg}/dist/index.js`, import.meta.url).href);

/** The other process: one turn on the session, then exit 0; exit 3 when its write was refused. */
const OTHER = (dir: string, id: string, text: string): string => `
import { createFauxProvider } from ${dist("evals")};
import { createAgent, SessionStore } from ${dist("runtime")};
const store = new SessionStore(${JSON.stringify(dir)});
const agent = createAgent({ model: "faux", store, tools: [], adapter: createFauxProvider([{ events: [{ type: "text_delta", text: ${JSON.stringify(text)} }, { type: "stop", reason: "end_turn" }] }]) });
const session = await agent.session({ id: ${JSON.stringify(id)} });
let refused = false;
try { for await (const event of session.run("from the other process")) {} } catch { refused = true; }
await store.closeAll();
process.exit(refused || session.poisoned ? 3 : 0);
`;
const other = (dir: string, id = "s", text = "elsewhere"): Promise<number | null> =>
	new Promise((resolve) => spawn(process.execPath, ["--input-type=module", "-e", OTHER(dir, id, text)], { stdio: "ignore" }).once("exit", resolve));

const say = (text: string): FauxScript[number] => ({ events: [{ type: "text_delta", text }, { type: "stop", reason: "end_turn" }] });
const until = async (pred: () => boolean, ms = 5_000): Promise<void> => {
	for (const end = Date.now() + ms; !pred(); await new Promise((r) => setTimeout(r, 10))) if (Date.now() > end) throw new Error("timed out");
};

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
	for (const close of closers.splice(0)) await close();
});

/** One faux provider for every agent the service builds: a rebuilt session goes on with the script where it was. `defer`: these
 *  tools wait for a person's approval. */
function host(script: FauxScript, hooks: SessionServiceOptions["hooks"] = {}, tools: Parameters<typeof createAgent>[0]["tools"] = [], defer: readonly string[] = []) {
	const dir = mkdtempSync(join(tmpdir(), "kiso-idle-"));
	const store = new SessionStore(dir);
	const adapter = createFauxProvider(script);
	const policy = defer.length === 0 ? {} : { permissionPolicy: { rules: defer.map((tool) => ({ tool, action: "defer" as const })) } };
	const service = createSessionService({ store, hooks, open: async () => createAgent({ model: "faux", store, tools, adapter, ...policy }) });
	closers.push(async () => (await service.close(), await store.closeAll()));
	return { dir, store, service };
}
const texts = (events: readonly Event[]): string[] => events.flatMap((e) => (e.type === "text_delta" ? [e.text] : []));

describe("ADR-0067: the service lets an idle session go", () => {
	it("after a run settles another process can write the session, and the next run here rebuilds from it", async () => {
		const { dir, service } = host([say("first here"), say("second here")]);
		await (await service.run("s", "one")).done;
		await until(() => !service.isClaimed("s"));
		expect(await other(dir), "the other process's turn was not refused").toBe(0);
		await (await service.run("s", "two")).done;
		const events = service.events("s");
		expect(events.map((e) => e.seq), "one log, no gap, no repeat").toEqual(events.map((_, i) => i));
		expect(texts(events), "both processes' turns, in order").toEqual(["first here", "elsewhere", "second here"]);
	}, 30_000);

	it("an ordinary run ends and nothing else happens: the release starts from the run's own end, and the lock is the released marker within a tick", async () => {
		const { dir, service } = host([say("a")]); // no hooks, no settle(), no delivery: only the run
		const lock = join(dir, "s.lock");
		const run = await service.run("s", "one");
		await until(() => existsSync(lock) && readFileSync(lock, "utf8") !== "");
		await run.done;
		expect(service.isClaimed("s"), "letting go began before done resolved").toBe(false);
		await new Promise((r) => setImmediate(r));
		expect(readFileSync(lock, "utf8"), "the empty released marker").toBe("");
	});

	it("two entries that claim a released session together both wait for its one activation", async () => {
		let calls = 0;
		let open!: () => void;
		const gate = new Promise<void>((r) => (open = r));
		let activated = false;
		const { service } = host([], { activate: async () => (calls++, await gate, (activated = true), []) });
		const seen: boolean[] = [];
		const writes = [service.write("s", () => void seen.push(activated)), service.write("s", () => void seen.push(activated))];
		await new Promise((r) => setTimeout(r, 100));
		expect(seen, "neither wrote while the activation was pending").toEqual([]);
		open();
		await Promise.all(writes);
		expect(seen, "both wrote after it").toEqual([true, true]);
		expect(calls, "the product's hook ran once").toBe(1);
	});

	it("a run asked for the moment the last one settled waits for the release and claims afresh", async () => {
		const { service } = host([say("a"), say("b")]);
		await (await service.run("s", "one")).done;
		await (await service.run("s", "two")).done; // at once: the release may be in progress
		expect(texts(service.events("s"))).toEqual(["a", "b"]);
	});

	it("a line sent while the release is in progress lands once, after it, under a fresh claim", async () => {
		// the busy hook is asked last, just before the service lets go: a line sent from there arrives while it is releasing
		let sent: Promise<{ done: Promise<unknown> }> | null = null;
		let lockThen = false;
		const h = host([say("a"), say("b")], {
			busy: () => {
				if (sent === null && h.service.events("s").some((e) => e.type === "terminal"))
					queueMicrotask(() => {
						lockThen = existsSync(join(h.dir, "s.lock")) && !h.service.isClaimed("s"); // releasing: the store's release is queued, not done
						sent = h.service.run("s", "two");
					});
				return false;
			},
		});
		await (await h.service.run("s", "one")).done;
		await until(() => sent !== null);
		await (await sent!).done;
		expect(lockThen, "the line arrived while the release was in progress").toBe(true);
		const events = h.service.events("s");
		expect(events.filter((e) => e.type === "user_input").map((e) => (e as { content: unknown }).content), "it landed once").toEqual(["one", "two"]);
		expect(texts(events)).toEqual(["a", "b"]);
		expect(events.map((e) => e.seq)).toEqual(events.map((_, i) => i));
		await until(() => !h.service.isClaimed("s"));
	});

	it("keeps the session while an approval waits, and while the product says it is busy", async () => {
		let busy = true;
		const ask = defineTool({ name: "ask", description: "a", parameters: { type: "object" }, execute: async () => ({ content: "done", isError: false }) });
		const { dir, service } = host([{ events: [{ type: "tool_call_end", callId: "c1", name: "ask", input: {} }, { type: "stop", reason: "tool_use" }] }, say("after")], { busy: () => busy }, [ask], ["ask"]);
		const parked = await service.run("s", "go");
		await until(() => service.events("s").some((e) => e.type === "permission_requested"));
		expect(service.isClaimed("s"), "a run waits for a person: held").toBe(true);
		expect(await other(dir), "so the other process is refused").toBe(3);
		const decisionId = (service.events("s").find((e) => e.type === "permission_requested") as { decisionId: string }).decisionId;
		await service.approve("s", decisionId, true);
		await parked.done;
		await new Promise((r) => setTimeout(r, 50));
		expect(service.isClaimed("s"), "the product is busy: still held").toBe(true);
		busy = false;
		service.settle("s");
		await until(() => !service.isClaimed("s"));
	}, 30_000);

	it("activates a session once per object, and disposes the old object's deliveries when it is rebuilt", async () => {
		const log: string[] = [];
		const { dir, service } = host([say("a"), say("b")], { activate: (id) => (log.push(`activate ${id}`), [() => log.push(`dispose ${id}`)]) });
		await service.subscribe("s", -1, () => {}); // observing does not activate
		expect(log).toEqual([]);
		await (await service.run("s", "one")).done;
		await until(() => !service.isClaimed("s"));
		expect(log, "claimed once, and let go: the same object stays active").toEqual(["activate s"]);
		expect(await other(dir)).toBe(0);
		await (await service.run("s", "two")).done;
		expect(log, "behind: the old object was disposed, the rebuilt one activated").toEqual(["activate s", "dispose s", "activate s"]);
	}, 30_000);
});

describe("RS-5: a verdict another process already gave", () => {
	it("is named to this host's late one, while that process holds the session and after; nothing is claimed or written here", async () => {
		const { dir, store, service } = host([]);
		const seed = new SessionStore(dir); // the run a dead process left, its action cut off
		const left: Event[] = [
			{ seq: 0, type: "user_input", content: "ship" },
			{ seq: 1, type: "tool_call_end", callId: "c1", name: "deploy", input: {} },
			{ seq: 2, type: "tool_execution_started", executionId: "ex-1", callId: "c1", name: "deploy", input: {} } as Event,
		];
		for (const e of left) await seed.append("s", "r-dead", e);
		await seed.closeAll();
		expect(await service.uncertainExecutions("s"), "this host has the log from before the answer").toHaveLength(1);
		const child = spawn(process.execPath, ["--input-type=module", "-e", `
import { createFauxProvider } from ${dist("evals")};
import { createAgent, SessionStore } from ${dist("runtime")};
const store = new SessionStore(${JSON.stringify(dir)});
const session = await createAgent({ model: "faux", store, tools: [], adapter: createFauxProvider([]) }).session({ id: "s" });
await session.resolveUncertain("ex-1", "abandoned");
process.stdout.write("answered");
process.stdin.once("data", async () => { await store.closeAll(); process.exit(0); });
`], { stdio: ["pipe", "pipe", "ignore"] });
		const lock = (): string => readFileSync(join(dir, "s.lock"), "utf8");
		try {
			await new Promise((r) => child.stdout.once("data", r));
			const theirs = lock();
			expect(service.heldElsewhere("s")).toMatchObject({ pid: child.pid });
			expect(await service.resolveUncertain("s", "ex-1", "rerun"), "held by the other process").toEqual({ remaining: 0, resolution: "abandoned" });
			expect(lock()).toBe(theirs);
			await new Promise((r) => (child.once("exit", r), child.stdin.write("go")));
			const free = lock();
			expect(await service.resolveUncertain("s", "ex-1", "rerun"), "let go by the other process").toEqual({ remaining: 0, resolution: "abandoned" });
			expect([lock(), service.isClaimed("s")], "the late verdict took no lock").toEqual([free, false]);
			expect(store.load("s").flatMap((r) => (r.event.type === "tool_execution_resolved" ? [r.event.resolution] : []))).toEqual(["abandoned"]);
		} finally {
			child.kill("SIGKILL");
		}
	}, 30_000);
});
