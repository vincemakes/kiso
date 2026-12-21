import type { ArtifactRef, PageLook } from "../../shared/frames.js";
import type { Item, Step } from "./model.js";

/** The looks of the model's browser at a page (main/looks.ts reads each from its step's answer), and what was still wrong at the last one. */

export interface Look extends PageLook {
	readonly id: string;
	readonly width: number;
	/** none where Kiso asked for no picture */
	readonly picture?: ArtifactRef;
}

export function looksOf(items: readonly Item[]): Look[] {
	return items.flatMap((i) => {
		if (i.kind !== "step" || i.output?.look === undefined) return [];
		const picture = i.output.artifacts?.find((a) => a.kind === "image");
		const width = i.input?.["width"];
		return [{ ...i.output.look, id: i.id, width: typeof width === "number" ? width : 1280, ...(picture !== undefined ? { picture } : {}) }];
	});
}

/** Which page it is, whatever its query: its file, or its address. */
const pageOf = ({ file, url }: PageLook): string => file ?? (URL.canParse(url) ? new URL(url).origin + new URL(url).pathname : url);

const READS = new Set(["read_file", "list_dir", "search_text"]);
/** A step that may have repaired a page: anything but reading, looking, and what was not allowed. */
const mayRepair = (s: Step): boolean => s.status !== "denied" && !READS.has(s.name) && !(s.name === "browser" && s.input?.["action"] !== "eval");

export type Problems = Pick<PageLook, "errors" | "failed" | "refused">;
const NONE: Problems = { errors: [], failed: [], refused: [] };
/** Once each, whenever it was said. */
const joined = (a: readonly string[], b: readonly string[]): readonly string[] => [...a, ...b.filter((l) => !a.some((was) => was.slice(9) === l.slice(9)))];

/**
 * What still stood at the last look of the run at each page, held by that look's id. An answer tells only what is new since the look
 * before: an earlier fault still stands when the page was not opened again and Kiso did nothing since that could have repaired it.
 */
export function standing(items: readonly Item[]): ReadonlyMap<string, Problems> {
	const pages = new Map<string, { readonly id: string; readonly at: number; readonly bad: Problems }>();
	let repairs = 0;
	for (const item of items) {
		if (item.kind !== "step") continue;
		if (mayRepair(item)) repairs += 1;
		const [look] = looksOf([item]);
		if (look === undefined) continue;
		const was = pages.get(pageOf(look));
		const { errors, failed } = was === undefined || was.at !== repairs || item.input?.["action"] === "open" ? NONE : was.bad;
		pages.set(pageOf(look), { id: look.id, at: repairs, bad: { errors: joined(errors, look.errors), failed: joined(failed, look.failed), refused: look.refused } });
	}
	return new Map([...pages.values()].map((p) => [p.id, p.bad]));
}

/** The problems a card warns of: those of the pages whose last look is one of its own. A page looked at again further down is told of there. */
export function warned(items: readonly Item[], looks: readonly Look[]): Problems {
	const still = standing(items);
	const all = looks.map((l) => still.get(l.id) ?? NONE);
	return { errors: all.flatMap((p) => p.errors), failed: all.flatMap((p) => p.failed), refused: all.flatMap((p) => p.refused) };
}
