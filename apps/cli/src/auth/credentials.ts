/**
 * The credential store — sign-in's foundation (the sign-in plan, 2026-09-08).
 *
 * `~/.kiso/auth.json` holds one credential per provider: an API key, or an
 * OAuth token set (the flows arrive in the next step; the shape is fixed now
 * so a stored OAuth credential is recognized, never misread as a key). The
 * file is written atomically (tmp + rename) with mode 0600 on creation; the
 * ONE write path is `modifyAuthFile`, serialized across processes by a
 * directory lock beside the file — no dependency, and a stale lock (an
 * earlier process that died) is reclaimed by age.
 *
 * The resolve rule (the reference implementation's, kept as design): a
 * stored credential OWNS its provider. When one exists it is used; when it is
 * unusable (an OAuth token where the adapter needs a key; a malformed file)
 * the failure is named and there is NO silent fall back to an env var — "which
 * key paid for this" stays answerable. Only when nothing is stored does the
 * profile's env var apply, as before.
 *
 * Keys never appear in stdout, in the session log, or in an error message —
 * `maskSecret` is the only rendering.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { kisoHome } from "@vincemakes/kiso-runtime";

export type Credential =
	| {
			readonly type: "api-key";
			readonly key: string;
			readonly savedAt: number;
			/** a `profile:<name>` key only: the origin it was saved for. It is used
			 *  only while the profile still points there (R1: a stored key never
			 *  follows a changed baseUrl to another server). */
			readonly origin?: string;
	  }
	| {
			readonly type: "oauth";
			readonly access: string;
			readonly refresh: string;
			/** epoch milliseconds */
			readonly expires: number;
			readonly accountId?: string;
			readonly savedAt: number;
			/** 0.40.7: when the token endpoint REFUSED this credential's
			 *  refresh token. Set only by that refusal (never by a network
			 *  failure); a new login replaces the whole entry and so clears it. */
			readonly refreshRejectedAt?: number;
	  };

export interface AuthFile {
	readonly version: 1;
	readonly credentials: Readonly<Record<string, Credential>>;
}

export class AuthError extends Error {}

/** The providers a credential can be stored for (the runtime's built-in
 *  manifests). A custom endpoint's key is stored under its origin
 *  (`endpoint:<origin>`, 0.40.6) or, since the in-app model setup, under its
 *  profile's name (`profile:<name>`, see profileCredentialId). */
export const KNOWN_PROVIDERS: readonly string[] = ["anthropic", "openai", "deepseek", "zai", "chatgpt"];
/** The providers whose sign-in is an OAuth flow rather than a key. */
export const OAUTH_PROVIDERS: readonly string[] = ["chatgpt"];

// Mirrors the runtime's known-origin table (packages/runtime/src/provider/
// manifest.ts, not on the SDK surface): a compat profile whose baseUrl origin
// is a built-in endpoint resolves to that provider's identity.
const ORIGIN_TO_PROVIDER: Readonly<Record<string, string>> = {
	"https://api.openai.com": "openai",
	"https://api.deepseek.com": "deepseek",
	"https://api.z.ai": "zai",
	"https://open.bigmodel.cn": "zai",
};

/** The ChatGPT backend's origin — the one that means the SUBSCRIPTION
 *  identity rather than OpenAI's. Mirrors the runtime's CHATGPT_ORIGIN.
 *  Absent from ORIGIN_TO_PROVIDER on purpose: that table resolves
 *  openai-CHAT profiles, and the subscription backend serves only the
 *  Responses dialect. */
const CHATGPT_ORIGIN = "https://chatgpt.com";

/** R1 — the vendors' OWN origins. A profile whose baseUrl points anywhere
 *  else authenticates with `apiKeyEnv` and nothing else, however familiar
 *  the dialect it speaks. */
const ANTHROPIC_ORIGIN = "https://api.anthropic.com";
const OPENAI_ORIGIN = "https://api.openai.com";

/**
 * Astra F1 (P0) — THE ONE RESOLVED EFFECTIVE ENDPOINT.
 *
 * `providerIdOf` read an ABSENT `baseUrl` as the vendor's own endpoint and
 * returned the vendor id, so `authForProfile` handed back the STORED vendor
 * key. Correct in isolation. But the adapter factories passed `baseURL` to the
 * SDK only when the profile NAMED one, and with none named the Anthropic and
 * OpenAI SDKs read `ANTHROPIC_BASE_URL` / `OPENAI_BASE_URL` from the
 * environment themselves — so the saved official key went to whatever the
 * environment named.
 *
 * Two sides disagreed about what "no baseUrl" meant. THE FIX IS TO RESOLVE IT
 * ONCE, here, and give both sides the same answer: the credential resolver
 * decides which key may go, the adapter is handed an EXPLICIT url so the SDK
 * never consults its environment.
 *
 * 0.32.2's R1 bound the explicit-URL path. This is the absent-URL path, which
 * is the common configuration.
 */
export const VENDOR_DEFAULT: Readonly<Record<string, string>> = {
	anthropic: ANTHROPIC_ORIGIN,
	"openai-compat": `${OPENAI_ORIGIN}/v1`,
	"openai-responses": `${OPENAI_ORIGIN}/v1`,
};

/** The endpoint a profile ACTUALLY talks to: its own, or the vendor's
 *  default for its kind. Never the environment's — that is the defect. */
export function effectiveBaseUrl(kind: string, baseUrl?: string): string | undefined {
	return baseUrl ?? VENDOR_DEFAULT[kind];
}

/** The provider identity a profile's credential is stored under, or null
 *  for an origin nobody recognizes (custom: env var only). */
export function providerIdOf(kind: string, baseUrl?: string): string | null {
	// R1 — A STORED CREDENTIAL NEVER LEAVES THE VENDOR'S OWN ORIGIN.
	//
	// This returned `anthropic` for every anthropic-kind profile and
	// `openai` for every non-ChatGPT Responses profile, whatever the
	// baseUrl said. `authForProfile` takes the stored credential BEFORE
	// the profile's `apiKeyEnv`, so a profile pointing at a proxy — with
	// an explicit key named for that proxy — sent THE VENDOR'S STORED KEY
	// to the proxy and never read the env var at all. Reproduced against a
	// local capture in the 2026-09-10 external review.
	//
	// OR-1's reasoning is superseded for this question, and the sentence it
	// turned on is where it went wrong: "a Responses endpoint that is
	// neither is still OpenAI's API shape behind a proxy, and its
	// credential is OpenAI's". The DIALECT is OpenAI's; the CREDENTIAL is
	// not. Who speaks the protocol and who should be paid to answer are
	// different questions, and only the second one decides where a secret
	// may go.
	//
	// The compat kind was already right — an unrecognized origin resolves
	// to null and the env var pays — so this makes the other two agree with
	// the one that had the rule.
	//
	// Astra F1: THE SAME RESOLVER THE ADAPTER USES. An absent baseUrl used to
	// be a special case here — three `if (baseUrl === undefined) return "<the
	// vendor>"` branches — and a DIFFERENT special case at the adapter, where
	// it meant "let the SDK read the environment". Two copies of one rule is
	// how the two sides came to disagree. Resolved once, this function is left
	// with the single question it exists to ask: does that origin belong to
	// the vendor?
	const origin = originOf(effectiveBaseUrl(kind, baseUrl));
	if (kind === "anthropic") return origin === ANTHROPIC_ORIGIN ? "anthropic" : null;
	if (kind === "openai-responses") {
		if (origin === CHATGPT_ORIGIN) return "chatgpt";
		return origin === OPENAI_ORIGIN ? "openai" : null;
	}
	if (kind !== "openai-compat") return null;
	return origin === null ? null : (ORIGIN_TO_PROVIDER[origin] ?? null);
}

function originOf(baseUrl: string | undefined): string | null {
	if (baseUrl === undefined) return null;
	try {
		return new URL(baseUrl).origin;
	} catch {
		return null;
	}
}

/**
 * 0.40.6 — the store id for a GATEWAY's own key: `endpoint:<origin>`.
 *
 * A vendor's credential is stored under the vendor and only ever reaches
 * the vendor's origin (R1 above). A gateway has no vendor identity, so its
 * key is stored under the one thing that names where it may go — its
 * ORIGIN (scheme, host, port). `kiso login --endpoint <url>` writes it; a
 * profile whose endpoint has exactly that origin reads it; no other origin
 * ever does, a local forwarder in front of the gateway included. Null for
 * anything that is not an http(s) URL — never a guess.
 */
export function endpointCredentialId(url: string | undefined): string | null {
	if (url === undefined) return null;
	let u: URL;
	try {
		u = new URL(url);
	} catch {
		return null;
	}
	if (u.protocol !== "https:" && u.protocol !== "http:") return null;
	return `endpoint:${u.origin}`;
}

/**
 * The in-app model setup (plan 2026-12-20, decision 3) — the store id for a
 * CUSTOM profile's own key: `profile:<name>`.
 *
 * REVERSES the rule this file stated until then, that a custom endpoint's key
 * stays on an environment variable because a key for an unknown origin has
 * no identity of its own. Naming the key after its profile gives it one, and
 * the person who adds an "Other (OpenAI-compatible)" model in the app has no
 * environment to set. Two guards keep R1 true: the credential records the
 * origin it was saved for and is used only while the profile still points
 * there, and it is consulted only for a profile no vendor owns
 * (`providerIdOf` null). The resolution order is in config.ts authForProfile.
 */
export function profileCredentialId(name: string): string {
	return `profile:${name}`;
}

export function authPath(): string {
	return join(kisoHome(), "auth.json");
}

const EMPTY: AuthFile = { version: 1, credentials: {} };

export function readAuthFile(path: string = authPath()): AuthFile {
	if (!existsSync(path)) return EMPTY;
	let parsed: unknown;
	try {
		parsed = JSON.parse(readFileSync(path, "utf8"));
	} catch (err) {
		throw new AuthError(`${path} is not valid JSON (${(err as Error).message}) — fix or remove it; kiso never guesses at credentials`);
	}
	if (typeof parsed !== "object" || parsed === null || (parsed as { version?: unknown }).version !== 1 || typeof (parsed as { credentials?: unknown }).credentials !== "object") {
		throw new AuthError(`${path} has an unknown shape (expected version 1) — fix or remove it`);
	}
	return parsed as AuthFile;
}

export function getCredential(providerId: string, path: string = authPath()): Credential | undefined {
	return readAuthFile(path).credentials[providerId];
}

/** The lock: a directory beside the file. mkdir is atomic on every platform
 *  Node runs on; a lock older than STALE_MS belongs to a process that died
 *  and is reclaimed. Waits up to WAIT_MS, then refuses by name. */
const STALE_MS = 30_000;
const WAIT_MS = 10_000;
function sleepSync(ms: number): void {
	Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}
export function withLock<T>(path: string, fn: () => T): T {
	const lock = `${path}.lock`;
	const deadline = Date.now() + WAIT_MS;
	for (;;) {
		try {
			mkdirSync(lock);
			break;
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
			let age = 0;
			try {
				age = Date.now() - statSync(lock).mtimeMs;
			} catch {
				continue; // it vanished between the mkdir and the stat — try again
			}
			if (age > STALE_MS) {
				rmSync(lock, { recursive: true, force: true });
				continue;
			}
			if (Date.now() > deadline) throw new AuthError(`${path} is locked by another kiso process (${lock}); try again, or remove the lock if no kiso is running`);
			sleepSync(25);
		}
	}
	try {
		return fn();
	} finally {
		rmSync(lock, { recursive: true, force: true });
	}
}

/** The one write path: lock, read, transform, write atomically (mode 0600
 *  on creation; the home directory 0700 on creation). Returns what was written. */
export function modifyAuthFile(fn: (file: AuthFile) => AuthFile, path: string = authPath()): AuthFile {
	mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
	return withLock(path, () => {
		const next = fn(readAuthFile(path));
		const tmp = `${path}.tmp-${process.pid}`;
		writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
		renameSync(tmp, path);
		return next;
	});
}

export function setCredential(providerId: string, credential: Credential, path: string = authPath()): void {
	modifyAuthFile((file) => ({ version: 1, credentials: { ...file.credentials, [providerId]: credential } }), path);
}

/** Removes the credential; false when there was none. */
export function deleteCredential(providerId: string, path: string = authPath()): boolean {
	let had = false;
	modifyAuthFile((file) => {
		had = providerId in file.credentials;
		const { [providerId]: _gone, ...rest } = file.credentials;
		return { version: 1, credentials: rest };
	}, path);
	return had;
}

/** The only rendering of a secret: its length class and last four characters. */
export function maskSecret(secret: string): string {
	if (secret.length <= 4) return "••••";
	return `••••${secret.slice(-4)}`;
}
