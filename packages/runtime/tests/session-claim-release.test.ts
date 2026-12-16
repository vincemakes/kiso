/**
 * ADR-0067 rules 1, 2 and 6: `claimSession` and `releaseSession`, the store's half of the idle hand-off. Real processes where the rule
 * is about processes (they read the built `dist`, as the other kill -9 gates do), so this file runs in the PTY pool.
 *
 * The invariants: one writer; no input lost; no execution repeated. Here that means no duplicate or skipped seq, ever; a claim that
 * fails writes nothing and keeps nothing it took; a release never lets go while a write waits behind it; and a handle that lost the
 * lock never disturbs the holder that took it.
 */

import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Event } from "@vincemakes/kiso-core";
import { claimSession, holdsSession, onSessionClose, releaseSession, SessionStore } from "../src/internal.js";

const INTERNAL = JSON.stringify(new URL("../dist/internal.js", import.meta.url).href);
const children: ChildProcess[] = [];
afterEach(() => {
	for (const c of children.splice(0)) if (c.exitCode === null && c.signalCode === null) c.kill("SIGKILL");
});

const fresh = (): { dir: string; lock: string; log: string } => {
	const dir = mkdtempSync(join(tmpdir(), "kiso-claim-"));
	return { dir, lock: join(dir, "s.lock"), log: join(dir, "s.jsonl") };
};
const ev = (seq: number): Event => ({ seq, type: "stop", reason: "end_turn" }) as Event;
const bytes = (path: string): string => (existsSync(path) ? readFileSync(path, "utf8") : "<absent>");
const exited = (c: ChildProcess): Promise<{ code: number | null; signal: NodeJS.Signals | null }> =>
	new Promise((r) => (c.exitCode !== null || c.signalCode !== null ? r({ code: c.exitCode, signal: c.signalCode }) : c.once("exit", (code, signal) => r({ code, signal }))));

/** A node child running `body` as a module with `claimSession`, `releaseSession`, `SessionStore` and `root` in scope; its stdout lines. */
function child(root: string, body: string, env: Record<string, string> = {}): { proc: ChildProcess; lines: string[]; line: (match: RegExp) => Promise<string> } {
	const script = `import { claimSession, releaseSession, SessionStore } from ${INTERNAL};\nconst root = ${JSON.stringify(root)};\n${body}`;
	const proc = spawn(process.execPath, ["--input-type=module", "-e", script], { stdio: ["ignore", "pipe", "inherit"], env: { ...process.env, ...env } });
	children.push(proc);
	const lines: string[] = [];
	const waiters: Array<{ match: RegExp; resolve: (l: string) => void }> = [];
	let buf = "";
	proc.stdout!.on("data", (chunk: Buffer) => {
		buf += chunk.toString();
		const parts = buf.split("\n");
		buf = parts.pop() ?? "";
		for (const l of parts) {
			lines.push(l);
			for (const w of waiters.splice(0)) (w.match.test(l) ? w.resolve(l) : waiters.push(w));
		}
	});
	const line = (match: RegExp): Promise<string> =>
		new Promise((resolve, reject) => {
			const seen = lines.find((l) => match.test(l));
			if (seen !== undefined) return resolve(seen);
			waiters.push({ match, resolve });
			proc.once("exit", () => setTimeout(() => reject(new Error(`child exited before printing ${match}: ${lines.join(" | ")}`)), 50));
		});
	return { proc, lines, line };
}

/** Wait until `path` exists (a child's ready marker). */
async function appears(path: string, ms = 10_000): Promise<void> {
	const deadline = Date.now() + ms;
	while (!existsSync(path)) {
		if (Date.now() > deadline) throw new Error(`${path} never appeared`);
		await new Promise((r) => setTimeout(r, 5));
	}
}

describe("ADR-0067 rule 1: claim", () => {
	it("claims a new session and an existing one at its end, and reports `behind` with the real seq otherwise, holding nothing", async () => {
		const { dir, lock, log } = fresh();
		const a = new SessionStore(dir);
		expect(await claimSession(a, "s", 0)).toEqual({ kind: "claimed" });
		for (let i = 0; i < 3; i++) await a.append("s", "r", ev(i));
		expect(await releaseSession(a, "s")).toEqual({ kind: "released" });

		const b = new SessionStore(dir);
		const before = { lock: bytes(lock), log: bytes(log) };
		expect(await claimSession(b, "s", 1)).toEqual({ kind: "behind", seq: 3 });
		expect(await claimSession(b, "s", 4)).toEqual({ kind: "behind", seq: 3 });
		expect(holdsSession(b, "s")).toBe(false);
		expect({ lock: bytes(lock), log: bytes(log) }).toEqual(before); // the released marker, the log untouched
		expect(await claimSession(b, "s", 3)).toEqual({ kind: "claimed" });
		expect(holdsSession(b, "s")).toBe(true);
		await b.append("s", "r", ev(3));
		expect(b.load("s").map((r) => r.event.seq)).toEqual([0, 1, 2, 3]);
		await b.closeAll();
	});

	it("a claim that finds the store already holding keeps its lock when the caller is behind", async () => {
		const { dir } = fresh();
		const a = new SessionStore(dir);
		await a.append("s", "r", ev(0));
		expect(await claimSession(a, "s", 0)).toEqual({ kind: "behind", seq: 1 });
		expect(holdsSession(a, "s")).toBe(true);
		await a.closeAll();
	});

	it("reports `held` with the live holder's pid, writing nothing", async () => {
		const { dir, lock, log } = fresh();
		const holder = child(dir, `const s = new SessionStore(root); await s.append("s", "r", { seq: 0, type: "stop", reason: "end_turn" }); console.log("held"); setInterval(() => {}, 1000);`);
		await holder.line(/^held$/);
		const before = { lock: bytes(lock), log: bytes(log) };
		const b = new SessionStore(dir);
		expect(await claimSession(b, "s", 1)).toEqual({ kind: "held", pid: holder.proc.pid });
		expect(holdsSession(b, "s")).toBe(false);
		expect({ lock: bytes(lock), log: bytes(log) }).toEqual(before);
	}, 30_000);

	it("two processes racing claims on one session: one writer at a time, no duplicate or skipped seq, every claim accounted for", async () => {
		const { dir } = fresh();
		const TURNS = 60;
		// each process goes on until it has had its turns: `held` and `behind` are answers of the race, not turns. Both start at one
		// signal, and the bound is time, so a process that never gets in fails the counts below instead of hanging
		const racer = `
const { existsSync } = await import("node:fs");
const store = new SessionStore(root);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let claimed = 0, held = 0, behind = 0;
console.log("ready");
while (!existsSync(root + "/go")) await sleep(1);
const until = Date.now() + 20_000;
while (claimed < ${TURNS} && Date.now() < until) {
	const next = store.load("s").length;
	const c = await claimSession(store, "s", next);
	if (c.kind === "claimed") {
		claimed++;
		await store.append("s", "r" + process.pid, { seq: next, type: "stop", reason: "end_turn" });
		const r = await releaseSession(store, "s");
		if (r.kind !== "released") throw new Error("release refused");
	} else if (c.kind === "held") {
		held++;
		await sleep(1);
	} else behind++;
}
console.log(JSON.stringify({ claimed, held, behind }));
`;
		const one = child(dir, racer);
		const two = child(dir, racer);
		await Promise.all([one.line(/^ready$/), two.line(/^ready$/)]);
		writeFileSync(join(dir, "go"), "");
		const [a, b] = await Promise.all([one.line(/^\{/), two.line(/^\{/)]);
		await Promise.all([exited(one.proc), exited(two.proc)]);
		const ra = JSON.parse(a) as { claimed: number; held: number; behind: number };
		const rb = JSON.parse(b) as { claimed: number; held: number; behind: number };
		const records = new SessionStore(dir).load("s"); // strict: a duplicate or skipped seq throws here
		expect([ra.claimed, rb.claimed], "each process had all its turns").toEqual([TURNS, TURNS]);
		expect(ra.held + rb.held, "they did race: claims met a live holder").toBeGreaterThan(0);
		// each claimed seq was written by the process that claimed it, once
		expect(records.length).toBe(2 * TURNS);
		expect(records.filter((r) => r.runId === `r${one.proc.pid}`).length).toBe(TURNS);
		expect(records.filter((r) => r.runId === `r${two.proc.pid}`).length).toBe(TURNS);
	}, 60_000);
});

describe("ADR-0067 rule 2: release", () => {
	it("release then claim in the same process: the session stays open, no close listener hears it, and appends keep today's lazy lock", async () => {
		const { dir, lock } = fresh();
		const a = new SessionStore(dir);
		const closes: string[] = [];
		onSessionClose(a, (id) => closes.push(id));
		await a.append("s", "r", ev(0));
		expect(await releaseSession(a, "s")).toEqual({ kind: "released" });
		expect(bytes(lock)).toBe(""); // the released marker
		expect(holdsSession(a, "s")).toBe(false);
		expect(await claimSession(a, "s", 1)).toEqual({ kind: "claimed" });
		await a.append("s", "r", ev(1));
		expect(await releaseSession(a, "s")).toEqual({ kind: "released" });
		await a.append("s", "r", ev(2)); // no claim: the first append takes the lock, as every caller does today
		expect(holdsSession(a, "s")).toBe(true);
		expect(closes).toEqual([]);
		expect(a.load("s").map((r) => r.event.seq)).toEqual([0, 1, 2]);
		await a.closeAll();
		expect(closes).toEqual(["s"]);
	});

	it("release then claim in another process; the first process is then `behind` and writes nothing", async () => {
		const { dir } = fresh();
		const a = new SessionStore(dir);
		await a.append("s", "r", ev(0));
		await releaseSession(a, "s");
		const other = child(dir, `const s = new SessionStore(root); const c = await claimSession(s, "s", 1); await s.append("s", "r", { seq: 1, type: "stop", reason: "end_turn" }); await releaseSession(s, "s"); console.log(c.kind);`);
		expect(await other.line(/^\w+$/)).toBe("claimed");
		await exited(other.proc);
		expect(await claimSession(a, "s", 1)).toEqual({ kind: "behind", seq: 2 });
		await expect(a.append("s", "r", ev(1))).rejects.toThrow(/stale session handle/);
		expect(a.load("s").map((r) => r.event.seq)).toEqual([0, 1]);
		await a.closeAll();
	}, 30_000);

	it("a write queued behind a release refuses the release; one queued before it is waited for", async () => {
		const { dir } = fresh();
		const a = new SessionStore(dir);
		const first = a.append("s", "r", ev(0));
		const release = releaseSession(a, "s");
		const behind = a.append("s", "r", ev(1));
		expect(await release).toEqual({ kind: "queued" });
		await Promise.all([first, behind]);
		expect(holdsSession(a, "s")).toBe(true);

		const before = a.append("s", "r", ev(2));
		expect(await releaseSession(a, "s")).toEqual({ kind: "released" });
		await before;
		expect(holdsSession(a, "s")).toBe(false);
		expect(a.load("s").map((r) => r.event.seq)).toEqual([0, 1, 2]);
		await a.closeAll();
	});

	it("a release after close lets close own the cleanup", async () => {
		const { dir } = fresh();
		const a = new SessionStore(dir);
		await a.append("s", "r", ev(0));
		await a.close("s");
		expect(await releaseSession(a, "s")).toEqual({ kind: "released" });
		await expect(claimSession(a, "s", 1)).rejects.toThrow(/closed/);
	});
});

describe("ADR-0067 rule 6: a handle that lost the lock releases nothing of the new holder's", () => {
	it("the new holder's file stays in place, untouched, and a third contender is refused", async () => {
		const { dir, lock } = fresh();
		const a = new SessionStore(dir);
		await a.append("s", "r", ev(0));
		// another process took the session over (as after a false-dead judgement): its identity is at the path
		const b = child(dir, `console.log("up"); setInterval(() => {}, 1000);`);
		await b.line(/^up$/);
		const tmp = `${lock}.rival`;
		writeFileSync(tmp, JSON.stringify({ pid: b.proc.pid, token: "rival" }));
		renameSync(tmp, lock);
		const ino = statSync(lock).ino;

		expect(await releaseSession(a, "s")).toEqual({ kind: "released" });
		expect(JSON.parse(readFileSync(lock, "utf8"))).toEqual({ pid: b.proc.pid, token: "rival" });
		expect(statSync(lock).ino).toBe(ino);
		expect(statSync(lock).nlink).toBe(1); // never linked to a tombstone: the path was never moved
		expect(readdirSync(dir).filter((n) => n.includes(".tomb-") || n.includes(".staging-"))).toEqual([]);

		const c = new SessionStore(dir);
		expect(await claimSession(c, "s", 1)).toEqual({ kind: "held", pid: b.proc.pid });
		await expect(c.append("s", "r", ev(1))).rejects.toThrow(/locked by another writer/);
	}, 30_000);
});

describe("ADR-0067 rule 6 with ADR-0050 Amendment 3: a release that finds its path briefly absent waits for it", () => {
	it("a contender that moved the holder's file away and puts it back: the release still lets go, and another process can claim", async () => {
		const { dir, lock } = fresh();
		const a = new SessionStore(dir);
		await a.append("s", "r", ev(0));
		// a false-dead contender's rename-away, in flight: the holder's file is at a staging name, and comes back 300 ms later
		const staging = `${lock}.staging-contender`;
		renameSync(lock, staging);
		const restorer = child(dir, `import { linkSync, unlinkSync } from "node:fs"; console.log("up"); setTimeout(() => { linkSync(${JSON.stringify(staging)}, ${JSON.stringify(lock)}); unlinkSync(${JSON.stringify(staging)}); console.log("restored"); }, 300);`);
		await restorer.line(/^up$/);
		expect(await releaseSession(a, "s")).toEqual({ kind: "released" });
		await restorer.line(/^restored$/);
		expect(bytes(lock)).toBe(""); // the released marker: the restored file was this handle's, and it was let go
		const other = child(dir, `const s = new SessionStore(root); console.log((await claimSession(s, "s", 1)).kind);`);
		expect(await other.line(/^\w+$/)).toBe("claimed");
	}, 30_000);
});

describe("ADR-0067 rules 1 and 2: kill -9 at each step, then a third process takes over cleanly", () => {
	// each step: the child stops there (a ready marker, then it waits); it is SIGKILLed; a third process claims and writes
	const steps: Array<{ name: string; env: (ready: string) => Record<string, string>; body: string; marker: string }> = [
		{
			name: "claim, between reading a dead holder's lock and moving it away",
			env: (ready) => ({ KISO_LOCK_TEST_READY_DIR: ready, KISO_LOCK_TEST_PAUSE_READ_MS: "60000" }),
			body: `await claimSession(new SessionStore(root), "s", 1);`,
			marker: "read-",
		},
		{
			name: "claim, between moving the dead holder's lock away and linking its own",
			env: (ready) => ({ KISO_LOCK_TEST_READY_DIR: ready, KISO_LOCK_TEST_PAUSE_TAKEOVER_MS: "60000" }),
			body: `await claimSession(new SessionStore(root), "s", 1);`,
			marker: "takeover-",
		},
		{
			name: "claimed, holding the lock",
			env: () => ({}),
			body: `const c = await claimSession(new SessionStore(root), "s", 1); if (c.kind === "claimed") writeFileSync(join(ready, "claimed"), ""); setInterval(() => {}, 1000);`,
			marker: "claimed",
		},
		{
			name: "release, between moving its lock away and leaving the released marker",
			env: (ready) => ({ KISO_LOCK_TEST_READY_DIR: ready, KISO_LOCK_TEST_PAUSE_RELEASE_MS: "60000" }),
			body: `const s = new SessionStore(root); await claimSession(s, "s", 1); await releaseSession(s, "s");`,
			marker: "release-",
		},
		{
			name: "released, idle",
			env: () => ({}),
			body: `const s = new SessionStore(root); await claimSession(s, "s", 1); await releaseSession(s, "s"); writeFileSync(join(ready, "released"), ""); setInterval(() => {}, 1000);`,
			marker: "released",
		},
	];

	for (const step of steps) {
		it(step.name, async () => {
			const { dir, lock } = fresh();
			// a dead holder's lock, so the claim's acquisition takes it over (the two takeover pauses are on that path)
			const seed = new SessionStore(dir);
			await seed.append("s", "r", ev(0));
			await seed.closeAll();
			writeFileSync(lock, JSON.stringify({ pid: 2 ** 22 + 1, token: "dead" }));
			const ready = mkdtempSync(join(tmpdir(), "kiso-claim-ready-"));
			const victim = child(dir, `import { writeFileSync } from "node:fs"; import { join } from "node:path"; const ready = ${JSON.stringify(ready)};\n${step.body}`, step.env(ready));
			await appears(ready, 15_000);
			const deadline = Date.now() + 15_000;
			while (!readdirSync(ready).some((n) => n.startsWith(step.marker))) {
				if (Date.now() > deadline) throw new Error(`the child never reached ${step.marker}`);
				await new Promise((r) => setTimeout(r, 5));
			}
			victim.proc.kill("SIGKILL");
			expect((await exited(victim.proc)).signal).toBe("SIGKILL");

			const third = new SessionStore(dir);
			expect(await claimSession(third, "s", 1)).toEqual({ kind: "claimed" });
			await third.append("s", "r", ev(1));
			expect(third.load("s").map((r) => r.event.seq)).toEqual([0, 1]);
			expect(JSON.parse(readFileSync(lock, "utf8")).pid).toBe(process.pid);
			await third.closeAll();
		}, 60_000);
	}
});
