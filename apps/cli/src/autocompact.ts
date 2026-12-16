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

/** `compacts at 400k · auto`, and what a person should know of the number. */
export function compactionWords(c: InForce, assumed: boolean): string {
	const why =
		typeof c.at === "string"
			? c.at
			: c.at > c.max
				? `your ${kUnit(c.at)} is past this model's max`
				: c.at < c.min
					? `your ${kUnit(c.at)} is under the least`
					: "your number";
	return `compacts at ${kUnit(c.trigger)} · ${why}${assumed ? ` · assuming a ${kUnit(c.window)} window` : ""}`;
}

/** What can be chosen for the model in use. */
export function compactionChoices(c: InForce): string {
	return `auto (${kUnit(c.auto)}), max (${kUnit(c.max)}), or a number from ${kUnit(c.min)} to ${kUnit(c.max)}`;
}
