/**
 * The measured output cap (ModelCapabilities.requestCap): Command Code cuts a DeepSeek V4.1 Flash answer at 32,768 tokens when the
 * request names no max_tokens and honours a higher one, so a run on that binding names 65,536. Nothing else changes: another model or
 * endpoint names none, a host's own cap wins, and the cap follows the binding when the model is switched.
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Adapter, AdapterEvent, StreamOptions } from "@vincemakes/kiso-core";
import { createAgent, SessionStore } from "../src/index.js";
import { lookupModelMetadata, modelMetadataRows } from "../src/provider/metadata.js";

const CO = "https://api.commandcode.ai/provider/v1";
const FLASH = "deepseek/deepseek-v4.1-flash";

function recording(caps: (number | undefined)[]): Adapter {
	return {
		stream(options: StreamOptions): AsyncIterable<AdapterEvent> {
			caps.push(options.maxTokens);
			return (async function* () {
				yield { type: "text_delta", text: "ok" } as AdapterEvent;
				yield { type: "stop", reason: "end_turn" } as AdapterEvent;
			})();
		},
	};
}

async function open(model: string, baseUrl: string | undefined, caps: (number | undefined)[], maxTokens?: number) {
	const agent = createAgent({ model, provider: "openai-compat", ...(baseUrl !== undefined ? { baseUrl } : {}), ...(maxTokens !== undefined ? { maxTokens } : {}), store: new SessionStore(mkdtempSync(join(tmpdir(), "kiso-cap-"))), tools: [], adapter: recording(caps) });
	return agent.session({ id: "s" });
}
async function say(session: Awaited<ReturnType<typeof open>>): Promise<void> {
	for await (const _ of session.run("go")) void _;
}

describe("the measured output cap", () => {
	it("a run on Command Code's DeepSeek V4.1 Flash names 65,536", async () => {
		const caps: (number | undefined)[] = [];
		await say(await open(FLASH, CO, caps));
		expect(caps).toEqual([65_536]);
	});

	it.each([
		["another model of the same gateway", "z-ai/glm-5.3-flash", CO],
		["a gateway model with no row", "xiaomi/mimo-v2.6-flash", CO],
		["DeepSeek's own endpoint", "deepseek-flash", "https://api.deepseek.com"],
		["another gateway with the same model", "deepseek-v4.1-flash", "https://opencode.ai/zen/go/v1"],
		["the same id behind an unknown endpoint", FLASH, "http://127.0.0.1:9/v1"],
	])("%s names none", async (_what, model, baseUrl) => {
		const caps: (number | undefined)[] = [];
		await say(await open(model, baseUrl, caps));
		expect(caps).toEqual([undefined]);
	});

	it("the host's own cap wins, lower or higher", async () => {
		const caps: (number | undefined)[] = [];
		await say(await open(FLASH, CO, caps, 1_500));
		await say(await open(FLASH, CO, caps, 100_000));
		expect(caps).toEqual([1_500, 100_000]);
	});

	it("follows the binding when the model is switched, both ways", async () => {
		const caps: (number | undefined)[] = [];
		const session = await open(FLASH, CO, caps);
		await say(session);
		session.setModelBinding({ adapter: recording(caps), model: "z-ai/glm-5.3-flash", provider: "openai-compat", baseUrl: CO });
		await say(session);
		session.setModelBinding({ adapter: recording(caps), model: FLASH, provider: "openai-compat", baseUrl: CO });
		await say(session);
		expect(caps).toEqual([65_536, undefined, 65_536]);
	});

	it("is not counted as context a new session already uses", async () => {
		expect((await open(FLASH, CO, [])).requestParts().maxTokens).toBeUndefined();
	});

	it("one row has it, dated and sourced, and its vendor cap stays unknown", () => {
		expect(modelMetadataRows().filter((r) => r.capabilities.requestCap !== undefined).map((r) => [r.model, r.endpoint])).toEqual([[FLASH, "https://api.commandcode.ai"]]);
		const row = lookupModelMetadata(FLASH, CO)?.capabilities;
		expect(row?.requestCap).toMatchObject({ tokens: 65_536, asOf: "2026-12-24" });
		expect(row?.maxOutputTokens).toBeNull();
	});
});
