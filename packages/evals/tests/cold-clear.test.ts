/**
 * ADR-0055 Amendment 6: the clear before the first request of a run that
 * starts after a long pause.
 *
 * The adapter is the real OpenAI-compatible one over a scripted client, so
 * the bytes checked are the ones a provider would get, and what counts as
 * thinking is the adapter's own rule. The window is 1M: the compaction
 * trigger is 400K, well over the 200K the clear asks for.
 */
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type OpenAI from "openai";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { type Adapter, defineTool, type Event, type Message, type StreamOptions } from "@vincemakes/kiso-core";
import { createOpenAICompatAdapter } from "@vincemakes/kiso-provider-openai";
import { createAgent, SessionStore } from "@vincemakes/kiso-runtime";
import { buildAdapter, type ColdClear, resolveContinuationScope } from "@vincemakes/kiso-runtime/internal";

const MIN = 60_000;
const TEXT = "line of source text\n".repeat(2_000); // about 10k tokens
const THOUGHT = "a step of reasoning ".repeat(1_000); // about 5k tokens
const SUMMARY = ["## Goal", "g", "## Constraints", "c", "## User requests", "u", "## Files and changes", "f", "## Errors and fixes", "none", "## Current work", "w", "## Next steps", "n"].join("\n");

type Unnumbered<E> = E extends Event ? Omit<E, "seq"> : never;
type Line = { readonly runId: string; readonly ts: number; readonly event: Event };

interface Seed {
	readonly idleMin: number;
	readonly billed?: number;
	readonly rounds?: number;
	readonly thinking?: boolean;
	/** what the last run ended as, after its last bill */
	readonly tail?: "completed" | "open" | "stalled";
}

/** A conversation of read rounds, the last of them billed `idleMin` minutes ago. */
function seed(dir: string, o: Seed): void {
	const ts = Date.now() - o.idleMin * MIN;
	const lines: Line[] = [];
	const add = (event: Unnumbered<Event>, runId = "r1", at = ts): void => void lines.push({ runId, ts: at, event: { seq: lines.length, ...event } as Event });
	add({ type: "user_input", content: "work through the repo" });
	const rounds = o.rounds ?? 10;
	for (let i = 0; i < rounds; i++) {
		if (o.thinking !== false) add({ type: "thinking", text: `${i} ${THOUGHT}` });
		add({ type: "tool_call_end", callId: `s${i}`, name: "read_file", input: { path: `f${i}.ts` } });
		if (i === rounds - 1) add(usage(o.billed ?? 250_000));
		add({ type: "stop", reason: "tool_use" });
		add({ type: "tool_result", callId: `s${i}`, content: `${i} ${TEXT}`, isError: false });
	}
	if (o.tail !== "open") {
		add({ type: "text_delta", text: "read them all" });
		add({ type: "stop", reason: "end_turn" });
		add({ type: "terminal", outcome: { kind: "completed" } });
	}
	if (o.tail === "stalled") {
		// two attempts that never answered, closed as the kernel closes them: neither has a bill
		add({ type: "user_input", content: "go on" }, "r2");
		add({ type: "model_output_abandoned", voidFromSeq: lines.length - 1, reason: "stream stalled" }, "r2");
		add({ type: "usage", inputTokens: null, outputTokens: null, cacheRead: null, cacheWrite: null, known: false }, "r2");
		add({ type: "terminal", outcome: { kind: "error", error: { code: "network", retryable: false, message: "no response" } } as never }, "r2");
	}
	writeFileSync(join(dir, "s.jsonl"), lines.map((l) => `${JSON.stringify(l)}\n`).join(""));
}

const usage = (inputTokens: number) => ({ type: "usage" as const, inputTokens, outputTokens: 0, cacheRead: 0, cacheWrite: null, known: true });

type Answer = { readonly text?: string; readonly read?: string; readonly billed?: number; readonly silent?: true; readonly refuse?: true };
type Body = { readonly messages: readonly Record<string, unknown>[] };

/** The OpenAI SDK's one call, answering from a script and keeping each request body as it was sent. */
function client(script: readonly Answer[]): { readonly openai: OpenAI; readonly bodies: string[] } {
	const bodies: string[] = [];
	const openai = {
		baseURL: "https://api.example.test/v1",
		chat: {
			completions: {
				create: async (body: unknown, options?: { signal?: AbortSignal }) => {
					const a = script[bodies.length] ?? { text: "done" };
					bodies.push(JSON.stringify(body));
					if (a.refuse === true) throw Object.assign(new Error("maximum context length exceeded"), { status: 400 });
					return {
						async *[Symbol.asyncIterator]() {
							if (a.silent === true) {
								await new Promise((_, reject) => options?.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true }));
							}
							if (a.read !== undefined) yield { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: a.read, type: "function", function: { name: "read_file", arguments: JSON.stringify({ path: a.read }) } }] } }] };
							else yield { choices: [{ index: 0, delta: { content: a.text ?? "done" } }] };
							yield { choices: [{ index: 0, delta: {}, finish_reason: a.read !== undefined ? "tool_calls" : "stop" }] };
							yield { choices: [], usage: { prompt_tokens: a.billed ?? 120_000, completion_tokens: 5 } };
						},
					};
				},
			},
		},
	} as unknown as OpenAI;
	return { openai, bodies };
}

const readFile = defineTool({
	name: "read_file",
	description: "read",
	parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
	execute: async ({ path }: { path: string }) => {
		if (path === "slow.ts") {
			const late = Date.now() + 120 * MIN; // the tool took two hours
			vi.spyOn(Date, "now").mockReturnValue(late);
		}
		return { content: TEXT, isError: false };
	},
});
afterEach(() => void vi.restoreAllMocks());

/** An adapter that says nothing about the thinking it sends back: what every other route looks like to the runtime. */
const silentAboutThinking = (a: Adapter): Adapter => ({ stream: (o: StreamOptions) => a.stream(o) });

async function open(o: Seed, script: readonly Answer[] = [], extra: { readonly plain?: true; readonly windowTokens?: number; readonly tiers?: false; readonly firstEventIdleMs?: number; readonly dir?: string } = {}) {
	const dir = extra.dir ?? mkdtempSync(join(tmpdir(), "kiso-cold-clear-"));
	if (extra.dir === undefined) seed(dir, o);
	const { openai, bodies } = client(script);
	const store = new SessionStore(dir);
	const real = createOpenAICompatAdapter(openai);
	const agent = createAgent({
		model: "m",
		store,
		tools: [readFile],
		adapter: extra.plain === true ? silentAboutThinking(real) : real,
		maxRetries: 0,
		...(extra.firstEventIdleMs !== undefined ? { firstEventIdleMs: extra.firstEventIdleMs } : {}),
		...(extra.tiers === false ? {} : { contextPolicy: { tiers: { windowTokens: extra.windowTokens ?? 1_000_000 } } }),
	});
	const session = await agent.session({ id: "s" });
	const drain = async (run: AsyncIterable<unknown>): Promise<void> => {
		for await (const _ of run) {
			// the run lands in the log and the store
		}
	};
	const events = (): Event[] => store.load("s").map((r) => r.event);
	return {
		dir,
		store,
		session,
		bodies,
		events,
		say: (text = "continue") => drain(session.run(text)),
		resume: () => drain(session.resume()),
		wake: () => drain(session.run("a task ended", { source: "system" } as never)),
		clears: () => events().filter((e) => e.type === "microcompacted"),
	};
}

const sent = (body: string): Body["messages"] => (JSON.parse(body) as Body).messages;
const count = (body: string, needle: string): number => body.split(needle).length - 1;
const cleared = (body: string): number => count(body, "[old tool output cleared: read_file");
const thoughts = (body: string): number => sent(body).filter((m) => typeof m.reasoning_content === "string" && m.reasoning_content !== "").length;

describe("the clear before a cold first request", () => {
	it("61 minutes, 250k: one event before the first request; the newest 4 results and their thinking stay", async () => {
		const s = await open({ idleMin: 61 });
		const said = s.session.coldClear();
		await s.say();
		expect(s.clears()).toEqual([expect.objectContaining({ clearThinking: true, beforeSeq: said!.beforeSeq })]);
		const at = s.events().findIndex((e) => e.type === "microcompacted");
		expect(s.events()[at - 1]).toMatchObject({ type: "user_input", content: "continue" });
		expect(s.bodies).toHaveLength(1); // no model call of its own
		expect(cleared(s.bodies[0]!)).toBe(6);
		// the boundary is the sixth result: the thinking before it goes, the four rounds after it keep theirs
		expect(thoughts(s.bodies[0]!)).toBe(4);
		// the field stays on every assistant message, empty where the text went
		expect(sent(s.bodies[0]!).filter((m) => m.role === "assistant").every((m) => typeof m.reasoning_content === "string")).toBe(true);
	});

	it("what is said for the line: the pause, the size before and after", async () => {
		const s = await open({ idleMin: 125 });
		const said = s.session.coldClear()!;
		await s.say();
		const line = s.session.coldClearAt(s.clears()[0]!.seq)!;
		expect(Math.round(line.idleMs / MIN)).toBe(125);
		// 250k billed, one result (about 10k) and the new message after it
		expect(line.before).toBeGreaterThan(255_000);
		expect(line.before).toBeLessThan(265_000);
		expect(line.after / line.before).toBeGreaterThan(0.35);
		expect(line.after / line.before).toBeLessThan(0.5);
		expect(line.beforeSeq).toBe(said.beforeSeq);
		expect(Math.abs(line.after - said.after)).toBeLessThan(500); // the message itself came in between
	});

	it("a wake clears like a message does", async () => {
		const s = await open({ idleMin: 61 });
		await s.wake();
		expect(s.clears()).toHaveLength(1);
	});

	for (const [name, o] of [
		["59 minutes", { idleMin: 59 }],
		["a context of 200k at most", { idleMin: 300, billed: 188_000 }],
		["too little to clear", { idleMin: 300, rounds: 5 }],
		["no bill at all", { idleMin: 300, billed: 0 }],
	] as const) {
		it(`${name}: nothing is cleared, and the host is told so`, async () => {
			const s = await open(o);
			expect(s.session.coldClear()).toBeNull();
			await s.say();
			expect(s.clears()).toEqual([]);
		});
	}

	it("a host without tiers: nothing is cleared", async () => {
		const s = await open({ idleMin: 300 }, [], { tiers: false });
		expect(s.session.coldClear()).toBeNull();
		await s.say();
		expect(s.clears()).toEqual([]);
	});

	it("not inside a run: a tool that takes two hours is followed by a request with nothing cleared", async () => {
		const s = await open({ idleMin: 1 }, [{ read: "slow.ts", billed: 260_000 }, { text: "done", billed: 270_000 }]);
		await s.say();
		expect(s.bodies).toHaveLength(2);
		expect(s.clears()).toEqual([]);
		// the same pause before a new message does clear
		expect(s.session.coldClear(Date.now() + 120 * MIN)).not.toBeNull();
	});

	it("an interrupted run that is resumed does not clear (v1's limit), and the host is told so", async () => {
		const s = await open({ idleMin: 300, tail: "open" });
		expect(s.session.coldClear()).toBeNull();
		await s.resume();
		expect(s.bodies.length).toBeGreaterThan(0);
		expect(s.clears()).toEqual([]);
	});
});

describe("the cache after the clear", () => {
	it("the second request starts with the first one's bytes", async () => {
		const s = await open({ idleMin: 61 }, [{ read: "a.ts", billed: 130_000 }, { text: "done" }]);
		await s.say();
		const [first, second] = s.bodies.map(sent);
		expect(s.clears()).toHaveLength(1);
		expect(JSON.stringify(second!.slice(0, first!.length))).toBe(JSON.stringify(first));
	});

	it("a process killed after the event and before the answer: the resumed run sends the same bytes, and clears nothing more", async () => {
		const s = await open({ idleMin: 61 });
		await s.say();
		const lines = readFileSync(join(s.dir, "s.jsonl"), "utf8").split("\n").filter(Boolean);
		const at = lines.findIndex((l) => l.includes('"microcompacted"'));
		const dir = mkdtempSync(join(tmpdir(), "kiso-cold-crash-"));
		writeFileSync(join(dir, "s.jsonl"), `${lines.slice(0, at + 1).join("\n")}\n`);
		const again = await open({ idleMin: 61 }, [], { dir });
		await again.resume();
		expect(again.bodies[0]).toBe(s.bodies[0]);
		expect(again.clears()).toHaveLength(1);
	});
});

describe("runs that ended without an answer", () => {
	it("a run that stalled out hours ago: its unbilled attempts are no bill, and the size does not read as small", async () => {
		const s = await open({ idleMin: 300, tail: "stalled" });
		expect(s.session.contextAnchor()).toBeUndefined(); // the attempts end the anchor
		expect(s.session.coldClear()!.before).toBeGreaterThan(250_000);
		await s.say();
		expect(s.clears()).toHaveLength(1);
		expect(s.session.coldClearAt(s.clears()[0]!.seq)!.idleMs).toBeGreaterThan(299 * MIN);
	});

	it("two messages after a stall append one event, and send the same cleared prefix", async () => {
		const s = await open({ idleMin: 300 }, [{ silent: true }, { silent: true }, { text: "done" }], { firstEventIdleMs: 40 });
		await s.say("first");
		expect((s.events().filter((e) => e.type === "terminal").at(-1) as { outcome: { kind: string } }).outcome.kind).not.toBe("completed");
		expect(s.clears()).toHaveLength(1);
		const stalled = s.bodies.length;
		await s.say("second");
		expect(s.bodies.length).toBeGreaterThan(stalled);
		expect(s.clears()).toHaveLength(1);
		expect(cleared(s.bodies.at(-1)!)).toBe(6);
	});
});

describe("past the compaction trigger", () => {
	// a 200K window: Auto is 100K, so a 250k bill is past it; the clear leaves about 100k of 260k
	it("still past it after the clear: the clear first, then a summary asked over the cleared conversation", async () => {
		const s = await open({ idleMin: 61, billed: 400_000 }, [{ text: SUMMARY }, { text: "done" }], { windowTokens: 200_000 });
		await s.say();
		expect(s.events().filter((e) => e.type === "microcompacted" || e.type === "summarized").map((e) => e.type)).toEqual(["microcompacted", "summarized"]);
		expect(s.bodies).toHaveLength(2);
		expect(cleared(s.bodies[0]!)).toBe(6);
	});

	it("under it after the clear: no summary", async () => {
		const s = await open({ idleMin: 61, billed: 420_000 }); // the trigger is 400k
		await s.say();
		expect(s.events().filter((e) => e.type === "summarized")).toEqual([]);
		expect(s.clears()).toHaveLength(1);
		expect(s.bodies).toHaveLength(1);
	});

	it("the summary fails: the clear stays and the run goes on", async () => {
		const s = await open({ idleMin: 61, billed: 400_000 }, [{ text: "not a summary" }, { text: "done" }], { windowTokens: 200_000 });
		await s.say();
		expect(s.events().filter((e) => e.type === "summarized")).toEqual([]);
		expect(s.clears()).toHaveLength(1);
		expect(cleared(s.bodies.at(-1)!)).toBe(6);
		expect(s.events().at(-1)).toMatchObject({ type: "terminal", outcome: { kind: "completed" } });
	});
});

describe("thinking goes only where the adapter sends it back", () => {
	const field = (m: Event | undefined): unknown => (m as { clearThinking?: true } | undefined)?.clearThinking;

	it("an adapter that does not say so: tool results only, and the event has no field", async () => {
		const s = await open({ idleMin: 61 }, [], { plain: true });
		await s.say();
		expect(s.clears()).toHaveLength(1);
		expect(field(s.clears()[0])).toBeUndefined();
		expect(cleared(s.bodies[0]!)).toBe(6);
	});

	it("no thinking in the conversation: the event has no field either", async () => {
		const s = await open({ idleMin: 61, thinking: false });
		await s.say();
		expect(s.clears()).toHaveLength(1);
		expect(field(s.clears()[0])).toBeUndefined();
	});

	it("a switch of model between the two kinds: the adapter that runs decides, both ways", async () => {
		const toSending = await open({ idleMin: 61 }, [], { plain: true });
		const a = client([]);
		toSending.session.setModelBinding({ adapter: createOpenAICompatAdapter(a.openai), model: "m2" });
		await toSending.say();
		expect(field(toSending.clears()[0])).toBe(true);
		expect(thoughts(a.bodies[0]!)).toBe(4);

		const toSilent = await open({ idleMin: 61 });
		const b = client([]);
		toSilent.session.setModelBinding({ adapter: silentAboutThinking(createOpenAICompatAdapter(b.openai)), model: "m2" });
		await toSilent.say();
		expect(toSilent.clears()).toHaveLength(1);
		expect(field(toSilent.clears()[0])).toBeUndefined();
	});

	it("the adapter's answer is the field it sends, message by message, own scope or not", async () => {
		const scope = { apiId: "openai-chat", providerId: "p", modelId: "m", endpoint: "https://api.example.test/v1" } as const;
		const other = { ...scope, modelId: "another" };
		const said = (reasoning: string, s?: typeof scope | typeof other): Message => ({ role: "assistant", blocks: [{ type: "text", text: "a" }], reasoning, ...(s !== undefined ? { continuation: { scope: s, artifacts: [] } } : {}) }) as unknown as Message;
		const messages: Message[] = [{ role: "user", content: "q" }, said("plain"), said("own", scope), said("foreign", other as typeof scope), { role: "user", content: "q2" }];
		const c = client([]);
		const adapter = createOpenAICompatAdapter(c.openai, { scope });
		for await (const _ of adapter.stream({ model: "m", messages })) {
			// only the request is read
		}
		const got = sent(c.bodies[0]!).filter((m) => m.role === "assistant").map((m) => m.reasoning_content);
		expect(got).toEqual(messages.filter((m) => m.role === "assistant").map((m) => adapter.replayedThinking(m as Message & { role: "assistant" }, "m")));
		expect(got).toContain("plain");
		expect(got).toContain("");
	});
});

/**
 * The tests above hand the session an adapter. The terminal and the web do
 * not: they name a provider and an endpoint, and the terminal's /model builds
 * the next adapter with `buildAdapter`. A layer that passed on `stream` alone
 * would lose `replayedThinking` there, and the thinking would silently stay.
 */
describe("the hosts' own path: a provider and an endpoint, not an adapter", () => {
	let server: Server;
	let here = "";
	let asked = 0;
	const ELSEWHERE = "http://127.0.0.1:9/v1";
	const ROUNDS = 10;

	beforeAll(async () => {
		server = createServer((req, res) => {
			req.resume();
			const i = asked++;
			const chunk = (delta: object, finish: string | null = null): string => `data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", model: "m", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
			res.writeHead(200, { "content-type": "text/event-stream" });
			res.write(chunk({ role: "assistant", reasoning_content: `${i} ${THOUGHT}` }));
			res.write(i < ROUNDS ? chunk({ tool_calls: [{ index: 0, id: `t${i}`, type: "function", function: { name: "read_file", arguments: `{"path":"f${i}"}` } }] }) : chunk({ content: "read them all" }));
			res.write(chunk({}, i < ROUNDS ? "tool_calls" : "stop"));
			res.write(`data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", model: "m", choices: [], usage: { prompt_tokens: 250_000, completion_tokens: 5 } })}\n\n`);
			res.end("data: [DONE]\n\n");
		});
		await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
		here = `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`;
	});
	afterAll(() => new Promise<void>((r) => server.close(() => r())));

	const openAt = async (dir: string, provider: "openai-compat" | "anthropic", baseUrl: string) =>
		createAgent({ model: "m", store: new SessionStore(dir), tools: [readFile], provider, apiKey: "not-a-key", baseUrl, maxRetries: 0, contextPolicy: { tiers: { windowTokens: 1_000_000 } } }).session({ id: "s" });

	/** A conversation a real run wrote over the wire, two hours old, in a directory of its own. `scoped` puts on each committed
	 *  turn the scope the kernel stamps for that endpoint where an adapter sends an envelope. */
	async function written(scoped = false): Promise<{ readonly dir: string; readonly asked: number }> {
		asked = 0;
		const first = mkdtempSync(join(tmpdir(), "kiso-cold-wire-"));
		for await (const _ of (await openAt(first, "openai-compat", here)).run("work through the repo")) {
			// the run lands in the log and the store
		}
		const dir = mkdtempSync(join(tmpdir(), "kiso-cold-wire-"));
		cpSync(first, dir, { recursive: true, filter: (f) => !f.includes(".lock") });
		const lines = readFileSync(join(first, "s.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Line);
		// this adapter sends no envelope, so a real run's thinking has no scope: the rule for turns without one is what holds
		expect(lines.some((l) => (l.event as { continuation?: unknown }).continuation !== undefined)).toBe(false);
		const scope = resolveContinuationScope("openai-compat", "m", here);
		const stamped = lines.map((l) => ({ ...l, ts: l.ts - 120 * MIN, event: scoped && l.event.type === "stop" ? { ...l.event, continuation: { scope, entries: [] } } : l.event }));
		writeFileSync(join(dir, "s.jsonl"), stamped.map((l) => `${JSON.stringify(l)}\n`).join(""));
		return { dir, asked };
	}

	const share = (c: ColdClear | null): number => c!.after / c!.before;

	for (const scoped of [false, true]) {
		const kind = scoped ? "thinking stamped with the endpoint's scope" : "thinking as a real run of this route writes it";
		it(`${kind}: opened on the same endpoint it goes, and it is counted`, async () => {
			const log = await written(scoped);
			const compat = (await openAt(log.dir, "openai-compat", here)).coldClear();
			expect(compat).toMatchObject({ clearThinking: true, before: expect.any(Number) });
			const without = (await openAt(log.dir, "anthropic", ELSEWHERE)).coldClear();
			expect(without).toMatchObject({ clearThinking: false });
			// six of ten results go either way; the thinking that goes with them, and what stays, move the share only when counted
			expect(Math.abs(share(compat) - share(without))).toBeGreaterThan(0.005);
			expect(asked).toBe(log.asked); // deciding sent nothing
		});
	}

	it("after a switch of model as the terminal makes it: the new adapter's rule, both ways", async () => {
		const log = await written();
		const session = await openAt(log.dir, "anthropic", ELSEWHERE);
		const bind = async (provider: "openai-compat" | "anthropic", baseUrl: string) =>
			session.setModelBinding({ adapter: await buildAdapter(provider, { apiKey: "not-a-key", baseUrl }), model: "m", provider, baseUrl, scope: resolveContinuationScope(provider, "m", baseUrl)! });
		expect(session.coldClear()).toMatchObject({ clearThinking: false });
		await bind("openai-compat", here);
		expect(session.coldClear()).toMatchObject({ clearThinking: true });
		await bind("anthropic", ELSEWHERE);
		expect(session.coldClear()).toMatchObject({ clearThinking: false });
		expect(asked).toBe(log.asked);
	});

	it("thinking stamped for one endpoint is withheld on another, so it is not cleared as thinking there; back on its own it is", async () => {
		const log = await written(true);
		const session = await openAt(log.dir, "openai-compat", ELSEWHERE);
		expect(session.coldClear()).toMatchObject({ clearThinking: false });
		session.setModelBinding({ adapter: await buildAdapter("openai-compat", { apiKey: "not-a-key", baseUrl: here }), model: "m", provider: "openai-compat", baseUrl: here, scope: resolveContinuationScope("openai-compat", "m", here)! });
		expect(session.coldClear()).toMatchObject({ clearThinking: true });
		expect(asked).toBe(log.asked);
	});
});

describe("a prune made for another reason is not told as a clear after a pause", () => {
	it("the seq of another event, or a prune minutes after the last bill: null", async () => {
		const s = await open({ idleMin: 5 });
		const events = s.events();
		expect(s.session.coldClearAt(events[0]!.seq)).toBeNull();
		await s.store.append("s", "r2", { seq: events.length, type: "user_input", content: "x" });
		await s.store.append("s", "r2", { seq: events.length + 1, type: "microcompacted", beforeSeq: 10 });
		expect(s.session.coldClearAt(events.length + 1)).toBeNull();
	});
});
