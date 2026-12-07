/**
 * ADR-0063 M0.5 — internal historical retrieval over effective history.
 *
 * A runtime function: it serves record debugging, the retention evaluation
 * (E1), later the constraint matcher (M5), and since M1 the public `recall`
 * tool (recall.ts), its one importer on a run's path; the reachability gate
 * (history-search-reach.test.ts) holds that list mechanically.
 *
 * NO SECOND INTERPRETER. Every hit is an `EffectiveEvidence` exactly as
 * `effectiveHistory` returns it; this module only filters and orders that
 * list. It never re-reads raw events, never re-derives a status, a pairing
 * or a text block.
 *
 * The public `recall` tool (M1) wraps `rankHistory` (below, M1.1) and
 * `readAround` rather than writing a second search; `searchHistory` keeps
 * its literal-AND, newest-first contract for its internal users:
 *
 * - `query`: literal terms, case-insensitive substring match over the
 *   evidence content (a tool result's: its tool's name too); a "quoted
 *   phrase" is one term; every term must match. A quote that never closes
 *   is a literal character of its word, on purpose: JSON tool input carries
 *   quotes, and a stray one must stay searchable rather than vanish.
 *   No regex, no stemming, no ranking model: a path, a symbol or a tool's
 *   name is found by its own characters.
 * - `seq`: the evidence that carries that seq — the event's own evidence,
 *   or the text block whose span contains it. A seq that carries no
 *   evidence (a stop, a summary, thinking) returns nothing, never a
 *   neighbour.
 * - `mode`: `"effective"` (the default) returns effective evidence only,
 *   covered evidence included with `coveredBy`; `"audit"` returns every
 *   status, the original text of a replaced input included.
 *
 * `exclude` (runtime-only, M1): evidence dropped from the searchable list
 * BEFORE the query or seq lookup, so it never counts toward `total`, never
 * takes a `limit` slot and is never a neighbour. `recall` passes its own
 * calls and results here. It is not a model-facing parameter.
 *
 * `limit` is a positive integer; anything else is refused (RangeError).
 * Both given: the evidence at `seq` that also matches `query`. Neither, or
 * a query with no terms: nothing — never "the whole history".
 * Order: newest first (descending seq, then log order within one seq).
 */
import type { Event } from "@vincemakes/kiso-core";
import { effectiveHistory, type EffectiveEvidence } from "./effective-history.js";

export type HistoryQuery = {
	readonly query?: string;
	readonly seq?: number;
	readonly mode?: "effective" | "audit";
	/** Hits returned; `total` still counts every match. Default 20. */
	readonly limit?: number;
	/** Runtime-only: evidence removed before the lookup (see the header). */
	readonly exclude?: EvidenceExclusion;
};

export type EvidenceExclusion = (e: EffectiveEvidence) => boolean;

export type HistorySearch = { readonly hits: readonly EffectiveEvidence[]; readonly total: number };

/** Split a query into literal, lower-cased terms; a "quoted phrase" stays whole. */
export function queryTerms(query: string): string[] {
	const terms: string[] = [];
	for (const m of query.matchAll(/"([^"]*)"|(\S+)/g)) {
		const term = (m[1] ?? m[2] ?? "").trim().toLowerCase();
		if (term !== "") terms.push(term);
	}
	return terms;
}

/**
 * The one searchable list both the search and the neighbour read draw from:
 * effective history, the mode's statuses, minus `exclude`, in log order.
 */
export function searchableEvidence(events: readonly Event[], opts: { readonly mode?: "effective" | "audit"; readonly exclude?: EvidenceExclusion } = {}): EffectiveEvidence[] {
	const audit = opts.mode === "audit";
	const exclude = opts.exclude;
	return effectiveHistory(events, { audit }).filter((e) => (audit || e.structuralStatus === "effective") && (exclude === undefined || !exclude(e)));
}

/** Does this evidence carry `seq`: its own event, or a text block whose span holds it? */
function carries(e: EffectiveEvidence, seq: number): boolean {
	return e.seq <= seq && seq <= (e.throughSeq ?? e.seq);
}

export function searchHistory(events: readonly Event[], q: HistoryQuery): HistorySearch {
	const limit = q.limit ?? 20;
	if (!Number.isInteger(limit) || limit < 1) throw new RangeError(`searchHistory: limit must be a positive integer, got ${limit}`);
	const terms = q.query === undefined ? [] : queryTerms(q.query);
	if (terms.length === 0 && q.seq === undefined) return { hits: [], total: 0 };
	const matches: EffectiveEvidence[] = [];
	for (const e of searchableEvidence(events, { ...(q.mode !== undefined ? { mode: q.mode } : {}), ...(q.exclude !== undefined ? { exclude: q.exclude } : {}) })) {
		if (q.seq !== undefined && !carries(e, q.seq)) continue;
		if (terms.every((t) => searchText(e).includes(t))) matches.push(e);
	}
	// Newest first; the sort is stable, so one seq keeps log order (an audit
	// replacement before its effective text).
	const newestFirst = matches.sort((a, b) => b.seq - a.seq);
	return { hits: newestFirst.slice(0, limit), total: newestFirst.length };
}

export type RankedHit = {
	readonly evidence: EffectiveEvidence;
	/** lex × 1.5 for user authority, else lex (ADR-0063 Amendment 4). */
	readonly score: number;
	/** How many of the unique query terms this evidence contains (≥ 1). */
	readonly matched: number;
};

export type HistoryRanking = {
	readonly hits: readonly RankedHit[];
	/** Every candidate: searchable evidence containing at least one term. */
	readonly total: number;
	/** The unique query terms, in first-seen order; `matched` counts against them. */
	readonly terms: readonly string[];
};

/** The frozen order: score desc, then matched count desc, then seq desc. */
export function rankOrder(a: RankedHit, b: RankedHit): number {
	return b.score - a.score || b.matched - a.matched || b.evidence.seq - a.evidence.seq;
}

/** The authority prior: a user-authority hit's lexical score is multiplied by this. */
export const USER_AUTHORITY_PRIOR = 1.5;

/**
 * ADR-0063 M1.1 (Amendment 4) — the ranked search behind `recall`, on the
 * same searchable list and `searchText` as `searchHistory` (two retrieval
 * policies over one reading of history, never a second interpreter).
 * Frozen formula:
 *
 *   T      = unique(queryTerms(query))
 *   N      = |searchable list|               (after `exclude`)
 *   df(t)  = items whose searchText contains t
 *   idf(t) = ln(1 + (N − df + 0.5) / (df + 0.5))
 *   lex(e) = Σ idf(t) over the t in T that e contains   (candidates: ≥ 1)
 *   score  = lex × 1.5 if authority is "user", else lex
 *   order  = score desc, then matched count desc, then seq desc
 *
 * Effective mode only. No terms: nothing. `limit` as in `searchHistory`.
 */
export function rankHistory(events: readonly Event[], q: { readonly query: string; readonly limit?: number; readonly exclude?: EvidenceExclusion }): HistoryRanking {
	const limit = q.limit ?? 20;
	if (!Number.isInteger(limit) || limit < 1) throw new RangeError(`rankHistory: limit must be a positive integer, got ${limit}`);
	const terms = [...new Set(queryTerms(q.query))];
	if (terms.length === 0) return { hits: [], total: 0, terms };
	const list = searchableEvidence(events, q.exclude !== undefined ? { exclude: q.exclude } : {});
	const texts = list.map(searchText);
	const n = list.length;
	const idf = terms.map((t) => termIdf(n, texts.reduce((c, s) => (s.includes(t) ? c + 1 : c), 0)));
	const ranked: RankedHit[] = [];
	list.forEach((e, i) => {
		let lex = 0;
		let matched = 0;
		terms.forEach((t, j) => {
			if (texts[i]!.includes(t)) {
				lex += idf[j]!;
				matched += 1;
			}
		});
		if (matched > 0) ranked.push({ evidence: e, score: priorScore(lex, e), matched });
	});
	ranked.sort(rankOrder);
	return { hits: ranked.slice(0, limit), total: ranked.length, terms };
}

/** The frozen IDF of one term (Amendment 4): `n` searchable items, `df` of them contain it. The one definition; the project-scope ranking (Cross-session History v1) computes it over the union. */
export function termIdf(n: number, df: number): number {
	return Math.log(1 + (n - df + 0.5) / (df + 0.5));
}

/** The frozen authority prior applied to a lexical score: user authority × 1.5, anything else unchanged. */
export function priorScore(lex: number, e: EffectiveEvidence): number {
	return e.authority === "user" ? lex * USER_AUTHORITY_PRIOR : lex;
}

/** The lower-cased text a query matches: a result's tool name is searchable with its content; a call's content starts with it. */
export function searchText(e: EffectiveEvidence): string {
	return (e.kind === "tool" && e.provenance.tool !== undefined ? `${e.provenance.tool}\n${e.content}` : e.content).toLowerCase();
}

export type Neighbourhood = {
	/** The evidence carrying the seq (effective mode: at most one). Empty: the seq carries no searchable evidence. */
	readonly anchors: readonly EffectiveEvidence[];
	/** Up to `before` searchable items before the anchor, in log order. */
	readonly before: readonly EffectiveEvidence[];
	/** Up to `after` searchable items after the anchor, in log order. */
	readonly after: readonly EffectiveEvidence[];
};

/**
 * M1's re-read: the evidence at `seq` and its neighbours in the same
 * searchable list `searchHistory` reads (effective mode), so an excluded
 * item is never counted as a neighbour. A seq that carries no evidence
 * returns no anchor and no neighbour, never a substitute.
 */
export function readAround(events: readonly Event[], q: { readonly seq: number; readonly before?: number; readonly after?: number; readonly exclude?: EvidenceExclusion }): Neighbourhood {
	return readAroundIn(searchableEvidence(events, q.exclude !== undefined ? { exclude: q.exclude } : {}), q);
}

/** `readAround` over a searchable list already drawn (a past session's, Cross-session History v1): the same lookup, the same neighbours. */
export function readAroundIn(list: readonly EffectiveEvidence[], q: { readonly seq: number; readonly before?: number; readonly after?: number }): Neighbourhood {
	const before = q.before ?? 0;
	const after = q.after ?? 0;
	for (const n of [before, after]) if (!Number.isInteger(n) || n < 0) throw new RangeError(`readAround: before/after must be non-negative integers, got ${n}`);
	const first = list.findIndex((e) => carries(e, q.seq));
	if (first < 0) return { anchors: [], before: [], after: [] };
	let last = first;
	while (last + 1 < list.length && carries(list[last + 1]!, q.seq)) last += 1;
	return { anchors: list.slice(first, last + 1), before: list.slice(Math.max(0, first - before), first), after: list.slice(last + 1, last + 1 + after) };
}
