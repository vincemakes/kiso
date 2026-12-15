/**
 * ADR-0067 rule 5: the sidecar (`<id>.meta.json`) is written by read-modify-write. The atomic rename keeps the file whole, but two
 * processes writing different fields at once dropped each other's change: each read the file, changed its own field and wrote back a
 * copy of the other's that was already old. Every writer now reads, changes and writes under one short lock across processes.
 *
 * Two real processes (the PTY pool), each writing only its own field many times. Before each of its writes a process reads its field
 * back: it must still be the value it wrote last. Red before the lock (lost updates), green with it.
 */

import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createFauxProvider } from "@vincemakes/kiso-evals";
import { createAgent, SessionStore } from "../src/index.js";
import { readSessionName, readSummary, SidecarBusyError, writeSessionName } from "../src/profile.js";

const INTERNAL = JSON.stringify(new URL("../dist/internal.js", import.meta.url).href);

function writer(root: string, field: "name" | "startedBy"): Promise<{ lost: number; last: string }> {
	const write = field === "name" ? "writeSessionName(root, 's', v)" : "writeStartedBy(root, 's', v)";
	const read = field === "name" ? "readSessionName(root, 's')" : "readStartedBy(root, 's')";
	const script = `
import { readSessionName, readStartedBy, writeSessionName, writeStartedBy } from ${INTERNAL};
const root = ${JSON.stringify(root)};
let lost = 0, last = null;
for (let i = 0; i < 300; i++) {
	if (last !== null && ${read} !== last) lost++;
	const v = "${field}-" + i;
	${write};
	last = v;
}
console.log(JSON.stringify({ lost, last }));
`;
	return new Promise((resolve, reject) => {
		const child = spawn(process.execPath, ["--input-type=module", "-e", script], { stdio: ["ignore", "pipe", "inherit"] });
		let out = "";
		child.stdout.on("data", (c: Buffer) => (out += c.toString()));
		child.on("exit", (code) => (code === 0 ? resolve(JSON.parse(out) as { lost: number; last: string }) : reject(new Error(`writer exited ${code}`))));
	});
}

describe("ADR-0067 rule 5: two processes writing different sidecar fields at once lose neither", () => {
	it("each process's own field is always what it last wrote, and both last values are in the file", async () => {
		const root = mkdtempSync(join(tmpdir(), "kiso-sidecar-race-"));
		const [names, starts] = await Promise.all([writer(root, "name"), writer(root, "startedBy")]);
		expect(names.lost).toBe(0);
		expect(starts.lost).toBe(0);
		const file = JSON.parse(readFileSync(join(root, "s.meta.json"), "utf8")) as Record<string, unknown>;
		expect(file.name).toBe("name-299");
		expect(file.startedBy).toBe("startedBy-299");
		expect(readdirSync(root).filter((n) => n !== "s.meta.json")).toEqual([]); // no lock or temp left behind
	}, 60_000);
});

const kids: ChildProcess[] = [];
afterEach(() => {
	for (const c of kids.splice(0)) if (c.exitCode === null && c.signalCode === null) c.kill("SIGKILL");
});

/** A child that makes the sidecar lock of `s` as the runtime does (the directory, then its pid in it), prints "held", and removes
 *  it after `holdMs` (never, when null). */
function holder(root: string, holdMs: number | null): Promise<ChildProcess> {
	const lock = JSON.stringify(join(root, "s.meta.json.lock"));
	const script = `const fs = require("node:fs"); fs.mkdirSync(${lock}); fs.writeFileSync(${lock} + "/owner", String(process.pid)); console.log("held");
${holdMs === null ? "setInterval(() => {}, 1000);" : `setTimeout(() => { fs.rmSync(${lock}, { recursive: true, force: true }); }, ${holdMs}); setTimeout(() => {}, ${holdMs + 200});`}`;
	const child = spawn(process.execPath, ["-e", script], { stdio: ["ignore", "pipe", "inherit"] });
	kids.push(child);
	return new Promise((resolve, reject) => {
		child.stdout!.once("data", () => resolve(child));
		child.once("exit", () => reject(new Error("the holder exited early")));
	});
}

describe("ADR-0067 rule 5: what a busy sidecar lock does to a write", () => {
	it("a live holder for a few hundred milliseconds is waited for, and the write lands", async () => {
		const root = mkdtempSync(join(tmpdir(), "kiso-sidecar-busy-"));
		await holder(root, 300);
		const t0 = Date.now();
		writeSessionName(root, "s", "named");
		expect(Date.now() - t0).toBeGreaterThanOrEqual(200);
		expect(readSessionName(root, "s")).toBe("named");
	}, 30_000);

	it("a holder killed inside the lock is taken over at once, not after 10 s", async () => {
		const root = mkdtempSync(join(tmpdir(), "kiso-sidecar-dead-"));
		const dead = await holder(root, null);
		dead.kill("SIGKILL");
		await new Promise((r) => dead.once("exit", r));
		const t0 = Date.now();
		writeSessionName(root, "s", "after the crash");
		expect(Date.now() - t0).toBeLessThan(1_000);
		expect(readSessionName(root, "s")).toBe("after the crash");
		expect(readdirSync(root).filter((n) => n.includes(".lock"))).toEqual([]);
	}, 30_000);

	it("a lock left without its pid (killed between the two steps) is taken over after about a second", () => {
		const root = mkdtempSync(join(tmpdir(), "kiso-sidecar-unnamed-"));
		mkdirSync(join(root, "s.meta.json.lock"));
		const t0 = Date.now();
		writeSessionName(root, "s", "named");
		expect(Date.now() - t0).toBeLessThan(2_500);
		expect(readSessionName(root, "s")).toBe("named");
	});

	it("a live holder stuck for 3 s: the write throws SidecarBusyError and changes nothing; a person's rename is never dropped silently", async () => {
		const root = mkdtempSync(join(tmpdir(), "kiso-sidecar-stuck-"));
		writeFileSync(join(root, "s.meta.json"), `${JSON.stringify({ name: "before" })}\n`);
		await holder(root, null);
		const t0 = Date.now();
		expect(() => writeSessionName(root, "s", "after")).toThrow(SidecarBusyError);
		expect(Date.now() - t0).toBeGreaterThanOrEqual(2_500);
		expect(readSessionName(root, "s")).toBe("before");
	}, 30_000);

	it("a run while another process holds the sidecar lock briefly completes and writes its summary", async () => {
		const root = mkdtempSync(join(tmpdir(), "kiso-sidecar-run-"));
		const store = new SessionStore(root);
		const agent = createAgent({ model: "faux", store, tools: [], adapter: createFauxProvider([{ events: [{ type: "text_delta", text: "ok" }, { type: "stop", reason: "end_turn" }] }]), workspace: "/w" });
		const session = await agent.session({ id: "s" });
		await holder(root, 300);
		for await (const _ of session.run("fix the parser")) {
			/* drain */
		}
		await store.closeAll();
		expect(readSummary(root, "s")).toMatchObject({ title: "fix the parser", state: "completed" });
	}, 30_000);
});
