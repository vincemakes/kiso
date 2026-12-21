import type { Event } from "@vincemakes/kiso-core";
import type { WireFrame } from "@vincemakes/kiso-protocol";
import type { RunFailFrame } from "../shared/frames.js";
import { AuthError, ConfigError, PROFILE_NAME, addProfile, authForProfile, loadUserConfig, outcomeOf, probeProfile, profileCredentialId, providerIdOf, removeProfile, setCredential, type ModelProfile, type ProbeOutcome } from "@vincemakes/kiso-code/config";
import { Refusal } from "./files.js";
import type { ModelChoice } from "./agent.js";
import { MAX_KEY, MIN_KEY } from "./login.js";

/**
 * The in-app model setup (plan 2026-12-20, sections 4 and 6): add a profile to the shared `~/.kiso/config.json`, change a profile's key,
 * remove a profile. "Test and save" makes one tiny request with the candidate key first (`probeProfile`) and saves only when it works,
 * unless the person chose "Save anyway". The key arrives once, goes to `auth.json` (0600, the terminal's store) and is never answered,
 * logged or put in an error: every reply here carries an outcome and a status number at most.
 *
 * Where the key is stored: a vendor's profile under the vendor (the terminal's `kiso login <provider>` entry, shared by every profile of that
 * vendor); any other endpoint under the profile's own name (`profile:<name>`, decision 3), pinned to the origin it was tested against.
 */

export type ModelOp = Readonly<Record<string, unknown>>;

const KINDS: readonly ModelProfile["kind"][] = ["openai-compat", "anthropic", "openai-responses"];
const text = (v: unknown, max: number): string | undefined => (typeof v === "string" && v.length > 0 && v.length <= max && !/\s/.test(v) ? v : undefined);

/** The profile a request describes, or a refusal in words. */
function profileOf(op: ModelOp): ModelProfile {
	const kind = KINDS.find((k) => k === op["kind"]);
	const model = text(op["model"], 200);
	const baseUrl = op["baseUrl"] === undefined ? undefined : text(op["baseUrl"], 500);
	if (kind === undefined) throw new Refusal(400, "unknown kind of endpoint");
	if (model === undefined) throw new Refusal(400, "a model id is needed");
	if (op["baseUrl"] !== undefined && (baseUrl === undefined || !URL.canParse(baseUrl) || !/^https?:$/.test(new URL(baseUrl).protocol))) throw new Refusal(400, "the base URL must be an http or https address");
	return { kind, model, ...(baseUrl !== undefined ? { baseUrl } : {}) };
}

function keyOf(v: unknown): string | undefined {
	if (v === undefined) return undefined;
	if (typeof v !== "string" || v.length < MIN_KEY || v.length > MAX_KEY || !/^\S+$/.test(v)) throw new Refusal(400, "that does not look like a key");
	return v;
}

/** Test (unless `anyway`), then write the profile and its key. Returns what the test said and whether anything was saved. */
export async function runModelOp(op: ModelOp, probe: typeof probeProfile = probeProfile): Promise<{ readonly saved: boolean; readonly test?: ProbeOutcome; readonly name: string }> {
	const name = typeof op["name"] === "string" && PROFILE_NAME.test(op["name"]) ? op["name"] : null;
	if (name === null) throw new Refusal(400, "a profile name is 1 to 40 letters, digits, dots, dashes or underscores");
	try {
		if (op["op"] === "remove") {
			if (!removeProfile(name)) throw new Refusal(404, "no such profile");
			return { saved: true, name };
		}
		const existing = loadUserConfig()?.models?.[name];
		const adding = op["op"] === "add";
		if (!adding && op["op"] !== "key") throw new Refusal(400, "unknown operation");
		if (!adding && existing === undefined) throw new Refusal(404, "no such profile");
		const profile = adding ? profileOf(op) : existing!;
		if (adding && existing !== undefined && op["replace"] !== true) throw new Refusal(409, "a profile with this name exists");
		const key = keyOf(op["key"]);
		const vendor = providerIdOf(profile.kind, profile.baseUrl);
		if (key !== undefined && vendor === "chatgpt") throw new Refusal(400, "ChatGPT signs in with its own account, not a key");
		if (!adding && key === undefined) throw new Refusal(400, "a key is needed");
		// no key given: the sign-in the terminal would use (a stored vendor key, a ChatGPT sign-in, or none for a keyless endpoint)
		const auth = key !== undefined ? ({ type: "api-key", apiKey: key } as const) : signInOf(name, profile);
		const test = op["anyway"] === true ? undefined : await probe(profile, auth);
		if (test !== undefined && test.outcome !== "works") return { saved: false, test, name };
		if (adding) addProfile(name, profile, { replace: op["replace"] === true });
		if (key !== undefined) setCredential(vendor ?? profileCredentialId(name), { type: "api-key", key, savedAt: Date.now(), ...(vendor === null ? { origin: originOf(profile) } : {}) });
		return { saved: true, ...(test !== undefined ? { test } : {}), name };
	} catch (error) {
		if (error instanceof ConfigError) throw new Refusal(400, error.message);
		if (error instanceof AuthError) throw new Refusal(409, "the credential store is busy or damaged; try again");
		throw error;
	}
}

function signInOf(name: string, profile: ModelProfile): { readonly type: "api-key"; readonly apiKey: string } | { readonly type: "oauth"; readonly providerId: string } {
	try {
		const auth = authForProfile(name, profile);
		return auth.type === "oauth" ? { type: "oauth", providerId: auth.providerId } : { type: "api-key", apiKey: auth.apiKey };
	} catch {
		throw new Refusal(400, "a key is needed");
	}
}

/** The origin a custom key is pinned to: where the profile's requests go (config.ts reads the same, through endpointCredentialId). */
function originOf(profile: ModelProfile): string {
	if (profile.baseUrl === undefined || !URL.canParse(profile.baseUrl)) throw new Refusal(400, "a custom endpoint needs its base URL");
	return new URL(profile.baseUrl).origin;
}

/** Beside a run's `terminal`: the `run_fail` frame when the run failed on the model's account, by the same classifier as the test. */
export function runFail(event: Extract<Event, { type: "terminal" }>): WireFrame[] {
	const kind = event.outcome.kind === "error" ? outcomeOf(event.outcome.error).outcome : null;
	return kind === "key-refused" || kind === "no-credit" || kind === "model-not-found" ? [{ event: "run_fail", data: { seq: event.seq, kind } satisfies RunFailFrame }] : [];
}

/** The model a Work opens on. With none yet (plan 2026-12-20) the Work still opens, so its state reads and its stream stays up, on a
 *  stand-in that refuses every run with the same words; `none` is told which it was. */
export function modelOrStandIn(read: () => ModelChoice, none: (yes: boolean) => void): ModelChoice {
	try {
		const model = read();
		none(false);
		return model;
	} catch (e) {
		none(true);
		const refused = { code: "invalid_request", retryable: false, message: e instanceof Error ? e.message : String(e) };
		return { kind: "adapter", adapter: { stream: () => ({ [Symbol.asyncIterator]: () => ({ next: () => Promise.reject(refused) }) }) }, model: "none", route: "none" };
	}
}
