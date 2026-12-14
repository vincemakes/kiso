import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { IncomingMessage } from "node:http";
import { LockedError, nativeLockAdapter, type LockHandle } from "@vincemakes/kiso-runtime/internal";
import { Refusal } from "./files.js";
import type { Device } from "../shared/devices.js";

/**
 * The page's sign-in. The command that starts the host opens the browser on `#c=<code>`: a one-time connect code that lives two
 * minutes. The page trades it once (`POST /auth/connect`) for a session cookie, `HttpOnly` and `SameSite=Strict`, named after the
 * port, and strips the fragment: the page never holds a long-lived secret, and a cookie (unlike page storage) is what Safari copies
 * into a web app added to the Dock. The host keeps the sessions in `$KISO_HOME/web.json` (mode 0600), as SHA-256 hashes only, and
 * reads the file again when it changes, so `kiso-web --revoke-sessions` reaches a host that is running. A cookie on 127.0.0.1 is
 * sent to every port of that host, so the cookie is never the whole guard: the Host and Origin checks stay on every request.
 *
 * Each session is one browser, listed and revoked on its own; the host ends the streams and requests of a session no longer kept (host.ts); a
 * run it started goes on.
 */

const CODE_TTL_MS = 120_000;
/** a year: the cookie outlives a browser restart and a Dock launch (browsers cap it near 400 days anyway). The host counts it too. */
const COOKIE_AGE_S = 365 * 86_400;
const MAX_SESSIONS = 50;
/** how often a use of a session is written down */
const SEEN_EVERY_MS = 300_000;
/** how long an update waits for another process's: one takes milliseconds */
const LOCK_WAIT_MS = 5_000;

interface Session {
	readonly hash: string;
	readonly createdAt: number;
	readonly name?: string;
	readonly lastSeen?: number;
}

interface WebFile {
	readonly sessions?: readonly Session[];
}

const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");

export const cookieName = (port: number): string => `kiso_web_${port}`;
export const webFile = (home: string): string => join(home, "web.json");

function readWeb(file: string): WebFile {
	try {
		const web = JSON.parse(readFileSync(file, "utf8")) as WebFile;
		return { ...web, sessions: web.sessions!.filter((s) => typeof s.hash === "string") };
	} catch {
		// no file, or not one we wrote: nobody is signed in
		return {};
	}
}

function writeWeb(file: string, data: WebFile): void {
	mkdirSync(dirname(file), { recursive: true });
	const tmp = `${file}.${process.pid}.tmp`;
	writeFileSync(tmp, `${JSON.stringify(data, null, "\t")}\n`, { mode: 0o600 });
	chmodSync(tmp, 0o600);
	renameSync(tmp, file);
}

/** Read, change and write the sessions as one step: the command and every host on this home write the same file, and a write from an
 *  old copy would bring a revoked session back. The lock is the session store's (ADR-0050): never taken from a live holder, a dead one's
 *  taken over by identity, possession asked again right before the write. `change` answers null to leave the file alone; it may be
 *  asked twice. Exported for the proof. */
export async function updateSessions(file: string, change: (sessions: readonly Session[]) => readonly Session[] | null): Promise<void> {
	mkdirSync(dirname(file), { recursive: true });
	for (const deadline = Date.now() + LOCK_WAIT_MS; ; await new Promise((r) => setTimeout(r, 50))) {
		let lock: LockHandle | undefined;
		try {
			lock = await nativeLockAdapter.acquire(`${file}.lock`, "sign-ins", () => undefined);
			const web = readWeb(file);
			const next = change(web.sessions ?? []);
			if (next === null) return;
			if (lock.verify()) return writeWeb(file, { ...web, sessions: next });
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
	await updateSessions(webFile(home), (sessions) => ((count = sessions.length), []));
	return count;
}

/** The name a session goes by in the list: a hash of its hash, so it neither signs anyone in nor tells what does. */
const idOf = (s: Session): string => sha256(`device:${s.hash}`).slice(0, 16);
const kept = (s: Session): boolean => typeof s.createdAt === "number" && Date.now() - s.createdAt < COOKIE_AGE_S * 1000;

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
	readonly #codes = new Map<string, number>();
	#sessions: readonly Session[] = [];
	/** the sessions whose use is being written down */
	readonly #noting = new Set<string>();
	#stamp = "";

	constructor(home: string, port: number) {
		this.#file = webFile(home);
		this.#cookie = cookieName(port);
	}

	/** A fresh one-time code for the browser's address. */
	code(): string {
		const now = Date.now();
		for (const [c, at] of this.#codes) if (now - at > CODE_TTL_MS) this.#codes.delete(c);
		const code = randomBytes(24).toString("base64url");
		this.#codes.set(sha256(code), now);
		return code;
	}

	/** Trade a code for a new session: the Set-Cookie value, or null (unknown, used or expired). */
	async connect(code: unknown, agent = ""): Promise<string | null> {
		if (typeof code !== "string" || code.length > 128) return null;
		const key = sha256(code);
		const at = this.#codes.get(key);
		this.#codes.delete(key);
		if (at === undefined || Date.now() - at > CODE_TTL_MS) return null;
		const session = randomBytes(32).toString("base64url");
		const now = Date.now();
		await updateSessions(this.#file, (all) => [...all.filter(kept).slice(-(MAX_SESSIONS - 1)), { hash: sha256(session), createdAt: now, name: browserName(agent), lastSeen: now }]);
		return `${this.#cookie}=${session}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${COOKIE_AGE_S}`;
	}

	/** The session whose cookie the request carries, as `holds` takes it, or null: no cookie, or one revoked or too old. */
	signedIn(req: Pick<IncomingMessage, "headers">): string | null {
		const given = (req.headers.cookie ?? "")
			.split(";")
			.map((part) => part.trim())
			.find((part) => part.startsWith(`${this.#cookie}=`))
			?.slice(this.#cookie.length + 1);
		if (given === undefined || given === "") return null;
		const hash = Buffer.from(sha256(given));
		const found = this.#kept().find((s) => s.hash.length === hash.length && timingSafeEqual(Buffer.from(s.hash), hash));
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
		return [...this.#kept()].reverse().map((s) => ({ id: idOf(s), name: s.name ?? null, createdAt: s.createdAt, lastSeen: s.lastSeen ?? null, current: s.hash === mine }));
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
