import { execFile } from "node:child_process";
import type { Event as LogEvent } from "@vincemakes/kiso-core";
import { existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname } from "node:path";
import { cdTargets } from "@vincemakes/kiso-code/policy";
import type { EnvFolder, EnvRepo } from "../shared/settings.js";
import { Refusal } from "./files.js";
import { branchOf, githubOf } from "./folder-info.js";
import { tryRun } from "./git.js";
import { type Pr, prsOfLog, prsOfWork } from "./prs.js";
import type { Space } from "./space.js";
import { foldersOf } from "./work-folders.js";

/**
 * A Work's Environment rows. Recent folders and Repositories are DERIVED from the log and granted nothing (plan rev 4.1, 4 and 5):
 * a folder this Work's shell moved into (a literal `cd` in a call that did not fail), a repository it has a pull request in (a parsed
 * `gh pr create` whose result is not an error, else the Work's linked one). Cached by the log's last seq; nothing is stored.
 */
const RECENT_MAX = 8;
const cache = new Map<string, { readonly seq: number; readonly recent: readonly string[]; readonly repos: readonly EnvRepo[]; readonly prs: readonly Pr[] }>();

/** A pull request's branch from `gh`, asked once off the request (retried after a minute when it could not be read); the row shows it once known. */
const branches = new Map<string, { branch?: string; at: number }>();
function branchOfPr(url: string): string | undefined {
	const held = branches.get(url);
	if (held === undefined || (held.branch === undefined && Date.now() - held.at > 60_000)) {
		branches.set(url, { at: Date.now() });
		void tryRun(process.cwd(), "gh", ["pr", "view", url, "--json", "headRefName", "--jq", ".headRefName"], 8000).then((b) => b !== null && b !== "" && branches.set(url, { branch: b, at: Date.now() }));
	}
	return held?.branch;
}

const isDir = (p: string): boolean => {
	try {
		return statSync(p).isDirectory();
	} catch {
		return false;
	}
};
const repoOf = (pr: Pr): EnvRepo => ({ repo: /github\.com\/([\w.-]+\/[\w.-]+)\//.exec(pr.url)![1]!, number: pr.number, url: pr.url });

/** What a log says: the folders a shell moved to and the repositories a `gh pr create` printed, newest first. A call whose arguments did not parse (`input` null) reads as no command. */
export function scanLog(events: readonly LogEvent[], base: string, home: string, dir: (p: string) => boolean = isDir): { readonly recent: string[]; readonly repos: EnvRepo[] } {
	const calls = new Map<string, string>();
	const recent: string[] = [];
	for (const e of events) {
		const input = e.type === "tool_call_end" ? (e.input as unknown) : null;
		if (e.type === "tool_call_end" && e.name === "shell" && typeof input === "object" && input !== null && typeof (input as { command?: unknown }).command === "string") calls.set(e.callId, (input as { command: string }).command);
		if (e.type !== "tool_result" || e.isError || !calls.has(e.callId)) continue;
		for (const d of cdTargets(calls.get(e.callId)!, base, home)) if (dir(d)) recent.unshift(d);
	}
	return { recent, repos: prsOfLog(events).map(repoOf) };
}

function derive(space: Space, session: string, linked: Pr | undefined): { readonly recent: readonly string[]; readonly repos: readonly EnvRepo[]; readonly prs: readonly Pr[] } {
	const records = space.store.load(session);
	const seq = records.at(-1)?.event.seq ?? -1;
	const slot = `${space.key}\0${session}`; // two folders can hold a Work of the same id and the same last seq
	const held = cache.get(slot);
	// both sources, one row per repository: the Work's own link (the person's latest word) first, then what the log printed
	const both = (log: readonly EnvRepo[]): readonly EnvRepo[] => [...(linked === undefined ? [] : [repoOf(linked)]), ...log].filter((r, i, all) => all.findIndex((x) => x.repo === r.repo) === i);
	if (held !== undefined && held.seq === seq) return { recent: held.recent, repos: both(held.repos), prs: held.prs };
	const { recent, repos } = scanLog(records.map((r) => r.event), space.workspace, homedir());
	const kept = [...new Set(recent)].filter((d, _, all) => !all.some((o) => o !== d && d.startsWith(`${o}/`))).slice(0, RECENT_MAX);
	const out = { seq, recent: kept, repos: repos.filter((r, i) => repos.findIndex((x) => x.repo === r.repo) === i), prs: repos.map((r) => ({ number: r.number, url: r.url })) };
	cache.set(slot, out);
	return { recent: out.recent, repos: both(out.repos), prs: out.prs };
}

/** Every pull request this Work opened or was linked to (prs.ts). */
export const workPrs = (space: Space, session: string, own: Pr | undefined, links: readonly Pr[]): readonly Pr[] => prsOfWork(own, links, derive(space, session, undefined).prs);

const shown = (p: string): string => (p.startsWith(`${homedir()}/`) ? `~${p.slice(homedir().length)}` : p);

/** The rows, in the card's order: the primary, the added folders, then what only records. */
export function environmentRows(space: Space, session: string, linked: Pr | undefined): NonNullable<import("../shared/settings.js").EnvReply["rows"]> {
	const { added, damaged } = foldersOf(space, session);
	const { recent, repos } = derive(space, session, linked);
	const row = (kind: EnvFolder["kind"], path: string): EnvFolder => ({ kind, path, shown: shown(path), name: basename(path) || path, parent: shown(dirname(path)), branch: branchOf(path), github: githubOf(path), missing: !existsSync(path) });
	const roots = [space.workspace, ...added.map((a) => a.path)];
	const inside = (d: string, root: string): boolean => d === root || d.startsWith(`${root}/`);
	// a recent folder in an added folder is not shown; one in the primary, or around any root, is shown but can never be added (nested)
	const folders = [row("primary", space.workspace), ...added.map((a) => row("added", a.path)), ...recent.filter((d) => !added.some((a) => inside(d, a.path)) && d !== space.workspace).map((d) => ({ ...row("recent", d), addable: !roots.some((r) => inside(d, r) || inside(r, d)) }))];
	const withBranch = repos.map((r) => ({ ...r, ...(branchOfPr(r.url) === undefined ? {} : { branch: branchOfPr(r.url)! }) }));
	return { folders, repos: withBranch, doors: process.platform === "darwin" || process.env["KISO_WEB_OPENER"] !== undefined ? ["reveal", "terminal"] : [], damaged };
}

/** Show in Finder / Open in terminal: by Work and row index, the path recomputed here, never taken from the page. */
export function openRow(space: Space, session: string, linked: Pr | undefined, index: number, door: string, path: string): Promise<void> {
	const folder = environmentRows(space, session, linked).folders[index];
	if (folder === undefined || !existsSync(folder.path)) throw new Refusal(404, "that folder is not there any more");
	// the page sends the row's path only to be compared: the rows moved since it drew them when they differ
	if (folder.path !== path) throw new Refusal(409, "the folders changed; try again");
	if (door !== "reveal" && door !== "terminal") throw new Refusal(501, "this host cannot open it");
	return openDoor(door, folder.path);
}

/**
 * The one way kiso hands a path to the Mac (Finder, Terminal, a file's default app): as `execFile`'s argument, never a shell's words.
 * Settles when the opener exits, or after two seconds of it running (then it is opening): a failed exit, such as no app on the Mac for
 * the file, is refused in the opener's own first line, so the page can say why nothing opened.
 */
export function openDoor(door: "reveal" | "terminal" | "open", path: string): Promise<void> {
	if (process.platform !== "darwin" && process.env["KISO_WEB_OPENER"] === undefined) throw new Refusal(501, "this host cannot open it");
	const custom = process.env["KISO_WEB_OPENER"]; // the proofs: a program run as `opener <door> <path>` instead of the system's
	const [program, args] = custom !== undefined && custom !== "" ? [custom, [door, path]] : ["open", door === "reveal" ? ["-R", path] : door === "terminal" ? ["-a", "Terminal", path] : [path]];
	return new Promise((opened, failed) => {
		const running = setTimeout(opened, 2000);
		running.unref();
		execFile(program, args, (error, _out, err) => {
			clearTimeout(running);
			// `open` ends its line with the system's error domain and code: the words before them are the reason
			const why = String(err).split("\n")[0]?.split(" (")[0]?.trim() || "the Mac could not open it";
			if (error === null) opened();
			else failed(new Refusal(422, why));
		});
	});
}
