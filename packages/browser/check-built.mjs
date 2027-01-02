#!/usr/bin/env node
/**
 * `prepack`: this package is built by apps/desktop's build (ADR-0075), not the root build. A pack or a publish from a tree where that
 * build did not run would ship a manifest with no code, or a dist older than its source; so both are refused here, before npm packs.
 * It says what it found on stderr only: a pack with --json has its stdout read as JSON (scripts/pack-check.mjs).
 * Each src/X.ts must have dist/X.js and dist/X.d.ts no older than it, and dist/ must hold no module whose source is gone.
 */
import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const here = new URL(".", import.meta.url).pathname;
const src = join(here, "src");
const dist = join(here, "dist");
const problems = [];
const sources = readdirSync(src).filter((f) => f.endsWith(".ts") && !f.endsWith(".d.ts")).map((f) => f.slice(0, -3));
if (sources.length === 0) problems.push("src/ has no modules: a failed read");
if (!existsSync(dist)) problems.push("there is no dist/");
else {
	for (const name of sources) {
		const at = statSync(join(src, `${name}.ts`)).mtimeMs;
		for (const out of [`${name}.js`, `${name}.d.ts`]) {
			const file = join(dist, out);
			if (!existsSync(file)) problems.push(`dist/${out} is missing`);
			else if (statSync(file).mtimeMs < at) problems.push(`dist/${out} is older than src/${name}.ts`);
		}
	}
	for (const out of readdirSync(dist).filter((f) => f.endsWith(".js"))) if (!sources.includes(out.slice(0, -3))) problems.push(`dist/${out} has no source`);
}
if (problems.length > 0) {
	console.error(`[kiso-browser] not packed: build it first (cd apps/desktop && npm ci && npm run build)\n  ${problems.join("\n  ")}`);
	process.exit(1);
}
console.error(`[kiso-browser] dist/ is built from all ${sources.length} modules of src/`);
