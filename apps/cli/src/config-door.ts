/**
 * The coding product's configuration and sign-in, as a library door: the
 * profiles in `~/.kiso/config.json`, the credential store, the adapter
 * options a profile resolves to, the efforts the person last picked, and the
 * per-project session folders. A host that is not the terminal (the desktop
 * app) reads the same login and the same Works as the terminal does.
 *
 * The writes: `setCredential`, the terminal's own single credential write path
 * (an API key; no OAuth flow); `scaffoldFirstRun`, the terminal's first-run
 * files; and, for the in-app model setup, `addProfile` / `removeProfile`
 * (one `models.<name>` entry of the user config, config-write.ts), with
 * `probeProfile`, the one test request before a save. No project config (it needs the terminal's trust prompt). Nothing here
 * reaches the terminal's state or UI; a test holds that line.
 */

import { lookupContextWindow, lookupModelMetadata } from "@vincemakes/kiso-runtime/internal";
import { resolveContextWindow, type KisoConfig, type ModelProfile } from "./config.js";
import { getCredential } from "./auth/credentials.js";
import { adapterOptionsFor } from "./auth/adapter-options.js";

export {
	ConfigError,
	applyEffortDeclarations,
	authForProfile,
	loadUserConfig,
	mergeConfigs,
	profileAvailable,
	resolveAutoCompact,
	resolveContextWindow,
	resolveModel,
	unavailableReason,
} from "./config.js";
export type { KisoConfig, ModelProfile, ProfileAuth, ProfileKind, ResolvedModel } from "./config.js";
export { adapterOptionsFor } from "./auth/adapter-options.js";
export type { AdapterAuth, AdapterOptions } from "./auth/adapter-options.js";
export { AuthError, KNOWN_PROVIDERS, deleteCredential, endpointCredentialId, maskSecret, profileCredentialId, providerIdOf, setCredential } from "./auth/credentials.js";
export { PROFILE_NAME, addProfile, removeProfile, userConfigPath } from "./config-write.js";
export { PROBE_TIMEOUT_MS, outcomeOf, probeProfile } from "./auth/probe.js";
export type { ProbeOutcome } from "./auth/probe.js";
export type { Credential } from "./auth/credentials.js";
export { compactAt, preferences, preferencesPath, rememberEffort, setPreference, startingEffort, usePreferences } from "./preferences.js";
export { isFirstRun, scaffoldFirstRun } from "./first-run.js";
export { fauxScript as demoScript } from "./demo-script.js";
export { canonicalPath, claimProjectDir, projectDirFor, projectLayoutActive, sessionFolders } from "./projects.js";
export type { SessionFolder } from "./projects.js";

/** A provider's stored API key, by the provider's own id (`"deepseek"` is api.deepseek.com's), or undefined: none stored, a
 *  sign-in rather than a key, or a store that cannot be read. Never a profile's key and never an environment variable. */
export function storedApiKey(providerId: string): string | undefined {
	try {
		const credential = getCredential(providerId);
		return credential?.type === "api-key" ? credential.key : undefined;
	} catch {
		return undefined;
	}
}

/** A provider's stored sign-in as the adapter uses it, a fresh (refreshed when due) token and account per call; undefined when
 *  no sign-in is stored or the store cannot be read. The token is never kept by the caller: each call asks again. */
export function storedSignIn(providerId: string): (() => Promise<{ readonly access: string; readonly accountId: string }>) | undefined {
	try {
		if (getCredential(providerId)?.type !== "oauth") return undefined;
	} catch {
		return undefined;
	}
	return adapterOptionsFor({ kind: "openai-responses", model: "" }, { type: "oauth", providerId }).oauth;
}

/**
 * The context window someone stated for a profile, or null when nobody has: the window the person set (the environment, the profile,
 * the configuration, in that order), else the metadata registry's for the profile's endpoint, else for the model's own identity.
 * The terminal's own chain, less what only a running terminal knows (a window an endpoint's refusal taught it).
 */
export function contextWindowOf(profile: Pick<ModelProfile, "model" | "baseUrl" | "contextWindow">, config?: KisoConfig): number | null {
	const set = resolveContextWindow(config ?? {}, profile as ModelProfile);
	return set ?? lookupContextWindow(profile.model, profile.baseUrl)?.tokens ?? null;
}

/** The reasoning levels a profile's route accepts, and the one it uses when none is sent; null when nobody states them. */
export function effortOptions(profile: Pick<ModelProfile, "model" | "baseUrl">): { readonly levels: readonly string[]; readonly default: string | null } | null {
	const effort = lookupModelMetadata(profile.model, profile.baseUrl)?.capabilities.reasoning?.effort ?? null;
	return effort === null ? null : { levels: effort.levels, default: effort.default };
}
