/**
 * Records integrity rev 3 § 2.6: the refusals every NEW record meets, model
 * proposed or derived from the person's own words, before anything else is
 * asked of it. Applied at admission only: a committed record is never
 * invalidated by a later cap.
 */
import { findSecret } from "@vincemakes/kiso-secrets";

/** The longest `text` and the longest `quote` a new record may carry, each counted on its own in Unicode code points. */
export const MAX_RECORD_CHARS = 1_000;

const over = (s: string): boolean => s.length > MAX_RECORD_CHARS && [...s].length > MAX_RECORD_CHARS;

/** Why a candidate is refused whole (never truncated), or null. The reason names the field, never its content. */
export function recordRefusal(text: string, span?: string): string | null {
	if (over(text)) return "text over the length cap";
	if (span !== undefined && over(span)) return "quote over the length cap";
	const secret = findSecret(text) ?? (span !== undefined ? findSecret(span) : null);
	return secret === null ? null : `contains a secret: ${secret.kind}`;
}
