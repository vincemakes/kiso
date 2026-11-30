/**
 * Finding #35 (E2, 2026-11-30): the extraction answer was fragile JSON. On
 * E2's paid run, 5 of 23 answers did not parse, and 2 of 20 ranges committed
 * empty after the retry. The model echoed two formats from its own input:
 * `#97680` (the serializer's `#seq` lines) into `evidence`, and bare record ids
 * such as `-1:10172` or `60868:72004#2` into `supersedes` / `evidence`. The
 * fixtures are those five real answers, unedited apart from a final newline.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { Event } from "@vincemakes/kiso-core";
import { admitBatch, EXTRACTOR_SYSTEM, extractionPrompt, parseCandidates } from "../src/records-extract.js";

const DIR = fileURLToPath(new URL("./fixtures/extraction-outputs/", import.meta.url));
const answers = readdirSync(DIR).filter((f) => f.endsWith(".txt")).map((f) => ({ name: f, text: readFileSync(join(DIR, f), "utf8") }));

describe("#35: the five real unparseable answers parse", () => {
	it("all five fixtures are present", () => expect(answers).toHaveLength(5));
	for (const { name, text } of answers) {
		it(name, () => {
			const items = parseCandidates(text);
			expect(items, "parsed").not.toBeNull();
			expect(items!.length).toBe(text.match(/"kind"/g)!.length);
			for (const item of items! as Record<string, unknown>[]) {
				for (const e of (item.evidence as unknown[]) ?? []) expect(typeof e === "number" || typeof e === "string").toBe(true);
				for (const s of (item.supersedes as unknown[]) ?? []) expect(typeof s).toBe("string");
			}
		});
	}
	it("a #-prefixed evidence number reads as the number", () => {
		expect(parseCandidates('[{"kind":"constraint","text":"t","authority":"model","evidence":[#12, #34]}]')).toEqual([{ kind: "constraint", text: "t", authority: "model", evidence: [12, 34] }]);
	});
	it("the repair touches only evidence and supersedes arrays, never text", () => {
		const items = parseCandidates('[{"kind":"decision","text":"see [#12] and -1:3","authority":"model","evidence":[#12],"supersedes":[-1:3]}]') as Record<string, unknown>[];
		expect(items[0]).toEqual({ kind: "decision", text: "see [#12] and -1:3", authority: "model", evidence: [12], supersedes: ["-1:3"] });
	});
	it("not an array, or cut off, is still null", () => {
		expect(parseCandidates("not json")).toBeNull();
		expect(parseCandidates('[{"kind": "constraint", "te')).toBeNull();
	});
});

describe("#35: the formats the model echoes are made safe at the source", () => {
	it("record ids read as words, not numbers", () => {
		const events = [{ seq: 0, type: "user_input", content: "hi" }, { seq: 1, type: "text_delta", text: "ok" }] as unknown as Event[];
		const { records } = admitBatch(events, "session/s", -1, 1, [{ kind: "decision", text: "decided: x", authority: "model", evidence: [1] }]);
		expect(records[0]!.id).toMatch(/^r[a-z0-9]+$/);
		expect(extractionPrompt(records, "#1 [assistant] ok")).toContain(`${records[0]!.id}: decision`);
	});
	it("the instruction asks for plain integers in evidence and quoted ids in supersedes", () => {
		expect(EXTRACTOR_SYSTEM).toMatch(/plain (whole )?numbers?, without the #/i);
		expect(EXTRACTOR_SYSTEM).toMatch(/supersedes[^\n]*quoted/i);
	});
});
