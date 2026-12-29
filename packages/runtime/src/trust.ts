/**
 * E3 — project-level capability is trusted by CONTENT DIGEST, not by
 * directory (ADR-0037). A cloned repo's .kiso runs code on this machine
 * (extensions load into the agent, mcp.json spawns servers, skills inject
 * prompt text), so a trust decision is a decision about THE FILES, and it
 * dies the moment the files change.
 *
 * projectArtifacts(cwd) discovers <cwd>/.kiso's four artifact kinds —
 * extensions (every entry below extensions/, symlinks included, since
 * #704), mcp.json, skills (every entry of a skill's folder) and config.json
 * (since 0.1.23, ADR-0045: the project config rides the trust package) —
 * and returns a manifest (one sha256 per entry) plus a BUNDLE digest:
 * sha256 over the sorted relative paths and their contents. Any change to
 * what can be loaded or read changes the bundle digest, which invalidates
 * every prior trust record. Code an extension imports from outside
 * .kiso/extensions is NOT covered (see projectArtifacts).
 *
 * The trust store (~/.kiso/trust.jsonl, KISO_HOME respected) is a simple
 * append-only memo of human verdicts: {root, digest, decision, ts} per
 * line, the LAST record matching (root, digest) wins. Its tolerance is
 * deliberately different from the session store: trust.jsonl is NOT an
 * event stream — a corrupt line means "no record" for that line (skip,
 * never throw), because a lost grant only re-asks the human and a lost
 * refusal also only re-asks; there is no trajectory to preserve.
 */

import { createHash } from "node:crypto";
import { closeSync, fchmodSync, fstatSync, mkdirSync, openSync, readFileSync, writeSync } from "node:fs";
import { lstat, readFile, readdir, readlink, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

export type TrustDecision = "granted" | "refused";

export interface TrustRecord {
	/** realpath of the trusted .kiso directory — the thing being trusted. */
	readonly root: string;
	/** bundle sha256 of the project's .kiso artifacts at decision time. */
	readonly digest: string;
	readonly decision: TrustDecision;
	/** ISO timestamp of the decision. */
	readonly ts: string;
}

export interface ProjectArtifact {
	/** path relative to the .kiso dir, e.g. "extensions/lint-rules.mjs";
	 *  a symlink's own entry reads "<path> -> <target>", a link back to a
	 *  folder above it "<path> -> (loop to <folder>)". */
	readonly path: string;
	readonly kind: "extension" | "mcp" | "skill" | "config";
	/** sha256 (hex) of this file's content — the listing shows a short prefix. */
	readonly digest: string;
}

export interface ProjectArtifacts {
	/** realpath of the .kiso directory — the trust record's root. */
	readonly root: string;
	/** every hashed entry, one per file, link or loop, in path order. */
	readonly files: readonly ProjectArtifact[];
	/** what the person is shown: the files that were always listed one by
	 *  one (extensions/*.mjs, mcp.json, config.json, skills/<n>/SKILL.md),
	 *  and everything else grouped — a folder below extensions/, the other
	 *  files at its top, the rest of one skill's folder — so a large
	 *  extension cannot flood the question. `digest` of a group is over its
	 *  members' paths and digests. */
	readonly listing: readonly ProjectArtifact[];
	/** bundle sha256 (hex) over the sorted paths + contents; "" when
	 *  `unchecked` is set. */
	readonly digest: string;
	/** Set when the files could not all be hashed (too many, too large, or
	 *  unreadable): the project is then NOT trusted, nothing in it loads,
	 *  no question is asked and no verdict is recorded. The words say why. */
	readonly unchecked?: string;
}

/** The bound on what one trust check reads (#704): past it the check
 *  fails CLOSED — never a partial digest. */
export const TRUST_LIMITS = { files: 2_000, bytes: 64 * 1024 * 1024 } as const;

/**
 * Discover <cwd>/.kiso's artifacts (ADR-0037 Amendment 2). What can be
 * loaded or read is a subset of what is hashed:
 *
 * - extensions/: when a top-level *.mjs exists (the loader imports exactly
 *   those), EVERY entry below extensions/ at any depth, because what an
 *   extension imports from its own folder (a helper, a node_modules) runs
 *   too;
 * - skills/<name>/: when its SKILL.md exists (read_skill serves nothing of
 *   a skill without one), EVERY entry below that folder, because read_skill
 *   serves any file in it;
 * - mcp.json and config.json.
 *
 * A symlink counts twice: its own entry (the link's text, since the loader
 * and read_skill resolve through it) and the content reached through it,
 * under the link's path — a file, or a whole folder, walked as if it were
 * there. A link back to a folder above it is recorded as a loop to that
 * folder and not entered. Past TRUST_LIMITS, or on a read error, the result
 * carries `unchecked` and no digest.
 *
 * NOT covered, by design: code an extension imports from OUTSIDE
 * .kiso/extensions (the project's own source, a node_modules above it, a
 * file a link inside resolves its own imports against). A digest cannot
 * cover that honestly without following every import; trusting the
 * project trusts what it imports from there as it stands.
 *
 * A project with none of the newly covered entries (no file below
 * extensions/ but top-level *.mjs, no file in a skill's folder but
 * SKILL.md, no symlink among them) keeps exactly the digest it had before.
 * Returns null when there is no .kiso dir or nothing to gate.
 */
export async function projectArtifacts(cwd: string): Promise<ProjectArtifacts | null> {
	const kisoDir = join(cwd, ".kiso");
	try {
		await stat(kisoDir);
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
		throw err;
	}
	const root = await realpath(kisoDir);
	// finding #10 (P1): when cwd IS the KISO_HOME parent (the user's home
	// directory), <cwd>/.kiso IS the user-level config directory itself —
	// trusting your own configuration is nonsense, and the mcp merge would
	// mirror the same file onto itself and loudly conflict. The home is
	// never a project (KISO_HOME override respected the same way); a
	// stale trust.jsonl grant for the home becomes inert — discovery
	// returns null and never queries it.
	const homeDir = kisoHome();
	let homeRoot: string | null = null;
	try {
		homeRoot = await realpath(homeDir);
	} catch {
		homeRoot = null; // no home dir yet — nothing to mirror
	}
	if (homeRoot !== null && root === homeRoot) return null;

	const walk = new Walk();
	try {
		const extensions = join(root, "extensions");
		if ((await readdirOrEmpty(extensions)).some((f) => f.endsWith(".mjs"))) await walk.folder(extensions, "extensions", []);
		await walk.file(join(root, "mcp.json"), "mcp.json");
		for (const dir of (await readdirOrEmpty(join(root, "skills"))).sort()) {
			const at = join(root, "skills", dir);
			if (!(await isFile(join(at, "SKILL.md")))) continue; // no SKILL.md: nothing of it is ever served
			await walk.entry(at, `skills/${dir}`, []);
		}
		// merge round B: the project's config.json is an artifact of the trust
		// package — trusting the package trusts its config, and a CHANGED
		// config is a changed digest (the trust decision re-evaluates).
		await walk.file(join(root, "config.json"), "config.json");
	} catch (err) {
		if (!(err instanceof Unchecked)) throw err;
		return { root, files: [], listing: [], digest: "", unchecked: err.message };
	}
	const entries = walk.entries;
	if (entries.length === 0) return null;

	entries.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
	const files = entries.map((e) => ({ path: e.shown, kind: kindOf(e.shown), digest: sha256(e.buf) }));
	return { root, files, listing: listingOf(entries, files), digest: bundleDigest(entries.map((e) => ({ path: e.key, buf: e.buf }))) };
}

/** One hashed entry. `key` is what the bundle digest hashes as the path:
 *  a file's own relative path (exactly as before #704), or that path plus
 *  a NUL and a tag for a link or a loop — a path never holds a NUL, so the
 *  two can never collide. */
interface Entry {
	readonly key: string;
	readonly shown: string;
	readonly buf: Buffer;
}

class Unchecked extends Error {}

class Walk {
	readonly entries: Entry[] = [];
	#bytes = 0;

	#push(e: Entry): void {
		this.entries.push(e);
		this.#bytes += e.buf.length;
		if (this.entries.length > TRUST_LIMITS.files) throw new Unchecked(`more than ${TRUST_LIMITS.files.toLocaleString("en-US")} files below extensions/ and skills/ — too many to check`);
		if (this.#bytes > TRUST_LIMITS.bytes) throw new Unchecked(`more than ${TRUST_LIMITS.bytes / (1024 * 1024)} MiB below extensions/ and skills/ — too much to check`);
	}

	/** A top-level file that is not walked (mcp.json, config.json): read
	 *  through a link exactly as before, absent is no entry. */
	async file(abs: string, rel: string): Promise<void> {
		let buf: Buffer;
		try {
			buf = await readFile(abs);
		} catch (err) {
			if (isMissing(err) || (err as NodeJS.ErrnoException).code === "EISDIR") return;
			throw new Unchecked(`cannot read ${rel}: ${(err as NodeJS.ErrnoException).code ?? (err as Error).message}`);
		}
		this.#push({ key: rel, shown: rel, buf });
	}

	/** One entry of a walked tree; a symlink records its text, then what it
	 *  reaches is walked under its own path. */
	async entry(abs: string, rel: string, above: readonly { readonly real: string; readonly rel: string }[]): Promise<void> {
		const lst = await this.#io(rel, () => lstat(abs));
		if (lst === null) return; // gone since the folder was read
		let st = lst;
		if (lst.isSymbolicLink()) {
			const text = await this.#io(rel, () => readlink(abs));
			if (text === null) return;
			this.#push({ key: `${rel}\0link`, shown: `${rel} -> ${text}`, buf: Buffer.from(text) });
			const reached = await this.#io(rel, () => stat(abs));
			if (reached === null) return; // a broken link reaches nothing; its text is recorded
			st = reached;
		}
		if (st.isFile()) {
			const buf = await this.#io(rel, () => readFile(abs));
			if (buf !== null) this.#push({ key: rel, shown: rel, buf });
		} else if (st.isDirectory()) {
			await this.folder(abs, rel, above);
		} else {
			this.#push({ key: `${rel}\0special`, shown: `${rel} (not a regular file)`, buf: Buffer.alloc(0) });
		}
	}

	async folder(abs: string, rel: string, above: readonly { readonly real: string; readonly rel: string }[]): Promise<void> {
		const real = await this.#io(rel, () => realpath(abs));
		if (real === null) return;
		const loop = above.find((a) => a.real === real);
		if (loop !== undefined) {
			this.#push({ key: `${rel}\0loop`, shown: `${rel} -> (loop to ${loop.rel})`, buf: Buffer.from(loop.rel) });
			return;
		}
		const names = await this.#io(rel, () => readdir(abs));
		if (names === null) return;
		const here = [...above, { real, rel }];
		for (const name of names.sort()) await this.entry(join(abs, name), `${rel}/${name}`, here);
	}

	/** A read inside the walk: what reaches nothing — gone in the meantime,
	 *  a link to nowhere, a link to itself, a path through a file — is null
	 *  (nothing loads or reads through it either; a link's text is already
	 *  recorded); any other failure fails the check closed. */
	async #io<T>(rel: string, op: () => Promise<T>): Promise<T | null> {
		try {
			return await op();
		} catch (err) {
			const code = (err as NodeJS.ErrnoException).code;
			if (code === "ENOENT" || code === "ELOOP" || code === "ENOTDIR") return null;
			throw new Unchecked(`cannot read ${rel}: ${(err as NodeJS.ErrnoException).code ?? (err as Error).message}`);
		}
	}
}

/** Is it there as a file (through a link)? */
async function isFile(abs: string): Promise<boolean> {
	try {
		return (await stat(abs)).isFile();
	} catch {
		return false;
	}
}

/** The rows the person is shown — see ProjectArtifacts.listing. */
function listingOf(entries: readonly Entry[], files: readonly ProjectArtifact[]): ProjectArtifact[] {
	const out: ProjectArtifact[] = [];
	const groups = new Map<string, { label: (n: number) => string; members: ProjectArtifact[]; at: number }>();
	const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? "" : "s"}`;
	entries.forEach((e, i) => {
		const f = files[i]!;
		const own = /^extensions\/[^/]+\.mjs$/.test(e.key) || e.key === "mcp.json" || e.key === "config.json" || /^skills\/[^/]+\/SKILL\.md$/.test(e.key);
		if (own) {
			out.push(f);
			return;
		}
		const ext = /^extensions\/([^/\0]+)\//.exec(e.key);
		const skill = /^skills\/([^/\0]+)/.exec(e.key);
		const [name, label] =
			ext !== null ? [`extensions/${ext[1]}/`, (n: number) => plural(n, "file")]
			: e.key.startsWith("extensions/") ? ["extensions/", (n: number) => `${n} other file${n === 1 ? "" : "s"}`]
			: [`skills/${skill![1]}/`, (n: number) => `${n} more file${n === 1 ? "" : "s"}`];
		let g = groups.get(name);
		if (g === undefined) {
			g = { label, members: [], at: out.length };
			groups.set(name, g);
			out.push(f); // a placeholder, replaced below
		}
		g.members.push(f);
	});
	for (const [name, g] of groups) {
		const h = createHash("sha256");
		for (const m of g.members) h.update(`${m.path}\n${m.digest}\n`);
		out[g.at] = { path: `${name}  ${g.label(g.members.length)}`, kind: g.members[0]!.kind, digest: h.digest("hex") };
	}
	return out;
}

function bundleDigest(entries: readonly { path: string; buf: Buffer }[]): string {
	const h = createHash("sha256");
	for (const e of entries) {
		h.update(e.path);
		h.update("\n");
		h.update(e.buf);
		h.update("\0");
	}
	return h.digest("hex");
}

function sha256(buf: Buffer): string {
	return createHash("sha256").update(buf).digest("hex");
}

function kindOf(path: string): ProjectArtifact["kind"] {
	if (path.startsWith("extensions/")) return "extension";
	if (path === "mcp.json") return "mcp";
	if (path === "config.json") return "config";
	return "skill";
}

async function readdirOrEmpty(dir: string): Promise<string[]> {
	try {
		return await readdir(dir);
	} catch (err) {
		if (isMissing(err)) return [];
		throw err;
	}
}

function isMissing(err: unknown): boolean {
	return (err as NodeJS.ErrnoException).code === "ENOENT" || (err as NodeJS.ErrnoException).code === "ENOTDIR";
}

/** finding #11: KISO_HOME is the ONE root — the store derives from it. */
export function kisoHome(): string {
	return process.env.KISO_HOME ?? join(homedir(), ".kiso");
}

function trustFile(): string {
	return join(kisoHome(), "trust.jsonl");
}

/**
 * The last record matching (root, digest) — append-only, last wins. A
 * corrupt line is skipped (trust is a memo, not an event stream — see the
 * module comment). Callers pass the realpath'd root from projectArtifacts.
 */
export function trustFor(root: string, digest: string): TrustRecord | null {
	if (digest === "") return null; // an unchecked project (#704) matches no record
	let text: string;
	try {
		text = readFileSync(trustFile(), "utf8");
	} catch {
		return null; // no trust file = no records
	}
	let found: TrustRecord | null = null;
	for (const line of text.split("\n")) {
		if (line.trim() === "") continue;
		let rec: unknown;
		try {
			rec = JSON.parse(line);
		} catch {
			continue; // corrupt line = no record
		}
		if (!isTrustRecord(rec)) continue;
		if (rec.root === root && rec.digest === digest) found = rec;
	}
	return found;
}

/** Append one verdict. The same (root, digest) may be re-recorded — the
 *  newest record wins on read. */
export function recordTrust(record: { root: string; digest: string; decision: TrustDecision; ts?: string }): void {
	if (record.digest === "") throw new Error("recordTrust: no digest — an unchecked project is never recorded");
	const home = kisoHome();
	// #706: the trust check can run before first-run makes the home, so this
	// may be the home's first creator — private, as first-run makes it. An
	// existing home keeps the mode its owner gave it.
	mkdirSync(home, { recursive: true, mode: 0o700 });
	const fd = openSync(join(home, "trust.jsonl"), "a", 0o600);
	try {
		// a trust.jsonl written by an older kiso carries the umask's mode:
		// tightened the next time a verdict is recorded
		if (process.platform !== "win32" && (fstatSync(fd).mode & 0o077) !== 0) fchmodSync(fd, 0o600);
		writeSync(fd, `${JSON.stringify({ root: record.root, digest: record.digest, decision: record.decision, ts: record.ts ?? new Date().toISOString() })}\n`);
	} finally {
		closeSync(fd);
	}
}

function isTrustRecord(v: unknown): v is TrustRecord {
	if (typeof v !== "object" || v === null) return false;
	const r = v as Partial<TrustRecord>;
	return typeof r.root === "string" && typeof r.digest === "string" && (r.decision === "granted" || r.decision === "refused") && typeof r.ts === "string";
}
