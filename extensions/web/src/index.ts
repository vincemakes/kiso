/**
 * kiso official WEB extension: one tool, `web_search`, and two backends:
 * DeepSeek's Search API with a key, or the person's ChatGPT sign-in, which
 * searches through the plan's own Responses backend. The texts the model
 * reads (the description, the parameters, the result's frame, the search
 * instructions and the failures) are the owner's words of 2027-01-02, word
 * for word; change none of them without his. Both backends show the same
 * tool.
 *
 * Off means not constructed: a host that was not asked for web search never
 * calls this factory, so its requests carry no byte of it. A host that was
 * asked passes the key or the sign-in itself; nothing here reads a config
 * file or the environment, so the bundle works in any host, the CLI or not.
 *
 * Safety: one fixed host per backend, never a redirect, 15 s for DeepSeek
 * and 45 s for ChatGPT, a 256 KB read cap and an 8 KB result cap; the key
 * or token goes in the request's headers and nowhere else; a query that
 * looks like it carries a secret is refused before anything is sent. From
 * ChatGPT only cited lines whose page the search itself returned are kept:
 * uncited text never reaches the model. The result text sits between marks
 * it cannot know beforehand, as the desktop browser tool's does.
 *
 * Bundled by esbuild into dist/kiso-web.mjs with @vincemakes/kiso-secrets
 * inlined: zero runtime dependencies.
 */
import { randomBytes } from "node:crypto";
import type { AbortSignalLike, KisoExtension, Tool, ToolErrorKind, ToolResult } from "@vincemakes/kiso-core";
import { findSecret } from "@vincemakes/kiso-secrets";

export type WebExtensionOptions =
	| {
			readonly provider: "deepseek";
			readonly apiKey: string;
			/** For tests and test rigs only: where the search is sent instead of the provider. The CLI never sets it and no config can. */
			readonly endpoint?: string;
	  }
	| {
			readonly provider: "chatgpt";
			/** The host's ChatGPT sign-in, asked once per search; the token is never kept or logged here. */
			readonly token: () => Promise<{ readonly access: string; readonly accountId: string }>;
			readonly endpoint?: string;
	  };

const ENDPOINT = "https://api.deepseek.com/v1/tools/search";
const READ_CAP = 256 * 1024;
const RESULT_CAP = 8 * 1024;
/** Per field, before the 8 KB cap: DeepSeek's summary is 600-800 characters. */
const FIELD_CAP = { title: 200, url: 500, date: 40, summary: 1000 } as const;

/** Who wrote the results, in the frame's first line. */
const FROM = { deepseek: "DeepSeek (the sites' words, not the person's)", chatgpt: "ChatGPT (its summaries of the sites, not the person's words)" } as const;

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
export function formatResults(query: string, hits: readonly Hit[], id = randomBytes(3).toString("hex"), from: string = FROM.deepseek): string {
	const head = [`Search results for "${query}" from ${from}:`, `<<page ${id}>>`];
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

/** Each secret, or any four characters of one in a row (a provider may echo its head or tail), and whatever findSecret sees, hidden. */
function hide(text: string, secrets: readonly string[]): string {
	const windows = new Set(secrets.flatMap((k) => [...Array(Math.max(0, k.length - 3)).keys()].map((i) => k.slice(i, i + 4))));
	let out = secrets.reduce((t, k) => t.split(k).join("[hidden]"), text).replace(/\S+/g, (word) => ([...windows].some((w) => word.includes(w)) ? "[hidden]" : word));
	for (let m = findSecret(out); m !== null; m = findSecret(out)) out = `${out.slice(0, m.start)}[hidden]${out.slice(m.end)}`;
	return out;
}

/** Why the provider refused, in its own words when it gave some, on one short line, with no secret in it. */
function reasonOf(status: number, statusText: string, text: string, secrets: readonly string[]): string {
	let message: unknown;
	try {
		message = (JSON.parse(text) as { error?: { message?: unknown } }).error?.message;
	} catch {}
	const said = clean(message, 200) || clean(statusText, 200);
	return said === "" ? (status >= 300 && status < 400 ? "a redirect, not followed" : "no reason given") : hide(said, secrets);
}

/** What one backend adds to the shared search: its name in the failures, its time limit, the request, and how a 200 is read. */
interface Backend {
	readonly name: string;
	readonly seconds: number;
	readonly endpoint: string;
	/** The headers and body of one search, and the secrets no text may carry; a string instead is the failure to answer with. */
	readonly request: (query: string, count: number) => Promise<{ readonly headers: Record<string, string>; readonly body: string; readonly secrets: readonly string[] } | string>;
	/** A 200's body: the answer, or the reason for "answered 200 (…)". */
	readonly read: (text: string, query: string, count: number, secrets: readonly string[]) => ToolResult | string;
}

function deepseek(apiKey: string, endpoint: string): Backend {
	return {
		name: "DeepSeek",
		seconds: 15,
		endpoint,
		request: async (query, count) => ({
			headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
			body: JSON.stringify({ query, count, localization: "", need_content: false }),
			secrets: [apiKey],
		}),
		read: (text, query, count) => {
			let body: unknown;
			try {
				body = JSON.parse(text);
			} catch {
				return "not JSON";
			}
			const hits = hitsOf(body);
			if (hits === null) return "no results list";
			if (hits.length === 0) return { content: `No results for "${query}".`, isError: false };
			return { content: formatResults(query, hits.slice(0, count)), isError: false };
		},
	};
}

/** The one model the ChatGPT backend searches with, at low effort: fixed, whatever model the chat runs on. */
export const CHATGPT_SEARCH_MODEL = { model: "gpt-6.1-terra", effort: "low" } as const;
const CHATGPT_ENDPOINT = "https://chatgpt.com/backend-api/codex/responses";
const chatgptInstructions = (count: number): string =>
	`Search the web for the query. Then list up to ${count} of the pages found, best first, one per line: title, date if the page gives one, and two or three sentences of what the page itself says about the query. Cite each page on its own line. Use only what the search returned, and add nothing else.`;

/** The address with the backend's own `utm_source=openai` taken out, so a citation and a source compare as the same page. */
function withoutTag(raw: string): string {
	try {
		const url = new URL(raw);
		if (url.searchParams.get("utm_source") !== "openai") return raw;
		url.searchParams.delete("utm_source");
		return url.href;
	} catch {
		return raw;
	}
}

type Citation = { readonly start_index?: unknown; readonly end_index?: unknown; readonly title?: unknown; readonly url?: unknown };
type Item = { readonly type?: unknown; readonly action?: { readonly sources?: readonly { readonly url?: unknown }[] }; readonly content?: readonly { readonly text?: unknown; readonly annotations?: readonly Citation[] }[] };

/** A cited line's own words: no list mark, no bold title, no link to the page. */
function summaryOf(line: string, cited: string, title: string): string {
	let text = line.replace(cited, " ").replace(/\(\s*\)/g, " ").trim().replace(/^(?:[-*•]|\d+[.)])\s+/, "");
	text = text.replace(/^\*\*[^*]*\*\*/, "").replace(/\[[^\]]*\]\(\s*https?:[^)]*\)/g, " ");
	// a plain title only when a separator follows it: "Kiso is a coding agent." keeps its subject
	if (title !== "" && text.startsWith(title) && /^\s*[—–\-:|]/.test(text.slice(title.length))) text = text.slice(title.length);
	return clean(text.replace(/^[\s—–\-:|,.]+/, ""), FIELD_CAP.summary);
}

/** The stream's answer: one hit per cited line whose page the search itself returned; uncited text never reaches the model. */
function citedHits(text: string): { readonly searched: boolean; readonly hits: Hit[] } | string {
	const items: Item[] = [];
	let completed = false;
	for (const line of text.split("\n")) {
		if (!line.startsWith("data:")) continue;
		let event: { type?: unknown; item?: Item; response?: { error?: { message?: unknown } }; message?: unknown };
		try {
			event = JSON.parse(line.slice(5));
		} catch {
			continue;
		}
		if (event.type === "response.output_item.done" && event.item !== undefined) items.push(event.item);
		if (event.type === "response.completed") completed = true;
		if (event.type === "response.failed" || event.type === "error") return clean(event.response?.error?.message ?? event.message, 200) || "no reason given";
	}
	if (!completed) return "cut";
	const calls = items.filter((i) => i.type === "web_search_call");
	const sources = new Set(calls.flatMap((c) => c.action?.sources ?? []).flatMap((s) => (typeof s.url === "string" ? [withoutTag(s.url)] : [])));
	const hits: Hit[] = [];
	for (const part of items.filter((i) => i.type === "message").flatMap((m) => m.content ?? [])) {
		const body = typeof part.text === "string" ? part.text : "";
		for (const c of part.annotations ?? []) {
			if (typeof c.start_index !== "number" || typeof c.end_index !== "number" || typeof c.url !== "string") continue;
			const url = addressOf(withoutTag(c.url));
			if (url === null || !sources.has(withoutTag(c.url)) || hits.some((h) => h.url === url)) continue;
			const [from, to] = [body.lastIndexOf("\n", c.start_index - 1) + 1, body.indexOf("\n", c.end_index)];
			const title = clean(c.title, FIELD_CAP.title);
			hits.push({ title, url, date: "", summary: summaryOf(body.slice(from, to === -1 ? undefined : to), body.slice(c.start_index, c.end_index), title) });
		}
	}
	return { searched: calls.length > 0, hits };
}

function chatgpt(token: () => Promise<{ readonly access: string; readonly accountId: string }>, endpoint: string): Backend {
	return {
		name: "ChatGPT",
		seconds: 45,
		endpoint,
		request: async (query, count) => {
			let t: { readonly access: string; readonly accountId: string };
			try {
				// once per search, from the host's own sign-in; never kept here
				t = await token();
			} catch {
				return "Search failed: the ChatGPT sign-in could not be used — run `kiso login chatgpt`.";
			}
			const headers = { Authorization: `Bearer ${t.access}`, "chatgpt-account-id": t.accountId, originator: "kiso", "OpenAI-Beta": "responses=experimental", Accept: "text/event-stream", "Content-Type": "application/json" };
			const input = [{ type: "message", role: "user", content: [{ type: "input_text", text: query }] }];
			const tools = [{ type: "web_search", external_web_access: true }];
			const { model, effort } = CHATGPT_SEARCH_MODEL;
			const body = JSON.stringify({ model, instructions: chatgptInstructions(count), input, tools, include: ["web_search_call.action.sources"], reasoning: { effort }, store: false, stream: true });
			return { headers, body, secrets: [t.access, t.accountId] };
		},
		read: (text, query, count, secrets) => {
			const got = citedHits(text);
			if (got === "cut") return got;
			if (typeof got === "string") return hide(got, secrets);
			if (!got.searched) return "no search was run";
			if (got.hits.length === 0) return { content: `No results for "${query}".`, isError: false };
			return { content: formatResults(query, got.hits.slice(0, count), undefined, FROM.chatgpt), isError: false };
		},
	};
}

async function search(backend: Backend, query: string, count: number, signal: AbortSignalLike): Promise<ToolResult> {
	const { name } = backend;
	const secret = findSecret(query);
	if (secret !== null) return failed(`Not searched: the query contains what looks like a secret (${secret.kind}). Search again without it.`, "precondition");
	const timeout = new AbortController();
	let timedOut = false;
	const timer = setTimeout(() => {
		timedOut = true;
		timeout.abort();
	}, backend.seconds * 1000);
	const stop = (): void => timeout.abort();
	if (signal.aborted) stop();
	signal.addEventListener("abort", stop, { once: true });
	const answered = (status: number, reason: string): ToolResult => failed(`Search failed: ${name} answered ${status} (${reason}). Nothing was found.`, kindOf(status));
	const unreached = (): ToolResult => failed(`Search failed: ${name} could not be reached.`, "transient");
	try {
		const req = await backend.request(query, count);
		if (typeof req === "string") return failed(req, "fatal");
		if (signal.aborted) return failed("Search stopped before an answer came.", "transient");
		const res = await fetch(backend.endpoint, {
			method: "POST",
			// never followed: a 3xx is reported as the answer it is, so nothing but this host is reached
			redirect: "manual",
			credentials: "omit",
			headers: req.headers,
			body: req.body,
			signal: timeout.signal,
		});
		const text = await readCapped(res);
		if (text === null) return answered(res.status, "more than 256 KB");
		if (res.status !== 200) return answered(res.status, reasonOf(res.status, res.statusText, text, req.secrets));
		const read = backend.read(text, query, count, req.secrets);
		if (read === "cut") return unreached();
		return typeof read === "string" ? answered(200, read) : read;
	} catch {
		// told apart by whose signal aborted, never by the error's text; anything else thrown means the host was not reached
		if (signal.aborted) return failed("Search stopped before an answer came.", "transient");
		if (timedOut) return failed(`Search failed: no answer from ${name} in ${backend.seconds} s.`, "transient");
		return unreached();
	} finally {
		clearTimeout(timer);
		signal.removeEventListener("abort", stop);
	}
}

export function createWebExtension(options: WebExtensionOptions): KisoExtension {
	const provider = (options as { provider?: unknown } | undefined)?.provider;
	if (provider !== "deepseek" && provider !== "chatgpt") throw new Error(`kiso-web-ext: unknown provider ${JSON.stringify(provider)}; the providers are "deepseek" and "chatgpt"`);
	let backend: Backend;
	if (options.provider === "chatgpt") {
		if (typeof options.token !== "function") throw new Error("kiso-web-ext: token is not a function");
		backend = chatgpt(options.token, options.endpoint ?? CHATGPT_ENDPOINT);
	} else {
		if (typeof options.apiKey !== "string" || options.apiKey === "") throw new Error("kiso-web-ext: apiKey is empty");
		backend = deepseek(options.apiKey, options.endpoint ?? ENDPOINT);
	}
	const tool: Tool<{ query: string; count?: number }> = {
		name: "web_search",
		description: DESCRIPTION,
		parameters: WEB_SEARCH_PARAMETERS,
		// a search changes nothing; a repeat costs one more search, no more
		idempotent: true,
		effects: { concurrency: "shared" },
		execute: (input, ctx) => search(backend, input.query, input.count ?? 5, ctx.signal),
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

/** A sign-in the host holds: each call gives a fresh token and its account. */
export type SignIn = () => Promise<{ readonly access: string; readonly accountId: string }>;

/** The hosts' one rule (the terminal and the web host alike): built only when the config names it and its key is there, so off is
 *  not constructed at all and adds no byte to a request. DeepSeek: a named variable is that variable alone; no name is the stored
 *  DeepSeek key alone (`stored`), never one falling back to the other, so which key pays stays answerable. ChatGPT: the host's
 *  ChatGPT sign-in (`signIn`), or nothing. Either way configured, the line the terminal's opening shows. */
export function webSearchFrom(
	cfg: { readonly provider: "deepseek"; readonly apiKeyEnv?: string } | { readonly provider: "chatgpt" } | undefined,
	env: Readonly<Record<string, string | undefined>>,
	stored?: () => string | undefined,
	signIn?: () => SignIn | undefined,
): { readonly extension?: KisoExtension; readonly line?: string } {
	if (cfg === undefined) return {};
	if (cfg.provider === "chatgpt") {
		const token = signIn?.();
		if (token === undefined) return { line: "web search: not signed in to ChatGPT — run `kiso login chatgpt` — not loaded" };
		return { extension: createWebExtension({ provider: "chatgpt", token }), line: "web search: ChatGPT" };
	}
	const apiKey = cfg.apiKeyEnv !== undefined ? env[cfg.apiKeyEnv] : stored?.();
	if (apiKey === undefined || apiKey === "") {
		return { line: cfg.apiKeyEnv !== undefined ? `web search: ${cfg.apiKeyEnv} is not set — not loaded` : "web search: no DeepSeek key — run `kiso login deepseek` — not loaded" };
	}
	return { extension: createWebExtension({ provider: cfg.provider, apiKey }), line: "web search: DeepSeek" };
}

export default createWebExtension;
