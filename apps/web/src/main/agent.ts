import { homedir } from "node:os";
import { join } from "node:path";
import { Agent, createAgent, kisoHome, readEnvironment, type AgentDefinition, type AgentSession, type RequestWait, type SessionStore } from "@vincemakes/kiso-runtime";
import type { CompactionFrame } from "../shared/frames.js";
import { adapterOptionsFor, compactAt, loadUserConfig, storedApiKey, storedSignIn, type AdapterAuth, type ModelProfile } from "@vincemakes/kiso-code/config";
import { webSearchFrom } from "@vincemakes/kiso-web-ext";
import type { Adapter, KisoExtension } from "@vincemakes/kiso-core";
import { createCodingTools } from "@vincemakes/kiso-tools-node";
import {
	CODING_TOOL_RULES,
	breakerExtension,
	composeSystemPrompt,
	delegatedChild,
	fileStopRoots,
	floorExtension,
	isNoteWrite,
	modeExtensions,
	modeSystemPrompt,
	noteRootOf,
	projectMemory,
	protectedShellExtension,
	readOnlyShellExtension,
	setMode,
} from "@vincemakes/kiso-code/policy";
import { observedRevisionFrom } from "./observed-revision.js";
import type { TaskHub } from "./tasks.js";

/**
 * The web app's agent factory: public exports only (runtime root, tools-node
 * root, core, and the terminal product's `./policy` door). The policy door is
 * what keeps this agent from being a second, unguarded one: the coding
 * prompt and tool rules, the catastrophe floor, the protected-file shell
 * guard, the read-only shell allow, the loop breaker and the mode tiers are
 * the terminal's own, in the terminal's own chain order.
 *
 * The model, the sign-in and the effort come from the terminal's own
 * configuration (settings.ts, through the `./config` door). The in-run
 * compaction tiers are on, drawn from the profile's window, with the
 * person's configured `checks` in front of the built-in test runners.
 */

export type ModelChoice =
	| { readonly kind: "adapter"; readonly adapter: Adapter; readonly model: string; readonly route: string }
	| {
			readonly kind: "profile";
			readonly name: string;
			readonly profile: ModelProfile;
			readonly auth: AdapterAuth;
			/** the window the profile or the configuration states; absent: nobody does */
			readonly contextWindow?: number | undefined;
			readonly reasoning?: AgentDefinition["reasoning"];
	  };

/** The adapter identity a model is routed by (what pricing is looked up on). */
export const routeOf = (model: ModelChoice): string => (model.kind === "adapter" ? model.route : model.profile.kind);

export const DEFAULT_WINDOW = 200_000;

/** The permission tiers the terminal offers; `default` asks before writes and commands. */
export type PermissionMode = Parameters<typeof setMode>[0];

export interface WebAgentOptions {
	readonly store: SessionStore;
	readonly workspace: string;
	readonly model: ModelChoice;
	/** The tier in force for this session, read on every decision: each Work has its own (the policy reads it through the getter). */
	readonly tier: () => PermissionMode;
	/** The id of the session this agent serves (the endpoint's cache key and `{session}` headers are drawn from it). */
	readonly sessionId: string;
	readonly tasks: TaskHub;
	/** Env var names that hold a secret and must not reach a shell child. */
	readonly secretEnvNames?: readonly string[];
	/** The shell's foreground bounds (ADR-0058); the defaults are 60 s and 5 min. */
	readonly toolLimits?: { readonly minForegroundMs?: number; readonly maxForegroundMs?: number };
	/** Called on each new session (the task delivery is wired here). */
	readonly onSession?: (sessionId: string, session: Awaited<ReturnType<Agent["session"]>>) => void;
	/** told when an in-run compaction kept nothing */
	readonly onCompaction?: (frame: CompactionFrame) => void;
	/** told as the wait for the model's next response moves (live only) */
	readonly onWait?: (wait: RequestWait) => void;
	/** ADR-0062: the sessions extension, for a Work created with it */
	readonly sessions?: KisoExtension;
	/** ADR-0062 § 10c: ask_user, given the web's ui.ask */
	readonly ask?: KisoExtension;
	/** the desktop app's browser tool; the terminal and `kiso web` have none */
	readonly browser?: KisoExtension;
}

/** The credential store, and the sign-ins with the phones' notice keys and relay secrets, are never served to a model: file tools and
 *  shell checks share this list. */
export function protectedFiles(): readonly string[] {
	return [join(kisoHome(), "auth.json"), join(kisoHome(), "web.json")];
}

/** The agent subclass the service opens per session: it binds the session's
 *  task delivery after the runtime creates the session — the service gives
 *  a host no other hook on the Session object. */
class WebAgent extends Agent {
	readonly #options: WebAgentOptions;
	constructor(definition: AgentDefinition, options: WebAgentOptions) {
		super(definition);
		this.#options = options;
	}
	override async session(options: { id: string; acceptDrift?: boolean }) {
		const session = await super.session(options);
		this.#options.onSession?.(options.id, session);
		return session;
	}
}

/** The system prompt a Work's agent is built with: the terminal's prompt for the folder (its project instructions and memory notes included, with
 *  the rule for saving one wherever the model can: ADR-0065 Amendment 2), and the tier's note. */
export function promptOf(workspace: string, tier: PermissionMode): string {
	return [composeSystemPrompt(workspace, protectedFiles(), kisoHome(), !delegatedChild()), modeSystemPrompt(tier)].join("\n\n");
}

export function createWebAgent(options: WebAgentOptions): Agent {
	const { store, workspace, model } = options;
	const root = (): string => workspace;
	const toolOptions = {
		workspaceRoot: workspace,
		excludeRoots: [kisoHome()],
		secretEnvNames: options.secretEnvNames ?? [],
		protectedFiles: protectedFiles(),
		extraReadRoots: [projectMemory(kisoHome(), workspace).dir], // ADR-0065: the repository's memory notes, for read_file alone
		...(delegatedChild() ? {} : { noteRoot: noteRootOf(kisoHome(), workspace) }), // Amendment 2: write_file may save one there, checked by the host first; the person deletes and edits them under Memory
		// ADR-0058 Amendment 19: read on every call, so an add, a removal or a mode change applies at the next one. #31: reads reach
		// anywhere in every tier; writes reach outside in every tier but plan, where the tier asks (W1)
		access: (sessionId: string | undefined) => ({ added: readEnvironment(store.root, sessionId ?? options.sessionId).added, outside: options.tier() === "plan" ? ("deny" as const) : ("allow" as const), read: "anywhere" as const }),
		stopRoots: fileStopRoots(homedir(), kisoHome()),
		readStopRoots: [kisoHome()], // #31 (R4, R5)
		secretHomes: { home: homedir(), kisoHome: kisoHome() },
		tasks: options.tasks.shellTasks,
		onCommand: options.tasks.started,
		observedRevision: observedRevisionFrom(store, workspace),
		...(options.toolLimits !== undefined ? { limits: options.toolLimits } : {}),
	};
	const window = model.kind === "profile" ? model.contextWindow : undefined;
	const definition: AgentDefinition = {
		model: model.kind === "adapter" ? model.model : model.profile.model,
		store,
		workspace,
		systemPrompt: promptOf(workspace, options.tier()),
		toolRules: CODING_TOOL_RULES,
		tools: [...createCodingTools(toolOptions)],
		// ADR-0063 M1: the same recall tool the terminal registers
		recall: true,
		// the terminal's chain, in its order: the guards that deny speak first
		// ADR-0062 Amendment 1: the Work follows this host's table
		sessionsTools: options.sessions !== undefined,
		// finding 64: a person is at the page; a line sent in a Work a command line run made lists it
		attended: true,
		extensions: [
			protectedShellExtension({ files: protectedFiles, workspaceRoot: root, env: () => ({ home: homedir(), kisoHome: kisoHome() }) }),
			floorExtension(() => true, root, undefined, () => readEnvironment(store.root, options.sessionId).added),
			breakerExtension(),
			...modeExtensions(root, options.tier, () => readEnvironment(store.root, options.sessionId).added, (call) => isNoteWrite(call, kisoHome(), workspace)), // ADR-0065 Amendment 3
			readOnlyShellExtension(() => ({ workspaceRoot: workspace, excludeRoots: toolOptions.excludeRoots })),
			...(options.sessions !== undefined ? [options.sessions] : []),
			...(options.ask !== undefined ? [options.ask] : []),
			...(options.browser !== undefined ? [options.browser] : []),
			// the terminal's rule, from the same user config: its key there, or not constructed (the page has no opening line to show);
			// from the Dock there is no variable, so no name means the key stored for api.deepseek.com; chatgpt means the ChatGPT sign-in
			...[webSearchFrom(loadUserConfig()?.webSearch, process.env, () => storedApiKey("deepseek"), () => storedSignIn("chatgpt")).extension ?? []].flat(),
		],
		// in-run compaction, as the terminal turns it on (ADR-0055): only a window someone stated arms the overflow belt
		contextPolicy: {
			tiers: {
				windowTokens: window ?? DEFAULT_WINDOW,
				compactAt, // the person's choice, read before each request
				statedWindow: () => window ?? null,
				onDiscard: (d) => options.onCompaction?.({ outcome: "discarded", pre: d.pre, post: d.post, wrote: d.summary }),
				onSummary: (e) => (e.phase === "end" && e.outcome === "failed" && e.aborted !== true ? options.onCompaction?.({ outcome: "failed" }) : undefined),
			},
		},
		...(options.onWait !== undefined ? { onWait: options.onWait } : {}),
		holdOnStall: true, // the model sent nothing, twice: the page asks the person (retry, longer, or another model)
		...(model.kind === "adapter"
			? { adapter: model.adapter }
			: {
					provider: model.profile.kind,
					...adapterOptionsFor(model.profile, model.auth, options.sessionId),
					...(model.profile.streamIdleMs !== undefined ? { streamIdleMs: model.profile.streamIdleMs } : {}),
					...(model.profile.firstEventIdleMs !== undefined ? { firstEventIdleMs: model.profile.firstEventIdleMs } : {}),
					...(model.reasoning !== undefined ? { reasoning: model.reasoning } : {}),
				}),
		...(Number(process.env["KISO_FIRST_EVENT_MS"]) > 0 ? { firstEventIdleMs: Number(process.env["KISO_FIRST_EVENT_MS"]) } : {}), // the rigs' knob, as the CLI's
		...(Number(process.env["KISO_FIRST_OUTPUT_DEADLINE_MS"]) > 0 ? { firstOutputDeadlineMs: Number(process.env["KISO_FIRST_OUTPUT_DEADLINE_MS"]) } : {}),
	};
	return options.onSession === undefined ? createAgent(definition) : new WebAgent(definition, options);
}

/** The line for the clear before a cold first request (ADR-0055 Amendment 6), read from the log; none for a prune made inside a run. */
export function clearedFrames(session: Pick<AgentSession, "coldClearAt"> | undefined, seq: number): readonly { readonly event: "compaction"; readonly data: CompactionFrame }[] {
	const c = session?.coldClearAt(seq) ?? null;
	return c === null ? [] : [{ event: "compaction", data: { outcome: "cleared", seq, thinking: c.clearThinking, idleMs: c.idleMs, pre: c.before, post: c.after } }];
}
