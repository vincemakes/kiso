/**
 * Cross-session History v1: the evidence of every session in the calling
 * session's folder, for `recall` with `scope: "project"` or a `session`.
 *
 * The project is the calling session's own store root (one folder per
 * workspace, 0.40.0); nothing here reads outside it. A session is listed by
 * its log (`<root>/<id>.jsonl`, non-empty), minus the ones the host
 * excludes (`excludeFromProjectRecall`: the web's deleted-Work tombstone).
 *
 * NO SECOND INTERPRETER. Each session's items are `searchableEvidence` over
 * that session's own log (effective history), with recall's own calls and
 * results excluded; project scope is a union of per-session lists. Ranking
 * reuses the frozen IDF and the user prior (`termIdf`, `priorScore`,
 * history-search.ts) over the union, so N and df span every searched session.
 *
 * Where a session's items come from:
 * - a session open in this agent: its live log, unless the log on disk is
 *   ahead of it (another process appended since), then the disk;
 * - any other: a derived evidence cache, `<root>/history/<id>.evidence.jsonl`,
 *   rebuilt from the log whenever its fingerprint (the log's byte size and its
 *   last committed seq) no longer matches. It is an observation cache like the
 *   traces: safe to delete, never read by projection, replay or recovery.
 *
 * Secrets (spec rev 0.1 § 14.3): every item `findSecret` matches, and every
 * tool result whose call's path argument `isCredentialPath` names, is
 * withheld before ranking. Only their seqs are kept, to count them; their
 * text is never written to the cache.
 *
 * Fork dedupe (§ 14.1): lineage only. A fork's items at seq ≤ its recorded
 * `afterSeq` are dropped while its parent (`readForkOrigin`) is in the same
 * query's searchable set; otherwise the copy is the only evidence and stays.
 */
import { closeSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join, sep } from "node:path";
import type { Event } from "@vincemakes/kiso-core";
import { findSecret, isCredentialPath } from "@vincemakes/kiso-secrets";
import type { EffectiveEvidence } from "./effective-history.js";
import { priorScore, queryTerms, searchText, searchableEvidence, termIdf, type EvidenceExclusion } from "./history-search.js";
import { readForkOrigin, readSessionName } from "./profile.js";
import { parseCommitted, sessionTitle, type SessionStore, type StoreRecord } from "./store.js";

/** What the agent hands project recall: the calling session's store (its root is the project), the logs open in this agent, and the host's exclusion. */
export interface ProjectHistoryHost {
	readonly store: Pick<SessionStore, "root">;
	/** The live log of a session open in this agent, or undefined. */
	readonly live: (sessionId: string) => readonly Event[] | undefined;
	/** The host's predicate: a session it excludes is never listed, searched or read (the web's deleted-Work tombstone). */
	readonly excludeFromProjectRecall?: (sessionId: string) => boolean;
}

/** One session's project evidence. */
export interface SessionHistory {
	readonly id: string;
	/** Searchable evidence minus withheld items, in log order. */
	readonly rows: readonly EffectiveEvidence[];
	/** The seqs of the items withheld as possibly carrying a credential (never their text). */
	readonly withheld: readonly number[];
	/** The time of the session's last committed record (its meta `updatedAt`); 0 when unknown. */
	readonly updatedAt: number;
	/** The title derived from the log (`sessionTitle`); a name the person gave wins at render time. */
	readonly derivedTitle: string;
	/** Where the rows came from: the live log, a valid cache, or a cache (re)built now. */
	readonly from: "live" | "cache" | "rebuilt";
}

/** The cache format; a different version is a miss. */
const CACHE_VERSION = 1;
/** Session ids are file names (store.ts's own pattern). */
const ID_PATTERN = /^[A-Za-z0-9._-]+$/;
/** The call arguments read as a path for the credential-path rule. */
const PATH_KEYS = ["path", "file_path"] as const;

export const evidenceCachePath = (root: string, sessionId: string): string => join(root, "history", `${sessionId}.evidence.jsonl`);
const logPath = (root: string, sessionId: string): string => join(root, `${sessionId}.jsonl`);

/** Did this tool call target a credential file? Read from the call's evidence (`<tool> <input JSON>`), never from raw events. */
function targetsCredential(call: EffectiveEvidence): boolean {
	const tool = call.provenance.tool;
	if (tool === undefined || !call.content.startsWith(`${tool} `)) return false;
	let input: unknown;
	try {
		input = JSON.parse(call.content.slice(tool.length + 1));
	} catch {
		return false;
	}
	if (input === null || typeof input !== "object") return false;
	return PATH_KEYS.some((k) => {
		const v = (input as Record<string, unknown>)[k];
		return typeof v === "string" && (isCredentialPath(v) || (sep !== "/" && isCredentialPath(v, sep)));
	});
}

/**
 * One log's project evidence: `searchableEvidence` (effective mode, `exclude` applied), split into the rows a project
 * query may see and the seqs withheld by the § 14.3 rule. A result pairs with the latest earlier call of its id.
 */
export function projectEvidence(events: readonly Event[], exclude: EvidenceExclusion): { readonly rows: EffectiveEvidence[]; readonly withheld: number[] } {
	const rows: EffectiveEvidence[] = [];
	const withheld: number[] = [];
	const credentialCall = new Map<string, boolean>();
	for (const e of searchableEvidence(events, { exclude })) {
		const callId = e.provenance.callId;
		let hold = findSecret(e.content) !== null;
		if (e.kind === "assistant" && callId !== undefined) credentialCall.set(callId, targetsCredential(e));
		if (e.kind === "tool" && callId !== undefined && credentialCall.get(callId) === true) hold = true;
		if (hold) withheld.push(e.seq);
		else rows.push(e);
	}
	return { rows, withheld };
}

/** The log's size and its last committed record's seq and time, from its tail; null when it has no committed record. */
export function lastCommitted(path: string): { readonly size: number; readonly seq: number; readonly ts: number } | null {
	let fd: number;
	try {
		fd = openSync(path, "r");
	} catch {
		return null;
	}
	try {
		const size = fstatSync(fd).size;
		for (let span = 4096; ; span *= 4) {
			const start = Math.max(0, size - span);
			const buf = Buffer.alloc(size - start);
			let got = 0;
			while (got < buf.length) {
				const n = readSync(fd, buf, got, buf.length - got, start + got);
				if (n === 0) break;
				got += n;
			}
			const end = buf.lastIndexOf(0x0a, got - 1);
			if (end < 0) {
				if (start === 0) return null;
				continue;
			}
			const prev = end === 0 ? -1 : buf.lastIndexOf(0x0a, end - 1);
			if (prev < 0 && start > 0) continue;
			try {
				const rec = JSON.parse(buf.subarray(prev + 1, end).toString("utf8")) as { ts?: unknown; event?: { seq?: unknown } };
				const seq = rec.event?.seq;
				if (typeof seq !== "number") return null;
				return { size, seq, ts: typeof rec.ts === "number" ? rec.ts : 0 };
			} catch {
				return null;
			}
		}
	} finally {
		closeSync(fd);
	}
}

type CacheHeader = { readonly v: number; readonly size: number; readonly seq: number; readonly ts: number; readonly title: string; readonly withheld: readonly number[] };

function readCache(path: string, tail: { size: number; seq: number }): { header: CacheHeader; rows: EffectiveEvidence[] } | null {
	let text: string;
	try {
		text = readFileSync(path, "utf8");
	} catch {
		return null;
	}
	const nl = text.indexOf("\n");
	if (nl < 0) return null;
	try {
		const header = JSON.parse(text.slice(0, nl)) as CacheHeader;
		if (header.v !== CACHE_VERSION || header.size !== tail.size || header.seq !== tail.seq) return null;
		const rows = JSON.parse(text.slice(nl + 1)) as EffectiveEvidence[];
		return Array.isArray(rows) && Array.isArray(header.withheld) ? { header, rows } : null;
	} catch {
		return null;
	}
}

/** Whole or not at all, private like the logs; a cache that cannot be written is simply not kept. */
function writeCache(path: string, header: CacheHeader, rows: readonly EffectiveEvidence[]): void {
	try {
		mkdirSync(join(path, ".."), { recursive: true, mode: 0o700 });
		const tmp = `${path}.${process.pid}-${Math.floor(Math.random() * 0x100000).toString(16)}.tmp`;
		writeFileSync(tmp, `${JSON.stringify(header)}\n${JSON.stringify(rows)}\n`, { mode: 0o600 });
		renameSync(tmp, path);
	} catch {
		// derived: the next query rebuilds it
	}
}

/** Rebuild one session's cache from its log (the store's strict replay; a torn tail is not read). */
function rebuild(root: string, id: string, exclude: EvidenceExclusion): SessionHistory {
	const raw = readFileSync(logPath(root, id));
	const records: StoreRecord[] = parseCommitted(raw.toString("utf8"));
	const { rows, withheld } = projectEvidence(
		records.map((r) => r.event),
		exclude,
	);
	const last = records.at(-1);
	const header: CacheHeader = { v: CACHE_VERSION, size: raw.length, seq: last?.event.seq ?? -1, ts: last?.ts ?? 0, title: sessionTitle(records), withheld };
	writeCache(evidenceCachePath(root, id), header, rows);
	return { id, rows, withheld, updatedAt: header.ts, derivedTitle: header.title, from: "rebuilt" };
}

/**
 * One session's project evidence: live, cached or rebuilt. Null when its log cannot be read (gone, empty, or refused by
 * the strict replay): the caller skips it and says how many it skipped.
 */
export function readSessionHistory(host: ProjectHistoryHost, id: string, exclude: EvidenceExclusion): SessionHistory | null {
	const root = host.store.root;
	const tail = lastCommitted(logPath(root, id));
	const live = host.live(id);
	if (live !== undefined && (tail === null || tail.seq < live.length)) {
		const { rows, withheld } = projectEvidence(live, exclude);
		return { id, rows, withheld, updatedAt: tail?.ts ?? 0, derivedTitle: sessionTitle(live.map((event) => ({ runId: "", ts: 0, event }))), from: "live" };
	}
	if (tail === null) return null;
	const cached = readCache(evidenceCachePath(root, id), tail);
	if (cached !== null) return { id, rows: cached.rows, withheld: cached.header.withheld, updatedAt: cached.header.ts, derivedTitle: cached.header.title, from: "cache" };
	try {
		return rebuild(root, id, exclude);
	} catch {
		return null;
	}
}

/** Is `id` a session this query may read: a well-formed id, a non-empty log in this folder, not excluded by the host? */
export function inProject(host: ProjectHistoryHost, id: unknown): id is string {
	if (typeof id !== "string" || !ID_PATTERN.test(id)) return false;
	try {
		if (statSync(logPath(host.store.root, id)).size === 0) return false;
	} catch {
		return false;
	}
	return host.excludeFromProjectRecall?.(id) !== true;
}

/** The searchable set: every session with a non-empty log in the folder (as `SessionStore.ids`), minus the host's exclusion. */
export function projectSessions(host: ProjectHistoryHost): string[] {
	const out: string[] = [];
	let entries: string[];
	try {
		entries = readdirSync(host.store.root);
	} catch {
		return out;
	}
	for (const entry of entries) {
		if (!entry.endsWith(".jsonl")) continue;
		const id = entry.slice(0, -".jsonl".length);
		if (inProject(host, id)) out.push(id);
	}
	return out.sort();
}

/** A session as a hit names it. */
export interface SessionRef {
	readonly id: string;
	readonly updatedAt: number;
	readonly derivedTitle: string;
}

export interface ProjectHit {
	readonly session: SessionRef;
	readonly evidence: EffectiveEvidence;
	readonly score: number;
	readonly matched: number;
}

export interface ProjectRanking {
	readonly hits: readonly ProjectHit[];
	/** Every candidate across the searched sessions. */
	readonly total: number;
	readonly terms: readonly string[];
	/** Sessions searched (read successfully). */
	readonly sessions: number;
	/** Items withheld by the § 14.3 rule across the searched sessions (after fork dedupe). */
	readonly withheld: number;
	/** Sessions whose log could not be read, skipped. */
	readonly unreadable: number;
}

/** The project order (spec § 6): score desc, matched count desc, session recency desc, seq desc; the id last, so equal ties are stable. */
export function projectRankOrder(a: ProjectHit, b: ProjectHit): number {
	return b.score - a.score || b.matched - a.matched || b.session.updatedAt - a.session.updatedAt || b.evidence.seq - a.evidence.seq || (a.session.id < b.session.id ? -1 : a.session.id > b.session.id ? 1 : 0);
}

/**
 * Rank `sessions` (ids already in the searchable set) for `query`: one pass, one session's rows in memory at a time, only
 * the candidates kept. `dedupe` applies the § 14.1 fork rule against `searchable` (project scope); a single-session search
 * passes false.
 */
export function rankProject(
	host: ProjectHistoryHost,
	q: { readonly query: string; readonly limit: number; readonly sessions: readonly string[]; readonly searchable: ReadonlySet<string>; readonly dedupe: boolean; readonly exclude: EvidenceExclusion },
): ProjectRanking {
	const terms = [...new Set(queryTerms(q.query))];
	let n = 0;
	let withheld = 0;
	let unreadable = 0;
	let sessions = 0;
	const df = terms.map(() => 0);
	const candidates: { session: SessionRef; evidence: EffectiveEvidence; hit: number[] }[] = [];
	// § 14.1: a fork's prefix is cut only against a parent that was actually READ in this query. A parent listed in the
	// searchable set whose log then fails to read contributes nothing, so the fork's copy is the only evidence and stays.
	// Parents are therefore read before their forks (lineage is acyclic: a fork is made from an existing session); the
	// rows of one session at a time stay the only ones in memory.
	const origins = new Map<string, { readonly session: string; readonly afterSeq: number }>();
	if (q.dedupe) {
		for (const id of q.sessions) {
			const origin = readForkOrigin(host.store.root, id);
			if (origin !== null && origin.session !== id && q.searchable.has(origin.session)) origins.set(id, origin);
		}
	}
	const listed = new Set(q.sessions);
	const done = new Set<string>();
	const read = new Set<string>();
	const order: string[] = [];
	for (let pending = [...q.sessions]; pending.length > 0; ) {
		const ready = pending.filter((id) => {
			const parent = origins.get(id)?.session;
			return parent === undefined || !listed.has(parent) || done.has(parent);
		});
		// a lineage cycle cannot be written by fork; if a sidecar claims one, read the rest without waiting (no cut is applied
		// against a parent that has not been read)
		const step = ready.length > 0 ? ready : pending;
		for (const id of step) done.add(id);
		order.push(...step);
		pending = pending.filter((id) => !done.has(id));
	}
	for (const id of order) {
		const h = readSessionHistory(host, id, q.exclude);
		if (h === null) {
			unreadable += 1;
			continue;
		}
		sessions += 1;
		read.add(id);
		const origin = origins.get(id);
		const cut = origin !== undefined && read.has(origin.session) ? origin.afterSeq : -1;
		const ref: SessionRef = { id, updatedAt: h.updatedAt, derivedTitle: h.derivedTitle };
		for (const e of h.rows) {
			if (e.seq <= cut) continue;
			n += 1;
			if (terms.length === 0) continue;
			const text = searchText(e);
			const hit: number[] = [];
			terms.forEach((t, j) => {
				if (text.includes(t)) {
					df[j]! += 1;
					hit.push(j);
				}
			});
			if (hit.length > 0) candidates.push({ session: ref, evidence: e, hit });
		}
		for (const s of h.withheld) if (s > cut) withheld += 1;
	}
	const idf = df.map((d) => termIdf(n, d));
	const ranked: ProjectHit[] = candidates.map((c) => ({
		session: c.session,
		evidence: c.evidence,
		score: priorScore(
			c.hit.reduce((s, j) => s + idf[j]!, 0),
			c.evidence,
		),
		matched: c.hit.length,
	}));
	ranked.sort(projectRankOrder);
	return { hits: ranked.slice(0, q.limit), total: ranked.length, terms, sessions, withheld, unreadable };
}

/** The title a hit shows: the name the person gave the session, else the derived one; one line, at most 60 characters. */
export function sessionLabel(root: string, ref: SessionRef): string {
	const t = (readSessionName(root, ref.id) ?? ref.derivedTitle).replace(/[\r\n\t ]+/g, " ").trim();
	return t.length <= 60 ? t : `${t.slice(0, 59)}…`;
}

/** The date a hit shows: the session's last activity, UTC. */
export const sessionDate = (updatedAt: number): string => (updatedAt > 0 ? new Date(updatedAt).toISOString().slice(0, 10) : "date unknown");
