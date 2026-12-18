// A single write may store only part of a buffer: a picture, and its copy in a fork, is written whole before it is named.
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("node:fs", async (original) => {
	const fs = await original<typeof import("node:fs")>();
	// every single write of a buffer stops after one byte
	return { ...fs, writeSync: (fd: number, data: unknown, ...rest: never[]) => (typeof data === "string" ? fs.writeSync(fd, data, ...rest) : fs.writeSync(fd, data as Uint8Array, 0, 1)) };
});

const { keepPictures, picturesOf, picturePath } = await import("../src/pictures.js");
const { forkSession } = await import("../src/fork.js");

describe("a short write", () => {
	it("still leaves the whole picture, in the session and in its fork", () => {
		const root = mkdtempSync(join(tmpdir(), "kiso-short-"));
		const bytes = Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.alloc(4096, 7)]);
		const result = keepPictures(root, "s", "shot", { content: "", isError: false, pictures: [{ bytes }] } as never, "m", undefined);
		const tag = picturesOf(result)[0]!;
		expect(readFileSync(picturePath(root, "s", tag)).equals(bytes)).toBe(true);
		const lines = [{ type: "tool_result", seq: 0, callId: "c", content: result.content, isError: false, tags: result.tags }, { type: "terminal", seq: 1, outcome: { kind: "completed" } }];
		writeFileSync(join(root, "s.jsonl"), lines.map((event) => `${JSON.stringify({ runId: "r", ts: 1, event })}\n`).join(""));
		const { id } = forkSession(root, "s");
		expect(readdirSync(join(root, `${id}.files`))).toHaveLength(1);
		expect(readFileSync(picturePath(root, id, tag)).equals(bytes)).toBe(true);
		expect(readFileSync(join(root, `${id}.jsonl`), "utf8")).toBe(readFileSync(join(root, "s.jsonl"), "utf8"));
	});
});
