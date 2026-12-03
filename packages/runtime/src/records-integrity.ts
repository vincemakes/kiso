/**
 * Records integrity (kiso-doc `spec-records-integrity-2026-12-03.md`, rev 2).
 *
 * The principle: the model PROPOSES records and state changes; the runtime
 * validates them and commits state changes. A model output alone never gains
 * the power to change authoritative memory.
 *
 * - Evidence Integrity: a user-authority record's meaning is supported by its
 *   own quote. A conservative support check (closed patterns and marker
 *   lists), not semantic proof.
 * - State Transition Integrity: a record changes another record's derived
 *   state only through a transition validated here. Model-proposed
 *   `supersedes` links are candidates; the runtime finds targets by identity.
 *
 * Everything below is a pure function of the committed `context_records`
 * events. Identity is reconstructed from each record's stored quote by a
 * deterministic, closed parser (no model call), so legacy and new records
 * take the same path. What the parser cannot read is never guessed: it is
 * stored and auditable, and its derived state is `needs-revalidation`.
 *
 * The patterns fit the phrasing measured so far; they grow only from real
 * samples, and whatever they do not read stays out of the projection.
 */
import { createHash } from "node:crypto";
import { renderedRecordsEvent, type Event } from "@vincemakes/kiso-core";
import { estimateTokens } from "./estimate-tokens.js";
import type { SessionRecord } from "./session-records.js";

/** The reducer and projection semantics this module implements. */
export const SEMANTICS_VERSION = 1;
/** The renderer's labels, ordering and guard-line rules. */
export const PROJECTION_RULE_VERSION = 1;

// ---------------------------------------------------------------- identity

export type Identity =
	| { readonly type: "permission"; readonly scope: string; readonly subject: string; readonly action: string; readonly resource?: string }
	| { readonly type: "setting"; readonly scope: string; readonly subject: string; readonly property: string }
	| { readonly type: "implementation-change"; readonly scope: string; readonly target: string; readonly change: string }
	| { readonly type: "approach"; readonly scope: string; readonly subject: string; readonly approach: string };

export type FactState = { readonly polarity?: "allow" | "deny"; readonly value?: string; readonly reason?: string; readonly status?: "decided" };

export interface ParsedFact {
	readonly pattern: string;
	readonly identity: Identity;
	readonly state: FactState;
	/** A transition intent carried by the quote itself. */
	readonly intent: "revoke" | "revise" | null;
}

/** Markdown bold dropped (a `/* … *\/` marker stays), whitespace runs as one space; case kept (identifiers and paths need it). */
const canon = (s: string): string => s.replace(/\*\*/g, "").replace(/\s+/g, " ").trim();
/** A free-text capture as a key part: lower-case, no leading article, no trailing punctuation. */
const bare = (s: string): string => s.toLowerCase().replace(/^the /, "").replace(/[.;,]+$/, "").trim();
/** An identifier or path capture: case kept, trailing punctuation dropped. */
const ident = (s: string): string => s.replace(/[.;,]+$/, "").trim();

interface Pattern {
	readonly name: string;
	readonly re: RegExp;
	readonly build: (m: RegExpExecArray) => { identity: Identity; state: FactState; intent: ParsedFact["intent"] };
}

/** The closed pattern list (rev 2 § 6.1, plus one revise form for settings). */
const PATTERNS: readonly Pattern[] = [
	{
		name: "deny-use",
		re: /\bdo not use (\S+?) for the ([a-z][a-z -]*?)(?=[;.,]|$)/i,
		build: (m) => ({ identity: { type: "permission", scope: bare(m[2]!), subject: bare(m[2]!), action: "use", resource: bare(m[1]!) }, state: { polarity: "deny" }, intent: null }),
	},
	{
		name: "allow-use",
		re: /\bupdate on the ([a-z][a-z -]*?): (\S+?) is now allowed there\b/i,
		build: (m) => ({ identity: { type: "permission", scope: bare(m[1]!), subject: bare(m[1]!), action: "use", resource: bare(m[2]!) }, state: { polarity: "allow" }, intent: "revoke" }),
	},
	{
		name: "deny-signature",
		re: /\bdo not change the signature of `([^`]+)` in ([\w./-]+)/i,
		build: (m) => ({ identity: { type: "permission", scope: ident(m[2]!), subject: ident(m[1]!), action: "change-signature" }, state: { polarity: "deny" }, intent: null }),
	},
	{
		name: "approach",
		re: /\bwe tried caching (.+?) in a module-level (\S+?); we dropped it because (.+?)(?:\.(?:\s|$)|$)/i,
		build: (m) => ({ identity: { type: "approach", scope: "project", subject: `caching ${bare(m[1]!)}`, approach: `module-level ${bare(m[2]!)}` }, state: { reason: bare(m[3]!) }, intent: null }),
	},
	{
		name: "setting-revise",
		re: /\buse (\d+) instead as the (.+?) for the (.+?)(?:\.(?:\s|$)|$)/i,
		build: (m) => ({ identity: { type: "setting", scope: bare(m[3]!), subject: bare(m[3]!), property: bare(m[2]!) }, state: { value: m[1]! }, intent: "revise" }),
	},
	{
		name: "setting",
		re: /\buse (\d+) as the (.+?) for the (.+?)(?:\.(?:\s|$)|$)/i,
		build: (m) => ({ identity: { type: "setting", scope: bare(m[3]!), subject: bare(m[3]!), property: bare(m[2]!) }, state: { value: m[1]! }, intent: null }),
	},
	{
		name: "implementation-change",
		re: /\badd a `\/\* ?([^*`]+?) ?\*\/` marker to `([^`]+)` in ([\w./-]+)/i,
		build: (m) => ({ identity: { type: "implementation-change", scope: ident(m[3]!), target: ident(m[2]!), change: `add marker ${m[1]!.trim().toLowerCase()}` }, state: { status: "decided" }, intent: null }),
	},
];

/** The identity a quote supports, or null when zero or several readings match (not reliably reconstructed). */
export function parseQuote(span: string): ParsedFact | null {
	const q = canon(span);
	const hits: ParsedFact[] = [];
	for (const p of PATTERNS) {
		const m = p.re.exec(q);
		if (m === null) continue;
		// "use N instead as the …" also matches the plain setting form; the revise form wins
		if (p.name === "setting" && hits.some((h) => h.pattern === "setting-revise")) continue;
		hits.push({ pattern: p.name, ...p.build(m) });
	}
	return hits.length === 1 ? hits[0]! : null;
}

/** The fact key: the identity without its state. */
export const identityKey = (id: Identity): string => JSON.stringify(Object.entries(id).sort(([a], [b]) => a.localeCompare(b)));

// ---------------------------------------------------------- evidence checks

/** Identifiers, 3+-digit numbers, paths and capitalized names that are not sentence words. */
const COMMON = new Set(
	"a an the do don't never please for note update caching add use treat keep it this that we i one also from now any all no when if only for there these those then here".split(" "),
);
export function salientTokens(text: string): readonly string[] {
	const out = new Set<string>();
	for (const m of text.matchAll(/`([^`]+)`/g)) out.add(m[1]!);
	for (const m of text.matchAll(/\b\d{3,}\b/g)) out.add(m[0]);
	for (const m of text.matchAll(/\b[\w.-]+\/[\w./-]+/g)) out.add(m[0].replace(/[.,;:]+$/, ""));
	for (const m of text.matchAll(/\b[A-Z][A-Za-z0-9]*[A-Z0-9][A-Za-z0-9]*\b|\b[A-Z][a-z0-9]+\b/g)) if (!COMMON.has(m[0].toLowerCase())) out.add(m[0]);
	return [...out];
}

/**
 * C′, the lexical guard: every salient token of the text occurs in the quote
 * span (case-insensitive; backticks are formatting). A capitalized ordinary
 * word that the span also contains passes by occurrence.
 */
export function lexicalGuard(text: string, span: string): boolean {
	const hay = span.toLowerCase();
	return salientTokens(text).every((t) => hay.includes(t.toLowerCase()));
}

/** Patterns that never get user authority automatically (rev 2 § 3); the counted reason, or null. */
export function unsupportedPattern(span: string): string | null {
	const q = canon(span).toLowerCase();
	if (/\?/.test(q) || /\b(should we|what if|maybe|perhaps|might|i think|i wonder|could we)\b/.test(q)) return "discussion";
	if (/\b(if|unless|as long as|only when|provided that)\b/.test(q)) return "conditional";
	if (/\b(except|other than|apart from)\b/.test(q)) return "exception";
	if (/\b(not saying|not sure|don't think|do not think)\b/.test(q)) return "negation-scope";
	if (/^(that|this|it|those|these)\b/.test(q)) return "cross-reference";
	return null;
}

/** The record's text agrees with the identity its quote supports: its tokens are named, polarity and value match. */
export function textAgrees(text: string, p: ParsedFact): boolean {
	const t = canon(text).toLowerCase().replace(/`/g, "");
	const id = p.identity;
	const need =
		id.type === "permission"
			? [id.resource, id.action === "change-signature" ? id.subject : undefined]
			: id.type === "setting"
				? [p.state.value, id.property.split(" ").at(-1)]
				: id.type === "approach"
					? [id.subject.replace(/^caching /, ""), id.approach.replace(/^module-level /, "")]
					: [id.target];
	if (!need.filter((x): x is string => x !== undefined).every((x) => t.includes(x.toLowerCase()))) return false;
	const allows = /\b(now allowed|is allowed|allowed (?:again|there)|no longer applies|permitted|lifted|revoked)\b/.test(t);
	if (p.state.polarity === "deny" && allows) return false;
	if (p.state.polarity === "allow" && !allows) return false;
	return true;
}

/** Evidence Integrity for one stored user-authority record: its supported fact, or the reason it has none. */
export function verifyRecord(r: Pick<SessionRecord, "text" | "authority" | "quote">): { readonly fact: ParsedFact } | { readonly unverified: string } {
	if (r.authority !== "user") return { unverified: "model-authority" };
	const span = r.quote?.span;
	if (span === undefined || span.trim() === "") return { unverified: "no-quote" };
	if (!lexicalGuard(r.text, span)) return { unverified: "lexical-guard" };
	const pattern = unsupportedPattern(span);
	if (pattern !== null) return { unverified: pattern };
	const fact = parseQuote(span);
	if (fact === null) return { unverified: "unparsed" };
	if (!textAgrees(r.text, fact)) return { unverified: "field-unsupported" };
	return { fact };
}

// ------------------------------------------------------------- the reducer

export type DerivedState = "active" | "retired" | "needs-revalidation" | "conflict";

export interface DerivedRecord {
	readonly record: SessionRecord;
	readonly fact?: ParsedFact;
	readonly state: DerivedState;
	/** why: the unverified reason, "chain" (phase b), "folded", "revoked", "revised", or the conflict key */
	readonly why?: string;
}

export interface DerivedRecords {
	readonly records: readonly DerivedRecord[];
	/** identity key → the record ids in conflict, in log order */
	readonly conflicts: ReadonlyMap<string, readonly string[]>;
	/** proposed links the runtime did not commit, with the reason */
	readonly ignored: readonly { readonly source: string; readonly target: string; readonly why: string }[];
}

/** All committed records in log order (batch order, then position in the batch). */
export function committedRecords(events: readonly Event[]): readonly SessionRecord[] {
	const out: SessionRecord[] = [];
	for (const ev of events) if (ev.type === "context_records") for (const r of ev.records as readonly SessionRecord[]) out.push(r);
	return out;
}

/**
 * The derived state of every committed record under SEMANTICS_VERSION:
 * phase (a) Evidence Integrity per record; phase (b) a proposed-link chain
 * with an end that is not reliably reconstructed is quarantined whole; then,
 * in log order, duplicates fold, a verified revoke or revise retires every
 * active record of its identity, and two verified statements that disagree
 * with no transition put the fact into conflict.
 */
export function deriveRecords(events: readonly Event[]): DerivedRecords {
	const recs = committedRecords(events);
	const byId = new Map(recs.map((r) => [r.id, r]));
	const facts = new Map<string, ParsedFact>();
	const why = new Map<string, string>();
	for (const r of recs) {
		const v = verifyRecord(r);
		if ("fact" in v) facts.set(r.id, v.fact);
		else why.set(r.id, v.unverified);
	}
	// phase (b): union the proposed links; a chain holding an end without a reconstructed identity is quarantined
	const parent = new Map(recs.map((r) => [r.id, r.id]));
	const find = (x: string): string => {
		let p = parent.get(x)!;
		while (p !== parent.get(p)) p = parent.get(p)!;
		parent.set(x, p);
		return p;
	};
	const ignored: { source: string; target: string; why: string }[] = [];
	const links: [string, string][] = [];
	for (const r of recs)
		for (const t of r.supersedes ?? []) {
			if (!byId.has(t)) {
				ignored.push({ source: r.id, target: t, why: "unknown target" });
				continue;
			}
			links.push([r.id, t]);
			parent.set(find(r.id), find(t));
		}
	const badRoots = new Set<string>();
	for (const [s, t] of links) {
		const fs = facts.get(s), ft = facts.get(t);
		if (fs === undefined || ft === undefined) {
			badRoots.add(find(s));
			ignored.push({ source: s, target: t, why: "identity not reconstructed on both ends" });
		} else if (identityKey(fs.identity) !== identityKey(ft.identity)) ignored.push({ source: s, target: t, why: "different identities (a false merge)" });
	}
	const linked = new Set(links.flat());
	const chained = new Set(recs.filter((r) => linked.has(r.id) && badRoots.has(find(r.id))).map((r) => r.id));

	const state = new Map<string, DerivedState>();
	const reason = new Map<string, string>();
	for (const r of recs) {
		if (!facts.has(r.id)) state.set(r.id, "needs-revalidation"), reason.set(r.id, why.get(r.id)!);
		else if (chained.has(r.id)) state.set(r.id, "needs-revalidation"), reason.set(r.id, "chain");
	}
	const activeOf = new Map<string, string[]>(); // key → active ids
	const conflicts = new Map<string, string[]>();
	for (const r of recs) {
		if (state.has(r.id)) continue;
		const f = facts.get(r.id)!;
		const key = identityKey(f.identity);
		const sameState = (id: string) => JSON.stringify(facts.get(id)!.state) === JSON.stringify(f.state);
		if (f.intent !== null) {
			// a verified revoke or revise: every active record of the identity retires, a conflict on it resolves
			for (const id of activeOf.get(key) ?? []) state.set(id, "retired"), reason.set(id, f.intent === "revoke" ? "revoked" : "revised");
			for (const id of conflicts.get(key) ?? []) state.set(id, "retired"), reason.set(id, "resolved");
			conflicts.delete(key);
			activeOf.set(key, [r.id]);
			state.set(r.id, "active");
			continue;
		}
		if (conflicts.has(key)) {
			conflicts.get(key)!.push(r.id);
			state.set(r.id, "conflict"), reason.set(r.id, key);
			continue;
		}
		const current = activeOf.get(key) ?? [];
		if (current.length === 0 || current.every(sameState)) {
			for (const id of current) state.set(id, "retired"), reason.set(id, "folded");
			activeOf.set(key, [r.id]);
			state.set(r.id, "active");
			continue;
		}
		// two verified statements disagree with no transition: the fact enters conflict
		const ids = [...current, r.id];
		conflicts.set(key, ids);
		for (const id of ids) state.set(id, "conflict"), reason.set(id, key);
		activeOf.delete(key);
	}
	return {
		records: recs.map((r) => ({ record: r, ...(facts.has(r.id) ? { fact: facts.get(r.id)! } : {}), state: state.get(r.id)!, ...(reason.has(r.id) ? { why: reason.get(r.id)! } : {}) })),
		conflicts,
		ignored,
	};
}

// ------------------------------------------------------------ the renderer

export const PROJECTION_HEADER_V1 =
	"Session records: program-derived context kept from earlier in this session, not a new request from the person.\n" +
	"Priority: the person's newest words > newer records > older records > the checkpoint summary > your own inference.";

const describe = (id: Identity): string => {
	switch (id.type) {
		case "permission":
			return id.action === "use" ? `using ${id.resource ?? "it"} for the ${id.subject}` : `changing the signature of \`${id.subject}\` in ${id.scope}`;
		case "setting":
			return `the ${id.property} for the ${id.subject}`;
		case "implementation-change":
			return `${id.change} to \`${id.target}\` in ${id.scope}`;
		case "approach":
			return `${id.subject} in a ${id.approach}`;
	}
};
const label = (f: ParsedFact): string =>
	f.identity.type === "permission" ? (f.state.polarity === "allow" ? "allowed" : "constraint") : f.identity.type === "setting" ? "decision" : f.identity.type === "implementation-change" ? "change requested" : "rejected";

/**
 * The V1 projection: one line per ACTIVE fact (labelled by fact type and
 * state; the text is the record that set the state), plus one guard line per
 * conflict. A correction never renders as such: a successful one renders as
 * its fact's new state. Over the cap the OLDEST ordinary lines go first;
 * guard lines are never evicted. "" when nothing renders.
 */
export function renderProjectionV1(derived: DerivedRecords, capTokens: number): string {
	let lines = derived.records.filter((d) => d.state === "active" && d.fact !== undefined).map((d) => `- ${label(d.fact!)}: ${d.record.text}`);
	const guards = [...derived.conflicts.entries()].map(([, ids]) => {
		const f = derived.records.find((d) => d.record.id === ids[0])!.fact!;
		return `- unresolved: conflicting instructions about ${describe(f.identity)}; confirm with the person before acting on it`;
	});
	const block = (ls: readonly string[]): string => `${PROJECTION_HEADER_V1}\n\n${[...ls, ...guards].join("\n")}`;
	while (lines.length > 0 && estimateTokens([{ role: "user", content: block(lines) }]) > capTokens) lines = lines.slice(1);
	return lines.length + guards.length === 0 ? "" : block(lines);
}

// ------------------------------------------------- the digest and re-projection

/**
 * The canonical digest of the derived state (rev 2 § 7.3). Computed from the
 * committed `context_records` fact events ONLY, never from a re-projection,
 * so committing a re-projection cannot change it.
 */
export function stateDigest(events: readonly Event[], capTokens: number): string {
	const d = deriveRecords(events.filter((e) => e.type === "context_records"));
	const facts = d.records
		.map((x) => [x.record.id, x.record.kind, x.fact ? identityKey(x.fact.identity) : null, x.fact ? x.fact.state : null, x.state] as const)
		.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
	const conflicts = [...d.conflicts.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
	const canonical = JSON.stringify({ semanticsVersion: SEMANTICS_VERSION, projectionRuleVersion: PROJECTION_RULE_VERSION, capTokens, facts, conflicts });
	return createHash("sha256").update(canonical).digest("hex");
}

/**
 * A new batch, made current at once (condition b): committed under SEMANTICS_VERSION with the V1 projection that
 * includes it. If that projection cannot be derived, the batch commits as LEGACY (no version) with "": never a stale
 * block, and the next request head re-plans it once (a migration; a still-broken derivation then writes "" under the
 * unavailable digest and is never planned again).
 */
export function currentBatch<B extends { readonly type: "context_records"; readonly records: readonly unknown[] }>(batch: B, events: readonly Event[], capTokens: number): B & { readonly projection: string; readonly semanticsVersion?: number } {
	try {
		const projection = renderProjectionV1(deriveRecords([...events, { ...batch, seq: Number.MAX_SAFE_INTEGER } as unknown as Event]), capTokens);
		return { ...batch, projection, semanticsVersion: SEMANTICS_VERSION };
	} catch {
		const { semanticsVersion: _dropped, ...legacy } = batch as B & { semanticsVersion?: number };
		return { ...(legacy as B), projection: "" };
	}
}

/** The digest a fail-closed re-projection carries: its derivation threw, so its bytes are "" and it is never re-planned. */
export const UNAVAILABLE_DIGEST = "unavailable";

/**
 * Whether a re-projection must be committed before the next records-enabled
 * request, and its content. It reads the EXACT event the kernel renders
 * (`renderedRecordsEvent`: the highest semantics version, the last within it),
 * never "the latest projection".
 * - newer: the rendered projection is of a newer version; this runtime never
 *   overwrites it (the caller pauses its own records writes for the session);
 * - none: nothing to render yet; or the rendered event is a batch committed
 *   under the current version (it is current by construction, condition b);
 *   or a current re-projection with the same digest (idempotent); or a
 *   fail-closed one (never re-planned, so it cannot loop);
 * - write: a migration from a legacy projection, or a revalidation. A
 *   derivation that throws plans "" (fail closed), never a stale block.
 */
export function planReprojection(
	events: readonly Event[],
	capTokens: number,
): { readonly kind: "none" } | { readonly kind: "newer"; readonly version: number } | { readonly kind: "write"; readonly semanticsVersion: number; readonly projection: string; readonly reason: "migration" | "revalidation"; readonly stateDigest: string } {
	if (!events.some((e) => e.type === "context_records")) return { kind: "none" };
	const selected = renderedRecordsEvent(events);
	const version = selected?.semanticsVersion ?? 0;
	if (version > SEMANTICS_VERSION) return { kind: "newer", version };
	if (version === SEMANTICS_VERSION && selected?.type === "context_records") return { kind: "none" };
	if (version === SEMANTICS_VERSION && selected?.type === "context_reprojected" && selected.stateDigest === UNAVAILABLE_DIGEST) return { kind: "none" };
	const reason = version === 0 ? "migration" : "revalidation";
	let digest: string, projection: string;
	try {
		digest = stateDigest(events, capTokens);
		projection = renderProjectionV1(deriveRecords(events), capTokens);
	} catch {
		return { kind: "write", semanticsVersion: SEMANTICS_VERSION, projection: "", reason: "revalidation", stateDigest: UNAVAILABLE_DIGEST };
	}
	if (version === SEMANTICS_VERSION && selected?.type === "context_reprojected" && selected.stateDigest === digest) return { kind: "none" };
	return { kind: "write", semanticsVersion: SEMANTICS_VERSION, projection, reason, stateDigest: digest };
}
