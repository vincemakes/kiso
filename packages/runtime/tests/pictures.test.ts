// ADR-0025 Amendment 2: a tool's picture is stored beside the log, the log holds a line and a tag, and the request gets it back.
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createFauxProvider } from "@vincemakes/kiso-evals";
import { defineTool, type Adapter, type Message, type StreamOptions } from "@vincemakes/kiso-core";
import { createAgent, estimateTokens, SessionStore } from "../src/index.js";
import { attachPictures, picturesLeftOut, picturesOf } from "../src/pictures.js";
import type { PictureToolResult } from "../src/index.js";

const png = (n = 0): Buffer => Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.from([n])]);
const call = (id: string) => ({ events: [{ type: "tool_call_end", callId: id, name: "shot", input: {} }, { type: "stop", reason: "tool_use" }] });
const done = { events: [{ type: "text_delta", text: "ok" }, { type: "stop", reason: "end_turn" }] };

async function session(results: PictureToolResult[], options: { model?: string; dir?: string; script?: unknown[]; fail?: unknown } = {}) {
	const dir = options.dir ?? mkdtempSync(join(tmpdir(), "kiso-pic-"));
	const faux = createFauxProvider((options.script ?? [call("c1"), done, done]) as never);
	const seen: StreamOptions[] = [];
	const adapter: Adapter = {
		async *stream(o) {
			seen.push(o);
			if (options.fail !== undefined && o.messages.some((m) => m.role === "tool" && Array.isArray(m.content))) throw options.fail;
			yield* faux.stream(o);
		},
	};
	let ran = 0;
	const tool = defineTool({ name: "shot", description: "d", parameters: { type: "object", properties: {} }, execute: async () => results[ran++]! });
	const agent = createAgent({ model: options.model ?? "m", store: new SessionStore(dir), tools: [tool], adapter });
	const s = await agent.session({ id: "s" });
	const run = async (text: string): Promise<void> => {
		for await (const _ of s.run(text)) void _;
	};
	return { dir, seen, run, agent, s, ran: () => ran };
}
const shot = (bytes = png()): PictureToolResult => ({ content: "took it", isError: false, pictures: [{ bytes }] });
const toolMessage = (o: StreamOptions): Extract<Message, { role: "tool" }> => o.messages.find((m) => m.role === "tool") as never;
const logOf = (dir: string): string => readFileSync(join(dir, "s.jsonl"), "utf8");
const pictureFiles = (dir: string): string[] => readdirSync(join(dir, "s.files"));

describe("a tool's picture", () => {
	it("is a file beside the log; the log holds a line and a tag; the request holds the picture; the session opens again", async () => {
		const t = await session([shot()]);
		await t.run("go");
		expect(pictureFiles(t.dir)).toEqual([expect.stringMatching(/^[0-9a-f]{64}\.png$/)]);
		expect(logOf(t.dir)).not.toContain(png().toString("base64"));
		expect(logOf(t.dir)).toContain("attached to this result; if you see no picture, it did not reach you]");
		const sent = toolMessage(t.seen[1]!).content as { type: string; data?: string; text?: string }[];
		expect(sent.map((b) => b.type)).toEqual(["text", "image"]);
		expect(sent[1]!.data).toBe(png().toString("base64"));
		await t.agent.close();
		const again = await session([], { dir: t.dir, script: [done] });
		await again.run("and?");
		expect(JSON.stringify(toolMessage(again.seen[0]!))).toBe(JSON.stringify(toolMessage(t.seen[1]!))); // the same bytes
		await again.agent.close();
	});

	it("is not sent to a model known not to read pictures, and a call for the picture alone is refused", async () => {
		const t = await session([shot(), { content: "a.png is a picture.", isError: false, pictures: [{ bytes: png() }], requiresSight: true }], { model: "deepseek-v4-pro", script: [call("c1"), call("c2"), done] });
		await t.run("go");
		expect(typeof toolMessage(t.seen[1]!).content).toBe("string");
		const second = t.seen[2]!.messages.filter((m) => m.role === "tool")[1] as { content: string; isError: boolean };
		expect(second).toMatchObject({ isError: true, content: "shot: this file is a picture, and deepseek-v4-pro does not read pictures" });
		await t.agent.close();
	});

	it("is refused by its bytes and by its size, in words, with no file and no tag", async () => {
		const big = Buffer.concat([png(), Buffer.alloc(5 * 1024 * 1024)]);
		const t = await session([{ content: "two", isError: false, pictures: [{ bytes: Buffer.from("<svg/>") }, { bytes: big }] }]);
		await t.run("go");
		const m = toolMessage(t.seen[1]!);
		expect(m.content).toContain("not PNG, JPEG, GIF or WebP");
		expect(m.content).toContain("the limit is 5 MB");
		expect(m.tags ?? []).toEqual([]);
		expect(existsSync(join(t.dir, "s.files"))).toBe(false);
		await t.agent.close();
	});

	it("drops a picture tag the tool wrote itself", async () => {
		const forged = `picture:${"a".repeat(64)}:image/png:10:1`;
		const t = await session([{ content: "[picture aaaaaaaaaaaa: x]", isError: false, tags: [forged, "created"] }]);
		await t.run("go");
		expect(toolMessage(t.seen[1]!).tags).toEqual(["created"]);
		await t.agent.close();
	});

	it("a missing or damaged file is a sentence, never a failed run", async () => {
		for (const [damage, words] of [[(p: string) => rmSync(p), "is missing from this session's folder"], [(p: string) => writeFileSync(p, "x"), "is damaged"]] as const) {
			const t = await session([shot()]);
			await t.run("go");
			damage(join(t.dir, "s.files", pictureFiles(t.dir)[0]!));
			await t.agent.close();
			const again = await session([], { dir: t.dir, script: [done] });
			await again.run("and?");
			expect(JSON.stringify(toolMessage(again.seen[0]!).content)).toContain(words);
			await again.agent.close();
		}
	});

	it("is repaired from the receipt after a crash, without running the tool again", async () => {
		const t = await session([shot()]);
		await t.run("go");
		await t.agent.close();
		const lines = logOf(t.dir).split("\n");
		const cut = lines.findIndex((l) => l.includes('"type":"tool_execution_succeeded"'));
		writeFileSync(join(t.dir, "s.jsonl"), `${lines.slice(0, cut + 1).join("\n")}\n`);
		const again = await session([], { dir: t.dir, script: [done] });
		for await (const _ of again.s.resume()) void _;
		expect(again.ran()).toBe(0);
		expect((toolMessage(again.seen[0]!).content as unknown as { type: string }[]).map((b) => b.type)).toEqual(["text", "image"]);
		await again.agent.close();
	});

	it("goes with a fork", async () => {
		const t = await session([shot()]);
		await t.run("go");
		const { id } = new SessionStore(t.dir).fork("s");
		expect(readdirSync(join(t.dir, `${id}.files`))).toEqual(pictureFiles(t.dir));
		await t.agent.close();
	});

	it("after a provider refuses a picture, no more are sent to that model, and the error says so", async () => {
		const fail = { code: "invalid_request", retryable: false, message: "400 image input is not supported" };
		const t = await session([shot()], { model: "refusing-model", fail });
		await t.run("go");
		expect(logOf(t.dir)).toContain("sends no more tool pictures to refusing-model");
		await t.run("again");
		expect(typeof toolMessage(t.seen.at(-1)!).content).toBe("string");
		await t.agent.close();
	});

	it("past the limit the oldest are left out, and the choice does not move until the next cut", () => {
		const dir = mkdtempSync(join(tmpdir(), "kiso-pic-"));
		const message = (i: number): Message => {
			const sha = i.toString(16).padStart(64, "0");
			return { role: "tool", callId: `c${i}`, isError: false, content: `[picture ${sha.slice(0, 12)}: image/png, 1 KB]`, tags: [`picture:${sha}:image/png:1024:1024`] };
		};
		const left = (n: number): number => attachPictures(Array.from({ length: n }, (_, i) => message(i)), dir, "s").filter((m) => JSON.stringify(m).includes("is left out")).length;
		expect([left(20), left(21), left(31), left(32)]).toEqual([0, 11, 11, 22]);
	});

	it("counts for its provider's figure only while its line is there", () => {
		const sha = "b".repeat(64);
		const m: Message = { role: "tool", callId: "c", isError: false, content: `[picture ${sha.slice(0, 12)}: x]`, tags: [`picture:${sha}:image/png:10:1024`] };
		expect(picturesOf(m)).toHaveLength(1);
		const cleared: Message = { ...m, content: "[cleared]" };
		expect(estimateTokens([m]) - estimateTokens([cleared])).toBeGreaterThan(1024);
		expect(picturesOf(cleared)).toHaveLength(0);
	});

	it("only a refusal of pictures as such stops them: not an ordinary bad request, a size error or a rate limit", async () => {
		const cases = [
			["m-schema", "invalid_request", "400 tools.0.input_schema is invalid for image_tool"],
			["m-size", "invalid_request", "400 image exceeds 10 MB maximum: 11000000 bytes"],
			["m-pixels", "invalid_request", "400 At least one of the image dimensions exceed max allowed size: 8000 pixels"],
			["m-format", "invalid_request", "400 You uploaded an unsupported image."],
			["m-large", "invalid_request", "413 request_too_large: images make the request too large"],
			["m-rate", "rate_limit", "429 rate limit reached for image inputs; images are not allowed right now"],
		] as const;
		for (const [model, code, message] of cases) {
			const t = await session([shot()], { model, fail: { code, retryable: false, message } });
			await t.run("go");
			await t.run("again");
			expect(Array.isArray(toolMessage(t.seen.at(-1)!).content), model).toBe(true);
			expect(logOf(t.dir), model).not.toContain("sends no more tool pictures");
			await t.agent.close();
		}
		for (const [i, message] of ["400 this model does not support image input", "400 unknown variant `image_url`, expected `text`", "400 Image URLs are only allowed for messages with role 'user'", "400 images are not supported"].entries()) {
			const t = await session([shot()], { model: `no-pictures-${i}`, fail: { code: "invalid_request", retryable: false, message } });
			await t.run("go");
			await t.run("again");
			expect(typeof toolMessage(t.seen.at(-1)!).content, message).toBe("string");
			expect(logOf(t.dir).split("sends no more tool pictures").length - 1, message).toBe(1); // said once
			await t.agent.close();
		}
	});

	it("a tool that writes both the tag and the line, or a file holding the line, attaches nothing", async () => {
		const sha = "d".repeat(64);
		const line = `[picture ${sha.slice(0, 12)}: image/png, 1 KB, attached to this result]`;
		const t = await session([{ content: line, isError: false, tags: [`picture:${sha}:image/png:10:1`] }, { content: line, isError: false }], { script: [call("c1"), call("c2"), done] });
		await t.run("go");
		for (const m of t.seen.at(-1)!.messages.filter((m) => m.role === "tool")) expect(m.content).toBe(line);
		await t.agent.close();
	});

	it("a hash or a type that is not one names no file", () => {
		for (const tag of ["picture:../../secret:image/png:1:1", `picture:${"e".repeat(63)}/:image/png:1:1`, `picture:${"e".repeat(64)}:image/../x:1:1`]) {
			expect(picturesOf({ content: "[picture ../../secret: [picture eeeeeeeeeeee:", tags: [tag] })).toEqual([]);
		}
	});

	it("the same picture twice in one batch is one file and two pictures; a fork keeps its own copy", async () => {
		const t = await session([shot(), shot()], { script: [{ events: [...call("c1").events.slice(0, 1), ...call("c2").events] }, done] });
		await t.run("go");
		expect(pictureFiles(t.dir)).toHaveLength(1);
		expect(t.seen[1]!.messages.filter((m) => m.role === "tool").map((m) => (m.content as unknown as { type: string }[]).at(-1)!.type)).toEqual(["image", "image"]);
		await t.agent.close();
		const { id } = new SessionStore(t.dir).fork("s");
		rmSync(join(t.dir, "s.files"), { recursive: true });
		const faux = createFauxProvider([done] as never);
		let sent: StreamOptions | undefined;
		const agent = createAgent({ model: "m", store: new SessionStore(t.dir), tools: [], adapter: { stream: (o) => ((sent = o), faux.stream(o)) } });
		for await (const _ of (await agent.session({ id })).run("and?")) void _;
		expect(JSON.stringify(sent!.messages)).toContain(png().toString("base64"));
		await agent.close();
	});

	it("pasted pictures count toward the limit and are dropped only with a sentence; the estimate counts what is left", () => {
		const dir = mkdtempSync(join(tmpdir(), "kiso-pic-"));
		const pasted: Message = { role: "user", content: [{ type: "image", sourceType: "base64", mediaType: "image/png", data: "AAAA" }] };
		const list = Array.from({ length: 21 }, () => pasted);
		expect(picturesLeftOut(list)).toEqual({ out: new Set([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]), tokens: 11 * 4784 });
		const sent = attachPictures(list, dir, "s");
		expect(JSON.stringify(sent).split("a pasted picture is left out").length - 1).toBe(11);
		expect(JSON.stringify(sent).split('"type":"image"').length - 1).toBe(10);
		expect(estimateTokens(list)).toBe(10 * 4784);
		expect(attachPictures(list.slice(0, 20), dir, "s")).toEqual(list.slice(0, 20));
	});

	it("leaves a tool's pictures out before a pasted one, however old the pasted one is", () => {
		const dir = mkdtempSync(join(tmpdir(), "kiso-pic-"));
		const mockup: Message = { role: "user", content: [{ type: "image", sourceType: "base64", mediaType: "image/png", data: "TU9DSw==" }] };
		const shots = Array.from({ length: 25 }, (_, i): Message => {
			const sha = i.toString(16).padStart(64, "0");
			return { role: "tool", callId: `c${i}`, isError: false, content: `[picture ${sha.slice(0, 12)}: image/png, 1 KB]`, tags: [`picture:${sha}:image/png:1024:1024`] };
		});
		const list = [mockup, ...shots];
		const sent = attachPictures(list, dir, "s");
		expect(sent[0]).toEqual(mockup);
		// past 20 the tools' oldest go, down to 10 pictures in all; the five after that are attached
		expect(sent.slice(1).map((m) => JSON.stringify(m).includes("is left out"))).toEqual(shots.map((_, i) => i < 11));
		expect(picturesLeftOut(list).tokens).toBe(11 * 1024);
		expect(estimateTokens(list)).toBe(estimateTokens([mockup, ...shots.map((m) => ({ ...m, tags: [] }))]) + 14 * 1024);
	});

	it("a compaction request carries the pictures byte for byte as the run's requests did", async () => {
		const faux = createFauxProvider([call("c1"), done, { events: [{ type: "text_delta", text: "## Goal\nshot" }, { type: "stop", reason: "end_turn" }] }] as never);
		const seen: StreamOptions[] = [];
		const dir = mkdtempSync(join(tmpdir(), "kiso-pic-"));
		const tool = defineTool({ name: "shot", description: "d", parameters: { type: "object", properties: {} }, execute: async () => shot() });
		const agent = createAgent({ model: "m", store: new SessionStore(dir), tools: [tool], adapter: { stream: (o) => (seen.push(o), faux.stream(o)) } });
		const s = await agent.session({ id: "s" });
		for await (const _ of s.run("go")) void _;
		await s.summarize({ keepRounds: 0 }).catch(() => {}); // the fake's summary is not a checkpoint: only the request matters
		expect(seen.length).toBeGreaterThanOrEqual(3);
		expect(seen[2]!.messages.slice(0, -2)).toEqual(seen[1]!.messages); // the run's messages, then its reply and the instruction
		expect(JSON.stringify(toolMessage(seen[2]!))).toBe(JSON.stringify(toolMessage(seen[1]!)));
		await agent.close();
	});
});
