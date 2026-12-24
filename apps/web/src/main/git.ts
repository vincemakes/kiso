import { execFile } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { canonicalPath } from "@vincemakes/kiso-code/config";
import { isProtected, Refusal, SECRET, secret } from "./files.js";
import type { DiffReply, GitFile, GitReply } from "../shared/git.js";

/**
 * The rail's and the Workbench's Changes from git, and the one write it can make on the person's word: commit the files they ticked, push the branch
 * and open a pull request with `gh`. Reads are bounded (a timeout each, nothing on a folder outside git); the writes run only
 * from the dialog's confirm (POST), never by themselves, and refuse what they cannot do in words.
 */

const run = (cwd: string, cmd: string, args: readonly string[], timeout = 3000): Promise<string> =>
	new Promise((resolve, reject) =>
		execFile(cmd, [...args], { cwd, timeout, maxBuffer: 1 << 23, env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GH_PROMPT_DISABLED: "1" } }, (err, out, errOut) => (err === null || (err.code === 1 && args.includes("--no-index")) ? resolve(out) : reject(new Error((errOut || err.message).trim())))),
	);
export const tryRun = (cwd: string, cmd: string, args: readonly string[], timeout?: number): Promise<string | null> => run(cwd, cmd, args, timeout).then((o) => o.trim(), () => null);

/** A read of what changed: the outside programs a repository's settings may name (a diff program, a text converter, a file watcher) are not
 *  started, and git takes no lock that a commit under way could meet (`git diff` takes one to refresh the index, whatever the first flag says). */
const read = (cwd: string, args: readonly string[], timeout?: number): Promise<string> => run(cwd, "git", ["--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "diff.autoRefreshIndex=false", ...args], timeout);
const PLAIN = ["--no-ext-diff", "--no-textconv", "--no-color", "--no-renames"];
/** a path as it is written: `app/[id]/page.tsx` is one file, not a pattern */
const only = (path: string): string => `:(literal)${path}`;

const FAILED = new Set(["FAILURE", "ERROR", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE"]);
export type Rollup = readonly { readonly status?: string; readonly conclusion?: string; readonly state?: string }[];
/** A pull request's checks, counted: a check run says `status` and `conclusion`, an older commit status only `state`. */
export const checksOf = (all: Rollup = []): { readonly done: number; readonly total: number; readonly failed: number } => ({
	total: all.length,
	done: all.filter((c) => c.status === "COMPLETED" || (c.state !== undefined && c.state !== "PENDING" && c.state !== "EXPECTED")).length,
	failed: all.filter((c) => FAILED.has(c.conclusion ?? c.state ?? "")).length,
});

let ghSignedIn: Promise<boolean> | null = null;
/** `gh auth status`, asked once per host process: a sign-in does not come and go between two clicks. */
const ghReady = (cwd: string): Promise<boolean> => (ghSignedIn ??= tryRun(cwd, "gh", ["auth", "status"], 5000).then((o) => o !== null));

async function baseOf(cwd: string): Promise<string | null> {
	const head = await tryRun(cwd, "git", ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]);
	if (head !== null) return head.replace(/^origin\//, "");
	for (const name of ["main", "master"]) if ((await tryRun(cwd, "git", ["rev-parse", "--verify", "--quiet", `refs/heads/${name}`])) !== null) return name;
	return null;
}

/** The changed paths of this folder, named from it (it may be a part of its repository), and their two-letter codes (`git status -z`: NUL-separated,
 *  so a path with a space or a quote is read whole; a rename gives its new path). */
async function statusOf(cwd: string, spec = "."): Promise<Map<string, string>> {
	const from = ((await tryRun(cwd, "git", ["rev-parse", "--show-prefix"])) ?? "").length;
	const out = (await read(cwd, ["status", "--porcelain=v1", "-z", "--untracked-files=all", "--", spec]).catch(() => "")).split("\0");
	const map = new Map<string, string>();
	for (let i = 0; i < out.length; i++) {
		const e = out[i]!;
		if (e.length < 4) continue;
		map.set(e.slice(3 + from), e.slice(0, 2));
		if (e[0] === "R" || e[0] === "C") i += 1; // the old path follows a rename or a copy
	}
	return map;
}

/** A new text file's lines (a final newline ends the last one); null for a binary file, a large one or one that cannot be read. */
function linesIn(file: string): number | null {
	try {
		if (statSync(file).size > 1 << 20) return null;
		const text = readFileSync(file);
		return text.includes(0) ? null : text.length === 0 ? 0 : text.toString("utf8").replace(/\n$/, "").split("\n").length;
	} catch {
		return null;
	}
}

/** The base as a ref to compare with: origin's copy when there is one (what the PR is judged against), else the local branch. */
const baseRef = async (cwd: string, base: string): Promise<string> => ((await tryRun(cwd, "git", ["rev-parse", "--verify", "--quiet", `refs/remotes/origin/${base}`])) !== null ? `origin/${base}` : base);

/** Where the two views start: the point where the branch left its base (null: no base), and the last commit (before the first, git's empty tree). */
async function startsOf(cwd: string): Promise<{ readonly base: string | null; readonly ref: string | null; readonly fork: string | null; readonly head: string }> {
	const base = await baseOf(cwd);
	const ref = base === null ? null : await baseRef(cwd, base);
	const head = (await tryRun(cwd, "git", ["rev-parse", "--verify", "--quiet", "HEAD"])) ?? (await run(cwd, "git", ["hash-object", "-t", "tree", "/dev/null"])).trim();
	return { base, ref, fork: ref === null ? null : await tryRun(cwd, "git", ["merge-base", ref, "HEAD"]), head };
}

/** Every file that differs between `from` and the disk, with its lines and what became of it since then; `spec` keeps to one path. */
async function filesSince(cwd: string, from: string, dirty: ReadonlyMap<string, string>, spec = "."): Promise<Map<string, GitFile>> {
	const out = await read(cwd, ["diff", "--raw", "--numstat", "-z", ...PLAIN, "--relative", from, "--", spec]).catch(() => "");
	const files = new Map<string, GitFile>();
	// first every file's letter (":<modes> <ids> D", then its path), then every file's lines ("<added>\t<removed>\t<path>")
	const parts = out.split("\0");
	const became = new Map<string, GitFile["state"]>();
	let i = 0;
	for (; parts[i]?.startsWith(":"); i += 2) became.set(parts[i + 1]!, parts[i]!.endsWith("A") ? "new" : parts[i]!.endsWith("D") ? "deleted" : "modified");
	for (const entry of parts.slice(i).filter((l) => l !== "")) {
		const [a, r] = entry.split("\t") as [string, string];
		const path = entry.slice(a.length + r.length + 2);
		files.set(path, { path, added: a === "-" ? null : Number(a), removed: r === "-" ? null : Number(r), state: became.get(path) ?? "modified", dirty: dirty.has(path) });
	}
	for (const [path, code] of dirty) {
		const known = code === "??" ? undefined : files.get(path)?.state;
		const state = known ?? (code.includes("?") || code.includes("A") ? "new" : code.includes("D") ? "deleted" : "modified");
		// git counts no line of a file it does not track yet: its lines are all added, as the run's line counts them
		const counted = files.get(path) ?? (code === "??" ? { path, added: linesIn(join(cwd, path)), removed: 0 } : { path, added: null, removed: null });
		files.set(path, { ...counted, state, dirty: true });
	}
	return files;
}

const DIFF_CAP = 256 * 1024;
/** One changed file's lines, from the start of the view asked for to the disk. The path must be one this folder lists as changed there, and
 *  none that no door reads (files.ts); `whole` gives its unchanged lines too; a diff over the cap is only said to be too large. */
async function diffOf(cwd: string, path: string, scope: string | null, whole: boolean): Promise<DiffReply> {
	if (path === "" || path.includes("\0") || (scope !== "branch" && scope !== "uncommitted")) throw new Refusal(400, "a changed file, and the view it is in, are expected");
	const { fork, head } = await startsOf(cwd);
	const from = scope === "branch" ? (fork ?? head) : head;
	const dirty = await statusOf(cwd, only(path));
	if (!(await filesSince(cwd, from, dirty, only(path))).has(path)) throw new Refusal(404, "not a changed file of this folder");
	if (isProtected(canonicalPath(join(canonicalPath(cwd), path)))) throw new Refusal(403, "protected");
	if (secret(canonicalPath(join(canonicalPath(cwd), path)))) throw new Refusal(403, SECRET);
	const what = dirty.get(path) === "??" ? ["--no-index", "--", "/dev/null", path] : ["--relative", from, "--", only(path)];
	const out = await read(cwd, ["-c", "diff.suppressBlankEmpty=false", "diff", ...PLAIN, `--unified=${whole ? DIFF_CAP : 3}`, "--inter-hunk-context=0", ...what], 10_000).catch((e: Error) => {
		if (/maxBuffer/.test(e.message)) return null;
		throw new Refusal(409, `git could not compare it: ${e.message}`);
	});
	const at = out?.indexOf("\n@@ ") ?? 0;
	if (out === null || out.length - at > DIFF_CAP) return { kind: "large", text: "" };
	return at < 0 ? { kind: /^Binary files /m.test(out) ? "binary" : "text", text: "" } : { kind: "text", text: out.slice(at + 1) };
}

/** `GET /desk/git`: what changed; `?diff=<path>&scope=branch|uncommitted[&whole]`, one file of it; `?draft`, the pull request dialog's starting text. */
export const gitRead = (cwd: string, ask: URLSearchParams): Promise<unknown> => (ask.has("draft") ? prDraft(cwd) : ask.has("diff") ? diffOf(cwd, ask.get("diff") ?? "", ask.get("scope"), ask.has("whole")) : gitOf(cwd));

export async function gitOf(cwd: string): Promise<GitReply> {
	const none: GitReply = { repo: false, branch: null, base: null, ahead: 0, files: [], uncommitted: [], dirty: false, canPr: false, pr: null };
	if ((await tryRun(cwd, "git", ["rev-parse", "--is-inside-work-tree"])) !== "true") return none;
	const branch = await tryRun(cwd, "git", ["symbolic-ref", "--short", "HEAD"]);
	const { base, ref, fork, head } = await startsOf(cwd);
	const ahead = ref === null ? 0 : Number((await tryRun(cwd, "git", ["rev-list", "--count", `${ref}..HEAD`])) ?? 0);
	const dirty = await statusOf(cwd);
	const uncommitted = [...(await filesSince(cwd, head, dirty)).values()];
	const files = fork === null || fork === head ? uncommitted : [...(await filesSince(cwd, fork, dirty)).values()];
	const remote = await tryRun(cwd, "git", ["remote", "get-url", "origin"]);
	const canPr = branch !== null && base !== null && branch !== base && remote !== null && (await ghReady(cwd));
	let pr: GitReply["pr"] = null;
	if (canPr) {
		const json = await tryRun(cwd, "gh", ["pr", "view", "--json", "number,title,url,state,statusCheckRollup"], 6000);
		if (json !== null) {
			const p = JSON.parse(json) as { number: number; title: string; url: string; state: string; statusCheckRollup?: Rollup };
			pr = { number: p.number, title: p.title, url: p.url, state: p.state, checks: checksOf(p.statusCheckRollup) };
		}
	}
	return { repo: true, branch, base, ahead, files, uncommitted, dirty: dirty.size > 0, canPr, pr };
}

/** Commit the files the person ticked, with their message: those paths only (never `git add -A`), so nothing they did not see is committed. */
export async function commit(cwd: string, message: string, paths: readonly string[]): Promise<{ readonly sha: string }> {
	if (message.trim() === "") throw new Refusal(400, "a commit needs a message");
	if (paths.length === 0) throw new Refusal(400, "no file was chosen");
	const listed = await statusOf(cwd);
	const strange = paths.filter((p) => !listed.has(p));
	if (strange.length > 0) throw new Refusal(400, `not a changed file of this folder: ${strange.join(", ")}`);
	await run(cwd, "git", ["add", "--", ...paths.map(only)]);
	await run(cwd, "git", ["commit", "-m", message, "--", ...paths.map(only)]).catch((e: Error) => {
		throw new Refusal(409, `git refused the commit: ${e.message}`);
	});
	return { sha: (await run(cwd, "git", ["rev-parse", "--short", "HEAD"])).trim() };
}

/** Push the branch and open its pull request into the base; refused with the reason when the folder cannot. */
export async function openPr(cwd: string, title: string, body: string): Promise<{ readonly number: number; readonly url: string }> {
	const g = await gitOf(cwd);
	if (!g.canPr || g.branch === null || g.base === null) throw new Refusal(409, "a pull request needs a branch other than the base, a remote named origin, and gh signed in");
	if (g.dirty) throw new Refusal(409, "commit the changes first: a pull request carries commits, not the working tree");
	if (g.ahead === 0) throw new Refusal(409, `${g.branch} has no commit that ${g.base} does not have`);
	if (title.trim() === "") throw new Refusal(400, "a pull request needs a title");
	await run(cwd, "git", ["push", "-u", "origin", "HEAD"], 60_000).catch((e: Error) => {
		throw new Refusal(409, `git push failed: ${e.message}`);
	});
	const out = await run(cwd, "gh", ["pr", "create", "--base", g.base, "--head", g.branch, "--title", title, "--body", body], 60_000).catch((e: Error) => {
		throw new Refusal(409, `gh pr create failed: ${e.message}`);
	});
	const url = out.trim().split("\n").pop() ?? "";
	return { number: Number(/\/pull\/(\d+)/.exec(url)?.[1] ?? 0), url };
}

/** The dialog's starting draft from the branch's own commits: one commit gives its subject; several, the branch's name and a list. */
async function prDraft(cwd: string): Promise<{ readonly title: string; readonly body: string }> {
	const g = await gitOf(cwd);
	if (g.base === null) return { title: "", body: "" };
	const ref = await baseRef(cwd, g.base);
	const subjects = ((await tryRun(cwd, "git", ["log", "--format=%s", `${ref}..HEAD`])) ?? "").split("\n").filter((s) => s !== "").reverse();
	if (subjects.length === 1) return { title: subjects[0]!, body: "" };
	return { title: (g.branch ?? "").replace(/^[^/]*\//, "").replace(/[-_]/g, " "), body: subjects.map((s) => `- ${s}`).join("\n") };
}
