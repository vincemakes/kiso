/**
 * finding #42 — `SessionStore.holder`: which live process other than this one
 * holds a session's write lock. A read for hosts: it takes no lock, writes
 * nothing, and does not move the takeover rules (ADR-0050).
 */

import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { SessionStore } from "../src/index.js";

const children: ChildProcess[] = [];
afterEach(() => {
	for (const c of children.splice(0)) c.kill("SIGKILL");
});

const sleeper = (): ChildProcess => {
	const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
	children.push(child);
	return child;
};
const exited = (c: ChildProcess): Promise<void> => new Promise((r) => (c.exitCode !== null || c.signalCode !== null ? r() : c.once("exit", () => r())));
const fresh = () => {
	const dir = mkdtempSync(join(tmpdir(), "kiso-holder-"));
	return { dir, store: new SessionStore(dir), lock: join(dir, "s.lock") };
};
const bytes = (dir: string) => readdirSync(dir).map((n) => [n, readFileSync(join(dir, n), "utf8")]);

describe("SessionStore.holder (finding #42)", () => {
	it("is null with no lock file, a released marker, and a lock of this process", async () => {
		const { store, lock } = fresh();
		expect(store.holder("s")).toBeNull();
		writeFileSync(lock, "");
		expect(store.holder("s")).toBeNull();
		writeFileSync(lock, JSON.stringify({ pid: process.pid, token: "t" }));
		expect(store.holder("s")).toBeNull();
	});

	it("names a live foreign holder, writing nothing, and drops it once that process is gone", async () => {
		const { dir, store, lock } = fresh();
		const child = sleeper();
		writeFileSync(lock, JSON.stringify({ pid: child.pid, token: "t" }));
		const before = bytes(dir);
		expect(store.holder("s")).toEqual({ pid: child.pid });
		expect(bytes(dir)).toEqual(before);
		child.kill("SIGKILL");
		await exited(child);
		expect(store.holder("s")).toBeNull();
	});

	it.skipIf(process.platform === "win32")("treats a lock older than the process wearing its pid as stale: the pid was reused", () => {
		const { store, lock } = fresh();
		const child = sleeper();
		writeFileSync(lock, JSON.stringify({ pid: child.pid, token: "t" }));
		const anHourAgo = new Date(Date.now() - 3_600_000);
		utimesSync(lock, anHourAgo, anHourAgo);
		expect(store.holder("s")).toBeNull();
	});
});
