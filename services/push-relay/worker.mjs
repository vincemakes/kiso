// The notice relay for Kiso for iPhone (ADR-0074 § 5), a Cloudflare Worker. It holds the APNs key and, per phone, a device token and
// two secret hashes; it forwards blobs it cannot open and writes every visible word of a push itself. Nothing is logged.
//
// Each phone is one Durable Object (class Phone, bound as PHONES, SQLite storage): its row and its counters live together and take
// one request at a time, so two notices at once neither lose a push nor write an old token over a new one, and a notice costs one
// write. Registrations are counted per address in an object of the same class named after the address.
// Secrets APNS_KEY (the .p8 text), APNS_KEY_ID, APNS_TEAM_ID; APNS_TOPIC (the app's bundle id). APNS_ORIGIN: for the tests only.

const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const ROW_AGE_MS = 90 * DAY_MS;
const WORDS = {
	approval: { body: "Kiso is waiting for you", category: "approval-open" },
	done: { body: "A conversation finished", category: "done" },
	answered: { body: "Answered", category: "done" },
};
const enc = new TextEncoder();
const b64url = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const word = (v, max) => (typeof v === "string" && /^[A-Za-z0-9_-]+$/.test(v) && v.length <= max ? v : null);
const deviceToken = (v) => (typeof v === "string" && /^[0-9a-f]{64,200}$/.test(v) ? v : null);
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
const sha = async (text) => b64url(await crypto.subtle.digest("SHA-256", enc.encode(text)));

/** Equal strings, in time that does not depend on where they differ. */
function same(a, b) {
	if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
	let d = 0;
	for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
	return d === 0;
}

/** The provider token APNs asks for: ES256, renewed every 50 minutes (Apple takes one between 20 and 60 minutes old). */
let signed = { at: 0, jwt: "" };
async function providerToken(env) {
	const now = Math.floor(Date.now() / 1000);
	if (signed.jwt !== "" && now - signed.at < 3000) return signed.jwt;
	const der = Uint8Array.from(atob(env.APNS_KEY.replace(/-----[^-]+-----/g, "").replace(/\s+/g, "")), (c) => c.charCodeAt(0));
	const key = await crypto.subtle.importKey("pkcs8", der, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
	const part = (o) => b64url(enc.encode(JSON.stringify(o)));
	const body = `${part({ alg: "ES256", kid: env.APNS_KEY_ID })}.${part({ iss: env.APNS_TEAM_ID, iat: now })}`;
	signed = { at: now, jwt: `${body}.${b64url(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, enc.encode(body)))}` };
	return signed.jwt;
}

/** One phone's row and counters, or (named `ip:<address>`) the registrations from one address. */
export class Phone {
	constructor(ctx, env) {
		this.storage = ctx.storage;
		this.env = env;
		/** when the last day's notices (or registrations) were taken: counted in memory, written after the push */
		this.taken = undefined;
		this.loading = undefined;
		this.refreshed = 0;
	}

	async fetch(req) {
		const { op, body, auth } = await req.json();
		if (op === "register-from") {
			if (!(await this.#take([[DAY_MS, 30]]))) return json(429, {});
			await this.storage.put("taken", this.taken);
			// nothing of an address stays longer than its count needs: a day after its last registration
			await this.storage.setAlarm(Date.now() + DAY_MS);
			return json(200, {});
		}
		if (op === "create") return await this.storage.put("row", body), await this.#refresh(true), json(200, {});
		const row = await this.storage.get("row");
		if (row === undefined) return json(404, { error: "no_such_phone" });
		const hash = auth.startsWith("Bearer ") ? await sha(auth.slice(7)) : "";
		const who = same(hash, row.phoneHash) ? "phone" : same(hash, row.sendHash) ? "send" : null;
		if (who === null) return json(401, { error: "wrong_secret" });
		if (op === "delete") return await this.storage.deleteAll(), json(200, { ok: true });
		if (op === "token" && who === "phone") return await this.storage.put("row", { ...row, token: body.token }), await this.#refresh(true), json(200, { ok: true });
		if (op !== "notice" || who !== "send") return json(403, { error: "not_allowed" });
		if (!(await this.#take([[MINUTE_MS, 10], [HOUR_MS, 60]]))) return json(429, { error: "slow_down" });
		const status = await this.#push(row, body);
		// a storage that fails costs the count, never the notice; the row is not written again, so a token moved meanwhile stays
		if (status !== 410) await this.storage.put("taken", this.taken).catch(() => undefined);
		await this.#refresh(false).catch(() => undefined);
		return status === 200 ? json(200, { ok: true }) : json(502, { error: "apns", status });
	}

	/** Take one if every [window, max] allows it: in memory first, so two requests at once cannot both take the last one. */
	async #take(limits) {
		this.loading ??= this.storage.get("taken").catch(() => undefined);
		this.taken ??= (await this.loading) ?? [];
		const now = Date.now();
		this.taken = this.taken.filter((t) => now - t < DAY_MS);
		if (limits.some(([windowMs, max]) => this.taken.filter((t) => now - t < windowMs).length >= max)) return false;
		this.taken.push(now);
		return true;
	}

	/** A row in use lives on: its end moves out to 90 days from now, at most once a day. */
	async #refresh(now) {
		if (!now && Date.now() - this.refreshed < DAY_MS) return;
		this.refreshed = Date.now();
		await this.storage.setAlarm(Date.now() + ROW_AGE_MS);
	}

	async alarm() {
		await this.storage.deleteAll();
	}

	async #push(row, { kind, collapse, k }) {
		const words = WORDS[kind], quiet = kind === "answered";
		const payload = { aps: { alert: { title: "Kiso", body: words.body }, "mutable-content": 1, category: words.category, ...(quiet ? { "interruption-level": "passive" } : { sound: "default" }) }, k };
		const origin = this.env.APNS_ORIGIN ?? (row.env === "sandbox" ? "https://api.sandbox.push.apple.com" : "https://api.push.apple.com");
		const res = await fetch(`${origin}/3/device/${row.token}`, {
			method: "POST",
			headers: { authorization: `bearer ${await providerToken(this.env)}`, "apns-topic": this.env.APNS_TOPIC, "apns-push-type": "alert", "apns-priority": quiet ? "5" : "10", "apns-collapse-id": collapse, "apns-expiration": String(Math.floor(Date.now() / 1000) + 600), "content-type": "application/json" },
			body: JSON.stringify(payload),
		});
		// a token Apple no longer knows: the row goes, and the phone registers again when it next starts
		if (res.status === 410 || (res.status === 400 && /BadDeviceToken/.test(await res.clone().text()))) return await this.storage.deleteAll(), 410;
		return res.status;
	}
}

const ask = async (env, name, op, body = {}, auth = "") => (await env.PHONES.get(env.PHONES.idFromName(name))).fetch("https://phone/", { method: "POST", body: JSON.stringify({ op, body, auth }) });

export default {
	async fetch(req, env) {
		const path = new URL(req.url).pathname.split("/").filter(Boolean);
		if (path[0] !== "v1" || path[1] !== "phones" || path.length > 4) return json(404, { error: "not_found" });
		let body = {};
		if (req.method === "POST" || req.method === "PUT") {
			const text = await req.text();
			if (text.length > 4096) return json(413, { error: "too_large" });
			try {
				body = JSON.parse(text) ?? {};
			} catch {
				return json(400, { error: "bad_request" });
			}
		}
		if (path.length === 2 && req.method === "POST") {
			const token = deviceToken(body.token), phoneHash = word(body.phoneHash, 64), sendHash = word(body.sendHash, 64);
			if (token === null || (body.env !== "sandbox" && body.env !== "production") || phoneHash === null || sendHash === null) return json(400, { error: "bad_request" });
			if ((await ask(env, `ip:${req.headers.get("cf-connecting-ip") ?? "?"}`, "register-from")).status !== 200) return json(429, { error: "slow_down" });
			const id = b64url(crypto.getRandomValues(new Uint8Array(16)));
			await ask(env, `phone:${id}`, "create", { token, env: body.env, phoneHash, sendHash });
			return json(200, { id });
		}
		const id = word(path[2], 32), auth = req.headers.get("authorization") ?? "";
		if (id === null) return json(404, { error: "no_such_phone" });
		if (path.length === 3 && req.method === "DELETE") return ask(env, `phone:${id}`, "delete", {}, auth);
		if (path.length === 3 && req.method === "PUT") return deviceToken(body.token) === null ? json(400, { error: "bad_request" }) : ask(env, `phone:${id}`, "token", { token: body.token }, auth);
		if (path.length === 4 && path[3] === "notices" && req.method === "POST") {
			const k = body.k, collapse = word(body.collapse, 22);
			if (typeof body.kind !== "string" || !Object.hasOwn(WORDS, body.kind) || collapse?.length !== 22 || k === null || typeof k !== "object" || JSON.stringify(k).length > 3072) return json(400, { error: "bad_request" });
			return ask(env, `phone:${id}`, "notice", { kind: body.kind, collapse, k: { v: k.v, d: k.d, n: k.n, c: k.c } }, auth);
		}
		return json(403, { error: "not_allowed" });
	},
};
