/**
 * ADR-0067 rule 5: the sidecar (`<id>.meta.json`) is written by read-modify-write. The atomic rename keeps the file whole, but two
 * processes writing different fields at once dropped each other's change: each read the file, changed its own field and wrote back a
 * copy of the other's that was already old. Every writer now reads, changes and writes under one short lock across processes.
 *
 * Two real processes (the PTY pool), each writing only its own field many times. Before each of its writes a process reads its field
 * back: it must still be the value it wrote last. Red before the lock (lost updates), green with it.
 */

import { spawn } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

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
