/**
 * Finding 64: a session whose first run was started without a person at a terminal (`kiso -p`, a piped line, a subagent
 * child) is marked in the sidecar once its first event is written, and is not listed. The host says whether a person is
 * there (`attended`); a person's line in a marked session clears the mark. Only an empty log is marked, only while the
 * lock is ours, and a failed mark never fails the run. A fork does not carry it.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createFauxProvider } from "@vincemakes/kiso-evals";
import { createAgent, SessionStore } from "../src/index.js";
import { listSessionSidecars, readOneOff, writeOneOff } from "../src/internal.js";
import { forkSession } from "../src/fork.js";

const say = (text: string) => ({ events: [{ type: "text_delta", text }, { type: "stop", reason: "end_turn" }] });
const stores: SessionStore[] = [];
const mk = (root: string, attended: boolean | undefined) =>
	createAgent({
		model: "m",
		store: (stores.push(new SessionStore(root)), stores.at(-1)!),
		systemPrompt: "s",
		tools: [],
		adapter: createFauxProvider([say("one"), say("two"), say("three")] as never),
		...(attended !== undefined ? { attended } : {}),
	});
const turn = async (agent: ReturnType<typeof mk>, id: string, text: string) => {
	const s = await agent.session({ id });
	for await (const _ of s.run(text)) void _;
	stores.pop()!.close(id);
	return s;
};
const root = () => mkdtempSync(join(tmpdir(), "kiso-oo-"));

describe("one-off sessions", () => {
	it("a new session run without a person is marked once its first event is written, not before", async () => {
		const r = root();
		const s = await mk(r, false).session({ id: "w" });
		expect(readOneOff(r, "w"), "opening alone writes nothing").toBe(false);
		for await (const _ of s.run("one")) void _;
		stores.pop()!.close("w");
		expect(readOneOff(r, "w")).toBe(true);
	});

	it("a session run by a person, or by a host that does not say, is not marked", async () => {
		const r = root();
		await turn(mk(r, true), "a", "one");
		await turn(mk(r, undefined), "b", "one");
		expect([readOneOff(r, "a"), readOneOff(r, "b")]).toEqual([false, false]);
	});

	it("only a session with an empty log gets the mark: a listed session resumed without a person stays listed", async () => {
		const r = root();
		await turn(mk(r, true), "w", "one");
		await turn(mk(r, false), "w", "two");
		expect(readOneOff(r, "w")).toBe(false);
		expect(listSessionSidecars(r).find((l) => l.id === "w")?.oneOff).toBeUndefined();
	});

	it("a person's line in a marked session clears the mark; opening alone does not", async () => {
		const r = root();
		await turn(mk(r, false), "w", "one");
		expect(readOneOff(r, "w")).toBe(true);
		const s = await mk(r, true).session({ id: "w" });
		expect(readOneOff(r, "w"), "opened, nothing sent").toBe(true);
		for await (const _ of s.run("two")) void _;
		stores.pop()!.close("w");
		expect(readOneOff(r, "w")).toBe(false);
		await turn(mk(r, false), "w", "three");
		expect(readOneOff(r, "w"), "a later run without a person does not mark it again").toBe(false);
	});

	it("both lists say which sessions are marked", async () => {
		const r = root();
		await turn(mk(r, false), "m", "one");
		await turn(mk(r, true), "p", "one");
		const store = new SessionStore(r);
		expect(store.list().map((x) => [x.id, x.oneOff === true])).toEqual([["m", true], ["p", false]]);
		expect(listSessionSidecars(r).map((x) => [x.id, x.oneOff === true])).toEqual([["m", true], ["p", false]]);
	});

	it("the mark is written only while the lock is ours: a refused open writes nothing", async () => {
		const r = root();
		writeFileSync(join(r, "w.lock"), JSON.stringify({ pid: process.ppid, token: "other-host" }));
		const s = await mk(r, false).session({ id: "w" });
		await expect((async () => { for await (const _ of s.run("one")) void _; })()).rejects.toThrow(/locked by another writer/);
		expect(readOneOff(r, "w")).toBe(false);
	}, 60_000);

	it("a mark that cannot be written never fails the run", async () => {
		const r = root();
		await turn(mk(r, true), "w", "one"); // a sidecar with a profile
		writeFileSync(join(r, "w.jsonl"), ""); // a log with nothing in it again
		mkdirSync(join(r, "w.meta.json.lock")); // another, live process is writing the sidecar
		writeFileSync(join(r, "w.meta.json.lock", "owner"), String(process.ppid));
		const s = await mk(r, false).session({ id: "w" });
		let failed: unknown = null;
		try {
			for await (const _ of s.run("two")) void _;
		} catch (error) {
			failed = error;
		} finally {
			stores.pop()!.close("w");
		}
		expect(failed).toBeNull();
		rmSync(join(r, "w.meta.json.lock"), { recursive: true, force: true });
	}, 60_000);

	it("a fork of a marked session is listed: the mark does not come back", async () => {
		const r = root();
		await turn(mk(r, false), "w", "one");
		writeOneOff(r, "w", true);
		const fork = forkSession(r, "w").id;
		expect(readOneOff(r, fork)).toBe(false);
		await turn(mk(r, true), fork, "two");
		expect(readOneOff(r, fork)).toBe(false);
	});
});
