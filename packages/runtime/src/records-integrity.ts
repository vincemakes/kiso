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
 * Everything below is a pure function of the committed log. Identity is
 * reconstructed from each record's stored quote by a deterministic, closed
 * parser (no model call), so legacy and new records take the same path. What
 * the parser cannot read is never guessed: it is stored and auditable, and
 * its derived state is `needs-revalidation`. Rev 3 adds the user change
 * channel (`records-channel.ts`): a change the person states in one of its
 * forms is read from their own input, up to the newest one, so an extraction
 * that omits a revocation never leaves the old fact active.
 *
 * The patterns fit the phrasing measured so far; they grow only from real
 * samples, and whatever they do not read stays out of the projection.
 */
import { createHash } from "node:crypto";
import { renderedRecordsEvent, resolveHistory, type Event } from "@vincemakes/kiso-core";
import { estimateTokens } from "./estimate-tokens.js";
import { occurrences } from "./provenance.js";
import { recordRefusal } from "./records-admission.js";
import { bare, canon, changeSignal, GRAMMAR_VERSION, humanSources, maySignal, readChange, unsupportedPattern, type Sentence, type Source } from "./records-channel.js";
import type { SessionRecord } from "./session-records.js";

export { unsupportedPattern };

/** The reducer and projection semantics this module implements. */
export const SEMANTICS_VERSION = 2;
/** The renderer's labels, ordering and guard-line rules. */
export const PROJECTION_RULE_VERSION = 2;

// ---------------------------------------------------------------- identity

export type Identity =
	| { readonly type: "permission"; readonly scope: string; readonly subject: string; readonly action: string; readonly resource?: string }
	| { readonly type: "setting"; readonly scope: string; readonly subject: string; readonly property: string }
	| { readonly type: "implementation-change"; readonly scope: string; readonly target: string; readonly change: string }
	| { readonly type: "approach"; readonly scope: string; readonly subject: string; readonly approach: string };

export type FactState = { readonly polarity?: "allow" | "deny"; readonly value?: string; readonly reason?: string; readonly status?: "decided" | "withdrawn" };

export interface ParsedFact {
	readonly pattern: string;
	readonly identity: Identity;
	readonly state: FactState;
	/** A transition intent carried by the quote itself. */
	readonly intent: "revoke" | "revise" | null;
}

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

/** Evidence Integrity for one user-authority record: its supported fact, or the reason it has none. `read` is the parser of its source path. */
export function verifyRecord(r: Pick<SessionRecord, "text" | "authority" | "quote">, read: (span: string) => ParsedFact | null = parseQuote): { readonly fact: ParsedFact } | { readonly unverified: string } {
	if (r.authority !== "user") return { unverified: "model-authority" };
	const span = r.quote?.span;
	if (span === undefined || span.trim() === "") return { unverified: "no-quote" };
	if (!lexicalGuard(r.text, span)) return { unverified: "lexical-guard" };
	const pattern = unsupportedPattern(span);
	if (pattern !== null) return { unverified: pattern };
	const fact = read(span);
	if (fact === null) return { unverified: "unparsed" };
	if (!textAgrees(r.text, fact)) return { unverified: "field-unsupported" };
	return { fact };
}

// ------------------------------------------------------------- the reducer

export type DerivedState = "active" | "retired" | "needs-revalidation" | "conflict";

/** A derived record's identity: where in the person's own input it was read, and under which grammar. Never persisted. */
export interface ChannelOrigin {
	readonly source: "user_input";
	readonly sourceSeq: number;
	readonly spanStart: number;
	readonly spanEnd: number;
	readonly grammarVersion: number;
}

export interface DerivedRecord {
	readonly record: SessionRecord;
	readonly fact?: ParsedFact;
	readonly state: DerivedState;
	/** why: the unverified reason, a source-position reason ("source-missing", "ambiguous-source", "source-mismatch"), "context", "retracted", "disagrees-with-source", "chain" (legacy links), "folded", "revoked", "revised", "resolved", or the conflict key */
	readonly why?: string;
	/** set on a record the runtime derived from the person's own input; absent on a committed one */
	readonly origin?: ChannelOrigin;
}

/** What one fact did to another, and the statement that did it. */
export interface Transition {
	readonly target: string;
	readonly effect: "revoked" | "revised" | "resolved" | "folded" | "conflict";
	readonly by: { readonly id: string; readonly sourceSeq: number; readonly spanStart: number };
}

/** An audit reading of a sentence: it moves no state, is never rendered or sent, and is not part of the digest. */
export interface Signal {
	readonly sourceSeq: number;
	readonly spanStart: number;
	readonly spanEnd: number;
	readonly targetIds: readonly string[];
	readonly kind: "possible-change" | "cancelled" | "retraction-unclear";
}

export interface DerivedRecords {
	/** committed and derived records, in the order the person said them */
	readonly records: readonly DerivedRecord[];
	/** identity key → the record ids in conflict, in statement order */
	readonly conflicts: ReadonlyMap<string, readonly string[]>;
	/** proposed links the runtime did not commit, with the reason */
	readonly ignored: readonly { readonly source: string; readonly target: string; readonly why: string }[];
	readonly transitions: readonly Transition[];
	readonly signals: readonly Signal[];
	/** derived candidates that failed admission: they have no power */
	readonly rejected: readonly { readonly sourceSeq: number; readonly spanStart: number; readonly why: string }[];
	/** the newest input the change channel read, -1 when none */
	readonly reconciledThrough: number;
}

/** All committed records in log order (batch order, then position in the batch). */
export function committedRecords(events: readonly Event[]): readonly SessionRecord[] {
	const out: SessionRecord[] = [];
	for (const ev of events) if (ev.type === "context_records") for (const r of ev.records as readonly SessionRecord[]) out.push(r);
	return out;
}

/** Where a fact was said: the input, and the offsets in the person's text. */
interface Place {
	readonly seq: number;
	readonly at: number;
	readonly end: number;
}

/**
 * The position of a record's quote, which must be unique: one sentence given
 * as an example and again as an instruction cannot be told apart. A position
 * stored at admission must agree with the log.
 */
function positionOf(r: SessionRecord, source: Source | undefined): Place | { readonly unplaced: string } {
	if (source === undefined) return { unplaced: "source-missing" };
	const found = occurrences(source.surface, r.quote!.span);
	if (found.length !== 1) return { unplaced: found.length === 0 ? "source-missing" : "ambiguous-source" };
	const { startOffset, endOffset } = found[0]!;
	if (r.position !== undefined && (r.position.startOffset !== startOffset || r.position.endOffset !== endOffset)) return { unplaced: "source-mismatch" };
	return { seq: source.seq, at: startOffset, end: endOffset };
}

const overlaps = (p: Place, s: Sentence): boolean => p.at < s.at + s.text.length && p.end > s.at;
const within = (p: Place, s: Sentence): boolean => p.at >= s.at && p.end <= s.at + s.text.length;
/**
 * The context check over the sentences a quote lies in. A rejection is a past
 * narrative by nature, so narrative is not an exclusion here; and a
 * cross-reference ("It is for …") only unsupports a claim that BEGINS in it.
 */
const contextOf = (p: Place, source: Source): "context" | "retracted" | null => {
	const said = source.sentences.filter((s) => overlaps(p, s));
	if (said.some((s) => s.retracted !== null)) return "retracted";
	return said.some((s, i) => s.excluded !== null && (s.excluded !== "cross-reference" || i === 0)) ? "context" : null;
};

type Step = Place & { readonly rank: number } & ({ readonly kind: "fact"; readonly id: string } | { readonly kind: "sentence"; readonly sentence: Sentence });

/**
 * The derived state of every record under SEMANTICS_VERSION.
 *
 * Per record: Evidence Integrity on its quote, a unique source position, and
 * the context check (a quote cut out of a sentence that is not an
 * instruction, or one taken back, gets no authority). Legacy links only: a
 * proposed-link chain with an end that is not reliably reconstructed is
 * quarantined whole. The change channel reads the person's typed inputs up to
 * the horizon, by default the newest. Then, in the order the person SAID
 * things, never the order batches were committed: duplicates fold, a verified
 * revoke or revise retires every active record of its identity, and two
 * verified statements that disagree with no transition put the fact into
 * conflict. Nothing else moves a state.
 *
 * `horizon` reads the person's inputs as of that seq (the extractor decides
 * over a range from the state at its start). `audit: false` skips the signals,
 * which no state depends on: a request head has no reader for them.
 */
export function deriveRecords(events: readonly Event[], horizon: number = Number.MAX_SAFE_INTEGER, audit = true): DerivedRecords {
	const recs = committedRecords(events);
	const sources = humanSources(events);
	const facts = new Map<string, ParsedFact>();
	const state = new Map<string, DerivedState>();
	const reason = new Map<string, string>();
	const hold = (id: string, why: string): void => void (state.set(id, "needs-revalidation"), reason.set(id, why));
	const places = new Map<string, Place>();
	for (const r of recs) {
		places.set(r.id, { seq: r.quote?.seq ?? r.evidence?.[0]?.seq ?? Number.MAX_SAFE_INTEGER, at: 0, end: 0 });
		const v = verifyRecord(r);
		if (!("fact" in v)) {
			hold(r.id, v.unverified);
			continue;
		}
		facts.set(r.id, v.fact);
		const source = sources.get(r.quote!.seq);
		const p = positionOf(r, source);
		if ("unplaced" in p) {
			hold(r.id, p.unplaced);
			continue;
		}
		places.set(r.id, p);
		const context = contextOf(p, source!);
		if (context !== null) hold(r.id, context);
	}
	const ignored = quarantineLegacyLinks(events, recs, facts, hold);

	// the change channel. No batch, no evidence owner and no rendered block: nothing is derived
	const owner = recs.find((r) => r.quote !== undefined)?.quote!.owner ?? ownerOf(events);
	const derived: SessionRecord[] = [];
	const origins = new Map<string, ChannelOrigin>();
	const rejected: { sourceSeq: number; spanStart: number; why: string }[] = [];
	const steps: Step[] = [];
	let reconciledThrough = -1;
	for (const source of sources.values()) {
		if (owner === undefined || !source.read || source.seq > horizon) continue;
		reconciledThrough = Math.max(reconciledThrough, source.seq);
		for (const s of source.sentences) {
			const here: Place = { seq: source.seq, at: s.at, end: s.at + s.text.length };
			if (s.change === null) {
				if (audit && (s.retracted !== null || (s.excluded === null && maySignal(s.text)))) steps.push({ ...here, rank: 0, kind: "sentence", sentence: s });
				continue;
			}
			const ref = { owner, seq: source.seq };
			const id = `u${source.seq}s${s.at}`;
			const record: SessionRecord = { id, kind: "correction", authority: "user", text: s.text, quote: { ...ref, span: s.text }, evidence: [ref], freshness: "durable" };
			// the same admission a model record meets; a candidate that fails it has no power at all
			const refused = recordRefusal(record.text, record.quote!.span);
			const v = refused !== null ? { unverified: refused } : verifyRecord(record, () => s.change);
			if (!("fact" in v)) {
				rejected.push({ sourceSeq: source.seq, spanStart: s.at, why: v.unverified });
				continue;
			}
			let absorbed = false;
			for (const r of recs) {
				const p = places.get(r.id)!;
				const f = facts.get(r.id);
				if (f === undefined || state.has(r.id) || p.seq !== source.seq || !overlaps(p, s)) continue;
				// one statement read twice is one record: the same source, identity AND state
				if (identityKey(f.identity) === identityKey(v.fact.identity) && JSON.stringify(f.state) === JSON.stringify(v.fact.state)) {
					facts.set(r.id, { ...f, intent: v.fact.intent });
					absorbed = true;
				} else if (within(p, s)) hold(r.id, "disagrees-with-source");
			}
			if (absorbed) continue;
			derived.push(record);
			facts.set(id, v.fact);
			places.set(id, here);
			origins.set(id, { source: "user_input", sourceSeq: source.seq, spanStart: here.at, spanEnd: here.end, grammarVersion: GRAMMAR_VERSION });
			steps.push({ ...here, rank: 1, kind: "fact", id });
		}
	}
	for (const r of recs) if (!state.has(r.id)) steps.push({ ...places.get(r.id)!, rank: 1, kind: "fact", id: r.id });
	steps.sort((a, b) => a.seq - b.seq || a.at - b.at || a.rank - b.rank); // stable: ties keep log order

	const activeOf = new Map<string, string[]>(); // key → active ids
	const conflicts = new Map<string, string[]>();
	const transitions: Transition[] = [];
	const signals: Signal[] = [];
	for (const step of steps) {
		if (step.kind === "sentence") {
			const active = [...activeOf.values()];
			const at = { sourceSeq: step.seq, spanStart: step.at, spanEnd: step.end };
			if (step.sentence.retracted !== null) signals.push({ ...at, targetIds: [], kind: step.sentence.retracted });
			else {
				const hit = changeSignal(step.sentence.text, active.map((ids) => facts.get(ids.at(-1)!)!));
				if (hit !== null) signals.push({ ...at, targetIds: [...active[hit]!], kind: "possible-change" });
			}
			continue;
		}
		const { id } = step;
		const f = facts.get(id)!;
		const key = identityKey(f.identity);
		const by = { id, sourceSeq: step.seq, spanStart: step.at };
		const move = (target: string, to: DerivedState, effect: Transition["effect"], why: string = effect): void => {
			state.set(target, to);
			reason.set(target, why);
			transitions.push({ target, effect, by });
		};
		const sameState = (other: string) => JSON.stringify(facts.get(other)!.state) === JSON.stringify(f.state);
		if (f.intent !== null) {
			// a verified revoke or revise: every active record of the identity retires, a conflict on it resolves
			for (const old of activeOf.get(key) ?? []) move(old, "retired", f.intent === "revoke" ? "revoked" : "revised");
			for (const old of conflicts.get(key) ?? []) move(old, "retired", "resolved");
			conflicts.delete(key);
			activeOf.set(key, [id]);
			state.set(id, "active");
			continue;
		}
		if (conflicts.has(key)) {
			conflicts.get(key)!.push(id);
			move(id, "conflict", "conflict", key);
			continue;
		}
		const current = activeOf.get(key) ?? [];
		if (current.every(sameState)) {
			for (const old of current) move(old, "retired", "folded");
			activeOf.set(key, [id]);
			state.set(id, "active");
			continue;
		}
		// two verified statements disagree with no transition: the fact enters conflict
		const ids = [...current, id];
		conflicts.set(key, ids);
		for (const each of ids) move(each, "conflict", "conflict", key);
		activeOf.delete(key);
	}
	const ordered = [...recs, ...derived].sort((a, b) => places.get(a.id)!.seq - places.get(b.id)!.seq || places.get(a.id)!.at - places.get(b.id)!.at);
	return {
		records: ordered.map((r) => ({
			record: r,
			...(facts.has(r.id) ? { fact: facts.get(r.id)! } : {}),
			state: state.get(r.id)!,
			...(reason.has(r.id) ? { why: reason.get(r.id)! } : {}),
			...(origins.has(r.id) ? { origin: origins.get(r.id)! } : {}),
		})),
		conflicts,
		ignored,
		transitions,
		signals,
		rejected,
		reconciledThrough,
	};
}

/** The session's evidence owner when no committed record names it: from a batch key (`<session>:<from>:<to>:<checkpoint>`). */
function ownerOf(events: readonly Event[]): `session/${string}` | undefined {
	for (const e of events) if (e.type === "context_records") return `session/${e.batchKey.split(":")[0]!}`;
	return undefined;
}

/**
 * Proposed links, judged by the batch that CONTAINS the link. In a LEGACY
 * batch (no semantics version) a chain holding an end without a reconstructed
 * identity is quarantined whole (rev 2 § 6.1). In a versioned batch a link
 * never quarantines: the runtime finds targets by
 * identity itself, so the link could only punish a verified record, and an
 * unverified candidate never invalidates one (rev 2 § 4.1).
 */
function quarantineLegacyLinks(events: readonly Event[], recs: readonly SessionRecord[], facts: ReadonlyMap<string, ParsedFact>, hold: (id: string, why: string) => void): DerivedRecords["ignored"] {
	const legacy = new Set<SessionRecord>();
	for (const e of events) if (e.type === "context_records" && e.semanticsVersion === undefined) for (const r of e.records as readonly SessionRecord[]) legacy.add(r);
	const byId = new Map(recs.map((r) => [r.id, r]));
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
				// a derived record's id is not durable: a link to one is never a link
				ignored.push({ source: r.id, target: t, why: /^u\d+s\d+$/.test(t) ? "target is a derived record" : "unknown target" });
				continue;
			}
			const fs = facts.get(r.id), ft = facts.get(t);
			if (fs === undefined || ft === undefined) ignored.push({ source: r.id, target: t, why: "identity not reconstructed on both ends" });
			else if (identityKey(fs.identity) !== identityKey(ft.identity)) ignored.push({ source: r.id, target: t, why: "different identities (a false merge)" });
			if (!legacy.has(r)) continue;
			links.push([r.id, t]);
			parent.set(find(r.id), find(t));
		}
	const bad = new Set(links.filter(([s, t]) => !facts.has(s) || !facts.has(t)).map(([s]) => find(s)));
	const linked = new Set(links.flat());
	for (const id of linked) if (facts.has(id) && bad.has(find(id))) hold(id, "chain");
	return ignored;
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
	f.state.status === "withdrawn" ? "withdrawn" : f.identity.type === "permission" ? (f.state.polarity === "allow" ? "allowed" : "constraint") : f.identity.type === "setting" ? "decision" : f.identity.type === "implementation-change" ? "change requested" : "rejected";

/**
 * The V1 projection: one line per ACTIVE fact in statement order (labelled by
 * fact type and state; the text is the record that set the state), plus one guard line per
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
 * The canonical digest of the derived STATE (rev 2 § 7.3, rev 3 § 8): the
 * state's identity and the render cache's key. It is computed from a
 * derivation over the whole log, NEVER from a re-projection, so committing one
 * cannot change it. Equal rendered bytes do not mean equal state (a record the
 * cap evicted can retire without moving one), and nothing reads state from
 * bytes.
 */
export function stateDigest(events: readonly Event[], capTokens: number): string {
	return digestOf(deriveRecords(events, undefined, false), capTokens);
}

function digestOf(d: DerivedRecords, capTokens: number): string {
	const facts = d.records
		.map((x) => [x.record.id, x.record.kind, x.record.text, x.fact ? identityKey(x.fact.identity) : null, x.fact ? x.fact.state : null, x.state] as const)
		.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
	const conflicts = [...d.conflicts.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
	const canonical = JSON.stringify({ semanticsVersion: SEMANTICS_VERSION, projectionRuleVersion: PROJECTION_RULE_VERSION, grammarVersion: GRAMMAR_VERSION, capTokens, facts, conflicts });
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
		const projection = renderProjectionV1(deriveRecords([...events, { ...batch, seq: Number.MAX_SAFE_INTEGER } as unknown as Event], undefined, false), capTokens);
		return { ...batch, projection, semanticsVersion: SEMANTICS_VERSION };
	} catch {
		const { semanticsVersion: _dropped, ...legacy } = batch as B & { semanticsVersion?: number };
		return { ...(legacy as B), projection: "" };
	}
}

/** The digest a fail-closed re-projection carries: its derivation threw, so its bytes are "" and it is never re-planned. */
export const UNAVAILABLE_DIGEST = "unavailable";

/** The last projection a caller rendered, by digest: rendering costs far more than deriving (rev 3 § 8). Process memory only. */
export interface RenderMemo {
	digest?: string;
	projection?: string;
}

/**
 * Whether a re-projection must be committed before the next records-enabled
 * request, and its content. It reads the EXACT event the kernel renders
 * (`renderedRecordsEvent`: the highest semantics version, the last within it),
 * never "the latest projection". The state is derived at every call: the
 * change channel can move it with no new batch. A current batch carries bytes
 * and no digest, so it is replaced when the derived bytes differ; a
 * re-projection is replaced when the derived digest differs.
 * - newer: the rendered projection is of a newer version; this runtime never
 *   overwrites it (the caller pauses its own records writes for the session);
 * - none: nothing to render yet; or a current batch whose bytes are what the
 *   log derives; or a current re-projection with the same digest
 *   (idempotent); or a fail-closed one (never re-planned, so it cannot loop);
 * - write: a migration from a legacy projection, or a revalidation. A
 *   derivation that throws plans "" (fail closed), never a stale block.
 */
export function planReprojection(
	events: readonly Event[],
	capTokens: number,
	memo: RenderMemo = {},
): { readonly kind: "none" } | { readonly kind: "newer"; readonly version: number } | { readonly kind: "write"; readonly semanticsVersion: number; readonly projection: string; readonly reason: "migration" | "revalidation"; readonly stateDigest: string } {
	if (!events.some((e) => e.type === "context_records")) return { kind: "none" };
	const selected = renderedRecordsEvent(events);
	const version = selected?.semanticsVersion ?? 0;
	if (version > SEMANTICS_VERSION) return { kind: "newer", version };
	const current = version === SEMANTICS_VERSION ? selected : undefined;
	if (current?.type === "context_reprojected" && current.stateDigest === UNAVAILABLE_DIGEST) return { kind: "none" };
	let digest: string, projection: string;
	try {
		const derived = deriveRecords(events, undefined, false);
		digest = digestOf(derived, capTokens);
		if (current?.type === "context_reprojected" && current.stateDigest === digest) return { kind: "none" };
		projection = memo.digest === digest ? memo.projection! : renderProjectionV1(derived, capTokens);
		memo.digest = digest;
		memo.projection = projection;
	} catch {
		return { kind: "write", semanticsVersion: SEMANTICS_VERSION, projection: "", reason: "revalidation", stateDigest: UNAVAILABLE_DIGEST };
	}
	if (current?.type === "context_records" && current.projection === projection) return { kind: "none" };
	return { kind: "write", semanticsVersion: SEMANTICS_VERSION, projection, reason: version === 0 ? "migration" : "revalidation", stateDigest: digest };
}
