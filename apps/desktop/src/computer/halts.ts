/** A conversation's stops and ends so far: `halts`, which both raise, and `ends` alone. */
export type Halted = { readonly halts: number; readonly ends: number };

/** Each conversation's stops and ends, read by an open under way after each wait (should 10, S1). Counts only, never a state: a
 *  conversation archived (its end) and taken up again opens again, and a stop during that open is heard. */
export class Halts {
	readonly #of = new Map<string, Halted>();

	/** a stop raises `halts`; an end raises both */
	raise(work: string, end: boolean): void {
		const h = this.at(work);
		this.#of.set(work, { halts: h.halts + 1, ends: h.ends + (end ? 1 : 0) });
	}

	at(work: string): Halted {
		return this.#of.get(work) ?? { halts: 0, ends: 0 };
	}
}
