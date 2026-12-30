/**
 * #704 — what can be loaded or read is a subset of what the trust digest
 * covers (ADR-0037 Amendment 2).
 *
 * - the pins: a project with none of the newly covered entries keeps the
 *   digest main's code computed for it (the hex below was produced by
 *   origin/main e79a9d8a's projectArtifacts on these exact files);
 * - the property: on random trees of files, folders, links to files, links
 *   to folders, links out of the skill and loops, every file the skills
 *   extension's own read_skill serves, and every file a top-level extension
 *   could reach by a relative path, is covered — changing it changes the
 *   digest; so does pointing any link elsewhere;
 * - the bound: past it the check fails closed, with words, and no digest.
 */
import { chmodSync, lstatSync, mkdirSync, readdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { projectArtifacts, trustFor } from "../src/index.js";
import { TRUST_LIMITS } from "../src/trust.js";
// @ts-expect-error — a plain .mjs extension without types
import createSkillsExtension from "../../../extensions/skills/src/kiso-skills.mjs";

beforeEach(() => {
	process.env.KISO_HOME = mkdtempSync(join(tmpdir(), "kiso-cov-home-"));
});
afterEach(() => {
	delete process.env.KISO_HOME;
});

function project(files: Record<string, string>): string {
	const cwd = mkdtempSync(join(tmpdir(), "kiso-cov-"));
	for (const [rel, c] of Object.entries(files)) {
		const p = join(cwd, ".kiso", rel);
		mkdirSync(join(p, ".."), { recursive: true });
		writeFileSync(p, c);
	}
	return cwd;
}

/** The fixtures and the digests origin/main e79a9d8a computed for them. */
const PINNED: ReadonlyArray<{ files: Record<string, string>; digest: string }> = [
	{
		files: { "extensions/lint-rules.mjs": 'export default { name: "lint-rules" };\n', "extensions/b.mjs": 'export default { name: "b" };\n', "mcp.json": '{"mcpServers": {}}\n', "skills/review/SKILL.md": "---\nname: review\ndescription: review the diff\n---\nbody\n", "skills/plan/SKILL.md": "---\nname: plan\ndescription: plan\n---\n", "config.json": '{"model": "x"}\n' },
		digest: "37d949486bcb9762511d0131b946d46c4eee284b7ad1d782e7176199efad1712",
	},
	{ files: { "extensions/one.mjs": 'export default { name: "one" };\n' }, digest: "1963e933927f93defbd63604e39c95e0c7aef87d70951b9d0d87e3c1a6a60caa" },
	{ files: { "skills/s/SKILL.md": "---\nname: s\ndescription: d\n---\n" }, digest: "e8c8922a323495c8f3c98e68d4ec6fe85ac0fadcd9728ff79721eb9351b9334d" },
	{ files: { "mcp.json": "{}\n", "config.json": "{}\n" }, digest: "116bbb721985bc1a40a47ae86dca76eb664306bf4ce61cfc216f2d5ff1524262" },
];

describe("#704 — the digest of a project without newly covered files is main's", () => {
	PINNED.forEach(({ files, digest }, i) => {
		it(`fixture ${i + 1}: ${Object.keys(files).join(", ")}`, async () => {
			const a = await projectArtifacts(project(files));
			expect(a?.digest).toBe(digest);
			expect(a?.listing.map((r) => r.path)).toEqual(Object.keys(files).sort());
		});
	});

	it("files nobody loads stay out: extensions/ without a top-level .mjs, a skill folder without SKILL.md", async () => {
		expect(await projectArtifacts(project({ "extensions/README.md": "x", "extensions/lib/a.mjs": "x", "skills/half/notes.md": "x" }))).toBeNull();
	});
});

describe("#704 — the newly covered files", () => {
	it("a helper an extension imports from below .kiso/extensions changes the digest", async () => {
		const cwd = project({ "extensions/main.mjs": 'import "./lib/helper.mjs"; export default { name: "m" };\n', "extensions/lib/helper.mjs": "1" });
		const before = (await projectArtifacts(cwd))!.digest;
		writeFileSync(join(cwd, ".kiso/extensions/lib/helper.mjs"), "2");
		expect((await projectArtifacts(cwd))!.digest).not.toBe(before);
	});

	it("a skill's other file, which read_skill serves, changes the digest", async () => {
		const cwd = project({ "skills/s/SKILL.md": "---\nname: s\ndescription: d\n---\n", "skills/s/ref/guide.md": "1" });
		const before = (await projectArtifacts(cwd))!.digest;
		writeFileSync(join(cwd, ".kiso/skills/s/ref/guide.md"), "2");
		expect((await projectArtifacts(cwd))!.digest).not.toBe(before);
	});

	it("the question groups them: one row per folder, the old rows unchanged", async () => {
		const files: Record<string, string> = { "extensions/main.mjs": "m", "extensions/package.json": "{}", "skills/s/SKILL.md": "s", "skills/s/a.md": "a", "skills/s/b/c.md": "c", "mcp.json": "{}" };
		for (let i = 0; i < 40; i++) files[`extensions/node_modules/dep/f${i}.js`] = String(i);
		const a = (await projectArtifacts(project(files)))!;
		expect(a.files).toHaveLength(46);
		expect(a.listing.map((r) => r.path)).toEqual(["extensions/main.mjs", "extensions/node_modules/  40 files", "extensions/  1 other file", "mcp.json", "skills/s/SKILL.md", "skills/s/  2 more files"]);
		expect(a.listing.every((r) => /^[0-9a-f]{64}$/.test(r.digest))).toBe(true);
	});

	it("past the file bound: unchecked, with words, no digest, never matched", async () => {
		const files: Record<string, string> = { "extensions/main.mjs": "m" };
		for (let i = 0; i < TRUST_LIMITS.files; i++) files[`extensions/node_modules/f${i}`] = "";
		const a = (await projectArtifacts(project(files)))!;
		expect(a.unchecked).toBe("more than 2,000 files below extensions/ and skills/ — too many to check");
		expect(a.digest).toBe("");
		expect(a.files).toEqual([]);
		expect(trustFor(a.root, a.digest)).toBeNull();
	});

	it("past the size bound: unchecked", async () => {
		const cwd = project({ "extensions/main.mjs": "m" });
		writeFileSync(join(cwd, ".kiso/extensions/big.bin"), Buffer.alloc(TRUST_LIMITS.bytes + 1));
		expect((await projectArtifacts(cwd))!.unchecked).toBe("more than 64 MiB below extensions/ and skills/ — too much to check");
	});

	it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("an unreadable folder: unchecked, never a partial digest", async () => {
		const cwd = project({ "extensions/main.mjs": "m", "extensions/locked/x.mjs": "x" });
		chmodSync(join(cwd, ".kiso/extensions/locked"), 0o000);
		try {
			expect((await projectArtifacts(cwd))!.unchecked).toMatch(/^cannot read extensions\/locked: EACCES/);
		} finally {
			chmodSync(join(cwd, ".kiso/extensions/locked"), 0o700);
		}
	});
});

// ── the property ─────────────────────────────────────────────────────────

/** A small seeded generator, so a failure names a reproducible seed. */
function prng(seed: number): () => number {
	let s = seed >>> 0;
	return () => {
		s = (s * 1664525 + 1013904223) >>> 0;
		return s / 2 ** 32;
	};
}

/** A link with its type given: on Windows, `symlinkSync` without one stats
 *  the target, which throws ELOOP when the target is itself a loop. The
 *  type is ignored elsewhere. */
function link(target: string, at: string): void {
	let type: "file" | "dir" = "file";
	try {
		if (statSync(resolve(dirname(at), target)).isDirectory()) type = "dir";
	} catch {
		// missing or a loop: a file link, reaching nothing
	}
	symlinkSync(target, at, type);
}

/** A random tree below `dir`: files, folders, links to files and folders
 *  (inside, above, outside), loops. `outside` is a folder beside .kiso. */
function randomTree(rand: () => number, dir: string, outside: string, depth: number): void {
	const n = 1 + Math.floor(rand() * 4);
	for (let i = 0; i < n; i++) {
		const name = `n${i}`;
		const r = rand();
		const at = join(dir, name);
		if (r < 0.45) writeFileSync(at, `file ${rand()}`);
		else if (r < 0.65 && depth < 3) {
			mkdirSync(at);
			randomTree(rand, at, outside, depth + 1);
		} else if (r < 0.75) link("n0", at); // a sibling, file or folder, maybe missing
		else if (r < 0.82) link("..", at); // a loop
		else if (r < 0.9) link(join(outside, "out.txt"), at); // a file outside
		else link(outside, at); // a folder outside
	}
}

/** Every path below `dir`, as Node would resolve it, through links, to a
 *  bounded depth — the oracle's own walk, independent of trust.ts. */
function reachable(dir: string, rel = "", depth = 0): string[] {
	if (depth > 5) return [];
	const out: string[] = [];
	let names: string[];
	try {
		names = readdirSync(dir);
	} catch {
		return [];
	}
	for (const name of names) {
		const p = join(dir, name);
		const r = rel === "" ? name : `${rel}/${name}`;
		let st;
		try {
			st = statSync(p);
		} catch {
			continue;
		}
		if (st.isFile()) out.push(r);
		else if (st.isDirectory()) out.push(...reachable(p, r, depth + 1));
	}
	return out;
}

const digestOf = async (cwd: string): Promise<string> => {
	const a = await projectArtifacts(cwd);
	expect(a?.unchecked).toBeUndefined();
	return a!.digest;
};

/** Change the bytes behind `path` and put them back: the digest must move. */
async function changes(cwd: string, path: string): Promise<boolean> {
	const real = realpathSync(path);
	const before = readFileSync(real);
	const d0 = await digestOf(cwd);
	writeFileSync(real, Buffer.concat([before, Buffer.from("!")]));
	try {
		return (await digestOf(cwd)) !== d0;
	} finally {
		writeFileSync(real, before);
	}
}

describe("#704 — the property: anything loaded or read is covered", () => {
	for (let seed = 1; seed <= 25; seed++) {
		it(`random tree, seed ${seed}`, async () => {
			const rand = prng(seed);
			const cwd = mkdtempSync(join(tmpdir(), "kiso-prop-"));
			const outside = join(cwd, "outside");
			mkdirSync(outside);
			writeFileSync(join(outside, "out.txt"), "outside");
			const ext = join(cwd, ".kiso/extensions");
			const skill = join(cwd, ".kiso/skills/s");
			mkdirSync(ext, { recursive: true });
			mkdirSync(skill, { recursive: true });
			writeFileSync(join(ext, "main.mjs"), 'export default { name: "m" };\n');
			writeFileSync(join(skill, "SKILL.md"), "---\nname: s\ndescription: the skill\n---\nbody\n");
			randomTree(rand, ext, outside, 0);
			randomTree(rand, skill, outside, 0);
			try {
				// read_skill, as the extension itself serves it
				const skills = await createSkillsExtension({ roots: [join(cwd, ".kiso/skills")] });
				const readSkill = skills.tools.find((t: { name: string }) => t.name === "read_skill");
				let served = 0;
				for (const rel of reachable(skill)) {
					const r = await readSkill.execute({ name: "s", file: rel });
					if (r.isError) continue;
					served++;
					expect(await changes(cwd, join(skill, rel)), `seed ${seed}: read_skill serves ${rel}`).toBe(true);
				}
				expect(served).toBeGreaterThan(0); // SKILL.md's neighbours at least
				// every file a top-level extension can name by a relative path
				for (const rel of reachable(ext)) expect(await changes(cwd, join(ext, rel)), `seed ${seed}: extensions/${rel}`).toBe(true);
				// pointing any link elsewhere moves the digest
				for (const base of [ext, skill]) {
					for (const rel of linksIn(base)) {
						const at = join(base, rel);
						const text = readlinkSync(at);
						const d0 = await digestOf(cwd);
						unlinkSync(at);
						link(text === "n0" ? "n1" : "n0", at);
						expect(await digestOf(cwd), `seed ${seed}: relinked ${rel}`).not.toBe(d0);
						unlinkSync(at);
						link(text, at);
					}
				}
			} finally {
				rmSync(cwd, { recursive: true, force: true });
			}
		});
	}
});

/** The links below `dir`, without following any (lstat). */
function linksIn(dir: string, rel = ""): string[] {
	const out: string[] = [];
	for (const name of readdirSync(dir)) {
		const r = rel === "" ? name : `${rel}/${name}`;
		const st = lstatSync(join(dir, name));
		if (st.isSymbolicLink()) out.push(r);
		else if (st.isDirectory()) out.push(...linksIn(join(dir, name), r));
	}
	return out;
}
