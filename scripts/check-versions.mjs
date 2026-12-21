#!/usr/bin/env node
/**
 * TUI2-R2pre ⑤ (audit #1): the tree states ONE version.
 *
 * The release discipline is a lockstep — every published package moves
 * together — but nothing enforced it, and the tree had drifted into
 * FIVE mutually inconsistent claims at once: fourteen workspace
 * manifests at 0.9.0, the root manifest at 0.1.0, the root's own
 * @vincemakes/* devDependencies pinned at 0.1.0 (unsatisfiable from the
 * workspace, so npm resolved them from the registry — the lockfile still
 * shows a kiso-core-0.1.34.tgz), and both README banners at v0.2.0.
 *
 * Three rules, and the version is whatever the workspace packages agree
 * on (they are the published artifacts — the root and the READMEs are
 * downstream of them, so a disagreement there is theirs to fix):
 *   1. all the manifests carry the same "version";
 *   2. every @vincemakes/* dependency, devDependency and peerDependency
 *      pin equals it EXACTLY — no range, no caret;
 *   3. README.md and README.zh.md name it on the banner line.
 *
 * One manifest is outside the lockstep: apps/desktop, the Mac app, has a
 * version of its own (owner, 2026-12-17). It is not published to npm, is no
 * workspace of the root, and a release of the agent does not bump it; here
 * it only has to be a valid version. Rule 2 holds for its pins, with one
 * more way to meet it: being no workspace, it may link this tree's own copy
 * ("file:../../packages/…"), whose manifest must then be that package's, at
 * the lockstep version. An exact pin would fetch the published copy instead.
 *
 * The manifest set comes from the root "workspaces" globs plus the root
 * itself, which is what makes it exact: the bench fixtures carry their
 * own package.json (one of them a deliberate "0.3.1" as test data) and
 * are not workspaces, so a directory walk would have to special-case
 * them and this does not.
 *
 * Zero dependencies: this must run in CI before any install step.
 */

import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join } from "node:path";

const ROOT = process.cwd();
const PIN_KINDS = ["dependencies", "devDependencies", "peerDependencies"];
// The version banner: the FIRST line in the README's head that names a
// `vX.Y.Z`. It was pinned to line 6 (the ASCII logo block's third row) until
// the 2026-09-09 header redesign replaced the block with a hero image and a
// meta line; a head with no version line at all is still a failure, never a
// silent pass.
const README_HEAD = 12; // lines searched, 1-based

/** The manifests with a version of their own. */
const OWN = new Set(["apps/desktop/package.json"]);
const VALID = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-[0-9A-Za-z.-]+)?$/;

/** The app's link to a package of this tree: the folder it names holds that package, at that version. */
const linked = (rel, dep, range, version) => {
	if (!OWN.has(rel) || !/^file:\.\.\/\.\.\/packages\/[a-z0-9-]+$/.test(range)) return false;
	const at = join(ROOT, rel, "..", range.slice("file:".length), "package.json");
	return existsSync(at) && read(at).name === dep && read(at).version === version;
};

const read = (p) => JSON.parse(readFileSync(p, "utf8"));

/** The workspace manifests, from the root's own globs (`dir/*` only —
 *  the shape this repo uses). */
function manifestPaths() {
	const rootPkg = read(join(ROOT, "package.json"));
	const out = [{ rel: "package.json", pkg: rootPkg }];
	for (const glob of rootPkg.workspaces ?? []) {
		const dir = glob.endsWith("/*") ? glob.slice(0, -2) : glob;
		const base = join(ROOT, dir);
		if (!existsSync(base)) continue;
		for (const entry of readdirSync(base, { withFileTypes: true })) {
			if (!entry.isDirectory()) continue;
			const rel = `${dir}/${entry.name}/package.json`;
			if (!existsSync(join(ROOT, rel))) continue;
			out.push({ rel, pkg: read(join(ROOT, rel)) });
		}
	}
	return out;
}

const manifests = manifestPaths();
const own = manifests.filter(({ rel }) => OWN.has(rel));
const problems = [];

// the version the WORKSPACE packages agree on — the published artifacts
// are the source of truth; the root manifest and the READMEs follow.
const tally = new Map();
for (const { rel, pkg } of manifests) {
	if (rel === "package.json" || OWN.has(rel)) continue;
	tally.set(pkg.version, (tally.get(pkg.version) ?? 0) + 1);
}
const expected = [...tally.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
if (expected === undefined) {
	console.error("[check-versions] FAIL: no workspace manifests found");
	process.exit(1);
}

// 1. one version across all manifests
for (const { rel, pkg } of manifests) {
	if (OWN.has(rel)) {
		if (!VALID.test(pkg.version ?? "")) problems.push(`${rel}: version "${pkg.version}" is not a version`);
	} else if (pkg.version !== expected) {
		problems.push(`${rel}: version "${pkg.version}" — the lockstep is "${expected}"`);
	}
}

// 2. every in-tree pin is that version, exactly
for (const { rel, pkg } of manifests) {
	for (const kind of PIN_KINDS) {
		for (const [dep, range] of Object.entries(pkg[kind] ?? {})) {
			if (!dep.startsWith("@vincemakes/")) continue;
			if (range !== expected && !linked(rel, dep, range, expected)) {
				problems.push(`${rel}: ${kind}["${dep}"] pinned "${range}" — the lockstep is "${expected}" (exact, no range)`);
			}
		}
	}
}

// 3. both README banners name it — the first version line in the head
for (const file of ["README.md", "README.zh.md"]) {
	const lines = readFileSync(join(ROOT, file), "utf8").split("\n").slice(0, README_HEAD);
	let found = null;
	for (const [i, line] of lines.entries()) {
		const m = /\bv(\d+\.\d+\.\d+)\b/.exec(line);
		if (m !== null) {
			found = { at: i + 1, version: m[1] };
			break;
		}
	}
	if (found === null) {
		problems.push(`${file}: no version banner in the first ${README_HEAD} lines`);
	} else if (found.version !== expected) {
		problems.push(`${file}:${found.at}: banner says "v${found.version}" — the lockstep is "${expected}"`);
	}
}
if (problems.length > 0) {
	console.error("[check-versions] FAIL:");
	for (const p of problems) console.error(`  ${p}`);
	process.exit(1);
}
console.log(`[check-versions] OK — ${manifests.length - own.length} manifests, every @vincemakes/* pin, and both README banners at ${expected}${own.map(({ rel, pkg }) => `; ${rel} at its own ${pkg.version}`).join("")}`);
