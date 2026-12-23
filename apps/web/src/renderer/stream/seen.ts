import { createContext } from "react";
import type { Item } from "../state/model.js";

/** Every item of the conversation, so a card can name what earlier answers showed (the browser's approval). */
export const SeenContext = createContext<readonly Item[]>([]);

/** one line, at most 80 characters */
const line = (s: string): string => ((one) => (one.length > 80 ? `${one.slice(0, 79)}…` : one))(s.replace(/\s+/g, " ").trim());

/**
 * What the browser's answers before showed of a page and an entry of it: the page's host and port, from `Page tX: <url> ...`, and the
 * entry as its role and name, from `[eN] role "name"` (desktop's outline.ts) in the latest answer about that page that has it. Only an
 * answer's first lines reach the page, so an entry far down an outline is not found; what is not found is left out. A name is the
 * page's own text, kept to one line.
 */
export function seenOf(items: readonly Item[], page: string, target: string): { readonly host?: string; readonly entry?: string } {
	let host: string | undefined;
	let entry: string | undefined;
	const at = /^Page (t\w+): (\S+)/;
	const of = /^\s*\[(e\d+)\] ([a-z]+)(?: \d)?(?: "(.*?)"(?= = | \(|$))?/;
	for (const i of items) {
		if (i.kind !== "step" || i.name !== "browser" || i.output === null) continue;
		const opened = at.exec(i.output.head[0] ?? "");
		const about = opened?.[1] ?? (typeof i.input?.["page"] === "string" ? i.input["page"] : undefined);
		if (about !== page) continue;
		if (opened !== null && URL.canParse(opened[2]!)) host = new URL(opened[2]!).host;
		for (const l of i.output.head) {
			const e = of.exec(l);
			if (e !== null && e[1] === target) entry = e[3] === undefined ? e[2]! : `${e[2]} "${line(e[3])}"`;
		}
	}
	return { ...(host !== undefined ? { host } : {}), ...(entry !== undefined ? { entry } : {}) };
}
