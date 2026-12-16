// A picture kept beside the log is shown to the person at the same kind of `log:` address as an inline one.
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { artifactsOf, LogImages } from "../apps/web/src/main/artifacts.js";

const sha = "c".repeat(64);
const event = { type: "tool_result" as const, seq: 3, callId: "c1", isError: false, content: `[picture ${sha.slice(0, 12)}: image/png, 1 KB]`, tags: [`picture:${sha}:image/png:4:4784`] };

describe("a picture beside the log", () => {
	it("is listed as an artifact and served from the session's folder", () => {
		const dir = mkdtempSync(join(tmpdir(), "kiso-wp-"));
		mkdirSync(join(dir, "w.files"));
		writeFileSync(join(dir, "w.files", `${sha}.png`), "png!");
		writeFileSync(join(dir, "w.jsonl"), `${JSON.stringify({ runId: "r", ts: 1, event })}\n`);
		const [ref] = artifactsOf(event, "w", { name: "read_file", input: {}, startedAt: null }, dir, dir);
		expect(ref).toMatchObject({ kind: "image", uri: "log:3/p0", mediaType: "image/png", name: "read_file-3.png" });
		expect(new LogImages(dir).block("w", 3, "p0")).toEqual({ type: "image/png", bytes: Buffer.from("png!") });
		expect(new LogImages(dir).block("w", 3, "p1")).toBeNull();
	});
});
