/**
 * Finding #51 — a definition that sets both `permissionPolicy` and
 * `hooks.onPreTool` gets both. The policy's hook used to replace the
 * definition's: the host's own deny was never asked, silently, and the
 * tool ran whenever the policy allowed it.
 *
 * Both answer, and the more restrictive answer stands: deny, then defer,
 * then allow. A hook can narrow what the policy allows; it cannot widen it.
 */

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createFauxProvider } from "@vincemakes/kiso-evals";
import { defineTool, type Event, type PermissionDecision } from "@vincemakes/kiso-core";
import { createAgent, SessionStore, type PermissionPolicy } from "../src/index.js";

async function runOnce(policy: PermissionPolicy, hook: PermissionDecision | undefined): Promise<{ readonly hookCalls: number; readonly executions: number; readonly events: Event[] }> {
	let hookCalls = 0;
	let executions = 0;
	const agent = createAgent({
		model: "faux",
		store: new SessionStore(mkdtempSync(join(tmpdir(), "kiso-f51-"))),
		tools: [
			defineTool({
				name: "read_file",
				description: "r",
				parameters: { type: "object", properties: {} },
				execute: async () => {
					executions += 1;
					return { content: "ok", isError: false };
				},
			}),
		],
		permissionPolicy: policy,
		...(hook === undefined
			? {}
			: {
					hooks: {
						onPreTool: async () => {
							hookCalls += 1;
							return hook;
						},
					},
				}),
		adapter: createFauxProvider([
			{ events: [{ type: "tool_call_end", callId: "r1", name: "read_file", input: { path: "x" } }, { type: "stop", reason: "tool_use" }] },
			{ events: [{ type: "text_delta", text: "done" }, { type: "stop", reason: "end_turn" }] },
		]),
	});
	const session = await agent.session({ id: "s" });
	const events: Event[] = [];
	for await (const ev of session.run("go")) {
		events.push(ev);
		// a deferred call pauses for a person: refuse it, so the run ends and the count is of what ran unasked
		if (ev.type === "permission_requested") await session.approve(ev.decisionId, false);
	}
	return { hookCalls, executions, events };
}

const ALLOW: PermissionPolicy = { rules: [{ tool: "read_file", action: "allow" }] };
const DENY: PermissionPolicy = { rules: [{ tool: "read_file", action: "deny" }] };
const DEFER: PermissionPolicy = { rules: [{ tool: "read_file", action: "defer" }] };
const denied = (events: readonly Event[]): string | undefined => {
	const result = events.find((e) => e.type === "tool_result");
	return result === undefined ? undefined : String(result.content);
};
const asked = (events: readonly Event[]): boolean => events.some((e) => e.type === "permission_requested");

describe("finding #51: a permission policy and the definition's own onPreTool both answer", () => {
	it("the hook's deny stands when the policy allows (the reported case: it was never called and the tool ran)", async () => {
		const r = await runOnce(ALLOW, { action: "deny", reason: "the host says no" });
		expect(r.hookCalls).toBe(1);
		expect(r.executions).toBe(0);
		expect(denied(r.events)).toContain("[Permission denied] the host says no");
	});

	it("the policy's deny stands when the hook allows: a hook cannot widen the policy", async () => {
		const r = await runOnce(DENY, { action: "allow" });
		expect(r.executions).toBe(0);
		expect(denied(r.events)).toContain("[Permission denied] denied by policy rule for read_file");
	});

	it("a defer from either side asks, whatever the other allows", async () => {
		const hookDefers = await runOnce(ALLOW, { action: "defer" });
		expect(asked(hookDefers.events)).toBe(true);
		expect(hookDefers.executions).toBe(0);
		const policyDefers = await runOnce(DEFER, { action: "allow" });
		expect(asked(policyDefers.events)).toBe(true);
		expect(policyDefers.executions).toBe(0);
	});

	it("a deny outranks a defer, from either side", async () => {
		const a = await runOnce(DEFER, { action: "deny", reason: "the host says no" });
		expect(asked(a.events)).toBe(false);
		expect(denied(a.events)).toContain("the host says no");
		const b = await runOnce(DENY, { action: "defer" });
		expect(asked(b.events)).toBe(false);
		expect(denied(b.events)).toContain("denied by policy rule");
	});

	it("both allow: the tool runs, and the hook was asked once", async () => {
		const r = await runOnce(ALLOW, { action: "allow" });
		expect(r.hookCalls).toBe(1);
		expect(r.executions).toBe(1);
	});

	it("a policy alone, and a hook alone, answer as before", async () => {
		expect((await runOnce(ALLOW, undefined)).executions).toBe(1);
		expect(denied((await runOnce(DENY, undefined)).events)).toContain("denied by policy rule for read_file");
		expect(denied((await runOnce({ rules: [] }, undefined)).events)).toContain("no policy rule for read_file (default deny)");
	});
});
