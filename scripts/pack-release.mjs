#!/usr/bin/env node
/**
 * Pack a release: every publishable package, into one empty folder outside the repository, with SHA256SUMS.
 *
 *   node scripts/pack-release.mjs <empty folder outside the repository>
 *
 * Build first, in this order: the root (`npm ci && npm run build`), then the Desktop app (`cd apps/desktop && npm ci &&
 * npm run build`), which is the only build of `@vincemakes/kiso-browser`. The browser's own prepack refuses a missing or
 * stale dist, so a tree without the Desktop build packs nothing. It refuses a tree with changes, a folder that is not
 * empty or lies inside the repository, a package at another version than the root's, and a count other than the list's.
 * It packs; it never publishes.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmdirSync, writeFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { publishablePackages } from "./publishable-packages.mjs";

const ROOT = resolve(new URL("..", import.meta.url).pathname);
const fail = (why) => {
	console.error(`[pack-release] ${why}`);
	process.exit(1);
};

const arg = process.argv[2];
if (arg === undefined) fail("usage: node scripts/pack-release.mjs <empty folder outside the repository>");
const out = resolve(arg);
if (existsSync(out) && readdirSync(out).length > 0) fail(`${out} is not empty`);
const created = !existsSync(out);
mkdirSync(out, { recursive: true });
const rel = relative(realpathSync(ROOT), realpathSync(out));
if (rel === "" || !rel.startsWith("..")) {
	if (created) rmdirSync(out);
	fail(`${out} is inside the repository`);
}
const changes = execFileSync("git", ["status", "--porcelain"], { cwd: ROOT, encoding: "utf8" });
if (changes.trim() !== "") fail(`the tree has changes:\n${changes}`);

const version = JSON.parse(readFileSync(resolve(ROOT, "package.json"), "utf8")).version;
const names = publishablePackages(ROOT);
if (names.length === 0) fail("the publishable list is empty: a failed read, not an empty workspace");
const sums = [];
for (const name of names) {
	// --json goes to stdout alone: the browser's prepack check writes on stderr
	const stdout = execFileSync("npm", ["pack", "--json", "-w", name, "--pack-destination", out], { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
	const [packed] = JSON.parse(stdout);
	if (packed?.name !== name || packed.version !== version) fail(`${name}: packed ${packed?.name}@${packed?.version}, expected ${name}@${version}`);
	const sha = createHash("sha256").update(readFileSync(resolve(out, packed.filename))).digest("hex");
	sums.push(`${sha}  ${packed.filename}`);
	console.log(`✓ ${packed.filename}: ${packed.entryCount} files, ${packed.size} bytes, shasum ${packed.shasum}`);
}
const tarballs = readdirSync(out).filter((f) => f.endsWith(".tgz"));
if (tarballs.length !== names.length) fail(`${tarballs.length} tarballs in ${out}, ${names.length} packages in the list`);
writeFileSync(resolve(out, "SHA256SUMS"), `${sums.sort((a, b) => a.slice(66).localeCompare(b.slice(66))).join("\n")}\n`);
console.log(`[pack-release] ${names.length} tarballs at ${version} in ${out}, with SHA256SUMS`);
