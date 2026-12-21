/**
 * The providers the "Add a model" sheet offers (plan 2026-12-20, section 4): each built-in row names its kind of endpoint, its address,
 * a default model the person can change, where its keys are made and where its credit is bought. The defaults are model ids the
 * runtime's model table carries; "Other" is any OpenAI-compatible address. ChatGPT signs in with its own account, through the terminal.
 */
export interface Provider {
	readonly id: "deepseek" | "anthropic" | "openai" | "zai" | "chatgpt" | "other";
	readonly name: string;
	readonly kind: "openai-compat" | "anthropic" | "openai-responses";
	readonly baseUrl?: string;
	readonly model: string;
	/** where a key is made; none: no key (ChatGPT) */
	readonly keys?: string;
	readonly billing?: string;
}

export const PROVIDERS: readonly Provider[] = [
	{ id: "deepseek", name: "DeepSeek", kind: "openai-compat", baseUrl: "https://api.deepseek.com", model: "deepseek-flash", keys: "https://platform.deepseek.com/api_keys", billing: "https://platform.deepseek.com/top_up" },
	{ id: "anthropic", name: "Anthropic", kind: "anthropic", model: "claude-sonnet-5-5", keys: "https://platform.claude.com/settings/keys", billing: "https://platform.claude.com/settings/billing" },
	{ id: "openai", name: "OpenAI", kind: "openai-responses", model: "gpt-6.1-sol", keys: "https://platform.openai.com/api-keys", billing: "https://platform.openai.com/settings/organization/billing" },
	{ id: "zai", name: "Z.ai", kind: "openai-compat", baseUrl: "https://api.z.ai/api/paas/v4", model: "glm-5.3-flash", keys: "https://z.ai/manage-apikey/apikey-list", billing: "https://z.ai/manage-apikey/billing" },
	{ id: "chatgpt", name: "ChatGPT", kind: "openai-responses", baseUrl: "https://chatgpt.com/backend-api", model: "gpt-6.1-sol" },
	{ id: "other", name: "Other", kind: "openai-compat", model: "" },
];

/** The billing page for a profile's provider (a ProfileRow's `from`), when it is a built-in one. */
export const billingOf = (from: string): string | undefined => PROVIDERS.find((p) => p.id === from)?.billing;

/** A profile name for a new model: the provider's id, else the address's host, made unique among the names taken. */
export function nameFor(p: Provider, baseUrl: string, taken: readonly string[]): string {
	const host = URL.canParse(baseUrl) ? new URL(baseUrl).hostname.replace(/[^A-Za-z0-9.-]/g, "") : "";
	const base = (p.id === "other" ? host || "custom" : p.id).slice(0, 36);
	let name = base;
	for (let n = 2; taken.includes(name); n++) name = `${base}-${n}`;
	return name;
}
