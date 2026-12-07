/**
 * ADR-0063 M0.5 — the reachability gate (M0.5 spec § 5). Historical
 * retrieval must not move a request byte. The wire fixture and the rent
 * ratchet sample requests; this gate proves the stronger statement: no
 * shipped source imports effective history or retrieval, so no run, no
 * request and no tool table can reach them. The only importer allowed is
 * retrieval itself (of effective history). M1 (the recall tool) changed
 * this list, with its own tool-schema gates (the rent snapshot).
 */

import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const INTERNAL = /["'][^"']*\/(effective-history|history-search)(\.js)?["']/;
// ADR-0064 § 6: the neutral provenance check reads the human-authored
// surface. It is reached only through the `./evidence` subpath, whose one
// importer is kiso-actor (packages/actor/tests/actor-reach.test.ts).
// ADR-0063 M2b: the records serializer reads effective history. It runs only
// when `contextPolicy.records.enabled` (default off; the m2b wiring test pins
// that off makes no extraction call and changes no request byte), and its
// request is a side call of its own, never a run's request.
// ADR-0063 M1: the public recall tool wraps retrieval; it is registered only
// when a host sets `AgentDefinition.recall` (the coding hosts do), and its
// one request surface is its tool spec (the rent snapshot's tool:recall).
// Cross-session History v1: project-history.ts reads other sessions' effective
// history for recall alone; it is reached only through recall.ts, and its request
// surface is recall's project spec, registered only with `recall: { project: true }`.
const ALLOWED = new Set(["packages/runtime/src/history-search.ts", "packages/runtime/src/provenance.ts", "packages/runtime/src/records-extract.ts", "packages/runtime/src/recall.ts", "packages/runtime/src/project-history.ts"]);

function sources(dir: string): string[] {
	return readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
		const p = join(dir, d.name);
		if (d.isDirectory()) return d.name === "node_modules" || d.name === "dist" ? [] : sources(p);
		return /\.(ts|tsx|mts|js|mjs)$/.test(d.name) ? [p] : [];
	});
}

/** Repo-relative, always with forward slashes: `relative` uses backslashes on Windows. */
const repoPath = (f: string) => relative(ROOT, f).split(sep).join("/");

/** Every shipped source file, repo-relative. */
function shipped(): string[] {
	const srcDirs = ["packages", "apps", "extensions"].flatMap((tier) =>
		readdirSync(join(ROOT, tier), { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => join(ROOT, tier, d.name, "src")),
	);
	return srcDirs.flatMap((d) => {
		try {
			return sources(d);
		} catch {
			return [];
		}
	});
}

describe("M0.5 reachability", () => {
	it("no shipped source imports effective history or retrieval", () => {
		const importers = shipped()
			.filter((f) => INTERNAL.test(readFileSync(f, "utf8")))
			.map(repoPath)
			.filter((f) => !ALLOWED.has(f));
		expect(importers).toEqual([]);
	});

	it("every allow-list entry is a walked file, in the same spelling (a vanished entry allows nothing)", () => {
		const walked = new Set(shipped().map(repoPath));
		for (const allowed of ALLOWED) expect(walked.has(allowed)).toBe(true);
	});

	it("the gate sees an import when there is one", () => {
		expect(INTERNAL.test('import { searchHistory } from "./history-search.js";')).toBe(true);
		expect(INTERNAL.test('export * from "./effective-history.js";')).toBe(true);
		expect(INTERNAL.test('import { x } from "./history.js";')).toBe(false);
	});
});
