/**
 * ADR-0067 rule 3: a claim that finds the store ahead of this process's object rebuilds the object and claims again, at most three
 * times. After the third the entry gets `StaleWriterError`, which the HTTP layer answers as 409 "locked" (the page hands the line
 * back): never a hang, never a write, never a throw inside a run.
 */
import { mkdtempSync, readdirSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createFauxProvider } from "@vincemakes/kiso-evals";
import { createAgent, SessionStore } from "@vincemakes/kiso-runtime";

const claims = vi.hoisted(() => ({ n: 0 }));
vi.mock("@vincemakes/kiso-runtime/internal", async (original) => {
	const actual = await original<typeof import("@vincemakes/kiso-runtime/internal")>();
	// every claim finds another writer ahead: the store's next seq is always past this object's
	return { ...actual, claimSession: async (_store: unknown, _id: string, expected: number) => (claims.n++, { kind: "behind" as const, seq: expected + 1 }) };
});
const { createSessionService } = await import("../src/index.js");
const { createHttpHandler } = await import("../src/http.js");

const servers: Server[] = [];
afterEach(() => {
	for (const s of servers.splice(0)) s.close();
});

describe("ADR-0067: a claim that stays behind", () => {
	it("gives up after three rebuilds with a 409 the page can hand back, writing nothing", async () => {
		const dir = mkdtempSync(join(tmpdir(), "kiso-behind-"));
		const store = new SessionStore(dir);
		let opened = 0;
		const service = createSessionService({ store, open: async () => (opened++, createAgent({ model: "faux", store, tools: [], adapter: createFauxProvider([]) })) });
		await expect(service.run("s", "one")).rejects.toMatchObject({ name: "StaleWriterError" });
		expect(claims.n, "three claims").toBe(3);
		expect(opened, "each after a rebuild from the store").toBe(3);

		const { handle } = createHttpHandler(service, { authorize: () => true, keepaliveMs: 0 });
		const server = createServer((req, res) => void handle(req, res));
		servers.push(server);
		await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
		const res = await fetch(`http://127.0.0.1:${(server.address() as { port: number }).port}/v1/sessions/s/run`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ input: "two" }), signal: AbortSignal.timeout(5_000) });
		expect(res.status).toBe(409);
		expect(((await res.json()) as { code: string }).code).toBe("locked");
		expect(readdirSync(dir).filter((n) => n.startsWith("s.")), "nothing written: no log, no sidecar").toEqual([]);
		await service.close();
		await store.closeAll();
	});
});
