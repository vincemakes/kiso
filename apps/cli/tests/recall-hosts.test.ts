/**
 * ADR-0063 M1 (spec rev 0.1 § 5.1): both coding hosts register the same
 * `recall` spec, from the first request. The terminal through its front
 * door (`kiso -p`, the model scripted), the web through its own agent
 * factory (`createWebAgent`); each calls recall over its live log, and the
 * recorded tool inventories carry the same recall entry.
 */
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createFauxProvider, type FauxTurn } from "@vincemakes/kiso-evals";
import { SessionStore, type Agent } from "@vincemakes/kiso-runtime";
import { RECALL_HEADER, readProfile } from "@vincemakes/kiso-runtime/internal";
import { isolatedEnv, runCli } from "../../../tests/helpers/isolated-cli.mjs";

// the web host's built factory (the same module its server constructs Works with); its dist ships no declarations
const WEB_AGENT = "../../web/dist/main/agent.js";
const { createWebAgent } = (await import(WEB_AGENT)) as { createWebAgent: (options: Record<string, unknown>) => Agent };

const say = (text: string): FauxTurn => ({ events: [{ type: "text_delta", text }, { type: "stop", reason: "end_turn" }] });
const call = (callId: string, input: unknown): FauxTurn => ({ events: [{ type: "tool_call_end", callId, name: "recall", input }, { type: "stop", reason: "tool_use" }] }) as FauxTurn;
const script = (steps: unknown[]): string => {
	const f = join(mkdtempSync(join(tmpdir(), "kiso-recall-faux-")), "faux.json");
	writeFileSync(f, JSON.stringify(steps));
	return f;
};
type Result = { type: string; callId: string; content: string; isError: boolean };
const recallEntry = (root: string, id: string) => {
	const p = readProfile(root, id);
	return p.kind === "ok" ? p.profile.tools.find((t) => t.name === "recall") : undefined;
};

describe("M1: both hosts register the same recall spec", () => {
	it("the terminal and the web each answer recall over their own log; the recorded recall entries are equal", async () => {
		// the terminal
		const { env, dirs } = isolatedEnv({ KISO_FAUX_SCRIPT: script([say("ok")]) });
		const sessions = join(dirs.home, "sessions");
		expect(runCli(["-p", "hi", "term"], env, { timeout: 60_000 }).status).toBe(0);
		const steps = [say("Okapi rule"), call("r1", { query: "okapi" }), call("r2", { query: "okapi" }), say("Found it.")];
		const run = runCli(["-p", "the okapi rule: no deploys on Friday", "term"], { ...env, KISO_FAUX_SCRIPT: script(steps) }, { timeout: 60_000 });
		expect(run.status, `${run.stdout}${run.stderr}`).toBe(0);
		const termLog = readFileSync(join(sessions, "term.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l).event);
		const termResults = termLog.filter((e: Result) => e.type === "tool_result") as Result[];
		expect(termResults.map((r) => [r.callId, r.isError])).toEqual([
			["r1", false],
			["r2", false],
		]);
		for (const r of termResults) {
			expect(r.content.startsWith(RECALL_HEADER)).toBe(true);
			expect(r.content).toContain("1 record contains at least one term;"); // the prompt only: r1's call and result never count
		}
		const term = recallEntry(sessions, "term");
		expect(term).toBeDefined();

		// the web
		const store = new SessionStore(mkdtempSync(join(tmpdir(), "kiso-recall-web-")));
		const workspace = mkdtempSync(join(tmpdir(), "kiso-recall-web-ws-"));
		const agent = createWebAgent({
			store,
			workspace,
			model: { kind: "adapter", adapter: createFauxProvider([call("w1", { query: "okapi" }), say("Found it.")]), model: "m", route: "faux" },
			tier: () => "default",
			sessionId: "web",
			tasks: { shellTasks: () => undefined },
		});
		const session = await agent.session({ id: "web" });
		for await (const ev of session.run("the okapi rule: no deploys on Friday")) void ev;
		const webResult = session.log.all.find((e) => e.type === "tool_result") as unknown as Result;
		expect(webResult.isError).toBe(false);
		expect(webResult.content).toContain("#0 · user · authority=user · matched 1/1\nthe okapi rule: no deploys on Friday");
		await agent.close();

		expect(recallEntry(store.root, "web")).toEqual(term);
	}, 120_000);
});
