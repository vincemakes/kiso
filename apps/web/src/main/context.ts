import { kisoHome } from "@vincemakes/kiso-runtime";
import { RECALL_SPEC, MANUAL_SUMMARY_BUDGET, compactionFor, lookupModelMetadata, outputReserve } from "@vincemakes/kiso-runtime/internal";
import { compactAt } from "@vincemakes/kiso-code/config";
import { CODING_TOOL_RULES, readProjectInstructions } from "@vincemakes/kiso-code/policy";
import { createCodingTools } from "@vincemakes/kiso-tools-node";
import { DEFAULT_WINDOW, promptOf, protectedFiles, type ModelChoice, type PermissionMode } from "./agent.js";
import type { ContextParts } from "../shared/settings.js";

/** What the Work's requests always carry, in bytes, for the rail's Context breakdown (an estimate the page labels as one), and where
 *  its context is compacted (the runtime's own numbers, worked out as the session works them out; `model` null when none can run). */
export function contextParts(workspace: string, tier: PermissionMode, model: ModelChoice | null): ContextParts {
	const bytes = (s: string): number => Buffer.byteLength(s, "utf8");
	const prompt = promptOf(workspace, tier);
	// the instruction file's own section and no more: the memory section (ADR-0065) is kiso's text, so it counts with the system prompt
	const instructions = bytes(readProjectInstructions(workspace, protectedFiles()));
	// the Work's agent registers recall beside the coding tools (ADR-0063 M1)
	const tools = [...createCodingTools({ workspaceRoot: workspace, excludeRoots: [kisoHome()], secretEnvNames: [], protectedFiles: protectedFiles() }), RECALL_SPEC];
	const stated = model?.kind === "profile" ? model.contextWindow : undefined;
	const window = stated ?? DEFAULT_WINDOW;
	const maxOutput = model === null ? undefined : (model.kind === "profile" ? lookupModelMetadata(model.profile.model, model.profile.baseUrl) : lookupModelMetadata(model.model))?.capabilities.maxOutputTokens;
	const at = compactAt();
	const { trigger, auto, max, min } = compactionFor(window, outputReserve(undefined, maxOutput, MANUAL_SUMMARY_BUDGET), at);
	return {
		system: bytes(prompt) - instructions + CODING_TOOL_RULES.reduce((n, r) => n + bytes(r.line) + 1, 0),
		instructions,
		tools: { count: tools.length, bytes: tools.reduce((n, t) => n + bytes(JSON.stringify({ name: t.name, description: t.description, parameters: t.parameters })), 0) },
		compaction: { at, trigger, auto, max, min, window, assumed: stated === undefined },
	};
}
