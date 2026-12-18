// ADR-0025 Amendment 2 of the runtime: read_file returns a picture as one, decided by the first bytes.
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readFileTool } from "../src/index.js";

const CTX = { signal: { aborted: false, addEventListener: () => {}, removeEventListener: () => {} } };
const PNG = Buffer.from("89504e470d0a1a0a00", "hex");

const dir = mkdtempSync(join(tmpdir(), "kiso-rp-"));
const read = (name: string, bytes: Buffer | string, opts: Record<string, unknown> = {}) => {
	writeFileSync(join(dir, name), bytes);
	return readFileTool({ workspaceRoot: dir, ...opts }).execute({ path: name }, CTX) as Promise<{ content: string; isError: boolean; pictures?: { bytes: Buffer }[]; requiresSight?: boolean }>;
};

describe("read_file on a picture", () => {
	it("takes PNG, JPEG, GIF and WebP by their first bytes, whatever the name", async () => {
		const heads = [PNG, Buffer.from("ffd8ffe000", "hex"), Buffer.from("GIF89a.."), Buffer.from("RIFF\0\0\0\0WEBPVP8 ")];
		for (const [i, bytes] of heads.entries()) {
			const r = await read(`p${i}.txt`, bytes);
			expect(r).toMatchObject({ isError: false, requiresSight: true, content: `p${i}.txt is a picture.` });
			expect(r.pictures![0]!.bytes.equals(bytes)).toBe(true);
		}
	});

	it("leaves text as text, a file named .png and an SVG included", async () => {
		for (const [name, body] of [["t.png", "not a picture"], ["v.svg", "<svg/>"]] as const) {
			const r = await read(name, body);
			expect(r.pictures).toBeUndefined();
			expect(r.content).toContain(body);
		}
	});

	it("refuses one over 5 MB, and a protected one", async () => {
		const big = await read("big.png", Buffer.concat([PNG, Buffer.alloc(5 * 1024 * 1024)]));
		expect(big).toMatchObject({ isError: true });
		expect(big.content).toContain("a picture over");
		const guarded = await read("id.png", PNG, { protectedFiles: [join(dir, "id.png")] });
		expect(guarded.isError).toBe(true);
		expect(guarded.pictures).toBeUndefined();
	});
});
