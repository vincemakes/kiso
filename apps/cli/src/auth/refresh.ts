/**
 * When a refresh happens (the sign-in plan §2): an OAuth credential that
 * expires within FRESH_WINDOW_MS is refreshed by ONE kiso process at a time —
 * the credential is re-read under the renewal lock first, so two processes
 * never refresh the same token twice (the second sees the first's result; a
 * refresh token is good once, and the loser would report a sign-in that is
 * fine as over). The lock is held over the network call and names its
 * holder: it has no age, a live holder keeps it, and a killed one's is taken
 * over at once. The store's own write lock stays apart, so a login or a
 * logout never waits for the network. A failed refresh is a
 * named error ("signed out of <provider>: run `kiso login <provider>`"),
 * never a silent fall back to an API key or an env var.
 */
import { LockedError, nativeLockAdapter, type LockHandle } from "@vincemakes/kiso-runtime/internal";
import { AuthError, authPath, modifyAuthFile, readAuthFile, type Credential } from "./credentials.js";
import { type OAuthCredential, type OAuthFlow, RefreshRejectedError } from "./oauth/index.js";

export const FRESH_WINDOW_MS = 5 * 60_000;
/** Longer than a renewal may take (the flow's own limit, RENEWAL_LIMIT_MS): whoever waits sees how it ended. */
const WAIT_MS = 40_000;

/** The right to renew one provider's sign-in, or null when another process kept it for WAIT_MS. */
async function renewalLock(file: string, providerId: string): Promise<LockHandle | null> {
	for (const deadline = Date.now() + WAIT_MS; ; await new Promise((r) => setTimeout(r, 50))) {
		try {
			return await nativeLockAdapter.acquire(`${file}.${providerId}.lock`, `${providerId} sign-in`, () => undefined);
		} catch (err) {
			if (!(err instanceof LockedError)) throw err;
			if (Date.now() > deadline) return null;
		}
	}
}

/** The sign-in as the file has it now, or the one to renew. Throws when there is none, or when the endpoint already refused it
 *  (0.40.7: the answer would be the same refusal, one round trip later). */
function signIn(providerId: string, path: string, now: number): { readonly fresh: Credential } | { readonly due: OAuthCredential } {
	const current = readAuthFile(path).credentials[providerId];
	if (current === undefined) throw new AuthError(`not signed in to ${providerId}: run \`kiso login ${providerId}\``);
	if (current.type !== "oauth" || current.expires - now > FRESH_WINDOW_MS) return { fresh: current };
	if (current.refreshRejectedAt !== undefined) throw new AuthError(`signed out of ${providerId} (the sign-in was refused when kiso tried to renew it) — run \`kiso login ${providerId}\``);
	return { due: current as OAuthCredential };
}

export async function ensureFresh(providerId: string, flow: OAuthFlow, path: string = authPath(), now: number = Date.now(), tokenUrl?: string): Promise<Credential> {
	const seen = signIn(providerId, path, now);
	if ("fresh" in seen) return seen.fresh;
	const lock = await renewalLock(path, providerId);
	try {
		const current = signIn(providerId, path, now); // another process may have renewed it while we waited
		if ("fresh" in current) return current.fresh;
		if (lock === null) throw new AuthError(`signed out of ${providerId} (the token could not be refreshed: another kiso process is still trying) — run \`kiso login ${providerId}\``);
		return await renew(providerId, flow, path, now, tokenUrl, current.due);
	} finally {
		lock?.release();
	}
}

/** Renew a sign-in. The caller holds the renewal lock. */
async function renew(providerId: string, flow: OAuthFlow, path: string, now: number, tokenUrl: string | undefined, current: OAuthCredential): Promise<Credential> {
	let refreshed: OAuthCredential | undefined;
	let error: Error | undefined;
	try {
		refreshed = await flow.refresh(current, tokenUrl);
	} catch (err) {
		error = err instanceof Error ? err : new Error(String(err));
	}
	if (refreshed === undefined) {
		// 0.40.7: the endpoint's REFUSAL is remembered on the credential, so
		// /model can say the sign-in is over before a turn finds out. The
		// same generation rule as the write-back below (R2a): a logout or a
		// new login while the refresh was on the wire is left alone.
		if (error instanceof RefreshRejectedError) {
			const began = current;
			modifyAuthFile((file) => {
				const latest = file.credentials[providerId];
				if (latest === undefined || latest.type !== "oauth" || latest.refresh !== began.refresh || latest.expires !== began.expires) return file;
				return { version: 1, credentials: { ...file.credentials, [providerId]: { ...latest, refreshRejectedAt: now } } };
			}, path);
		}
		throw new AuthError(`signed out of ${providerId} (the token could not be refreshed: ${error?.message ?? "unknown"}) — run \`kiso login ${providerId}\``);
	}
	const written = refreshed;
	// R2a — THE WRITE-BACK MAY NOT RESURRECT WHAT THE HUMAN REMOVED.
	//
	// `flow.refresh` is awaited outside the store's write lock, so anything can
	// happen to the file while it is on the wire. The old condition kept
	// only a LATER-EXPIRING entry, which asks the wrong question: an entry
	// deleted by `kiso logout` is not later-expiring, it is ABSENT, so the
	// branch fell through and wrote the old credential back — a sign-out
	// the human performed, undone by a network round trip they never saw.
	// A new login of another type was overwritten the same way: an api-key
	// entry is not an oauth entry with a later expiry either.
	//
	// The question that is actually being asked is "is this still the
	// generation I began from?", so that is what is compared: the refresh
	// token and the expiry captured BEFORE the await. Absent, a different
	// type, or a different generation — including the concurrent refresh
	// the old condition was written for — all leave the file alone.
	const began = current;
	modifyAuthFile((file) => {
		const latest = file.credentials[providerId];
		if (latest === undefined) return file; // logged out while we were on the wire
		if (latest.type !== "oauth") return file; // replaced by a login of another type
		if (latest.refresh !== began.refresh || latest.expires !== began.expires) return file; // a different generation
		return { version: 1, credentials: { ...file.credentials, [providerId]: written } };
	}, path);
	// What the FILE holds, not what this refresh produced: if the write was
	// declined the caller must be told the truth on disk, and an absent
	// entry is the not-signed-in error rather than an undefined cast to a
	// Credential.
	const after = readAuthFile(path).credentials[providerId];
	if (after === undefined) throw new AuthError(`not signed in to ${providerId}: run \`kiso login ${providerId}\``);
	return after;
}
