/**
 * #705 — a task journal's torn tail is sealed, never appended onto and
 * never truncated (ADR-0058 Amendment 23).
 *
 * The manager (`appendRecord`) and the runner (`appendFramed`, its own copy,
 * since it cannot import the runtime) write one file. Every case here is
 * checked for both, in both orders: no complete record is ever lost or
 * doubled, a journal joined by the old fault still fails loudly, and the
 * runner's own reads (its planned record, its stop polling) survive a torn
 * tail. Two real processes append at once over a torn tail.
 */
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { appendRecord, journalIo, readRecords, sealFor, TaskJournalCorruptError, type TaskRecord } from "../src/tasks/journal.js";
import { appendFramed, sealFor as runnerSealFor } from "../../tools-node/src/journal-frame.js";

const realWrite = journalIo.write;
afterEach(() => {
	journalIo.write = realWrite;
});

const journal = (bytes: Buffer | string): string => {
	const file = join(mkdtempSync(join(tmpdir(), "kiso-j705-")), "journal.jsonl");
	writeFileSync(file, bytes);
	return file;
};
const line = (r: object): Buffer => Buffer.from(`${JSON.stringify(r)}\n`);

const PLANNED = { type: "planned", ts: 1, taskId: "t1", backend: "process", command: "true", cwd: "/", profile: "oneshot" } as const;
// a last record with multi-byte characters, so cuts land inside them too
const LAST = { type: "handover_failed", ts: 2, reason: "caf\u00e9 \u20ac \u{1F600} done" } as const;

type Writer = { readonly name: string; readonly append: (file: string, r: TaskRecord) => void };
const MANAGER: Writer = { name: "manager", append: (f, r) => appendRecord(f, r) };
const RUNNER: Writer = { name: "runner", append: (f, r) => appendFramed(f, r as unknown as Record<string, unknown>) };
const ORDERS: readonly (readonly Writer[])[] = [[MANAGER], [RUNNER], [MANAGER, RUNNER], [RUNNER, MANAGER]];

describe("#705 — a cut at every byte of the last record", () => {
	const base = line(PLANNED);
	const last = line(LAST);
	for (const order of ORDERS) {
		it(`then ${order.map((w) => w.name).join(", then ")} appends: every complete record, once`, () => {
			for (let k = 0; k <= last.length; k++) {
				const file = journal(Buffer.concat([base, last.subarray(0, k)]));
				const added = order.map((w, i) => ({ type: "ready", ts: 10 + i, match: `${w.name}-${k}` }) as const);
				order.forEach((w, i) => w.append(file, added[i]!));
				// k = last.length - 1 is the complete record without its newline: a record
				const kept = k >= last.length - 1 ? [PLANNED, LAST] : [PLANNED];
				expect(readRecords(file), `cut at byte ${k} of ${last.length}`).toEqual([...kept, ...added]);
			}
		});
	}

	it("the runner's copy of the seal is byte-identical to the runtime's, at every cut", () => {
		for (let k = 0; k <= last.length; k++) {
			const buf = Buffer.concat([base, last.subarray(0, k)]);
			expect(runnerSealFor(buf, 7).equals(sealFor(buf, 7)), `cut at byte ${k}`).toBe(true);
		}
		for (const buf of [Buffer.alloc(0), Buffer.from("x"), Buffer.from("x\n\n"), Buffer.from('{"a":1}'), Buffer.concat([base, Buffer.from('{"ty'), line(LAST)])]) {
			expect(runnerSealFor(buf, 7).equals(sealFor(buf, 7))).toBe(true);
		}
	});

	it("a torn seal (the marker itself cut) is covered by the next seal", () => {
		const file = journal(Buffer.concat([base, last.subarray(0, 9)]));
		const seal = sealFor(readFileSync(file), 3);
		writeFileSync(file, Buffer.concat([readFileSync(file), seal.subarray(0, 6)])); // the seal write was cut
		appendRecord(file, { type: "ready", ts: 4, match: "after" });
		expect(readRecords(file)).toEqual([PLANNED, { type: "ready", ts: 4, match: "after" }]);
	});
});

describe("#705 — what stays loud", () => {
	it("a journal joined by the old fault still throws, with the joined line's number, after a new append", () => {
		for (const tail of ["\n", ""]) {
			const joined = Buffer.concat([line(PLANNED), Buffer.from('{"type":"ready","ts":5,"mat'), Buffer.from(JSON.stringify({ type: "stop_requested", ts: 6, by: "person" })), Buffer.from(tail)]);
			for (const w of [MANAGER, RUNNER]) {
				const file = journal(joined);
				w.append(file, { type: "ready", ts: 7, match: "x" });
				expect(() => readRecords(file), `${w.name}, joined line ${tail === "" ? "at the end" : "ended"}`).toThrow(TaskJournalCorruptError);
				try {
					readRecords(file);
				} catch (err) {
					expect((err as TaskJournalCorruptError).line).toBe(2);
				}
			}
		}
	});

	it("a marker counts only directly after its run, with its byte length", () => {
		const marker = (bytes: number) => line({ type: "torn_tail", ts: 1, bytes });
		const rec = line({ type: "ready", ts: 2, match: "m" });
		// a stray marker is ignored
		expect(readRecords(journal(Buffer.concat([line(PLANNED), marker(5), rec])))).toEqual([PLANNED, { type: "ready", ts: 2, match: "m" }]);
		// the right length: skipped
		expect(readRecords(journal(Buffer.concat([line(PLANNED), Buffer.from("garbage\n"), marker(7), rec])))).toHaveLength(2);
		// a wrong length: corruption at the run's line
		expect(() => readRecords(journal(Buffer.concat([line(PLANNED), Buffer.from("garbage\n"), marker(6), rec])))).toThrow(/line 2/);
		// a record between the run and the marker: corruption
		expect(() => readRecords(journal(Buffer.concat([line(PLANNED), Buffer.from("garbage\n"), rec, marker(7)])))).toThrow(/line 2/);
		// an unreadable line followed by a record, no marker: corruption, as before
		expect(() => readRecords(journal(Buffer.concat([line(PLANNED), Buffer.from("garbage\n"), rec])))).toThrow(/line 2/);
		// markers are framing, never records
		expect(readRecords(journal(Buffer.concat([line(PLANNED), Buffer.from("garbage\n"), marker(7)]))).map((r) => r.type)).toEqual(["planned"]);
	});
});

describe("#705 — a short write", () => {
	it("is sealed and written whole again — with another writer's record landing between the two halves", () => {
		const file = journal(line(PLANNED));
		let planted = false;
		journalIo.write = (fd, buf) => {
			if (planted) return realWrite(fd, buf);
			planted = true;
			const half = Math.floor(buf.length / 2);
			writeSync(fd, buf.subarray(0, half));
			appendFramed(file, { type: "ready", ts: 8, match: "between" }); // the runner, between the halves
			return half;
		};
		appendRecord(file, { type: "stop_requested", ts: 9, by: "person" });
		expect(readRecords(file)).toEqual([PLANNED, { type: "ready", ts: 8, match: "between" }, { type: "stop_requested", ts: 9, by: "person" }]);
	});

	it("the runner's: the same", () => {
		const file = journal(line(PLANNED));
		let planted = false;
		appendFramed(file, { type: "command_started", ts: 3 }, (fd, buf) => {
			if (planted) return writeSync(fd, buf);
			planted = true;
			const half = Math.floor(buf.length / 2);
			writeSync(fd, buf.subarray(0, half));
			appendRecord(file, { type: "stop_requested", ts: 4, by: "model" });
			return half;
		});
		expect(readRecords(file)).toEqual([PLANNED, { type: "stop_requested", ts: 4, by: "model" }, { type: "command_started", ts: 3 }]);
	});

	it("short twice: it throws, and the journal still reads", () => {
		const file = journal(line(PLANNED));
		journalIo.write = (fd, buf) => writeSync(fd, buf.subarray(0, 3));
		expect(() => appendRecord(file, { type: "command_started", ts: 3 })).toThrow(/a short write, twice/);
		journalIo.write = realWrite;
		expect(readRecords(file)).toEqual([PLANNED]);
	});
});

const runtimeDist = pathToFileURL(join(process.cwd(), "packages/runtime/dist/tasks/journal.js")).href;
const frameDist = pathToFileURL(join(process.cwd(), "packages/tools-node/dist/journal-frame.js")).href;
const RUNNER_JS = join(process.cwd(), "packages/tools-node/dist/task-runner.js");

function run(args: readonly string[], env: Record<string, string> = {}): Promise<number> {
	return new Promise((resolve, reject) => {
		const child = spawn(process.execPath, args, { stdio: ["ignore", "ignore", "inherit"], env: { PATH: process.env.PATH ?? "", ...env } });
		child.on("error", reject);
		child.on("exit", (code) => resolve(code ?? -1));
	});
}

describe("#705 — real processes", () => {
	it("two processes, the manager's and the runner's code, append 500 records each over a torn tail: all 1000 are there", async () => {
		const file = journal(Buffer.concat([line(PLANNED), line(LAST).subarray(0, 17)]));
		const script = (url: string, fn: string, tag: string) =>
			`const m = await import(${JSON.stringify(url)}); for (let i = 0; i < 500; i++) m.${fn}(${JSON.stringify(file)}, { type: "ready", ts: i, match: "${tag}-" + i });`;
		const codes = await Promise.all([
			run(["--input-type=module", "-e", script(runtimeDist, "appendRecord", "manager")]),
			run(["--input-type=module", "-e", script(frameDist, "appendFramed", "runner")]),
		]);
		expect(codes).toEqual([0, 0]);
		const records = readRecords(file);
		const matches = records.flatMap((r) => (r.type === "ready" ? [r.match] : []));
		for (const tag of ["manager", "runner"]) {
			const mine = matches.filter((m) => m.startsWith(`${tag}-`));
			expect(mine, tag).toEqual(Array.from({ length: 500 }, (_, i) => `${tag}-${i}`));
		}
		expect(records[0]).toEqual(PLANNED);
		expect(records).toHaveLength(1001);
	}, 60_000);

	it.skipIf(process.platform === "win32")("the runner reads its planned record past a torn tail, ignores a torn stop, and stops on a sealed one", async () => {
		const dir = mkdtempSync(join(tmpdir(), "kiso-j705-run-"));
		const file = join(dir, "journal.jsonl");
		const planned = { ...PLANNED, command: `"${process.execPath}" -e "setTimeout(() => {}, 30000)"`, cwd: dir };
		// a stop_requested cut by a crash: not a request
		writeFileSync(file, Buffer.concat([line(planned), Buffer.from('{"type":"stop_requested","ts":3,"by":"pers')]));
		const done = run([RUNNER_JS, dir], { HOME: dir });
		const until = async (what: (rs: TaskRecord[]) => boolean, ms: number) => {
			for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 50))) if (what(readRecords(file))) return true;
			return false;
		};
		expect(await until((rs) => rs.some((r) => r.type === "command_started"), 10_000), "the runner found its planned record and started").toBe(true);
		await new Promise((r) => setTimeout(r, 800)); // three stop polls
		expect(readRecords(file).some((r) => r.type === "terminal"), "a torn stop is not a stop").toBe(false);
		appendRecord(file, { type: "stop_requested", ts: 4, by: "person" });
		expect(await until((rs) => rs.some((r) => r.type === "terminal"), 15_000), "the sealed stop is seen").toBe(true);
		expect(await done).toBe(0);
		expect(readRecords(file).map((r) => r.type)).toEqual(["planned", "runner_started", "command_started", "stop_requested", "terminal"]);
	}, 30_000);
});
