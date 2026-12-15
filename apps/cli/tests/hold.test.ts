/**
 * ADR-0067 rules 3 and 4 in the terminal: `Hold`. The lock is this terminal's from a claim to the end of the last entry, and is let
 * go at once when nothing is in hand; a second store on the same folder stands for the other process.
 */
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createFauxProvider } from "@vincemakes/kiso-evals";
import { createAgent, SessionStore, type AgentSession } from "@vincemakes/kiso-runtime";
import { claimSession } from "@vincemakes/kiso-runtime/internal";
import { heldLine, Hold } from "../src/hold.js";

const END = { events: [{ type: "text_delta" as const, text: "ok" }, { type: "stop" as const, reason: "end_turn" as const }] };
const open = (dir: string) => {
	const store = new SessionStore(dir);
	return createAgent({ model: "faux", store, tools: [], adapter: createFauxProvider([END, END, END]) }).session({ id: "s" }).then((session) => ({ store, session }));
};
const run = async (session: AgentSession, text: string): Promise<void> => {
	for await (const _ of session.run(text)) void _;
};

async function world() {
	const dir = mkdtempSync(join(tmpdir(), "kiso-hold-"));
	const lock = () => (existsSync(join(dir, "s.lock")) ? readFileSync(join(dir, "s.lock"), "utf8") : null);
	const w = { ...(await open(dir)), busy: false };
	const hold = new Hold(w.store, () => w.session, () => w.busy);
	const turn = async (text: string) => {
		const got = await hold.claim();
		if (got.kind === "claimed") {
			await run(w.session, text);
			hold.done();
		}
		return got.kind;
	};
	/** wait out a release in progress, taking nothing */
	const idle = () => expect.poll(() => hold.released && lock() === "").toBe(true);
	return { dir, lock, w, hold, turn, idle };
}

describe("ADR-0067: Hold", () => {
	it("a session nothing was written to leaves nothing on the disk; its first turn takes the lock and gives it back", async () => {
		const { lock, hold, turn, idle } = await world();
		expect((await hold.claim()).kind).toBe("claimed");
		expect(lock()).toBeNull();
		hold.done();
		expect(lock()).toBeNull();
		expect(await turn("one")).toBe("claimed");
		await idle();
	});

	it("is kept while an entry or the terminal is busy, and let go when the last one ends", async () => {
		const { lock, w, hold, turn, idle } = await world();
		await turn("one");
		await idle();
		await hold.claim();
		await hold.claim();
		hold.done();
		expect(lock(), "one entry is left").not.toBe("");
		w.busy = true;
		hold.done();
		expect(hold.released, "the terminal has a line waiting").toBe(false);
		w.busy = false;
		hold.letGoIfIdle();
		await idle();
	});

	it("an entry that arrives while the lock is being let go waits, then holds it", async () => {
		const { lock, hold, turn, idle } = await world();
		await turn("one");
		await idle();
		await hold.claim();
		hold.done(); // releasing
		expect((await hold.claim()).kind).toBe("claimed");
		expect(hold.released).toBe(false);
		expect(lock()).not.toBe("");
	});

	it("says behind, and takes nothing, when another process wrote; the file then shows as grown until it is read", async () => {
		const { dir, lock, w, hold, turn, idle } = await world();
		await turn("one");
		await idle();
		expect(hold.grew()).toBe(false);
		const other = await open(dir);
		await run(other.session, "two");
		await other.store.close("s");
		expect(hold.grew()).toBe(true);
		const before = readFileSync(join(dir, "s.jsonl"), "utf8");
		expect(await turn("three")).toBe("behind");
		expect(hold.released).toBe(true);
		expect(lock()).toBe("");
		expect(readFileSync(join(dir, "s.jsonl"), "utf8"), "nothing written").toBe(before);
		w.session = (await open(dir)).session; // what the terminal does: read it again
		hold.caughtUp();
		expect(hold.grew()).toBe(false);
	});

	it("says held while another process has it", async () => {
		const { dir, hold, turn, idle, w } = await world();
		await turn("one");
		await idle();
		const other = new SessionStore(dir);
		expect((await claimSession(other, "s", w.session.log.lastSeq + 1)).kind).toBe("claimed");
		expect(await turn("two")).toBe("held");
		expect(hold.released).toBe(true);
		await other.close("s");
		expect(await turn("two")).toBe("claimed");
	});

	it("the words name the process when it is known", () => {
		expect(heldLine(12)).toBe("This session is running in another kiso process (pid 12). You can continue here when that process is idle.");
		expect(heldLine(null)).toBe("This session is running in another kiso process. You can continue here when that process is idle.");
	});
});
