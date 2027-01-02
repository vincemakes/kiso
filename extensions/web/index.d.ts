/**
 * The published type surface of @vincemakes/kiso-web-ext. The type import
 * from kiso-core is compile-time only: the shipped bundle is
 * self-contained, zero runtime dependencies.
 */
import type { KisoExtension } from "@vincemakes/kiso-core";

export interface WebExtensionOptions {
	/** The one provider: DeepSeek's Search API. */
	readonly provider: "deepseek";
	/** A DeepSeek platform key. It is sent in the Authorization header and nowhere else. */
	readonly apiKey: string;
	/** For tests and test rigs only: where the search is sent instead of DeepSeek. */
	readonly endpoint?: string;
}

/** The extension, with one tool, `web_search`. Throws on an unknown provider or an empty key. */
export declare function createWebExtension(options: WebExtensionOptions): KisoExtension;
export default createWebExtension;
/** The hosts' rule: the extension only when `cfg` names it and its key is there: the variable `apiKeyEnv` names, in `env`, or,
 *  with no name, the stored DeepSeek key `stored` returns; never one falling back to the other. With a config entry, the line
 *  the terminal's opening shows ("web search: DeepSeek", or why not). No entry: nothing. */
export declare function webSearchFrom(
	cfg: { readonly provider: "deepseek"; readonly apiKeyEnv?: string } | undefined,
	env: Readonly<Record<string, string | undefined>>,
	stored?: () => string | undefined,
): { readonly extension?: KisoExtension; readonly line?: string };
export declare const WEB_SEARCH_PARAMETERS: Readonly<Record<string, unknown>>;
