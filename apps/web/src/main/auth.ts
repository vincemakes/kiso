import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { IncomingMessage } from "node:http";
import { LockedError, nativeLockAdapter, type LockHandle } from "@vincemakes/kiso-runtime/internal";
import { Refusal } from "./files.js";
import type { Remote } from "./remote.js";
import type { Device } from "../shared/devices.js";
import type { PhoneRow } from "./phones.js";

/**
 * The page's sign-in. The command that starts the host opens the browser on `#c=<code>`: a one-time connect code that lives two
 * minutes. The page trades it once (`POST /auth/connect`) for a session cookie, `HttpOnly` and `SameSite=Strict`, named after the
 * port, and strips the fragment: the page never holds a long-lived secret, and a cookie (unlike page storage) is what Safari copies
 * into a web app added to the Dock. The host keeps the sessions in `$KISO_HOME/web.json` (mode 0600) as SHA-256 hashes; the same file
 * holds the paired phones' notice keys and relay send secrets (phones.ts), which are live secrets, so it is on the model's protected
 * list (agent.ts). The host reads the file again when it changes, so `kiso-web --revoke-sessions` reaches a host that is running. A cookie on 127.0.0.1 is
 * sent to every port of that host, so the cookie is never the whole guard: the Host and Origin checks stay on every request.
 *
 * Each session is one browser, listed and revoked on its own; the host ends the streams and requests of a session no longer kept (host.ts); a
 * run it started goes on.
 *
 * A code and a session belong to the address they were made for: this computer's, or the remote one (remote.ts, ADR-0066). Neither
 * is worth anything at the other, and a remote device's cookie is `Secure` and lasts 30 days.
 */

const CODE_TTL_MS = 120_000;
/** a year: the cookie outlives a browser restart and a Dock launch (browsers cap it near 400 days anyway). The host counts it too. */
const COOKIE_AGE_S = 365 * 86_400;
/** a remote device signs in again after this, however much it is used */
const REMOTE_AGE_S = 30 * 86_400;
const REMOTE_COOKIE = "__Host-kiso_web";
/** a phone's device session (ADR-0074 § 3): the app trades its secret again for the next */
const PHONE_AGE_S = 86_400;
/** wrong codes the remote address takes in two minutes before it takes none */
const MAX_WRONG = 10;
const MAX_SESSIONS = 50;
/** how often a use of a session is written down */
const SEEN_EVERY_MS = 300_000;
/** how long an update waits for another process's: one takes milliseconds */
const LOCK_WAIT_MS = 5_000;

export interface Session {
	readonly hash: string;
	readonly createdAt: number;
	readonly name?: string;
	readonly lastSeen?: number;
	/** the remote address it was paired at; none: a browser on this computer */
	readonly at?: string;
	/** the paired phone (phones.ts) whose device session this is; it lasts a day */
	readonly phone?: string;
}

export interface WebFile {
	readonly sessions?: readonly Session[];
	readonly phones?: readonly PhoneRow[];
}

const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");

export const cookieName = (port: number): string => `kiso_web_${port}`;
export const webFile = (home: string): string => join(home, "web.json");

export function readWeb(file: string): WebFile {
	try {
		const web = JSON.parse(readFileSync(file, "utf8")) as WebFile;
		return { ...web, sessions: (web.sessions ?? []).filter((s) => typeof s.hash === "string") };
	} catch {
		// no file, or not one we wrote: nobody is signed in
		return {};
	}
}

function writeWeb(file: string, data: WebFile): void {
	mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
	const tmp = `${file}.${process.pid}.tmp`;
	writeFileSync(tmp, `${JSON.stringify(data, null, "\t")}\n`, { mode: 0o600 });
	chmodSync(tmp, 0o600);
	renameSync(tmp, file);
}

/** Read, change and write the sessions as one step: the command and every host on this home write the same file, and a write from an
 *  old copy would bring a revoked session back. The lock is the session store's (ADR-0050): never taken from a live holder, a dead one's
 *  taken over by identity, possession asked again right before the write. `change` answers null to leave the file alone; it may be
 *  asked twice. Exported for the proof. */
export const updateSessions = (file: string, change: (sessions: readonly Session[]) => readonly Session[] | null): Promise<void> =>
	updateWeb(file, (web) => ((next) => (next === null ? null : { ...web, sessions: next }))(change(web.sessions ?? [])));

/** The same step for the whole file: the sessions and the phone rows (phones.ts) change together. */
export async function updateWeb(file: string, change: (web: WebFile) => WebFile | null): Promise<void> {
	mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
	for (const deadline = Date.now() + LOCK_WAIT_MS; ; await new Promise((r) => setTimeout(r, 50))) {
		let lock: LockHandle | undefined;
		try {
			lock = await nativeLockAdapter.acquire(`${file}.lock`, "sign-ins", () => undefined);
			const next = change(readWeb(file));
			if (next === null) return;
			if (lock.verify()) return writeWeb(file, next);
			throw new LockedError("the sign-ins are being changed elsewhere");
		} catch (error) {
			if (!(error instanceof LockedError)) throw error;
			// a killed writer's pid may be another program's by now: say the way out, since a lost device cannot wait
			if (Date.now() > deadline) throw new Refusal(503, `the sign-ins are locked by another process (${file}.lock: ${error.message}). Nothing was changed. To sign every browser out now, delete ${file}; if no kiso web is writing it, delete the .lock file too`);
		} finally {
			lock?.release();
		}
	}
}

/** Forget every session: each page signed in before must be opened again from the command. Returns how many were forgotten. */
export async function revokeSessions(home: string): Promise<number> {
	let count = 0;
	await updateWeb(webFile(home), (web) => ((count = (web.sessions?.length ?? 0) + (web.phones?.length ?? 0)), { ...web, sessions: [], phones: [] }));
	return count;
}

/** The name a session goes by in the list: a hash of its hash, so it neither signs anyone in nor tells what does. */
const idOf = (s: Session): string => sha256(`device:${s.hash}`).slice(0, 16);
const ageOf = (s: { readonly at?: string | undefined; readonly phone?: string | undefined }): number => (s.phone !== undefined ? PHONE_AGE_S : s.at === undefined ? COOKIE_AGE_S : REMOTE_AGE_S);
const kept = (s: Session): boolean => typeof s.createdAt === "number" && Date.now() - s.createdAt < ageOf(s) * 1000;

/** "Safari on macOS", from what the browser says of itself: two words of ours, never its own text. */
function browserName(agent: string): string {
	const first = (pairs: readonly (readonly [RegExp, string])[]): string | undefined => pairs.find(([sign]) => sign.test(agent))?.[1];
	const browser = first([[/Edg/, "Edge"], [/Firefox|FxiOS/, "Firefox"], [/Chrome|CriOS/, "Chrome"], [/Safari/, "Safari"]]) ?? "Browser";
	const system = first([[/iPhone/, "iPhone"], [/iPad/, "iPad"], [/Android/, "Android"], [/Mac OS X/, "macOS"], [/Windows/, "Windows"], [/Linux/, "Linux"]]);
	return system === undefined ? browser : `${browser} on ${system}`;
}

export class Auth {
	readonly #file: string;
	readonly #cookie: string;
	readonly #remote: Remote | undefined;
	readonly #codes = new Map<string, { readonly made: number; readonly at: string | undefined }>();
	/** when the remote address was given a wrong code */
	#wrong: readonly number[] = [];
	#sessions: readonly Session[] = [];
	/** the sessions whose use is being written down */
	readonly #noting = new Set<string>();
	#stamp = "";

	constructor(home: string, port: number, remote?: Remote) {
		this.#file = webFile(home);
		this.#cookie = cookieName(port);
		this.#remote = remote;
	}

	/** The address a request was made to: the remote one's origin, or undefined for this computer (remote.ts let the request in). */
	at(req: Pick<IncomingMessage, "headers">): string | undefined {
		return this.#remote !== undefined && req.headers.host === this.#remote.host ? this.#remote.origin : undefined;
	}

	/** A fresh one-time code for the browser's address; `at`: for a device at the remote one. */
	code(at?: string): string {
		const now = Date.now();
		for (const [c, { made }] of this.#codes) if (now - made > CODE_TTL_MS) this.#codes.delete(c);
		const code = randomBytes(24).toString("base64url");
		this.#codes.set(sha256(code), { made: now, at });
		return code;
	}

	/** Trade a code for a new session: the Set-Cookie value, or null (unknown, used, expired, or made for the other address). */
	async connect(code: unknown, req: Pick<IncomingMessage, "headers">): Promise<string | null> {
		const at = this.at(req);
		return this.take(code, at) ? this.issue(at, browserName(req.headers["user-agent"] ?? "")) : null;
	}

	/** Use a code once (a phone's pairing takes the same codes): false when unknown, used, expired or made for the other address. */
	take(code: unknown, at: string | undefined): boolean {
		const now = Date.now();
		if (at !== undefined && (this.#wrong = this.#wrong.filter((t) => now - t < CODE_TTL_MS)).length >= MAX_WRONG) throw new Refusal(429, "too many wrong codes: wait two minutes");
		const key = typeof code === "string" && code.length <= 128 ? sha256(code) : "";
		const made = this.#codes.get(key);
		this.#codes.delete(key);
		if (made !== undefined && now - made.made <= CODE_TTL_MS && made.at === at) return true;
		if (at !== undefined) this.#wrong = [...this.#wrong, now];
		return false;
	}

	/** A new session at that address: its Set-Cookie value. `phone`: a phone's device session (phones.ts). */
	async issue(at: string | undefined, name: string, phone?: string): Promise<string> {
		const now = Date.now();
		const session = randomBytes(32).toString("base64url");
		const made: Session = { hash: sha256(session), createdAt: now, name, lastSeen: now, ...(at === undefined ? {} : { at }), ...(phone === undefined ? {} : { phone }) };
		// a phone keeps its newest session beside the new one (a request may still carry it) and never counts against the browsers
		await updateSessions(this.#file, (all) => ((live) => [...live.filter((s) => s.phone === undefined).slice(phone === undefined ? -(MAX_SESSIONS - 1) : 0), ...live.filter((s) => s.phone !== undefined && s.phone !== phone), ...live.filter((s) => phone !== undefined && s.phone === phone).slice(-1), made])(all.filter(kept)));
		const age = ageOf({ at, phone });
		return at !== undefined ? `${REMOTE_COOKIE}=${session}; Secure; HttpOnly; SameSite=Strict; Path=/; Max-Age=${age}` : `${this.#cookie}=${session}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${age}`;
	}

	/** The phone a session belongs to, or undefined: a browser's. */
	phoneOf(session: string): string | undefined {
		return this.#kept().find((s) => s.hash === session)?.phone;
	}

	/** The session whose cookie the request carries, as `holds` takes it, or null: no cookie, or one revoked or too old. */
	signedIn(req: Pick<IncomingMessage, "headers">): string | null {
		const at = this.at(req);
		const name = at === undefined ? this.#cookie : REMOTE_COOKIE;
		const given = (req.headers.cookie ?? "")
			.split(";")
			.map((part) => part.trim())
			.find((part) => part.startsWith(`${name}=`))
			?.slice(name.length + 1);
		if (given === undefined || given === "") return null;
		const hash = Buffer.from(sha256(given));
		const found = this.#kept().find((s) => s.at === at && s.hash.length === hash.length && timingSafeEqual(Buffer.from(s.hash), hash));
		if (found === undefined) return null;
		if (Date.now() - (found.lastSeen ?? 0) > SEEN_EVERY_MS) void this.#saw(found.hash);
		return found.hash;
	}

	/** Whether the host still keeps a session: what `signedIn` answered may have been revoked, or grown too old, since. */
	holds(session: string): boolean {
		return this.#kept().some((s) => s.hash === session);
	}

	/** The signed-in browsers, the latest first. */
	list(req: Pick<IncomingMessage, "headers">): readonly Device[] {
		const mine = this.signedIn(req);
		return [...this.#kept()].filter((s) => s.phone === undefined).reverse().map((s) => ({ id: idOf(s), name: s.name ?? null, createdAt: s.createdAt, lastSeen: s.lastSeen ?? null, current: s.hash === mine, ...(s.at === undefined ? {} : { at: s.at }) }));
	}

	/** Forget one session; false when there is none by that id. */
	async revoke(id: string): Promise<boolean> {
		let found = false;
		await updateSessions(this.#file, (all) => {
			const rest = all.filter((s) => idOf(s) !== id);
			return (found = rest.length < all.length) ? rest : null;
		});
		return found;
	}

	/** Write down a use. It only ever changes a session still in the file; a disk that refuses costs the note, not the request. */
	async #saw(hash: string): Promise<void> {
		if (this.#noting.has(hash)) return;
		this.#noting.add(hash);
		try {
			await updateSessions(this.#file, (all) => (all.some((s) => s.hash === hash) ? all.map((s) => (s.hash === hash ? { ...s, lastSeen: Date.now() } : s)) : null));
		} catch {
			// seen again on the next request
		} finally {
			this.#noting.delete(hash);
		}
	}

	/** The cookie that ends this browser's session (a sign-out). */
	cleared(): string {
		return `${this.#cookie}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`;
	}

	/** The sessions in the file now, without those too old. */
	#kept(): readonly Session[] {
		let stamp = "none";
		try {
			const s = statSync(this.#file);
			stamp = `${s.mtimeMs}:${s.size}:${s.ino}`;
		} catch {
			// no file: no session
		}
		if (stamp !== this.#stamp) {
			this.#stamp = stamp;
			this.#sessions = readWeb(this.#file).sessions ?? [];
		}
		return this.#sessions.filter(kept);
	}
}
