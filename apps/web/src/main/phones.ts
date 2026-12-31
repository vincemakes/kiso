import { createCipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { hostname } from "node:os";
import { findSecret } from "@vincemakes/kiso-secrets";
import type { ApprovalRequest } from "@vincemakes/kiso-runtime";
import { readWeb, updateWeb, webFile, type Auth } from "./auth.js";
import { Refusal } from "./files.js";
import type { Answered, Notice } from "./approvals.js";
import type { Previews } from "./preview.js";
import type { Space } from "./space.js";
import type { Device } from "../shared/devices.js";

/**
 * Phones paired with this host (ADR-0074). Kiso for iPhone scans a code from Settings › Devices, trades it once for a device id and
 * secret, and trades those for a device session, a day at a time: the same cookie a signed-in browser holds. The host keeps each phone
 * as a row in web.json beside the sessions, with the notice key the phone made: an approval that waits or a run that ended out of
 * sight is sealed with it (AES-256-GCM) and sent to the phone's relay row, which can neither read it nor choose what it shows.
 *
 * Allow from a notice is off until a real iPhone has shown what ADR-0074 § 8 asks (items 1, 2 and 4): `/desk/device-answer` takes
 * Deny only. What a notice may show and its digest are sealed already, so the phone's side can be proven against them.
 */

export interface PhoneRow {
	readonly id: string;
	/** SHA-256 of the device secret */
	readonly hash: string;
	readonly name: string;
	/** the remote address it paired at; none: this computer, for the Simulator (KISO_WEB_PHONE_DEV=1) */
	readonly at?: string;
	readonly createdAt: number;
	readonly lastUsed: number;
	readonly keyId: string;
	readonly noticeKey: string;
	readonly relay?: { readonly id: string; readonly sendSecret: string };
	/** Settings › Notifications on the phone; absent: on */
	readonly approval?: boolean;
	readonly done?: boolean;
}

export interface PhoneAnswer {
	readonly status: number;
	readonly body: unknown;
	readonly cookie?: string;
}

const ROW_AGE_MS = 90 * 86_400_000;
/** the three doors, matched whole */
const DOORS: ReadonlySet<string> = new Set(["/auth/device", "/auth/device-session", "/auth/device-revoke"]);
export const phoneDoor = (path: string): boolean => DOORS.has(path);
const SHELL_KEYS: ReadonlySet<string> = new Set(["command", "description", "foregroundMs"]);
const unknown: PhoneAnswer = { status: 401, body: { error: "unknown_device", message: "this phone is not paired with this computer" } };
const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");
const word = (v: unknown, max: number): string | null => (typeof v === "string" && /^[A-Za-z0-9_-]+$/.test(v) && v.length <= max ? v : null);
/** this computer's name, as a phone lists it */
export const COMPUTER = hostname().replace(/\.local$/, "");

/** ADR-0074 § 4.1: drawn as itself, so what the lock screen shows is the whole act. Never altered; failing, it is not shown. */
export function drawable(text: string): boolean {
	const n = [...text].length;
	return n > 0 && n <= 160 && !text.startsWith(" ") && !text.endsWith(" ") && !text.includes("  ") && !/[\p{Cc}\p{Cf}\p{Cn}\p{Co}\p{Cs}\p{Zl}\p{Zp}\p{Mn}\p{Me}]|(?! )\p{Zs}|[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF\u{10800}-\u{10FFF}\u{1E800}-\u{1EFFF}]/u.test(text);
}

/** Keys sorted (as JavaScript sorts them), no spaces: the same act is the same text. */
const canonical = (v: unknown): string =>
	Array.isArray(v) ? `[${v.map(canonical).join(",")}]` : v !== null && typeof v === "object" ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`).join(",")}}` : (JSON.stringify(v) ?? "null");
export const digestOf = (tool: string, input: unknown, cwd: string): string => createHash("sha256").update(canonical({ tool, input, cwd })).digest("base64url");

/** What a notice may show of an approval: a shell command whose every key is shown and that holds no secret the patterns know. */
export function showsOf(approval: Pick<ApprovalRequest, "name" | "input">, cwd: string): { readonly shows: string; readonly digest: string } | null {
	const command = approval.input["command"];
	if (approval.name !== "shell" || typeof command !== "string" || !Object.keys(approval.input).every((k) => SHELL_KEYS.has(k))) return null;
	return drawable(command) && findSecret(command) === null ? { shows: command, digest: digestOf(approval.name, approval.input, cwd) } : null;
}

/** `{v, d, n, c}`: c is the ciphertext and then the tag, bound to the key's id. */
export function seal(plain: string, keyId: string, key: Buffer, nonce: Buffer = randomBytes(12)): { readonly v: 1; readonly d: string; readonly n: string; readonly c: string } {
	const cipher = createCipheriv("aes-256-gcm", key, nonce).setAAD(Buffer.from(`kiso-notice/1/${keyId}`));
	const c = Buffer.concat([cipher.update(plain, "utf8"), cipher.final(), cipher.getAuthTag()]);
	return { v: 1, d: keyId, n: nonce.toString("base64url"), c: c.toString("base64url") };
}

/** A body of at most `cap` bytes, as JSON; anything else is {}. */
export async function readBody(req: IncomingMessage, cap = 2048): Promise<Record<string, unknown>> {
	let text = "";
	for await (const chunk of req) if ((text += chunk).length > cap) throw new Refusal(413, "too large");
	try {
		const v = JSON.parse(text) as unknown;
		return v !== null && typeof v === "object" ? (v as Record<string, unknown>) : {};
	} catch {
		return {};
	}
}

/** The relay, named on this computer only (KISO_PUSH_RELAY): https, or http on this computer for a test. Never one a phone gives. */
const relayOf = (text: string | undefined): string | undefined =>
	text !== undefined && URL.canParse(text) && (/^https:$/.test(new URL(text).protocol) || /^http:\/\/127\.0\.0\.1:\d+$/.test(new URL(text).origin)) ? new URL(text).origin : undefined;

export class Phones {
	readonly #file: string;
	readonly #auth: Auth;
	readonly #relay: string | undefined;
	readonly #version: string | null;

	constructor(home: string, auth: Auth, version: string | null, relay = process.env["KISO_PUSH_RELAY"]) {
		this.#file = webFile(home);
		this.#auth = auth;
		this.#version = version;
		this.#relay = relayOf(relay);
	}

	rows(): readonly PhoneRow[] {
		return (readWeb(this.#file).phones ?? []).filter((p) => Date.now() - p.lastUsed < ROW_AGE_MS);
	}

	/** `/auth/device`, `/auth/device-session`, `/auth/device-revoke`, at `at` (the remote address, or none). */
	async door(path: string, body: Record<string, unknown>, at: string | undefined): Promise<PhoneAnswer> {
		try {
			if (path === "/auth/device") return await this.#pair(body, at);
			// no count of wrong secrets: a secret is 256 random bits, and a count would let anyone keep every phone out
			const now = Date.now(), row = this.#find(body, at);
			if (row === undefined) return unknown;
			if (path === "/auth/device-revoke") return await this.drop(row.id), { status: 200, body: { ok: true } };
			await this.#change(row.id, { lastUsed: now });
			return { status: 200, body: { ok: true }, cookie: await this.#auth.issue(at, row.name, row.id) };
		} catch (error) {
			if (error instanceof Refusal) return { status: error.status, body: { error: "refused", message: error.message } };
			throw error;
		}
	}

	async #pair(body: Record<string, unknown>, at: string | undefined): Promise<PhoneAnswer> {
		const name = typeof body["name"] === "string" ? body["name"].slice(0, 64) : "", keyId = word(body["keyId"], 64), key = word(body["noticeKey"], 64);
		const r = body["relay"] as Record<string, unknown> | undefined, relay = r === undefined ? undefined : { id: word(r["id"], 64), sendSecret: word(r["sendSecret"], 64) };
		if (name === "" || keyId === null || key === null || Buffer.from(key, "base64url").length !== 32 || relay?.id === null || relay?.sendSecret === null) return { status: 400, body: { error: "bad_request", message: "name, keyId, noticeKey (32 bytes) and an optional relay {id, sendSecret}" } };
		if (!this.#auth.take(body["code"], at)) return { status: 401, body: { error: "code_refused", message: "the code is unknown, used or expired" } };
		const id = randomBytes(16).toString("base64url"), made = randomBytes(32).toString("base64url"), now = Date.now();
		const row: PhoneRow = { id, hash: sha256(made), name, ...(at === undefined ? {} : { at }), createdAt: now, lastUsed: now, keyId, noticeKey: key, ...(relay === undefined ? {} : { relay: relay as PhoneRow["relay"] & object }) };
		await updateWeb(this.#file, (web) => ({ ...web, phones: [...(web.phones ?? []).filter((p) => now - p.lastUsed < ROW_AGE_MS), row] }));
		return { status: 200, body: { deviceId: id, deviceSecret: made, computer: COMPUTER, ...(this.#version === null ? {} : { version: this.#version }) } };
	}

	#find(body: Record<string, unknown>, at: string | undefined): PhoneRow | undefined {
		const secret = word(body["deviceSecret"], 64), row = this.rows().find((p) => p.id === body["deviceId"] && p.at === at);
		const given = Buffer.from(sha256(secret ?? ""));
		return row !== undefined && secret !== null && timingSafeEqual(Buffer.from(row.hash), given) ? row : undefined;
	}

	async #change(id: string, change: Partial<PhoneRow>): Promise<void> {
		await updateWeb(this.#file, (web) => ({ ...web, phones: (web.phones ?? []).map((p) => (p.id === id ? { ...p, ...change } : p)) }));
	}

	/** Forget a phone: its row, its sessions, and its relay row (best effort). False when there is none by that id. */
	async drop(id: string): Promise<boolean> {
		const row = this.rows().find((p) => p.id === id);
		if (row === undefined) return false;
		await updateWeb(this.#file, (web) => ({ ...web, phones: (web.phones ?? []).filter((p) => p.id !== id), sessions: (web.sessions ?? []).filter((s) => s.phone !== id) }));
		if (row.relay !== undefined && this.#relay !== undefined) await fetch(`${this.#relay}/v1/phones/${row.relay.id}`, { method: "DELETE", headers: { authorization: `Bearer ${row.relay.sendSecret}` }, signal: AbortSignal.timeout(10_000) }).catch(() => undefined);
		return true;
	}

	/** The phones, as Settings › Devices lists them. */
	list(session: string | null): readonly Device[] {
		const mine = session === null ? undefined : this.#auth.phoneOf(session);
		return this.rows().map((p) => ({ id: p.id, name: p.name, createdAt: p.createdAt, lastSeen: p.lastUsed, current: p.id === mine, phone: true, ...(p.at === undefined ? {} : { at: p.at }) }));
	}

	/** `/desk/device-answer` and `/desk/device-notices`, for a device session only. */
	async desk(path: string, body: Record<string, unknown>, session: string, spaceFor: (key: string | null) => Space | null, previews: Previews): Promise<PhoneAnswer> {
		const row = this.rows().find((p) => p.id === this.#auth.phoneOf(session));
		if (row === undefined) return unknown;
		if (path === "/desk/device-notices") return await this.#change(row.id, { approval: body["approval"] !== false, done: body["done"] !== false }), { status: 200, body: { ok: true } };
		if (path === "/desk/device-viewer") return previews.ticket(spaceFor(typeof body["key"] === "string" ? body["key"] : null), String(body["path"] ?? ""), session);
		if (path !== "/desk/device-answer") return { status: 404, body: {} };
		const space = typeof body["key"] === "string" ? spaceFor(body["key"]) : null, sessionId = typeof body["session"] === "string" ? body["session"] : "", decision = body["decision"];
		if (space === null || typeof decision !== "string" || (body["verdict"] !== "deny" && body["verdict"] !== "allow")) return { status: 400, body: { error: "bad_request" } };
		if (body["verdict"] === "allow") return { status: 409, body: { failed: "allow_off" } };
		if (!(await space.service.pendingApprovals(sessionId).catch(() => [])).some((p) => p.decisionId === decision)) return { status: 409, body: { failed: "not_waiting" } };
		// the page's once-only Deny: no rule is saved, the mode is not changed, and the model is told nothing of ours
		const { needsResume, verdict } = await space.service.approve(sessionId, decision, false);
		if (verdict !== "denied") return { status: 409, body: { failed: "answered" } };
		if (needsResume) await space.service.resume(sessionId).catch(() => undefined);
		return { status: 200, body: { ok: true } };
	}

	/** A notice of the host's (approvals.ts), for the phones: with the decision it is about, while it still waits. A question the look shows
	 * no longer waiting is not sent at all: answered between the poll and here (as a run restored by a restart can be), its notice would come
	 * after its own "answered" and stand on the lock screen asking what nobody asks. Never throws. */
	async tell(notice: Notice, space: Space | undefined): Promise<void> {
		// null: not known (no Work, or the look failed), and the notice goes as before, without its command; a missed question
		// is worse than a late one
		const pending = notice.decisionId === undefined || space === undefined ? null : await space.service.pendingApprovals(notice.sessionId).catch(() => null);
		const approval = pending?.find((p) => p.decisionId === notice.decisionId);
		if (notice.kind === "approval" && pending !== null && approval === undefined) return;
		await this.send(notice, approval, space?.workspace ?? "").catch(() => undefined);
	}

	/** A question that no longer waits: the notice that asked it is replaced (same collapse id), quietly. Never throws. */
	async answered(answered: Answered): Promise<void> {
		await this.send(answered, undefined, "").catch(() => undefined);
	}

	/** Seal a notice for each phone that wants it and hand it to the relay, side by side. `approval`: the decision, while it waits. */
	async send(notice: Notice | Answered, approval: ApprovalRequest | undefined, cwd: string): Promise<void> {
		if (this.#relay === undefined) return;
		const shows = approval === undefined ? null : showsOf(approval, cwd);
		const plain = JSON.stringify({ v: 1, kind: notice.kind, computer: COMPUTER, folder: notice.folder, key: notice.key, session: notice.sessionId, decision: notice.decisionId, issued: Date.now(), tool: notice.tool, ...shows });
		const asked = notice.kind === "answered" ? "approval" : notice.kind, which = notice.decisionId ?? ("seq" in notice ? notice.seq : 0);
		// one id per question of one conversation: decision ids repeat across conversations ("d-2" starts nearly every one), and an
		// id of the decision alone let one conversation's notice hide another's, and its "answered" clear the other's question
		const named = JSON.stringify([asked, notice.key, notice.sessionId, String(which)]);
		await Promise.all(this.rows().map(async (row) => {
			if (row.relay === undefined || row[asked] === false) return;
			const key = Buffer.from(row.noticeKey, "base64url");
			const collapse = createHmac("sha256", key).update(`collapse/${named}`).digest().subarray(0, 16).toString("base64url");
			const k = seal(plain, row.keyId, key);
			await fetch(`${this.#relay}/v1/phones/${row.relay.id}/notices`, { method: "POST", headers: { authorization: `Bearer ${row.relay.sendSecret}`, "content-type": "application/json" }, body: JSON.stringify({ kind: notice.kind, collapse, k }), signal: AbortSignal.timeout(10_000) }).catch(() => undefined);
		}));
	}
}
