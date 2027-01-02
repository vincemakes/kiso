/**
 * The published type surface of @vincemakes/kiso-web-ext. The type import
 * from kiso-core is compile-time only: the shipped bundle is
 * self-contained, zero runtime dependencies.
 */
import type { KisoExtension } from "@vincemakes/kiso-core";

export type WebExtensionOptions =
	| {
			/** DeepSeek's Search API. */
			readonly provider: "deepseek";
			/** A DeepSeek platform key. It is sent in the Authorization header and nowhere else. */
			readonly apiKey: string;
			/** For tests and test rigs only: where the search is sent instead of DeepSeek. */
			readonly endpoint?: string;
	  }
	| {
			/** The person's ChatGPT sign-in, searching through the plan's Responses backend (undocumented; it may change). */
			readonly provider: "chatgpt";
			/** Asked once per search for a fresh token and its account; neither is kept. */
			readonly token: () => Promise<{ readonly access: string; readonly accountId: string }>;
			/** For tests and test rigs only: where the search is sent instead of ChatGPT. */
			readonly endpoint?: string;
	  };

/** A sign-in the host holds: each call gives a fresh token and its account. */
export type SignIn = () => Promise<{ readonly access: string; readonly accountId: string }>;

/** The extension, with one tool, `web_search`. Throws on an unknown provider, an empty key or a missing sign-in. */
export declare function createWebExtension(options: WebExtensionOptions): KisoExtension;
export default createWebExtension;
/** The hosts' rule: the extension only when `cfg` names it and its key is there. DeepSeek: the variable `apiKeyEnv` names, in
 *  `env`, or, with no name, the stored DeepSeek key `stored` returns; never one falling back to the other. ChatGPT: the sign-in
 *  `signIn` returns. With a config entry, the line the terminal's opening shows. No entry: nothing. */
export declare function webSearchFrom(
	cfg: { readonly provider: "deepseek"; readonly apiKeyEnv?: string } | { readonly provider: "chatgpt" } | undefined,
	env: Readonly<Record<string, string | undefined>>,
	stored?: () => string | undefined,
	signIn?: () => SignIn | undefined,
): { readonly extension?: KisoExtension; readonly line?: string };
/** The model and effort the ChatGPT backend searches with. */
export declare const CHATGPT_SEARCH_MODEL: { readonly model: string; readonly effort: string };
export declare const WEB_SEARCH_PARAMETERS: Readonly<Record<string, unknown>>;
