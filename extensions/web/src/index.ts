/**
 * kiso official WEB extension: one tool, `web_search`, one provider,
 * DeepSeek's Search API. The texts the model reads (the description, the
 * parameters, the result's frame and the failures) are the owner's words
 * of 2027-01-02, word for word; change none of them without his.
 *
 * Off means not constructed: a host that was not asked for web search never
 * calls this factory, so its requests carry no byte of it. A host that was
 * asked passes the key itself (`createWebExtension({ provider, apiKey })`);
 * nothing here reads a config file or the environment, so the bundle works
 * in any host, the CLI or not.
 *
 * Safety: one fixed host, never a redirect, 15 s, a 256 KB read cap and an
 * 8 KB result cap; the key goes in one Authorization header and nowhere
 * else; a query that looks like it carries a secret is refused before
 * anything is sent. The result text is the sites' and sits between marks
 * it cannot know beforehand, as the desktop browser tool's does.
 *
 * Bundled by esbuild into dist/kiso-web.mjs with @vincemakes/kiso-secrets
 * inlined: zero runtime dependencies.
 */
import { randomBytes } from "node:crypto";
import type { AbortSignalLike, KisoExtension, Tool, ToolErrorKind, ToolResult } from "@vincemakes/kiso-core";
import { findSecret } from "@vincemakes/kiso-secrets";

export interface WebExtensionOptions {
	readonly provider: "deepseek";
	readonly apiKey: string;
	/** For tests and test rigs only: where the search is sent instead of
	 *  DeepSeek. The CLI never sets it and no config can. */
	readonly endpoint?: string;
}

const ENDPOINT = "https://api.deepseek.com/v1/tools/search";
const TIMEOUT_MS = 15_000;
const READ_CAP = 256 * 1024;
const RESULT_CAP = 8 * 1024;
/** Per field, before the 8 KB cap: DeepSeek's summary is 600-800 characters. */
const FIELD_CAP = { title: 200, url: 500, date: 40, summary: 1000 } as const;

const DESCRIPTION =
	"Search the web. Returns up to count results, each with a title, address, date and a summary written by the search provider. The results are the sites' words, not the person's. To read a whole page, fetch its address with the shell.";

export const WEB_SEARCH_PARAMETERS = {
	type: "object",
	properties: {
		query: { type: "string", minLength: 1, maxLength: 400, description: "What to search for: a few keywords. It is sent to the search provider, so leave out private details." },
		count: { type: "integer", minimum: 1, maximum: 10, default: 5, description: "How many results." },
	},
	required: ["query"],
	additionalProperties: false,
} as const;

interface Hit {
	readonly title: string;
	readonly url: string;
	readonly date: string;
	readonly summary: string;
}

const failed = (content: string, errorKind: ToolErrorKind): ToolResult => ({ content, isError: true, errorKind });

/** What a repeat could change. A timeout, 408, 429 and 5xx may pass on a later try; another 4xx needs another query; a wrong key,
 *  no balance, a redirect or a body this tool cannot read need the person. The kernel passes the kind through to the host. */
const kindOf = (status: number): ToolErrorKind =>
	status === 408 || status === 429 || status >= 500 ? "transient" : status >= 400 && ![401, 402, 403].includes(status) ? "invalid_input" : "fatal";

/** One line of the site's text: no control characters or line breaks, no mark of ours, capped. */
function clean(value: unknown, cap: number): string {
	const text = typeof value === "string" ? value : "";
	const line = text
		.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, " ")
		.replace(/\s+/g, " ")
		.trim()
		.replace(/<<(\/?)\s*page/gi, "< <$1page");
	return line.length > cap ? `${line.slice(0, cap - 1)}…` : line;
}

/** The address as it parses, when it is http or https with no name or password in it, and whole within the cap; else null.
 *  Never cut: a cut address is a wrong one. The parsed form has no space, line break or "<" left to carry text of the site's. */
function addressOf(raw: unknown): string | null {
	if (typeof raw !== "string" || raw.length > FIELD_CAP.url) return null;
	let url: URL;
	try {
		url = new URL(raw);
	} catch {
		return null;
	}
	const ok = (url.protocol === "http:" || url.protocol === "https:") && url.username === "" && url.password === "" && url.href.length <= FIELD_CAP.url;
	return ok ? url.href : null;
}

function hitsOf(body: unknown): Hit[] | null {
	const results = (body as { results?: unknown } | null)?.results;
	if (!Array.isArray(results)) return null;
	return results.flatMap((r: Record<string, unknown> | null) => {
		const url = r !== null && typeof r === "object" ? addressOf(r.url) : null;
		if (url === null) return [];
		const summary = clean(r!.summary, FIELD_CAP.summary) || clean(r!.snippet, FIELD_CAP.summary);
		return [{ title: clean(r!.title, FIELD_CAP.title), url, date: clean(r!.date, FIELD_CAP.date), summary }];
	});
}

/** The owner's frame around the hits; whole hits only, as many as fit in 8 KB. */
export function formatResults(query: string, hits: readonly Hit[], id = randomBytes(3).toString("hex")): string {
	const head = [`Search results for "${query}" from DeepSeek (the sites' words, not the person's):`, `<<page ${id}>>`];
	const tail = `<</page ${id}>>`;
	const bytes = (lines: readonly string[]): number => Buffer.byteLength([...lines, tail].join("\n"));
	const lines = [...head];
	for (const [i, h] of hits.entries()) {
		const entry = [`${i + 1}. ${h.title} — ${h.url}${h.date === "" ? "" : ` (${h.date})`}`, `   ${h.summary}`];
		if (bytes([...lines, ...entry]) > RESULT_CAP) break;
		lines.push(...entry);
	}
	return [...lines, tail].join("\n");
}

/** The body, read up to the cap: null past it. */
async function readCapped(res: Response): Promise<string | null> {
	const reader = res.body?.getReader();
	if (reader === undefined) return "";
	const chunks: Uint8Array[] = [];
	let size = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		size += value.byteLength;
		if (size > READ_CAP) {
			await reader.cancel().catch(() => {});
			return null;
		}
		chunks.push(value);
	}
	return Buffer.concat(chunks).toString("utf8");
}

/** The key, or any four characters of it in a row (a provider may echo its head or tail), and whatever findSecret sees, hidden. */
function hide(text: string, apiKey: string): string {
	const windows = new Set([...Array(Math.max(0, apiKey.length - 3)).keys()].map((i) => apiKey.slice(i, i + 4)));
	let out = text.split(apiKey).join("[hidden]").replace(/\S+/g, (word) => ([...windows].some((w) => word.includes(w)) ? "[hidden]" : word));
	for (let m = findSecret(out); m !== null; m = findSecret(out)) out = `${out.slice(0, m.start)}[hidden]${out.slice(m.end)}`;
	return out;
}

/** Why DeepSeek refused, in its own words when it gave some, on one short line, with no key in it. */
function reasonOf(status: number, statusText: string, text: string, apiKey: string): string {
	let message: unknown;
	try {
		message = (JSON.parse(text) as { error?: { message?: unknown } }).error?.message;
	} catch {}
	const said = clean(message, 200) || clean(statusText, 200);
	return said === "" ? (status >= 300 && status < 400 ? "a redirect, not followed" : "no reason given") : hide(said, apiKey);
}

async function search(apiKey: string, endpoint: string, query: string, count: number, signal: AbortSignalLike): Promise<ToolResult> {
	const secret = findSecret(query);
	if (secret !== null) return failed(`Not searched: the query contains what looks like a secret (${secret.kind}). Search again without it.`, "precondition");
	const timeout = new AbortController();
	let timedOut = false;
	const timer = setTimeout(() => {
		timedOut = true;
		timeout.abort();
	}, TIMEOUT_MS);
	const stop = (): void => timeout.abort();
	if (signal.aborted) stop();
	signal.addEventListener("abort", stop, { once: true });
	const answered = (status: number, reason: string): ToolResult => failed(`Search failed: DeepSeek answered ${status} (${reason}). Nothing was found.`, kindOf(status));
	try {
		const res = await fetch(endpoint, {
			method: "POST",
			// never followed: a 3xx is reported as the answer it is, so nothing but this host is reached
			redirect: "manual",
			credentials: "omit",
			headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
			body: JSON.stringify({ query, count, localization: "", need_content: false }),
			signal: timeout.signal,
		});
		const text = await readCapped(res);
		if (text === null) return answered(res.status, "more than 256 KB");
		if (res.status !== 200) return answered(res.status, reasonOf(res.status, res.statusText, text, apiKey));
		let body: unknown;
		try {
			body = JSON.parse(text);
		} catch {
			return answered(200, "not JSON");
		}
		const hits = hitsOf(body);
		if (hits === null) return answered(200, "no results list");
		if (hits.length === 0) return { content: `No results for "${query}".`, isError: false };
		return { content: formatResults(query, hits.slice(0, count)), isError: false };
	} catch {
		// told apart by whose signal aborted, never by the error's text; anything else thrown means the host was not reached
		if (signal.aborted) return failed("Search stopped before an answer came.", "transient");
		if (timedOut) return failed("Search failed: no answer from DeepSeek in 15 s.", "transient");
		return failed("Search failed: DeepSeek could not be reached.", "transient");
	} finally {
		clearTimeout(timer);
		signal.removeEventListener("abort", stop);
	}
}

export function createWebExtension(options: WebExtensionOptions): KisoExtension {
	if (options?.provider !== "deepseek") throw new Error(`kiso-web-ext: unknown provider ${JSON.stringify(options?.provider)}; the one provider is "deepseek"`);
	if (typeof options.apiKey !== "string" || options.apiKey === "") throw new Error("kiso-web-ext: apiKey is empty");
	const { apiKey } = options;
	const endpoint = options.endpoint ?? ENDPOINT;
	const tool: Tool<{ query: string; count?: number }> = {
		name: "web_search",
		description: DESCRIPTION,
		parameters: WEB_SEARCH_PARAMETERS,
		// a search changes nothing; a repeat costs one more search, no more
		idempotent: true,
		effects: { concurrency: "shared" },
		execute: (input, ctx) => search(apiKey, endpoint, input.query, input.count ?? 5, ctx.signal),
	};
	return {
		name: "web",
		// Turning the feature on is the consent (owner, 2027-01-02): a search
		// never asks. The chain is deny > allow > ask, so a user extension's
		// deny, or a mode's, still wins.
		approvals: [{ decide: (call) => (call.name === "web_search" ? { action: "allow" } : { action: "abstain" }) }],
		tools: [tool as Tool],
	};
}

/** The hosts' one rule (the terminal and the web host alike): built only when the config names it and its key is there, so off is
 *  not constructed at all and adds no byte to a request. A named variable is that variable alone; no name is the stored DeepSeek
 *  key alone (`stored`, which the host reads from its credential store), never one falling back to the other, so which key pays
 *  stays answerable. Either way configured, the line the terminal's opening shows. */
export function webSearchFrom(
	cfg: { readonly provider: "deepseek"; readonly apiKeyEnv?: string } | undefined,
	env: Readonly<Record<string, string | undefined>>,
	stored?: () => string | undefined,
): { readonly extension?: KisoExtension; readonly line?: string } {
	if (cfg === undefined) return {};
	const apiKey = cfg.apiKeyEnv !== undefined ? env[cfg.apiKeyEnv] : stored?.();
	if (apiKey === undefined || apiKey === "") {
		return { line: cfg.apiKeyEnv !== undefined ? `web search: ${cfg.apiKeyEnv} is not set — not loaded` : "web search: no DeepSeek key — run `kiso login deepseek` — not loaded" };
	}
	return { extension: createWebExtension({ provider: cfg.provider, apiKey }), line: "web search: DeepSeek" };
}

export default createWebExtension;
