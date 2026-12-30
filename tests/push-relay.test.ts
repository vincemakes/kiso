// The notice relay (ADR-0074 § 5), run in Node against a fake APNs and an in-memory KV: who may do what with a phone's row, that the
// relay writes every visible word and the category itself, the provider token Apple would check, and the limits. Never deployed here.
import { createHash, generateKeyPairSync, verify } from "node:crypto";
import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
// @ts-expect-error a Worker in plain JavaScript, with no declaration file
import relay from "../services/push-relay/worker.mjs";

const seen: { path: string; headers: IncomingHttpHeaders; body: { aps: Record<string, unknown>; k: unknown } }[] = [];
const gone = new Set<string>();
const apns = createServer((req, res) => {
	let body = "";
	req.on("data", (d) => (body += d)).on("end", () => {
		seen.push({ path: req.url ?? "", headers: req.headers, body: JSON.parse(body) });
		const token = (req.url ?? "").split("/").pop() ?? "";
		res.writeHead(gone.has(token) ? 410 : 200).end(gone.has(token) ? '{"reason":"Unregistered"}' : "");
	});
});
const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
const store = new Map<string, string>();
const env = {
	PHONES: { get: async (k: string) => store.get(k) ?? null, put: async (k: string, v: string) => void store.set(k, v), delete: async (k: string) => void store.delete(k) },
	APNS_KEY: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
	APNS_KEY_ID: "KEYID12345",
	APNS_TEAM_ID: "TEAMID1234",
	APNS_TOPIC: "dev.kiso.phone",
	APNS_ORIGIN: "",
};
const hash = (s: string): string => createHash("sha256").update(s).digest("base64url");
const call = async (method: string, path: string, body?: unknown, secret?: string): Promise<{ status: number; body: Record<string, unknown> }> => {
	const res: Response = await relay.fetch(new Request(`https://relay.test${path}`, { method, headers: { ...(secret === undefined ? {} : { authorization: `Bearer ${secret}` }), "cf-connecting-ip": "203.0.113.7" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }), env);
	return { status: res.status, body: (await res.json()) as Record<string, unknown> };
};
const token = (n: number): string => n.toString(16).padStart(64, "0");
const k = { v: 1, d: "keyid", n: "bm9uY2U", c: "c2VhbGVk" };
const register = async (n: number): Promise<string> => (await call("POST", "/v1/phones", { token: token(n), env: "sandbox", phoneHash: hash(`phone${n}`), sendHash: hash(`send${n}`) })).body["id"] as string;

beforeAll(async () => {
	await new Promise<void>((r) => apns.listen(0, "127.0.0.1", r));
	env.APNS_ORIGIN = `http://127.0.0.1:${(apns.address() as AddressInfo).port}`;
});
afterAll(() => void apns.close());

describe("the relay's rows", () => {
	it("registers a phone, and only the phone's secret moves its token", async () => {
		expect((await call("POST", "/v1/phones", { token: "nope", env: "sandbox", phoneHash: hash("p"), sendHash: hash("s") })).status).toBe(400);
		const id = await register(1);
		expect(id).toMatch(/^[A-Za-z0-9_-]{22}$/);
		expect((await call("PUT", `/v1/phones/${id}`, { token: token(2) }, "send1")).status).toBe(403);
		expect((await call("PUT", `/v1/phones/${id}`, { token: token(2) }, "wrong")).status).toBe(401);
		expect((await call("PUT", `/v1/phones/${id}`, { token: token(2) }, "phone1")).status).toBe(200);
		expect(JSON.parse(store.get(`phone:${id}`)!).token).toBe(token(2));
		expect((await call("POST", `/v1/phones/${id}/notices`, { kind: "approval", collapse: "c".repeat(22), k }, "phone1")).status).toBe(403);
	});
	it("forgets a row on either secret", async () => {
		const a = await register(3), b = await register(4);
		expect((await call("DELETE", `/v1/phones/${a}`, undefined, "send3")).status).toBe(200);
		expect((await call("DELETE", `/v1/phones/${b}`, undefined, "phone4")).status).toBe(200);
		expect((await call("DELETE", `/v1/phones/${a}`, undefined, "send3")).status).toBe(404);
	});
});

describe("a notice", () => {
	it("goes to APNs with the relay's own words and category, the blob as it came, and a provider token Apple can check", async () => {
		const id = await register(5);
		const sent = await call("POST", `/v1/phones/${id}/notices`, { kind: "approval", collapse: "c".repeat(22), k: { ...k, extra: "dropped" }, category: "approval", aps: { alert: "Allow?" } }, "send5");
		expect(sent.status).toBe(200);
		const push = seen.at(-1)!;
		expect(push.path).toBe(`/3/device/${token(5)}`);
		expect(push.body).toEqual({ aps: { alert: { title: "Kiso", body: "Kiso is waiting for you" }, "mutable-content": 1, category: "approval-open", sound: "default" }, k });
		expect(push.headers).toMatchObject({ "apns-topic": "dev.kiso.phone", "apns-push-type": "alert", "apns-priority": "10", "apns-collapse-id": "c".repeat(22) });
		expect(Number(push.headers["apns-expiration"]) - Date.now() / 1000).toBeGreaterThan(590);
		const [h, p, s] = String(push.headers.authorization).replace(/^bearer /, "").split(".");
		expect(JSON.parse(Buffer.from(h!, "base64url").toString())).toEqual({ alg: "ES256", kid: "KEYID12345" });
		expect(JSON.parse(Buffer.from(p!, "base64url").toString())).toMatchObject({ iss: "TEAMID1234" });
		expect(verify("sha256", Buffer.from(`${h}.${p}`), { key: publicKey, dsaEncoding: "ieee-p1363" }, Buffer.from(s!, "base64url"))).toBe(true);
	});
	it("an answered one is quiet; a done one says only that", async () => {
		const id = await register(6);
		await call("POST", `/v1/phones/${id}/notices`, { kind: "answered", collapse: "d".repeat(22), k }, "send6");
		expect(seen.at(-1)!.body.aps).toEqual({ alert: { title: "Kiso", body: "Answered" }, "mutable-content": 1, category: "done", "interruption-level": "passive" });
		expect(seen.at(-1)!.headers["apns-priority"]).toBe("5");
		await call("POST", `/v1/phones/${id}/notices`, { kind: "done", collapse: "e".repeat(22), k }, "send6");
		expect(seen.at(-1)!.body.aps["category"]).toBe("done");
	});
	it("refuses what it cannot carry, and more than ten a minute", async () => {
		const id = await register(7);
		expect((await call("POST", `/v1/phones/${id}/notices`, { kind: "allow", collapse: "c".repeat(22), k }, "send7")).status).toBe(400);
		expect((await call("POST", `/v1/phones/${id}/notices`, { kind: "done", collapse: "short", k }, "send7")).status).toBe(400);
		expect((await call("POST", `/v1/phones/${id}/notices`, { kind: "done", collapse: "c".repeat(22), k: { ...k, c: "x".repeat(3100) } }, "send7")).status).toBe(400);
		const statuses = [];
		for (let i = 0; i < 11; i++) statuses.push((await call("POST", `/v1/phones/${id}/notices`, { kind: "done", collapse: "c".repeat(22), k }, "send7")).status);
		expect(statuses.filter((s) => s === 200)).toHaveLength(10);
		expect(statuses.at(-1)).toBe(429);
	});
	it("drops a row whose token Apple no longer knows", async () => {
		const id = await register(8);
		gone.add(token(8));
		expect((await call("POST", `/v1/phones/${id}/notices`, { kind: "done", collapse: "c".repeat(22), k }, "send8")).status).toBe(502);
		expect(store.has(`phone:${id}`)).toBe(false);
	});
});
