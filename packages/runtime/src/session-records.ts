/**
 * ADR-0063 M2 — session records (spec `spec-m2-session-records-2026-11-27`, rev 1.2).
 *
 * A record is a short, typed, append-only statement with its evidence. The
 * session log stores committed batches as `context_records` events; this
 * module owns everything core does not know: the vocabulary, the provenance
 * gate on user authority, the authority-aware reducer, the derived cursor,
 * the batch identity and the batch writer. Nothing here is on a run's path
 * yet, and M2 never projects records (M3 does).
 *
 * The active vocabulary is ADR-0063 § 5's four kinds. `change` and `fix` are
 * deferred vocabulary (the owner and GPT, 2026-11-27): E2's probe groups
 * decide whether they are ever added; until then they are unknown kinds.
 */
import type { Event, EventInput } from "@vincemakes/kiso-core";
import { estimateTokens } from "./estimate-tokens.js";
import { humanSurfaces, locateQuote, occurrences, type EvidenceOwner, type EvidenceRef, type Quote } from "./provenance.js";
import { MAX_RECORD_CHARS, recordRefusal } from "./records-admission.js";
import { verifyRecord } from "./records-integrity.js";

export { MAX_RECORD_CHARS };

export const RECORD_KINDS = ["constraint", "decision", "rejection", "correction"] as const;
export type RecordKind = (typeof RECORD_KINDS)[number];
export type RecordAuthority = "user" | "external" | "model" | "tool";

/** The ADR-0063 § 5 envelope, with ADR-0064's EvidenceRef and Quote. */
export interface SessionRecord {
	readonly id: string;
	readonly kind: RecordKind;
	readonly text: string;
	readonly authority: RecordAuthority;
	readonly quote?: Quote;
	/** where the quote sits in the person's text at `quote.seq` (UTF-16 offsets); present only when it occurs exactly once */
	readonly position?: { readonly startOffset: number; readonly endOffset: number };
	readonly evidence: readonly EvidenceRef[];
	readonly scope?: { readonly paths?: readonly string[]; readonly symbols?: readonly string[]; readonly subsystem?: string };
	readonly freshness: "durable" | "historical-observation" | "needs-revalidation";
	readonly observedAt?: number;
	readonly verifiedAt?: number;
	readonly validFrom?: number;
	readonly validUntil?: number;
	readonly supersedes?: readonly string[];
	readonly derivedFrom?: readonly string[];
}

/** What the extractor proposes; the runtime decides what commits. */
export type RecordCandidate = Omit<SessionRecord, "id" | "freshness"> & { readonly freshness?: SessionRecord["freshness"] };

export type Admission = { readonly record: SessionRecord; readonly dropped?: undefined } | { readonly record?: undefined; readonly dropped: string };

/**
 * Validate one candidate against the session's own log. A `user` claim
 * keeps the EXACT source bytes `locateQuote` returns. When the quote fails,
 * the record is DROPPED, whatever its kind: a downgrade to `model` would
 * keep its text's attribution ("the user decided …") with no evidence
 * behind it (GPT's M2a review, 2026-11-27; this reverses rev 1's
 * "a decision downgrades").
 * The extractor cannot assert `tool` or `external` authority: who asserted a
 * statement is evidence it cannot supply, so such a claim commits as `model`.
 */
export function admitRecord(events: readonly Event[], owner: EvidenceOwner, id: string, c: RecordCandidate): Admission {
	if (!(RECORD_KINDS as readonly string[]).includes(c.kind)) return { dropped: `unknown kind ${c.kind}` };
	if (c.text.trim() === "") return { dropped: "empty text" };
	const refused = recordRefusal(c.text, c.quote?.span);
	if (refused !== null) return { dropped: refused };
	const freshness = c.freshness ?? "durable";
	const { position: _claimed, ...rest } = c; // a position is the runtime's to find, never a candidate's to assert
	if (c.authority !== "user") return { record: { ...rest, id, freshness, authority: "model" } };
	const located = c.quote !== undefined && c.quote.owner === owner ? locateQuote(events, c.quote) : null;
	if (located !== null) {
		// records integrity (rev 2 § 3): the quote must also SUPPORT the text. An unparsed quote still commits (stored,
		// auditable; the reducer keeps it out of the projection); a supported fact that the text contradicts does not.
		const v = verifyRecord({ text: c.text, authority: "user", quote: located });
		if ("unverified" in v && v.unverified !== "unparsed") return { dropped: v.unverified };
		const bytes = recordRefusal(c.text, located.span); // the committed bytes are the source's, not the candidate's
		if (bytes !== null) return { dropped: bytes };
		const at = occurrences(humanSurfaces(events).find((s) => s.event.seq === located.seq)!.surface, located.span);
		return { record: { ...rest, id, freshness, quote: located, ...(at.length === 1 ? { position: at[0]! } : {}) } };
	}
	return { dropped: "user quote failed the provenance check" };
}

const RANK: Record<RecordAuthority, number> = { user: 3, external: 2, model: 1, tool: 1 };

/**
 * ADR-0063 § 5.1: a lower authority never supersedes a higher one. The
 * matrix's "per kind" cells (model or tool superseding tool) are closed:
 * no active kind allows them.
 */
export function validSupersession(source: Pick<SessionRecord, "authority" | "kind">, target: Pick<SessionRecord, "authority" | "kind">): boolean {
	if (target.authority === "tool" && (source.authority === "model" || source.authority === "tool")) return false;
	return RANK[source.authority] >= RANK[target.authority];
}

export type IgnoredSupersession = { readonly source: string; readonly target: string; readonly why: string };

/** The active set: a pure function of the committed batches, in log order. */
export function reduceRecords(events: readonly Event[]): { readonly active: readonly SessionRecord[]; readonly ignored: readonly IgnoredSupersession[] } {
	const all: SessionRecord[] = [];
	const byId = new Map<string, SessionRecord>();
	const retired = new Set<string>();
	const ignored: IgnoredSupersession[] = [];
	for (const ev of events) {
		if (ev.type !== "context_records") continue;
		for (const r of ev.records as readonly SessionRecord[]) {
			for (const t of r.supersedes ?? []) {
				const target = byId.get(t);
				if (target === undefined) ignored.push({ source: r.id, target: t, why: "unknown target" });
				else if (!validSupersession(r, target)) ignored.push({ source: r.id, target: t, why: `${r.authority} cannot supersede ${target.authority}` });
				else retired.add(t);
			}
			all.push(r);
			byId.set(r.id, r);
		}
	}
	return { active: all.filter((r) => !retired.has(r.id)), ignored };
}

/** `sessionRecordCoverage`, derived: the furthest committed batch; −1 before any. */
export function recordCoverage(events: readonly Event[]): number {
	let to = -1;
	for (const ev of events) if (ev.type === "context_records" && ev.coversToSeq > to) to = ev.coversToSeq;
	return to;
}

/**
 * The M2 batch writer: the event to append for (from, to], or null when
 * the cursor already reached the target (no batch for an empty range).
 * M2 never writes `projection`; M3 is its first legal writer.
 */
export function recordsBatch(sessionId: string, coversFromSeq: number, coversToSeq: number, checkpoint: number | "none", records: readonly SessionRecord[], projection?: string, semanticsVersion?: number): (EventInput & { type: "context_records" }) | null {
	if (coversFromSeq >= coversToSeq) return null;
	return { type: "context_records", batchKey: batchKey(sessionId, coversFromSeq, coversToSeq, checkpoint), coversFromSeq, coversToSeq, records, ...(projection !== undefined ? { projection } : {}), ...(semanticsVersion !== undefined ? { semanticsVersion } : {}) };
}

/**
 * ADR-0063 M3 — the projection's bytes (spec rev 1): the active set with
 * exact-text duplicates folded (case and whitespace), one `- {kind}: {text}`
 * line per record in batch order, the OLDEST dropped until the block fits
 * `capTokens`. No quotes and no priority: the offline curation round
 * (2026-11-30) measured neither as helping. "" when nothing is active.
 */
/**
 * The block's first lines. `source: "system"` is kiso-internal provenance and
 * the provider adapters drop it, so on the wire the block is a plain user
 * message: it has to say what it is, and state ADR-0063's priority
 * ("Priority stated in the projection"). Counted inside the cap.
 */
export const PROJECTION_HEADER =
	"Session records: program-derived context kept from earlier in this session, not a new request from the person.\n" +
	"Priority: the person's newest words > newer records > older records > the checkpoint summary > your own inference.";

export function renderProjection(active: readonly SessionRecord[], capTokens: number): string {
	const seen = new Set<string>();
	let lines = active
		.filter((r) => {
			const key = r.text.toLowerCase().replace(/\s+/g, " ").trim();
			return seen.has(key) ? false : (seen.add(key), true);
		})
		.map((r) => `- ${r.kind}: ${r.text}`);
	const block = (ls: readonly string[]): string => `${PROJECTION_HEADER}\n\n${ls.join("\n")}`;
	while (lines.length > 0 && estimateTokens([{ role: "user", content: block(lines) }]) > capTokens) lines = lines.slice(1);
	// no active record renders "" (it supersedes an earlier block), never a bare header
	return lines.length === 0 ? "" : block(lines);
}

/** The budget-sized cap: 1% of the context window, between 600 and 3,000 tokens. */
export const projectionCap = (windowTokens: number): number => Math.min(3000, Math.max(600, Math.round(windowTokens * 0.01)));

/** ADR-0063 § 5.3 batch identity: session, range and checkpoint (`summarized` seq, or "none"). */
export const batchKey = (sessionId: string, coversFromSeq: number, coversToSeq: number, checkpoint: number | "none"): string =>
	`${sessionId}:${coversFromSeq}:${coversToSeq}:${checkpoint}`;
