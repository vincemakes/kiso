/**
 * The transport probe: a request's stages (sent, headers with status and
 * request id, first byte, every SSE keep-alive) reach the probe the caller
 * hung on the options, and nothing else changes — the same events come out
 * with and without one.
 */

import { createServer, type Server } from "node:http";
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import type { AdapterEvent, StreamOptions } from "@vincemakes/kiso-core";
import { createOpenAICompatProvider, TRANSPORT_PROBE, type TransportMark } from "../src/index.js";
import { probedFetch } from "../src/transport-probe.js";

const sse = (o: unknown): string => `data: ${JSON.stringify(o)}\n\n`;
const chunk = (extra: Record<string, unknown>): string => sse({ id: "c", object: "chat.completion.chunk", model: "m", ...extra });

let server: Server | undefined;
afterEach(async () => {
	if (server !== undefined) await new Promise<void>((r) => server!.close(() => r()));
	server = undefined;
});

/** What the server received: the method, path, every header and the body. */
interface Seen {
	readonly method: string;
	readonly url: string;
	readonly headers: Record<string, unknown>;
	readonly body: string;
}

async function run(withProbe: boolean, seen: Seen[] = []): Promise<{ events: AdapterEvent[]; marks: TransportMark[] }> {
	server = createServer((req, res) => {
		let body = "";
		req.on("data", (c: Buffer) => (body += c.toString("utf8")));
		req.on("end", () => seen.push({ method: req.method ?? "", url: req.url ?? "", headers: { ...req.headers }, body }));
		res.writeHead(200, { "content-type": "text/event-stream", "x-request-id": "req-rig-1" });
		res.write(": keep-alive\n\n");
		setTimeout(() => {
			res.write(chunk({ choices: [{ index: 0, delta: { content: "ok" } }] }));
			res.write(chunk({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 5, completion_tokens: 1 } }));
			res.write("data: [DONE]\n\n");
			res.end();
		}, 20);
	});
	await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
	const port = (server.address() as { port: number }).port;
	const adapter = createOpenAICompatProvider({ apiKey: "rig", baseUrl: `http://127.0.0.1:${port}/v1` });
	const marks: TransportMark[] = [];
	const options = { model: "m", messages: [{ role: "user", content: "go" }], ...(withProbe ? { [TRANSPORT_PROBE]: (m: TransportMark) => marks.push(m) } : {}) } as StreamOptions;
	const events: AdapterEvent[] = [];
	for await (const ev of adapter.stream(options)) events.push(ev);
	return { events, marks };
}

describe("the transport probe (openai-compat)", () => {
	it("reports sent, headers with status and request id, first byte and the keep-alive, in order", async () => {
		const { marks } = await run(true);
		expect(marks.map((m) => m.kind)).toEqual(["sent", "headers", "first_byte", "keepalive"]);
		expect(marks[1]).toEqual({ kind: "headers", status: 200, requestId: "req-rig-1" });
	});

	it("changes nothing the stream yields, and nothing the server receives: the probe never reaches the wire", async () => {
		const seen: Seen[] = [];
		const a = await run(true, seen);
		await new Promise<void>((r) => server!.close(() => r()));
		server = undefined;
		const b = await run(false, seen);
		expect(a.events).toEqual(b.events);
		expect(b.marks).toEqual([]);
		expect(seen).toHaveLength(2);
		// the host port differs between the two servers; everything else is byte for byte
		const same = (x: Seen) => ({ ...x, headers: { ...x.headers, host: "" } });
		expect(same(seen[0]!)).toEqual(same(seen[1]!));
		expect(seen[0]!.body).not.toMatch(/probe|kiso/i);
	});

	it("is a pass-through: with no probe the response is the one fetch returned; with one, the same bytes, url and status, chunk by chunk", async () => {
		const original = new Response("data: x\n\n", { status: 200 });
		const bare = probedFetch(async () => original, () => undefined);
		expect(await bare("http://x")).toBe(original);
		const chunks = ['data: {"a":1}\n\n', ": ping\n\n", 'data: {"b":"\u00e9\u4e2d"}\n\n'];
		const enc = new TextEncoder();
		let pulled = 0;
		const body = new ReadableStream<Uint8Array>({
			pull(c) {
				if (pulled < chunks.length) c.enqueue(enc.encode(chunks[pulled++]!));
				else c.close();
			},
		});
		const upstream = new Response(body, { status: 200, headers: { "x-request-id": "r" } });
		Object.defineProperty(upstream, "url", { value: "https://example.test/v1/chat/completions" });
		const res = await probedFetch(async () => upstream, () => () => undefined)("http://x");
		expect(res.url).toBe("https://example.test/v1/chat/completions");
		expect(res.status).toBe(200);
		expect(res.headers.get("x-request-id")).toBe("r");
		// each chunk arrives as its own read, the moment it is there: nothing is held back or merged
		const reader = res.body!.getReader();
		const got: string[] = [];
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			got.push(new TextDecoder().decode(value));
		}
		expect(got).toEqual(chunks);
	});

	it("an abort still cancels the request: the connection closes and the stream rejects", async () => {
		let closed = false;
		server = createServer((req, res) => {
			req.resume();
			res.writeHead(200, { "content-type": "text/event-stream" });
			res.write(chunk({ choices: [{ index: 0, delta: { content: "first" } }] }));
			res.on("close", () => (closed = true)); // the server holds the stream open; only the client can end it
		});
		await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
		const port = (server.address() as { port: number }).port;
		const adapter = createOpenAICompatProvider({ apiKey: "rig", baseUrl: `http://127.0.0.1:${port}/v1` });
		const ctl = new AbortController();
		const marks: TransportMark[] = [];
		const options = { model: "m", messages: [{ role: "user", content: "go" }], signal: ctl.signal, [TRANSPORT_PROBE]: (m: TransportMark) => marks.push(m) } as unknown as StreamOptions;
		await expect(
			(async () => {
				for await (const ev of adapter.stream(options)) if (ev.type === "text_delta") ctl.abort();
			})(),
		).rejects.toBeDefined();
		const t0 = Date.now();
		while (!closed && Date.now() - t0 < 3000) await new Promise((r) => setTimeout(r, 20));
		expect(closed, "the server saw the connection close").toBe(true);
		expect(marks.map((m) => m.kind)).toContain("first_byte");
	});

	it("finds a keep-alive line in the middle of a chunk or at the start of the next, never inside data", async () => {
		const marksFor = async (chunks: string[]): Promise<string[]> => {
			const marks: TransportMark[] = [];
			const body = new ReadableStream<Uint8Array>({
				start(c) {
					for (const s of chunks) c.enqueue(new TextEncoder().encode(s));
					c.close();
				},
			});
			const f = probedFetch(async () => new Response(body, { status: 200 }), () => (m) => marks.push(m));
			const res = await f("http://x");
			await res.text();
			return marks.map((m) => m.kind);
		};
		expect(await marksFor(['data: {"a":1}\n\n: ping\n\n'])).toContain("keepalive");
		expect(await marksFor(['data: {"a":1}\n\n', ": ping\n\n"])).toContain("keepalive");
		expect(await marksFor(['data: {"a":":b"}\n\n', 'data: {"x":1}\n\n'])).not.toContain("keepalive");
		expect(await marksFor(['data: {"a":', ':1}\n\n'])).not.toContain("keepalive");
	});

	it("reports every keep-alive, not only the first, before and after data, several in one chunk", async () => {
		const marks: TransportMark[] = [];
		const enc = new TextEncoder();
		const body = new ReadableStream<Uint8Array>({
			start(c) {
				for (const s of [": a\n\n", ": b\n\n: c\n\n", 'data: {"x":": no"}\n\n', ": d\r\n\r\n", 'data: {"y":1}\n\n: e\n\n']) c.enqueue(enc.encode(s));
				c.close();
			},
		});
		const res = await probedFetch(async () => new Response(body, { status: 200 }), () => (m) => marks.push(m))("http://x");
		await res.text();
		expect(marks.filter((m) => m.kind === "keepalive")).toHaveLength(5);
	});

	it("the responses adapter carries the same file (a twin, neither package depends on the other)", () => {
		const here = readFileSync(new URL("../src/transport-probe.ts", import.meta.url), "utf8");
		const twin = readFileSync(new URL("../../provider-openai-responses/src/transport-probe.ts", import.meta.url), "utf8");
		expect(twin).toBe(here);
	});
});
