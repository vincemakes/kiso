/** What a person types for a size: `300k`, `0.3m`, `300,000`; a bare number under 10,000 is thousands. Null for anything else. */
export function sizeOf(text: string): number | null {
	const m = /^(\d[\d,]*(?:\.\d+)?)\s*([km]?)$/i.exec(text.trim());
	if (m === null) return null;
	const n = Number(m[1]!.replaceAll(",", ""));
	const unit = m[2]!.toLowerCase();
	return Math.round(n * (unit === "m" ? 1_000_000 : unit === "k" || n < 10_000 ? 1_000 : 1));
}

/** A size of the "Compact at" row in whole thousands: rounded down, or up where down would fall under the least, so that what is
 *  shown can always be typed back and taken. */
export function wholeSize(n: number, c: { readonly min: number; readonly max: number }): number {
	const down = Math.floor(n / 1_000) * 1_000;
	return down < c.min && down + 1_000 <= c.max ? down + 1_000 : down;
}
