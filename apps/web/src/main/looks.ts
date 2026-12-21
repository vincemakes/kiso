import { dirname, join } from "node:path";
import type { PageLook } from "../shared/frames.js";
import type { CallInfo } from "./artifacts.js";
import { inFolder } from "./browser-work.js";

/** The folder's file each page of a `browser` tool was opened from, by the page's id (random, so no two conversations share one): a later look does not say it. */
const files = new Map<string, string>();

/** The parts of an answer (apps/desktop/src/browser/pages.ts and record.ts write it), up to the page's own outline. */
const PARTS: Readonly<Record<string, "errors" | "failed" | "refused" | undefined>> = { "Errors and warnings of the page:": "errors", "Requests that failed:": "failed", "The page is incomplete: Kiso refused these addresses. That is Kiso's limit, not a fault of the project.": "refused" };

/** What a successful `open` or `look` of the desktop app's browser says of the page, for its card; nothing for any other result. */
export function lookIn(call: CallInfo | null, isError: boolean, text: string, workspace: string): { readonly look?: PageLook } {
	const [first = "", ...rest] = text.slice(0, Math.max(0, text.indexOf("\nOutline ("))).split("\n");
	const said = call?.name !== "browser" || isError ? null : /^Page (\w+): (\S*) "(.*)", (?:loaded|still loading)/.exec(first);
	if (said === null) return {};
	const [, page, url, title] = said as unknown as [string, string, string, string];
	const target = call!.input["target"];
	const from = (): string | undefined => {
		if (typeof target === "string" && rest.some((l) => l.startsWith("The page is served from its file:"))) files.set(page, inFolder(workspace, target.trim()));
		const at = files.get(page);
		// a link leads from one file of its folder to another
		return at === undefined ? undefined : join(dirname(at), decodeURIComponent(new URL(url).pathname));
	};
	let file: string | undefined;
	try {
		file = from();
	} catch {
		// an address no file can have, or a folder that is gone: it is shown by its address
	}
	const got = { errors: [] as string[], failed: [] as string[], refused: [] as string[] };
	let part: keyof typeof got | undefined;
	let kind = "";
	for (const l of rest) {
		if (l in PARTS) part = PARTS[l];
		else if (/^- \d\d:\d\d:\d\d /.test(l)) {
			if (part === "refused") got.refused.push(`${l.slice(2)} (${kind})`);
			else if (part === "failed" || (part === "errors" && l.startsWith("error: ", 11))) got[part].push(l.slice(2));
		} else if (part === "refused" && l.endsWith(":")) kind = l.slice(0, -1);
		else if (l === "Other requests:") part = undefined;
	}
	return { look: { url, title, ...(file !== undefined ? { file } : {}), ...got } };
}
