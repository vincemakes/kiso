/**
 * ADR-0055 Amendment 4 — `/autocompact`: where the context is compacted, in
 * the words every surface of the terminal uses (`/autocompact`, `/context`,
 * `/status`, `/settings`). The numbers are the session's own
 * (`AgentSession.compaction`), never worked out here.
 */
import type { AgentSession, CompactAt } from "@vincemakes/kiso-runtime";
import { kUnit } from "@vincemakes/kiso-tui";

export type InForce = NonNullable<ReturnType<AgentSession["compaction"]>>;

/** "auto", "max", `300k`, `0.3m` or `300000`; null for anything else. */
export function parseCompactAt(text: string): CompactAt | null {
	const word = text.trim().toLowerCase();
	if (word === "auto" || word === "max") return word;
	const m = /^(\d[\d,_]*(?:\.\d+)?)\s*([km]?)$/.exec(word);
	if (m === null) return null;
	const n = Math.round(Number(m[1]!.replace(/[,_]/g, "")) * (m[2] === "m" ? 1_000_000 : m[2] === "k" ? 1_000 : 1));
	return Number.isSafeInteger(n) && n > 0 ? n : null;
}

/** A compaction number in whole thousands, as kiso web's row shows it: rounded down, or up where down would fall under the
 *  least, so that what is shown can always be typed back and taken. */
function whole(n: number, c: InForce): string {
	const down = Math.floor(n / 1_000) * 1_000;
	return kUnit(down < c.min && down + 1_000 <= c.max ? down + 1_000 : down);
}

/** `compacts at 400k · auto`, and what a person should know of the number. */
export function compactionWords(c: InForce, assumed: boolean): string {
	const why =
		typeof c.at === "string"
			? c.at
			: c.at > c.max
				? `your ${whole(c.at, c)} is past this model's max`
				: c.at < c.min
					? `your ${kUnit(Math.floor(c.at / 1_000) * 1_000)} is under the least`
					: "your number";
	return `compacts at ${whole(c.trigger, c)} · ${why}${assumed ? ` · assuming a ${kUnit(c.window)} window` : ""}`;
}

/** What can be chosen for the model in use. */
export function compactionChoices(c: InForce): string {
	return `auto (${whole(c.auto, c)}), max (${whole(c.max, c)}), or a number from ${whole(c.min, c)} to ${whole(c.max, c)}`;
}
