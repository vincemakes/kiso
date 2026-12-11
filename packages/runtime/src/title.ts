/**
 * Finding #45 — a session's fallback title is a LABEL cut to fit one row,
 * and it was cut as a bare `slice(0, 60)`: the last word arrived halved
 * ("…the retry str") and nothing marked the cut, so the fragment read as
 * the person's whole sentence. Three places derive that label — the store's
 * `sessionTitle`, a fork's inherited title, and the model's `cleanTitle` —
 * and each cut its own way; this is the one helper they share.
 *
 * The rules, in the order they bind:
 *
 *   - COUNT CODE POINTS, never UTF-16 units. An emoji or any non-BMP
 *     character is one character and is never split into two broken
 *     halves (`Array.from` walks the string by code point).
 *   - END A CUT TITLE WITH "…", and spend one of `max` on it, so the
 *     result never exceeds the cap the caller promised.
 *   - BREAK AT A WORD BOUNDARY when one fits: a cut that lands inside a
 *     Latin word backs up to the whitespace before it and drops the
 *     trailing whitespace. A long unbroken token (a URL, a hash) has no
 *     boundary to use and is cut by character.
 *   - CJK HAS NO SPACES, so a run of Chinese/Japanese characters cuts by
 *     character at the same budget — which is what its readers expect;
 *     refusing to cut, or inserting a space that was never there, would
 *     be worse than the cut.
 *
 * `max` includes the ellipsis. A title at or under it is returned exactly
 * as given: callers own trimming, quote stripping, and projecting a
 * multi-line prompt to one line before they ask for a cut.
 */

/** The one fallback-title budget: at most 60 code points, the ellipsis included. */
export const TITLE_MAX = 60;

const ELLIPSIS = "\u2026";
const WHITESPACE = /\s/u;

export function truncateTitle(text: string, max: number = TITLE_MAX): string {
	if (max <= 0) return "";
	const chars = Array.from(text);
	if (chars.length <= max) return text;
	const room = max - 1;
	if (room === 0) return ELLIPSIS;
	// The character just past the budget decides whether the cut already
	// landed on a boundary. If it did, keep the full budget; if not, back
	// up to the last whitespace inside it. A boundary at index 0 would
	// leave nothing, so that case hard-cuts instead.
	let end = room;
	if (!WHITESPACE.test(chars[room]!)) {
		for (let i = room - 1; i > 0; i--) {
			if (!WHITESPACE.test(chars[i]!)) continue;
			end = i;
			break;
		}
	}
	while (end > 0 && WHITESPACE.test(chars[end - 1]!)) end--;
	return `${chars.slice(0, end).join("")}${ELLIPSIS}`;
}
