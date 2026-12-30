// The notice relay for Kiso for iPhone (ADR-0074 § 5), a Cloudflare Worker. It holds the APNs key and, per phone, a device token and
// two secret hashes; it forwards blobs it cannot open and writes every visible word of a push itself. Nothing is logged.
//
// Bindings: PHONES (a KV namespace); secrets APNS_KEY (the .p8 text), APNS_KEY_ID, APNS_TEAM_ID; APNS_TOPIC (the app's bundle id).
// APNS_ORIGIN overrides Apple's address, for the tests only.

const DAY_S = 86_400;
const ROW_TTL_S = 90 * DAY_S;
const WORDS = {
	approval: { body: "Kiso is waiting for you", category: "approval-open" },
	done: { body: "A conversation finished", category: "done" },
	answered: { body: "Answered", category: "done" },
};
const enc = new TextEncoder();
const b64url = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const word = (v, max) => (typeof v === "string" && /^[A-Za-z0-9_-]+$/.test(v) && v.length <= max ? v : null);
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
const sha = async (text) => b64url(await crypto.subtle.digest("SHA-256", enc.encode(text)));

/** Equal strings, in time that does not depend on where they differ. */
function same(a, b) {
	if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
	let d = 0;
	for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
	return d === 0;
}

/** At most `max` in `windowS` seconds for `key`; counted in KV, so approximate across Cloudflare's locations. */
async function under(env, key, max, windowS) {
	const slot = `rate:${key}:${Math.floor(Date.now() / 1000 / windowS)}`;
	const n = Number((await env.PHONES.get(slot)) ?? "0");
	if (n >= max) return false;
	await env.PHONES.put(slot, String(n + 1), { expirationTtl: Math.max(60, windowS * 2) });
	return true;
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

/** Whose secret the request carries: "phone", "send", or null. */
async function holder(req, row) {
	const auth = req.headers.get("authorization") ?? "";
	if (!auth.startsWith("Bearer ")) return null;
	const hash = await sha(auth.slice(7));
	return same(hash, row.phoneHash) ? "phone" : same(hash, row.sendHash) ? "send" : null;
}

async function send(env, id, row, kind, collapse, k) {
	const words = WORDS[kind], quiet = kind === "answered";
	const payload = { aps: { alert: { title: "Kiso", body: words.body }, "mutable-content": 1, category: words.category, ...(quiet ? { "interruption-level": "passive" } : { sound: "default" }) }, k };
	const origin = env.APNS_ORIGIN ?? (row.env === "sandbox" ? "https://api.sandbox.push.apple.com" : "https://api.push.apple.com");
	const res = await fetch(`${origin}/3/device/${row.token}`, {
		method: "POST",
		headers: { authorization: `bearer ${await providerToken(env)}`, "apns-topic": env.APNS_TOPIC, "apns-push-type": "alert", "apns-priority": quiet ? "5" : "10", "apns-collapse-id": collapse, "apns-expiration": String(Math.floor(Date.now() / 1000) + 600), "content-type": "application/json" },
		body: JSON.stringify(payload),
	});
	// a token Apple no longer knows: the row goes, and the phone registers again when it next starts
	if (res.status === 410 || (res.status === 400 && /BadDeviceToken/.test(await res.clone().text()))) await env.PHONES.delete(`phone:${id}`);
	return res.status;
}

export default {
	async fetch(req, env) {
		const url = new URL(req.url);
		const path = url.pathname.split("/").filter(Boolean);
		if (path[0] !== "v1" || path[1] !== "phones" || path.length > 4) return json(404, { error: "not_found" });
		let body = {};
		if (req.method === "POST" || req.method === "PUT") {
			const text = await req.text();
			if (text.length > 4096) return json(413, { error: "too_large" });
			try {
				body = JSON.parse(text);
			} catch {
				return json(400, { error: "bad_request" });
			}
		}
		if (path.length === 2 && req.method === "POST") {
			const token = typeof body.token === "string" && /^[0-9a-f]{64,200}$/.test(body.token) ? body.token : null;
			const phoneHash = word(body.phoneHash, 64), sendHash = word(body.sendHash, 64);
			if (token === null || (body.env !== "sandbox" && body.env !== "production") || phoneHash === null || sendHash === null) return json(400, { error: "bad_request" });
			if (!(await under(env, `ip:${req.headers.get("cf-connecting-ip") ?? "?"}`, 30, DAY_S))) return json(429, { error: "slow_down" });
			const id = b64url(crypto.getRandomValues(new Uint8Array(16)));
			await env.PHONES.put(`phone:${id}`, JSON.stringify({ token, env: body.env, phoneHash, sendHash }), { expirationTtl: ROW_TTL_S });
			return json(200, { id });
		}
		const id = word(path[2], 32);
		const raw = id === null ? null : await env.PHONES.get(`phone:${id}`);
		if (raw === null) return json(404, { error: "no_such_phone" });
		const row = JSON.parse(raw);
		const who = await holder(req, row);
		if (who === null) return json(401, { error: "wrong_secret" });
		if (path.length === 3 && req.method === "DELETE") return await env.PHONES.delete(`phone:${id}`), json(200, { ok: true });
		if (path.length === 3 && req.method === "PUT" && who === "phone") {
			if (typeof body.token !== "string" || !/^[0-9a-f]{64,200}$/.test(body.token)) return json(400, { error: "bad_request" });
			await env.PHONES.put(`phone:${id}`, JSON.stringify({ ...row, token: body.token }), { expirationTtl: ROW_TTL_S });
			return json(200, { ok: true });
		}
		if (path.length === 4 && path[3] === "notices" && req.method === "POST" && who === "send") {
			const k = body.k, collapse = word(body.collapse, 22);
			if (!(body.kind in WORDS) || collapse?.length !== 22 || k === null || typeof k !== "object" || JSON.stringify(k).length > 3072) return json(400, { error: "bad_request" });
			if (!(await under(env, `min:${id}`, 10, 60)) || !(await under(env, `hour:${id}`, 60, 3600))) return json(429, { error: "slow_down" });
			// a row in use lives on
			await env.PHONES.put(`phone:${id}`, raw, { expirationTtl: ROW_TTL_S });
			const status = await send(env, id, row, body.kind, collapse, { v: k.v, d: k.d, n: k.n, c: k.c });
			return status === 200 ? json(200, { ok: true }) : json(502, { error: "apns", status });
		}
		return json(403, { error: "not_allowed" });
	},
};
