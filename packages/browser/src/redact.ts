import { findSecret } from "@vincemakes/kiso-secrets";
import { productName } from "./names.js";

/**
 * What is taken out of a page's words before the model reads them: the values of password, one-time-code and card fields and of fields
 * named like a secret, wherever they stand; what an address, an object or a plain `name=value` holds under such a name; `Authorization`
 * and `Cookie`; and what looks like a token (kiso-secrets). Best effort: a script can write a secret in a way that nothing here knows, and a picture is not
 * cleaned at all. Always before a text is cut, or half a token would be left that no longer looks like one. Pure (scripts/checks/redact.mjs).
 */

export const HIDDEN = "[hidden]";
/** A field's value shorter than this is taken out of its own field only: "1" would take every 1 of the page with it. */
export const MIN_VALUE = 6;
/** and one shorter than this only where it stands as a word of its own */
const LONG_VALUE = 12;
const MAX_TOKENS = 100;
/** values of a form nobody filled in for real, which are words of the page too */
const COMMON = new Set(["password", "passwort", "secret", "example", "changeme", "required", "username", "localhost"]);

/** names of a secret wherever they stand, as words: "apiKey" and "api_key" are "api key" */
const SECRET = /\b(?:token|secret|password|passwd|passwort|passcode|passphrase|pwd|jwt|otp|cvc|cvv|csrf|xsrf|bearer|credentials?|authorization|cookie|(?:api|access|private|secret|client|auth|encryption|signing) ?key|apikey|session ?id|sid|one time code|card number|cardnumber)\b/;
/** and in an address or on a field, where a wrong guess costs a word and not the meaning */
const WIDER = /\b(?:key|session|auth|sig|signature|pin|(?:verification|security|login|sms) code)\b/;
const words = (name: string): string => name.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[^A-Za-z0-9]+/g, " ").toLowerCase();
export const secretName = (name: string): boolean => SECRET.test(words(name));
export const secretField = (name: string): boolean => secretName(name) || WIDER.test(words(name));

const decoded = (s: string): string => {
	try {
		return decodeURIComponent(s);
	} catch {
		return s;
	}
};
const literal = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** What finds the known values in a text, in the ways they are written there; undefined when there is none to look for. */
function finder(values: Iterable<string>): RegExp | undefined {
	const forms = new Set<string>();
	for (const value of values) {
		if (value.length < MIN_VALUE || COMMON.has(value.toLowerCase())) continue;
		const coded = encodeURIComponent(value.replace(/[\ud800-\udfff]/gu, ""));
		for (const form of [value, value.replace(/\s+/g, " ").trim(), ...(/^[\d -]+$/.test(value) ? [value.replace(/\D/g, "")] : []), JSON.stringify(value).slice(1, -1), coded, coded.replaceAll("%20", "+")]) if (form.length >= MIN_VALUE) forms.add(form);
	}
	if (forms.size === 0) return undefined;
	const each = [...forms].sort((a, b) => b.length - a.length).map((f) => (f.length < LONG_VALUE ? `(?<![A-Za-z0-9])${literal(f)}(?![A-Za-z0-9])` : literal(f)));
	return new RegExp(each.join("|"), "g");
}

/** Where a secret stands in a text: the groups `v` or `w` of a match, when the name in `n`, if there is one, is a secret's. */
const RULES: readonly { readonly find: RegExp; readonly named?: (name: string) => boolean }[] = [
	// the whole of a key's block: its first line alone is what the shapes know
	{ find: /(?<v>-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----[^]*?(?:-----END (?:[A-Z0-9]+ )*PRIVATE KEY-----|$))/dg },
	{ find: /\b[a-z][a-z0-9+.-]*:\/\/(?<v>[^\s/?#@"'`<>]+)@/dgi },
	{ find: /[?&#;](?<n>[^=&#;?\s"'`<>]{1,100})=(?<v>[^&#;\s"'`<>]+)/dg, named: (name) => /^(code|state|id_token|access_token|refresh_token)$/i.test(name) || secretField(decoded(name)) },
	{ find: /\b(?:authorization|cookie)(?:\\*["'])?\s*[:=]\s*(?:(?<q>\\*["'])(?<v>[^]*?)(?:(?<!\\)\k<q>|$)|(?<w>[^\r\n]+))/dgi },
	{ find: /\b(?:bearer|basic)\s+(?<v>[A-Za-z0-9._~+/=-]{8,})/dgi },
	// `"name": "value"`, also as text within a text; what follows the colon is looked at and not used up, since it can hold more of them
	{ find: /(?<q>\\*["'])(?<n>[\w.$ -]{1,100})\k<q>\s*:\s*(?=(?<p>\\*["'])(?<v>[^]*?)(?:(?<!\\)\k<p>|$)|(?<w>-?\d[\d.]*))/dg, named: secretName },
];

/** `name=value` and `name: value` as a log line or a sentence has them: the name is what stands right before the sign, so "token count=12" is a
 *  count. In an address the rule above knows better where a value ends. */
const PLAIN = /(?<![\w.$%-]|[?&#;](?=[^\s:=]{0,100}=))(?<n>(?:api|access|private|secret|client|auth|encryption|signing) key|session id|card number|one[ -]time code|[\w.$-]{1,100})(?:(?:\\*["'])?[ \t]{0,8}=|[ \t]{0,8}:)(?![=>])[ \t]{0,8}/gi;
/** Its value: without quotes it ends at a space. Words that say how a secret is, and not what, are left, and what is hidden already; so is the start of an object or a
 *  list, whose own names are looked at. */
const PLAIN_VALUE = /(?!(?:null|undefined|true|false|none|empty|missing|required|invalid|expired|\[hidden\])[,;.)\]}]*(?:[\s"'`<>\\{[]|$)|[{[](?:[\s"'`{[\]}]|$))(?:(?<p>\\*["'`])(?<v>[^]*?)(?:(?<!\\)\k<p>|$)|(?<w>(?:(?:bearer|basic)[ \t]+)?(?:[^\s"'`<>\\]|\\(?!["'`\\]))+))/diy;

function* plain(text: string): Generator<[number, number]> {
	let past = 0;
	for (const { groups, index, 0: all } of text.matchAll(PLAIN)) {
		// read once: a long word full of names would be read again from each of them
		if (index < past || !secretName(groups!["n"]!)) continue;
		PLAIN_VALUE.lastIndex = index + all.length;
		const found = PLAIN_VALUE.exec(text);
		const at = found?.indices!.groups!["v"] ?? found?.indices!.groups!["w"];
		if (at === undefined) continue;
		past = at[1];
		// the comma after it is the line's
		const end = found!.groups!["w"] === undefined ? at[1] : at[0] + found!.groups!["w"].replace(/[,;]{1,3}$/, "").length;
		if (end > at[0]) yield [at[0], end];
	}
}

/** A page's words with its secrets taken out. */
export type Clean = (text: string) => string;

export function cleaner(values: Iterable<string> = []): Clean {
	const known = finder(values);
	return (text) => {
		// all of them on the text as it came, then taken out at once: one that is gone hides no part of another
		const spans: [number, number][] = [];
		for (const { find, named } of RULES)
			for (const { groups, indices } of text.matchAll(find)) {
				const at = indices!.groups!["v"] ?? indices!.groups!["w"];
				if (at !== undefined && at[1] > at[0] && named?.(groups!["n"] ?? "") !== false) spans.push(at);
			}
		for (const at of plain(text)) spans.push(at);
		if (known !== undefined) for (const { index, 0: value } of text.matchAll(known)) spans.push([index, index + value.length]);
		for (let from = 0, left = MAX_TOKENS, found = findSecret(text); found !== null; found = findSecret(text.slice(from))) {
			// each is a search of all that follows: a text that is a list of tokens is hidden from here on
			spans.push([from + found.start, left-- > 0 ? from + found.end : text.length]);
			if (left < 0) break;
			from += found.end;
		}
		let out = "";
		let from = 0;
		for (const [start, end] of spans.sort((a, b) => a[0] - b[0])) {
			if (start >= from) out += text.slice(from, start) + HIDDEN;
			from = Math.max(from, end);
		}
		return out + text.slice(from);
	};
}

/** A JSON value's text with what stands under a secret's name taken out, at any depth, and each of its strings cleaned. */
/** Text of the page's, on lines of its own: each line after its first is indented, so the page never starts a line of Kiso's own (a header, an outline's entry). */
export const lined = (text: string): string => text.replace(/\r\n?|[\n\u2028\u2029\u0085]/g, "\n    ");

export function cleanJson(json: string, clean: Clean): string {
	const plain = (v: unknown): boolean => (typeof v === "string" && v !== "") || typeof v === "number";
	try {
		const value = JSON.parse(json, (name, v: unknown) => {
			if (secretName(name) && (plain(v) || (Array.isArray(v) && v.some(plain)))) return HIDDEN;
			return typeof v === "string" ? clean(v) : v;
		}) as unknown;
		return clean(JSON.stringify(value));
	} catch {
		// too deep, or not JSON after all (a page can have its own JSON.stringify): as text. The error itself would quote it as it came
		return clean(json);
	}
}

/** A text of a page's as long as it may be to be kept and cleaned in main; a longer one is neither, and its place says how long it was. It is
 *  never cut here: it has not been cleaned yet. */
export const MAX_KEPT = 100_000;
export const kept = (text: string): string => (text.length > MAX_KEPT ? `(a text of ${text.length} characters, too long to be read)` : text);
/** The same for an address, which keeps its server, unless that is longer than a name can be. Copied: a piece of a string can keep all of it in memory. */
export function keptAddress(url: string): string {
	if (url.length <= MAX_KEPT) return url;
	const { protocol, host } = URL.parse(url) ?? { protocol: "unknown:", host: "" };
	return Buffer.from(`${protocol}//${host.length > 260 ? "a-name-too-long" : host}/(an-address-of-${url.length}-characters)`).toString();
}

/** At most `max` bytes of a text that has been cleaned; what is left out is said. */
export function cutTo(text: string, max: number): string {
	const bytes = Buffer.from(text);
	return bytes.length <= max ? text : `${bytes.subarray(0, max).toString().replace(/�+$/, "")}… (cut: ${bytes.length} bytes in all)`;
}

/** A page's own words on one line of at most `max` bytes, to be quoted. */
export const oneLine = (text: string, max: number): string => cutTo(text.replace(/\s+/g, " ").trim(), max);

/** The lines, and, when something was taken out of them, that it was. */
export const withNote = (lines: readonly string[], picture = false): string => {
	const text = lines.join("\n");
	return text.includes(HIDDEN) ? `${text}\n${HIDDEN} stands where ${productName()} took out what looked like a password, a token or a card's data. It finds what it can, not all${picture ? ", and it does not clean the picture" : ""}.` : text;
};
