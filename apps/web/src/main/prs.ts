import type { Event as LogEvent } from "@vincemakes/kiso-core";
import { isGhPrCreate } from "@vincemakes/kiso-code/policy";
import { type PrKind, prRank } from "../shared/git.js";
import type { WorkRow } from "../shared/history.js";
import { checksOf, type Rollup, tryRun } from "./git.js";

/**
 * The pull request a Work made (plan PR C, owner 2026-11-04: per Work, the way the reference desktop app keeps it per session): several
 * Works share a folder and its branch, so the branch's PR says nothing about which Work it belongs to. A Work's PR is the one its own
 * `gh pr create` call printed, the one the rail's Create PR opened for it, or the one the person linked by hand. Its state is asked of
 * `gh` at most once a minute per PR, off the request: a row shows the last state known.
 */
export interface Pr {
	readonly number: number;
	readonly url: string;
}

const PR_URL = /https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/(\d+)/;

/** The last pull request URL in a text (a command's output: what it quoted comes before what it made). */
export const lastPrOfText = (text: string): Pr | null => {
	const all = [...text.matchAll(new RegExp(PR_URL, "g"))];
	const m = all.at(-1);
	return m === undefined ? null : { number: Number(m[1]), url: m[0] };
};

export const prOfUrl = (text: string): Pr | null => {
	const m = PR_URL.exec(text);
	return m === null ? null : { number: Number(m[1]), url: m[0] };
};

interface Ev {
	readonly type: string;
	readonly callId?: string;
	readonly input?: unknown;
	readonly content?: unknown;
}

/** The last PR a `gh pr create` call of these events printed, if any. */
export function prOfEvents(events: readonly Ev[]): Pr | null {
	const calls = new Set(events.filter((e) => e.type === "tool_call_end" && JSON.stringify(e.input ?? "").includes("gh pr create")).map((e) => e.callId));
	let found: Pr | null = null;
	for (const e of events) if (e.type === "tool_result" && calls.has(e.callId)) found = prOfUrl(typeof e.content === "string" ? e.content : JSON.stringify(e.content ?? "")) ?? found;
	return found;
}

/** Every PR a log's `gh pr create` calls printed, newest first, one per URL. A call whose arguments did not parse (`input` null) reads as no command. */
export function prsOfLog(events: readonly LogEvent[]): Pr[] {
	const calls = new Map<string, string>();
	const prs: Pr[] = [];
	for (const e of events) {
		const command = e.type === "tool_call_end" && e.name === "shell" ? (e.input as { command?: unknown } | null)?.command : undefined;
		if (e.type === "tool_call_end" && typeof command === "string") calls.set(e.callId, command);
		if (e.type !== "tool_result" || e.isError || !calls.has(e.callId)) continue;
		// the last URL printed: the one the command made comes after any it quoted
		const pr = lastPrOfText(typeof e.content === "string" ? e.content : e.content.map((b) => (b.type === "text" ? b.text : "")).join("\n"));
		if (pr !== null && isGhPrCreate(calls.get(e.callId)!)) prs.unshift(pr);
	}
	return oneEach(prs);
}

const oneEach = (prs: readonly Pr[]): Pr[] => prs.filter((p, i) => prs.findIndex((x) => x.url === p.url) === i);
/** A Work's pull requests, newest first: its own (the last made or linked), the links kept in settings, what its log printed. */
export const prsOfWork = (own: Pr | undefined, links: readonly Pr[], log: readonly Pr[]): readonly Pr[] => oneEach([...(own === undefined ? [] : [own]), ...links, ...log]);

export type PrState = "OPEN" | "MERGED" | "CLOSED";
const FRESH_MS = 60_000;
const GH_AT_ONCE = 2;

/** What `gh` says of a pull request, as the rail's row shows it. */
export interface PrInfo {
	readonly state: PrState;
	readonly title: string;
	readonly additions: number;
	readonly deletions: number;
	readonly checks: { readonly done: number; readonly total: number; readonly failed: number };
	readonly draft: boolean;
	/** it conflicts with its base; absent while GitHub works it out */
	readonly conflict?: boolean;
	/** a review asked for changes */
	readonly changes: boolean;
}

/** The first that fits. Never "ready" on a guess: with nothing against it, and GitHub not sure yet that it merges, it is not known. */
export function kindOf(p: PrInfo | undefined): PrKind {
	if (p === undefined) return "unknown";
	if (p.state !== "OPEN") return p.state === "MERGED" ? "merged" : "closed";
	if (p.draft) return "draft";
	if (p.checks.failed > 0) return "failed";
	if (p.conflict === true) return "conflict";
	if (p.changes) return "changes";
	if (p.checks.done < p.checks.total) return "running";
	return p.conflict === undefined ? "unknown" : "ready";
}

export class PrStates {
	readonly #known = new Map<string, { info?: PrInfo; at: number }>();
	readonly #asked = new Set<string>();
	#active = 0;
	readonly #waiting: (() => void)[] = [];

	/** The last answer known. A merged or closed pull request is asked once; an open one or one not yet answered at most once a minute, in the background, two `gh` at a time. */
	infoOf(url: string): PrInfo | undefined {
		const held = this.#known.get(url);
		if (held?.info !== undefined && held.info.state !== "OPEN") return held.info;
		if (held === undefined || Date.now() - held.at > FRESH_MS) {
			this.#known.set(url, { ...(held?.info !== undefined ? { info: held.info } : {}), at: Date.now() });
			void this.#ask(url);
		}
		return held?.info;
	}

	/** Whether `gh` is still to answer for one of these. */
	asking(prs: readonly Pr[]): boolean {
		return prs.some((p) => this.#asked.has(p.url));
	}

	/** What a sidebar row shows of a Work's pull requests, by what is known of them. Two are asked for at most, whatever their number: the Work's
	 *  own and the one shown. */
	rowOf(prs: readonly Pr[]): NonNullable<WorkRow["prs"]> {
		this.infoOf(prs[0]!.url);
		const rank = (p: Pr): number => prRank(kindOf(this.#known.get(p.url)!.info));
		const shown = prs.filter((p) => this.#known.get(p.url)?.info !== undefined).sort((a, b) => rank(a) - rank(b))[0] ?? prs[0]!;
		return { n: prs.length, number: shown.number, url: shown.url, kind: kindOf(this.infoOf(shown.url)) };
	}

	async #ask(url: string): Promise<void> {
		this.#asked.add(url);
		while (this.#active >= GH_AT_ONCE) await new Promise<void>((resolve) => this.#waiting.push(resolve));
		this.#active += 1;
		try {
			const json = await tryRun(process.cwd(), "gh", ["pr", "view", url, "--json", "state,title,additions,deletions,statusCheckRollup,isDraft,mergeable,reviewDecision"], 8000);
			if (json === null) return;
			const p = JSON.parse(json) as { state?: string; title?: string; additions?: number; deletions?: number; statusCheckRollup?: Rollup; isDraft?: boolean; mergeable?: string; reviewDecision?: string };
			if (p.state !== "OPEN" && p.state !== "MERGED" && p.state !== "CLOSED") return;
			this.#known.set(url, { info: { state: p.state, title: p.title ?? "", additions: p.additions ?? 0, deletions: p.deletions ?? 0, checks: checksOf(p.statusCheckRollup), draft: p.isDraft === true, changes: p.reviewDecision === "CHANGES_REQUESTED", ...(p.mergeable === "MERGEABLE" || p.mergeable === "CONFLICTING" ? { conflict: p.mergeable === "CONFLICTING" } : {}) }, at: Date.now() });
		} catch {
			// an answer that is not JSON is no answer: the row shows what the log said
		} finally {
			this.#asked.delete(url);
			this.#active -= 1;
			this.#waiting.shift()?.();
		}
	}
}
