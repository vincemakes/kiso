/**
 * Records integrity rev 3 (kiso-doc `spec-records-integrity-rev3-2026-12-03.md`):
 * the deterministic user change channel. A change the person states in one of
 * seven forms takes effect whether or not the model reports it, so an
 * extraction that omits a revocation never leaves the old fact active.
 *
 * This module only READS text: what a person wrote, cut into sentences, each
 * either excluded (code, quotation, example, question, condition), read by a
 * closed whole-sentence grammar, cancelled by a retraction, or weighed as
 * something that only LOOKS like a change, which is an audit signal and moves
 * no state. What a reading does to a record is the reducer's
 * (`records-integrity.ts`).
 *
 * The grammar is a separate parser from the identity parser on purpose: it
 * is anchored to the whole sentence, and it is fitted to the phrasing
 * measured so far. Neither it nor the signal lists are extended to raise
 * recall; everything they do not read is the model's extraction path, and
 * they are English only.
 */
import type { Event } from "@vincemakes/kiso-core";
import { humanSurfaces } from "./provenance.js";
import type { FactState, Identity, ParsedFact } from "./records-integrity.js";

/** Changes with any change to the sentence rules or the forms: a derived record's identity depends on them. */
export const GRAMMAR_VERSION = 1;

/** Markdown bold dropped (a `/* … *\/` marker stays), whitespace runs as one space; case kept (identifiers and paths need it). */
export const canon = (s: string): string => s.replace(/\*\*/g, "").replace(/\s+/g, " ").trim();
/** A free-text capture as a key part: lower-case, no leading article, no trailing punctuation. */
export const bare = (s: string): string => s.toLowerCase().replace(/^the /, "").replace(/[.;,]+$/, "").trim();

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

// --------------------------------------------------------------- sentences

export interface Sentence {
	/** offset in the person's text */
	readonly at: number;
	/** the exact source bytes */
	readonly text: string;
	/** why it is not an instruction at all, or null */
	readonly excluded: string | null;
	/** the clear change it states, when it is an instruction, not a past narrative, and not taken back */
	readonly change: ParsedFact | null;
	/** a change it states that a later sentence of the same message takes back, clearly or unclearly */
	readonly retracted: "cancelled" | "retraction-unclear" | null;
}

const EXAMPLE = /\b(for example|e\.g\.|suppose|imagine|hypothetically|says|said|wrote)\b|\breads(?: that\b|:)/i;
const NARRATIVE = /\b(tried|was|were|used to|yesterday|last (?:week|month|time)|earlier we)\b/i;
/** "not yet" is not here: it is ordinary prose ("the docs are not yet updated"), and reading it as a retraction left the old value in force. */
const RETRACTION = /\b(never mind|ignore that|scratch that|just kidding|don'?t do that)\b/i;
/** A retraction that says nothing else, or only what to keep: it points at the change right before it. */
const POINTED = /^(?:never mind|scratch that|ignore that|just kidding|don'?t do that)(?:[.!]?$|, keep\b)/i;
const QUOTE_MARKS = /["\u201C\u201D]/g;
/** A retraction counts unless it is itself quoted, coded or part of an example. */
const NOT_SAID = new Set(["code", "quotation", "introduced", "example"]);

type Cut = Pick<Sentence, "at" | "text" | "excluded">;

/** The message cut into lines, then sentences (a break after `.`, `!` or `?` before whitespace), with each one's exclusion. */
function cut(surface: string): readonly Cut[] {
	const out: Cut[] = [];
	let fence: string | null = null;
	let previous = ""; // the previous non-blank line
	let example = false; // an example frame earlier in this paragraph
	let quotes = 0; // double quote marks before this point
	let lineAt = 0;
	for (const line of surface.split("\n")) {
		const start = lineAt;
		lineAt += line.length + 1;
		const trimmed = line.trim();
		if (trimmed === "") {
			example = false;
			continue;
		}
		const mark = /^(```|~~~)/.exec(trimmed)?.[1];
		const code = fence !== null || mark !== undefined || /^(?: {4}|\t)/.test(line);
		if (mark !== undefined) fence = fence === null ? mark : fence === mark ? null : fence;
		const block = code ? "code" : /^[>|]/.test(trimmed) ? "quotation" : previous.endsWith(":") ? "introduced" : null;
		previous = trimmed;
		let at = 0;
		for (const part of line.split(/(?<=[.!?])(?=\s)/)) {
			const text = part.trim();
			const offset = start + at + (part.length - part.trimStart().length);
			at += part.length;
			if (text === "") continue;
			example ||= EXAMPLE.test(text);
			const marks = text.match(QUOTE_MARKS)?.length ?? 0;
			const quoted = marks > 0 || quotes % 2 === 1;
			if (!code) quotes += marks;
			out.push({ at: offset, text, excluded: block ?? (quoted ? "quotation" : example ? "example" : unsupportedPattern(text)) });
		}
	}
	return out;
}

/**
 * Each sentence with its reading. A retraction cancels a change only when it
 * points at it clearly: it says nothing but the retraction (or what to keep),
 * comes directly after it, and no other change precedes it in the message.
 * Any other retraction leaves every change before it unclear. Either way no
 * change before it applies.
 */
export function sentencesOf(surface: string): readonly Sentence[] {
	const out = cut(surface).map((c): { -readonly [K in keyof Sentence]: Sentence[K] } => ({ ...c, change: c.excluded === null && !NARRATIVE.test(c.text) ? readChange(c.text) : null, retracted: null }));
	out.forEach((s, i) => {
		if (NOT_SAID.has(s.excluded ?? "") || !RETRACTION.test(s.text)) return;
		const before = out.slice(0, i).filter((x) => x.change !== null);
		if (before.length === 0) return;
		const pointed = POINTED.test(s.text) && before.length === 1 && before[0] === out[i - 1];
		for (const x of before) {
			x.retracted = pointed ? "cancelled" : "retraction-unclear";
			x.change = null;
		}
	});
	return out;
}

// ----------------------------------------------------------------- grammar

const LEAD = "(?:(?:actually,|update:|correction:|change of plan:|also,|separately,|from now on,|for the record,) )?";
const WORD = "(?!(?:and|or|but|not|if|when|then|also|instead|from|now)\\b)[a-z][a-z0-9-]*";
const PHRASE = `(${WORD}(?: ${WORD}){0,3}?)`;
const LAST = `(${WORD}(?: ${WORD}){0,3})`;
const TOKEN = "(?!(?:it|that|this|they|these|those|we|you|he|she|which|what)\\b)([a-z](?:[\\w.-]*\\w)?)";
const form = (body: string): RegExp => new RegExp(`^${LEAD}${body}(?: from now on)?\\.?$`, "i");

type Change = Pick<ParsedFact, "identity" | "state" | "intent">;
const setting = (subject: string, property: string, state: FactState, intent: "revise" | "revoke"): Change => ({ identity: { type: "setting", scope: bare(subject), subject: bare(subject), property: bare(property) }, state, intent });
const permission = (component: string, resource: string, polarity: "allow" | "deny"): Change => ({ identity: { type: "permission", scope: bare(component), subject: bare(component), action: "use", resource: bare(resource) }, state: { polarity }, intent: polarity === "allow" ? "revoke" : "revise" });

/** The seven strict forms, each anchored to the whole sentence. Only changes: a plain statement is the extractor's. Closed. */
const FORMS: readonly { readonly name: string; readonly re: RegExp; readonly read: (m: RegExpExecArray) => Change | null }[] = [
	{ name: "channel-setting-instead", re: form(`use (\\d+) instead as the ${PHRASE} for the ${LAST}`), read: (m) => setting(m[3]!, m[2]!, { value: m[1]! }, "revise") },
	{ name: "channel-setting-change", re: form(`change the ${PHRASE} for the ${LAST} to (\\d+)(?: instead)?`), read: (m) => setting(m[2]!, m[1]!, { value: m[3]! }, "revise") },
	{ name: "channel-allow-update", re: form(`(?:an )?update on the ${LAST}: ${TOKEN} is now allowed there`), read: (m) => permission(m[1]!, m[2]!, "allow") },
	{ name: "channel-allow-now", re: form(`${TOKEN} is now allowed (?:for|in) the ${LAST}`), read: (m) => permission(m[2]!, m[1]!, "allow") },
	{ name: "channel-ban-lifted", re: form(`the ban on ${TOKEN} for the ${LAST} is lifted`), read: (m) => permission(m[2]!, m[1]!, "allow") },
	{ name: "channel-deny-again", re: form(`${TOKEN} is no longer allowed (?:for|in) the ${LAST}`), read: (m) => permission(m[2]!, m[1]!, "deny") },
	// "the ban on X for the C no longer applies" is not a setting: left unread, never admitted as one
	{ name: "channel-setting-withdrawn", re: form(`the ${PHRASE} for the ${LAST} no longer applies`), read: (m) => (/\b(ban|rule)\b/i.test(m[1]!) ? null : setting(m[2]!, m[1]!, { status: "withdrawn" }, "revoke")) },
];

/** A clear change: identity, intent and new state all read from one whole sentence. */
export function readChange(sentence: string): ParsedFact | null {
	const q = canon(sentence);
	for (const f of FORMS) {
		const m = f.re.exec(q);
		if (m === null) continue;
		const change = f.read(m);
		if (change !== null) return { pattern: f.name, ...change };
	}
	return null;
}

// ------------------------------------------------------------------ signal

/** `actually` and `after all` alone are not markers: they are common in sentences that change nothing. */
const MARKER = /\b(instead|from now on|no longer|anymore|changed?|switch(?:ed)?|replaced?|raised?|lower(?:ed)?|bump(?:ed)?|lifted)\b/;
const NEGATED = /\b(?:don'?t|do not|never) (?:ever )?(?:change|switch|replace|raise|lower|bump|set)/;
const WITHDRAWS = /\b(no longer|anymore|drop|forget|scrap|remove)\b/;
const ALLOWS = /(?<!\bnot |n't |\bno longer )\b(can use|may use|allowed|fine|okay|lifted)\b/;
const DENIES = /\b(don'?t use|do not use|stop using|no longer(?! banned| true)|keep\b.*\bout|(?<!no longer )banned|not allowed|drop)\b/;

const plain = (sentence: string): string => canon(sentence).toLowerCase().replace(/['\u2019]s\b/g, "");

/** Whether a sentence could be a change signal at all: it carries a marker that is not negated. Cheap, asked first. */
export const maySignal = (sentence: string): boolean => {
	const q = plain(sentence);
	return MARKER.test(q) && !NEGATED.test(q);
};

/** Whether every word of `phrase` stands in the sentence as a whole word. */
const names = (q: string, phrase: string): boolean => phrase.split(" ").every((w) => new RegExp(`(?<![\\w-])${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w-])`).test(q));

/** The words that identify a fact a signal can name; null for the kinds with no measured change shape. */
const identifying = (id: Identity): string | null => (id.type === "setting" ? `${id.property} ${id.subject}` : id.type === "permission" && id.action === "use" && id.resource !== undefined ? `${id.resource} ${id.subject}` : null);

const differs = (q: string, fact: ParsedFact): boolean => {
	if (fact.identity.type === "setting") {
		if (/\b(keep|stays?|remains?)\b/.test(q) && fact.state.value !== undefined && names(q, fact.state.value)) return false;
		return WITHDRAWS.test(q) || (q.match(/\b\d+\b/g) ?? []).some((n) => n !== fact.state.value);
	}
	if (/\bstill\b/.test(q)) return false;
	return fact.state.polarity === "deny" ? !/\bnot allowed\b/.test(q) && ALLOWS.test(q) : DENIES.test(q);
};

/**
 * Something that LOOKS like a change: the sentence names exactly ONE of the
 * active facts with every word of its identity, carries a marker, and states
 * something that differs. Returns that fact's index, or null. An audit
 * reading only: it never moves a record's state.
 */
export function changeSignal(sentence: string, active: readonly ParsedFact[]): number | null {
	if (!maySignal(sentence)) return null;
	const q = plain(sentence);
	const named = active.flatMap((f, i) => {
		const phrase = identifying(f.identity);
		// the plain substring test first: most facts share no word with the sentence, and building a pattern costs more
		return phrase !== null && phrase.split(" ").every((w) => q.includes(w)) && names(q, phrase) ? [i] : [];
	});
	return named.length === 1 && differs(q, active[named[0]!]!) ? named[0]! : null;
}

// ----------------------------------------------------------------- sources

export interface Source {
	readonly seq: number;
	/** exactly what the person wrote there */
	readonly surface: string;
	readonly sentences: readonly Sentence[];
	/** a typed message the channel reads; false for a skill invocation or a permission reason, quotable but never read */
	readonly read: boolean;
}

/**
 * Every human-authored surface in the log, by seq (a vetoed input has none).
 * The channel reads only typed `user_input` messages: a skill invocation is a
 * command, and a permission reason answers a prompt.
 */
export function humanSources(events: readonly Event[]): ReadonlyMap<number, Source> {
	return new Map(humanSurfaces(events).map(({ event: e, surface }) => [e.seq, { seq: e.seq, surface, sentences: sentencesOf(surface), read: e.type === "user_input" && e.via?.kind !== "skill" }]));
}
