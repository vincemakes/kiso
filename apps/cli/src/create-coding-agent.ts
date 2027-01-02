/**
 * kiso-code's composition root — the product's choices (trust, config,
 * credentials, the coding tools, the built-in and loaded extensions, the
 * coding prompt, the mode tiers) bound into ONE AgentDefinition and handed
 * to runtime.createAgent(): the one door every agent goes through.
 *
 * Moved verbatim from index.ts's makeAgent (R1, 2026-09-23) and renamed;
 * the body is not edited beyond the rename and activeStoreDir's setter.
 */

import { onInRunSummary } from "./in-run-compaction.js";
import { activeStoreDir, childTurnBudget, setActiveStoreDir, body, bodyLog, dock, codingToolOptions, delegatedChild, extensionsDir, isPrintRun, floorOn, kisoHome, loadedExtensions, ownSessionsDir, projectRoot, protectedFiles, secretEnvNamesOf, sessionsDir, setAgentModel, setConfigModels, setConfiguredWindow, setCurrentAgentExtensions, setCurrentFaux, setCurrentModelName, setCurrentProfileName, setExtensionLists, setFloorOn, setMergedConfig, setModelChoice, setNeverInherited, setRetryShown, setSessionStore, setWaitShown, setUserProtectedPaths, settingsLayers, workspaceRoot, type LineInput } from "./state.js";
import { claimProjectDir, projectLayoutActive } from "./projects.js";
import { migrationNotice, pendingLegacyIds, planMigration, runMigration } from "./session-migration.js";
import { askUi, resolveProjectTrust } from "./trust-ui.js";
import { isFirstRun, scaffoldFirstRun } from "./first-run.js";
import { fauxSkip, readFauxScript } from "./faux-glue.js";
import { applyEffortDeclarations, loadProjectConfig, loadUserConfig, mergeConfigs, resolveContextWindow, resolveModel } from "./config.js";
import { builtInLayer } from "./builtin.js";
import { webSearchFrom } from "@vincemakes/kiso-web-ext";
import { storedApiKey, storedSignIn } from "./config-door.js";
import { recordLearnedWindow, useLearnedWindows } from "./learned-windows.js";
import { compactionDiscardedNotice, contextWindowTokens, knownContextWindow, unknownWindowNotice, windowLearnedNotice } from "./chat.js";
import { type PolicyCall } from "@vincemakes/kiso-core";
import { guardSavedAllow, neverInheritedCall } from "./protected-writes.js";
import { floorExtension } from "./floor.js";
import { protectedShellExtension } from "./protected-shell.js";
import { homedir } from "node:os";
import { breakerExtension } from "./breaker.js";
import { modeExtensions, modeSystemPrompt } from "./mode.js";
import { readOnlyShellExtension } from "./readonly-shell.js";
import { maxRetriesFromEnv } from "./retries.js";
import { createCodingTools } from "@vincemakes/kiso-tools-node";
import { providerHost } from "./provider-label.js";
import { adapterOptionsFor } from "./auth/adapter-options.js";
import { createFauxProvider } from "@vincemakes/kiso-evals";
import { sweepStaleMergeDirs } from "./temp-sweep.js";
import { CODING_TOOL_RULES, composeSystemPrompt } from "./coding-prompt.js";
import { isNoteWrite } from "./memory.js";
import { createAgent, loadExtensions, loadProjectExtensions, readEnvironment, SessionStore, type AgentDefinition } from "@vincemakes/kiso-runtime";
import type { ReasoningSetting } from "@vincemakes/kiso-runtime/internal";
import { compactAt, preferences, startingEffort } from "./preferences.js";

/** LT-1: the stream watchdog's bound from the environment — a non-negative
 *  number of milliseconds (0 disables it); anything else is ignored. The
 *  PTY rigs use it to trip the watchdog in seconds against a stub that
 *  never finishes a stream. */
function streamIdleFromEnv(): number | undefined {
	const raw = process.env.KISO_STREAM_IDLE_MS;
	if (raw === undefined || raw === "") return undefined;
	const n = Number(raw);
	return Number.isFinite(n) && n >= 0 ? n : undefined;
}

/** Piece C: the bound on the FIRST model event, from the environment — a
 *  positive number of milliseconds; anything else is ignored. The rigs use
 *  it to see a pre-output stall in seconds rather than two minutes, and the
 *  deadline of a request that is kept alive rather than ten. */
function firstEventFromEnv(name = "KISO_FIRST_EVENT_MS"): number | undefined {
	const raw = process.env[name];
	if (raw === undefined || raw === "") return undefined;
	const n = Number(raw);
	return Number.isFinite(n) && n > 0 ? n : undefined;
}

/**
 * 0.40.0 — before any session opens: the one-time move of the legacy
 * folder into project folders (announced once, with the undo), then this
 * project's folder claimed. Nothing happens under a pinned folder or after
 * a reversed migration.
 */
function prepareSessionFolders(): void {
	const home = kisoHome();
	if (!projectLayoutActive(home)) return;
	if (pendingLegacyIds(home).length > 0) {
		const result = runMigration(home, planMigration(home));
		if (result !== null && result.moved > 0) {
			const line = migrationNotice(result);
			if (process.stdout.isTTY) bodyLog(line);
			else process.stderr.write(`${line}\n`);
		}
	}
	claimProjectDir(ownSessionsDir(), projectRoot());
}

/** 0.40.7: the stale-merge-directory sweep runs once per process. */
let tempSwept = false;
/** Said once per process: the window is unknown, so no ctx gauge. */
let unknownWindowNoticed = false;

export async function createCodingAgent(sessionId: string | undefined, input?: LineInput, modelFlag?: string) {
	// §2.5: the ONE source a reload reads for the model, seeded here from
	// the startup flag. Without this a session started with `--model X`
	// would silently revert to the env/config default on its first reload.
	if (modelFlag !== undefined) setModelChoice(modelFlag);
	// E3: the project-level trust gate runs BEFORE any extension load (the
	// mcp/skills merges must be in the env when the user-level extensions
	// load). Untrusted project capability is never loaded — never silently.
	const project = input !== undefined ? await resolveProjectTrust(input) : await resolveProjectTrust(undefined as unknown as LineInput);

	// R-D 0.1.45 (deliverable B): the first-run scaffold lands AFTER the
	// verdict — pre-trust zero-read/write/scan is absolute. The sessions
	// dir (SessionStore's constructor mkdirs) moved behind the gate too:
	// the trust record is the first home write, the scaffold the second.
	if (isFirstRun()) scaffoldFirstRun();
	// 0.40.0 — one folder per project: the one-time move of the legacy
	// folder, then this project's folder claimed (made, its workspace
	// recorded). Both write, so both sit behind the verdict, with the store.
	prepareSessionFolders();
	setActiveStoreDir(sessionsDir());
	const store = new SessionStore(activeStoreDir);
	// TUI2-R2 ②/③: the navigation surfaces read through THIS store — one
	// store per process, and the picker/listing never write through it.
	setSessionStore(store);
	// Finding #58: the log is read HERE, after the verdict (a home read:
	// pre-trust zero-read), so a damaged one is refused before any extension
	// or MCP server starts. The agent opens the session through this same
	// store, whose load finds the file unchanged and reads nothing again.
	if (sessionId !== undefined) store.load(sessionId);
	// E1: the startup extension scan — a broken extension fails the process
	// LOUDLY here (loadExtensions throws), never silently.
	const user = await loadExtensions(extensionsDir());
	const proj = project !== null ? await loadProjectExtensions(process.cwd(), user) : [];
	// R-D 0.1.45: the built-in layer registers by module import (builtin.ts)
	// — a user extension may shadow a built-in, a project one may not.
	// KC3.5: built-in #4 (ask) registers ONLY where a human can answer —
	// the panel bridge is the argument, and a non-TTY session has none to
	// give. A piped run's composed tool table therefore cannot contain
	// ask_user (T-Q3: the bench's structural byte-identity proof).
	// Astra F7: the config is READ here — a pure read, its setters still run
	// below with the rest of merge round B — because the mcp extension spawns
	// its stdio children while it is being constructed, and the strip needs
	// the configured secret names by then.
	const userCfg = loadUserConfig();
	const projectCfg = loadProjectConfig(process.cwd(), project !== null);
	const merged = mergeConfigs(userCfg, projectCfg);
	// a profile's own effort levels reach the registry's lookup before the
	// picker, `/model <profile> <level>` or a resumed session reads them
	applyEffortDeclarations(merged);
	// 0.40.6: /settings names each value's layer from these
	settingsLayers.user = userCfg;
	settingsLayers.project = projectCfg;
	settingsLayers.modelFlag = modelFlag;
	const secretEnvNames = secretEnvNamesOf(merged.models ?? {}, merged.webSearch);

	// SA-F1: set BEFORE the built-in layer loads. The subagent extension reads
	// it once, at load, to build the delegate schema and its executor's
	// snapshot; assigned after, it read an empty config (no `acceptance` or
	// `model` field, a configured check refused, `subagents.model` ignored,
	// project-layout children in the legacy sessions folder).
	// DT-1a: what a delegated task may NAME — the configured checks and the
	// model profiles — handed to the (in-process) subagent extension through
	// the environment. A model never supplies a command; it names a check.
	// 0.40.0: and the folder this process keeps its sessions in — a child
	// writes beside its parent, whatever directory it runs in. Through this
	// channel and not an exported KISO_SESSIONS_DIR: a variable in
	// process.env would reach every shell child, and a kiso started from a
	// shell tool would then write into this project's folder.
	process.env.KISO_DELEGATION_CONFIG_JSON = JSON.stringify({
		checks: merged.checks ?? {},
		evaluators: merged.evaluators ?? [],
		profiles: Object.keys(merged.models ?? {}),
		sessionsDir: sessionsDir(),
		// 0.49.0 C1: the profile a child runs on when its task names none
		...(merged.subagents?.model !== undefined ? { subagentsModel: merged.subagents.model } : {}),
	});

	// no variable named: the key stored for api.deepseek.com, by that provider's id; chatgpt: the ChatGPT sign-in; whatever model the chat runs on
	const web = webSearchFrom(merged.webSearch, process.env, () => storedApiKey("deepseek"), () => storedSignIn("chatgpt"));
	if (web.line !== undefined) {
		if (process.stdout.isTTY) bodyLog(web.line);
		else process.stderr.write(`${web.line}\n`);
	}
	const builtIn = await builtInLayer(user, proj, input !== undefined && process.stdin.isTTY ? askUi(input) : undefined, secretEnvNames, web.extension);
	setExtensionLists(builtIn, user, proj, [...builtIn, ...user, ...proj]);

	// merge round B — the config surface: user config + (trusted) project config,
	// resolved with flags > env > project > user > default. The CLI never
	// imports provider SDKs directly — the runtime's lazy provider
	// resolution owns them (a config profile only ever NAMES an env var for
	// its key; the key itself never sits in a config file).
	setMergedConfig(merged);
	setConfigModels(merged.models ?? {});
	// CW-1 batch 2: the windows endpoints stated by refusing — read before the
	// first window is asked for (the unknown-window notice below).
	useLearnedWindows();
	// 0.40.7: the merge directories a killed kiso left in the temp dir —
	// once per process, never this process's own (temp-sweep.ts)
	if (!tempSwept) {
		tempSwept = true;
		sweepStaleMergeDirs();
	}

	const resolved = resolveModel(modelFlag, merged);
	// AFTER the model resolves: the window a PROFILE states is about that
	// profile's model, so it cannot be read before we know which profile is
	// selected. Reading it a line too early is how the compaction threshold
	// ended up frozen at the wrong model's value (CTX-1).
	setConfiguredWindow(resolveContextWindow(merged, resolved?.profile));
	const model = resolved === null ? "faux" : resolved.profile.model;
	if (resolved === null) {
		// the last sweep (owner, 2026-10-06): on a dock this line was written
		// into the frame and painted over at once — the opening's MODEL row
		// says it instead (opening.ts). A pipe, and -p, keep it.
		if (!dock.active) {
			console.log(
				"[faux mode — set ANTHROPIC_API_KEY or OPENAI_API_KEY, or configure models in ~/.kiso/config.json]\n",
			);
		}
		setCurrentFaux(true);
		setCurrentModelName("faux");
		setCurrentProfileName(null);
	} else {
		setCurrentFaux(false);
		setCurrentModelName(resolved.name);
		setCurrentProfileName(resolved.name);
	}
	setAgentModel(model, resolved?.profile.baseUrl); // v2b: the status bar shows it; OR-1: the endpoint rides along
	// ADR-0055 Amendment 2: the row says `ctx ?` for an unstated window, but
	// the tiers still need a number and assume the fallback — say so, once,
	// at build.
	if (!unknownWindowNoticed && knownContextWindow() === null) {
		unknownWindowNoticed = true;
		console.error(unknownWindowNotice(model));
	}

	// W21: the extensions array is built ONCE per agent and shared with
	// the runtime by reference — the don't-ask-again writer pushes the
	// generated extension into it so a first-time rule joins the chain
	// at the NEXT run (the run's policies are fixed at its start; run.ts
	// re-reads the config's extensions array per run).
	// LT-2: the loop breaker at the chain HEAD — it speaks first when it speaks,
	// so `decidedBy` names it; a deny there beats every tier, bypass included.
	// 0.40.0: the read-only shell allow sits after the tiers — an allow from
	// it outranks a tier's ask and names itself in decidedBy.
	// 0.40.0: a saved allow never carries a write into .git/ or .kiso/, nor
	// a destructive shell command; 0.46.2: nor a command across the remote
	// boundary (remote-boundary.ts).
	const workspaceRoot = (): string => codingToolOptions().workspaceRoot;
	// the Work's added folders, read per decision (ADR-0058 Amendment 19); #31: a write outside them and the workspace always asks
	const added = (): readonly string[] => (sessionId === undefined ? [] : readEnvironment(activeStoreDir, sessionId).added);
	const neverInherited = (call: PolicyCall): boolean => neverInheritedCall(call, workspaceRoot(), added());
	setNeverInherited(neverInherited);
	// 0.40.0: the catastrophe floor, at the chain's HEAD — a deny there
	// names itself in decidedBy and outranks every tier, bypass included.
	// Read per agent, so /reload picks up an edited user config.
	const userConfig = loadUserConfig();
	setFloorOn(userConfig?.floor !== "off");
	// kiso never serves its own credential store to a model: the file tools
	// refuse it through codingToolOptions, and this member denies a shell
	// line naming it — at the HEAD with the floor, in every mode, and NOT
	// switched off with it (`floor: "off"` lowers the catastrophe floor,
	// never this).
	setUserProtectedPaths(userConfig?.protectedPaths);
	const extensions = [
		protectedShellExtension({ files: protectedFiles, workspaceRoot, env: () => ({ home: homedir(), kisoHome: kisoHome() }) }),
		floorExtension(() => floorOn, workspaceRoot, undefined, added),
		breakerExtension(),
		...modeExtensions(workspaceRoot, undefined, added, (call) => isNoteWrite(call, kisoHome(), workspaceRoot())), // ADR-0065 Amendment 3: saving a memory note does not ask
		readOnlyShellExtension(codingToolOptions),
		...loadedExtensions.map((e) => guardSavedAllow(e, neverInherited)),
	];
	setCurrentAgentExtensions(extensions);

	const idleFromEnv = streamIdleFromEnv(); // read once: a narrowed const, not a call per spread
	const retriesFromEnv = maxRetriesFromEnv();
	const firstEventEnv = firstEventFromEnv();
	const deadlineEnv = firstEventFromEnv("KISO_FIRST_OUTPUT_DEADLINE_MS");
	const definition: AgentDefinition = {
		model,
		store,
		// ADR-0062 Amendment 1: the terminal has no sessions tools; a Work it opens follows it (the mark is cleared once the
		// Work's lock is held, with a recorded revision)
		sessionsTools: false,
		// finding 64: a session started without a person at a terminal (-p, a piped line, a subagent child) is saved and resumable by
		// id but not listed; a person's line in an interactive terminal clears that
		attended: process.stdin.isTTY === true && !isPrintRun() && !delegatedChild(),
		// 0.40.0: a NEW session records where it started; the picker scopes by
		// it. The profile name is recorded only when the model came from a
		// config profile — a direct provider/model or an env key names none.
		workspace: workspaceRoot(),
		...(resolved !== null && merged.models?.[resolved.name] === resolved.profile ? { profileName: resolved.name } : {}),
		// B1: a NEW session of a config profile starts at the effort last
		// picked for it (the picker's fallback applied); the runtime reads it
		// for a new session only — a resumed one keeps its own
		...(() => {
			// 0.49.0 C1: a delegated child on its conversation's profile runs at
			// the conversation's effort, not at the one remembered for the profile
			const inherited = childReasoning();
			if (inherited !== null) return { reasoning: inherited };
			if (resolved === null || merged.models?.[resolved.name] !== resolved.profile) return {};
			const effort = startingEffort(resolved.profile, preferences().effort?.[resolved.name]);
			return effort === null ? {} : { reasoning: { thinking: "default", effort } as ReasoningSetting };
		})(),
		// Area 5: the coding tools are bound to the workspace — every path
		// they touch is canonicalized inside cwd, escapes are refused.
		tools: [...createCodingTools(codingToolOptions())], // DC-49 — the options live in state.ts, shared with the `!` command's runner
		toolRules: CODING_TOOL_RULES, // R1: the product's rows, in the runtime's table
		// ADR-0063 M1: the session's own history, searchable and re-readable after any compaction (the web sets it too)
		recall: true,
		// Modes: the five tiers ride the E1 policy chain (mode:<tier>
		// extensions, current tier first) — the old static PERMISSION_POLICY
		// is gone, its semantics live in the "default" tier. The banner
		// still counts loadedExtensions only — the modes are in-process,
		// never a file extension.
		systemPrompt: (() => {
			// ADR-0065 Amendment 1: the save rule, where this process can write a note (never a delegated child)
			const sp = composeSystemPrompt(process.cwd(), protectedFiles(), kisoHome(), !delegatedChild());
			const extra = modeSystemPrompt();
			return extra === undefined ? sp : `${sp}\n\n${extra}`;
		})(),
		// ADR-0055 (A1b, Amendment 4): compaction is ON by default and runs
		// INSIDE a run, at one point drawn from the model's window (CTX-1: the
		// binding step moves the window with /model and /resume) and from the
		// person's choice, read at each request (/autocompact, kiso web).
		contextPolicy: {
			tiers: {
				windowTokens: contextWindowTokens(),
				compactAt,
				// ADR-0055 Amendment 2: a discarded checkpoint says so, in sizes only.
				onDiscard: (d) => body.notice(compactionDiscardedNotice(d)),
				// the compaction round (owner, 2026-10-06): a summary inside a run
				// is drawn while it runs — the running row reads it
				onSummary: onInRunSummary,
				// ADR-0055 Amendment 2 (decision 3): only a window someone stated
				// arms the overflow belt — read from the LIVE binding, so it moves
				// with /model and /resume; the fallback reads as null.
				statedWindow: () => knownContextWindow(),
				// CW-1 batch 2: an endpoint's refusal stated its cap. The tiers
				// took it already; kept, it is where the next session starts, and
				// the status row's denominator moves with it. Said once per new
				// figure — a refusal at a cap already kept says nothing.
				onWindowLearned: (w) => {
					if (recordLearnedWindow(w.model, w.baseUrl, w.tokens)) body.notice(windowLearnedNotice(w.model, providerHost(w.baseUrl) ?? "", w.tokens));
				},
			},
		},
		// R3e (owner ruling, 2026-08-28): NO turn limit on an interactive
		// session. This was `maxTurns: 20`, hardcoded on 2026-08-03 with no
		// stated reason and no way to change it — and it was the thing that
		// stopped a real 43-call session dead, mid-task, in silence. The
		// field survives for the callers that want a bound (subagents, the
		// SDK, `kiso run`); the interactive front door does not set one.
		// Modes: the five tiers join at the CHAIN HEAD, before the user/
		// project extensions (the deny>allow>ask composition keeps a user
		// deny winning over any mode tier — bypass included).
		// ADR-0058 3d (D6): a background child's budget, its only bound.
		...(childTurnBudget !== undefined ? { maxTurns: childTurnBudget } : {}),
		extensions,
		...(resolved !== null
			? {
					provider: resolved.profile.kind,
					// Astra F1 (P0): the wire config is built in ONE place
					// (auth/adapter-options.ts) — credential shape, the ALWAYS
					// EXPLICIT endpoint, the session's cache key and the
					// profile's caching flag. This site and the `/model` site
					// were the same spread written twice.
					...adapterOptionsFor(
						resolved.profile,
						resolved.oauthProviderId !== undefined
							? { type: "oauth", providerId: resolved.oauthProviderId }
							: { type: "api-key", apiKey: resolved.apiKey ?? "none" },
						sessionId,
					),
					// LT-1: the profile's stream watchdog bound, if it states one.
					// NOT an adapter option — an agent-definition field the
					// runtime reads — so it stays here rather than moving into
					// adapterOptionsFor.
					...(resolved.profile.streamIdleMs !== undefined ? { streamIdleMs: resolved.profile.streamIdleMs } : {}),
					...(resolved.profile.firstEventIdleMs !== undefined ? { firstEventIdleMs: resolved.profile.firstEventIdleMs } : {}),
				}
			: // E area: the demo script goes on at its durable position, which
				// loads the log in a store of its own: for the demo model only (#58).
				{ adapter: createFauxProvider(readFauxScript().slice(sessionId === undefined ? 0 : fauxSkip(sessionId))) }),
		// LT-1: KISO_STREAM_IDLE_MS (the test rigs' knob) beats the profile —
		// the last spread wins, which is why it sits after the profile's.
		...(idleFromEnv !== undefined ? { streamIdleMs: idleFromEnv } : {}),
		...(retriesFromEnv !== undefined ? { maxRetries: retriesFromEnv } : {}),
		...(firstEventEnv !== undefined ? { firstEventIdleMs: firstEventEnv } : {}),
		...(deadlineEnv !== undefined ? { firstOutputDeadlineMs: deadlineEnv } : {}),
		// ADR-0005 Amendment 2: the kernel announces each retry before its
		// wait; the running row shows it. Composed with every extension's
		// hooks by the runtime — an extension observing retries too is heard.
		// the running row says the model is being waited for, and for how long
		onWait: (w) => setWaitShown(w),
		// the model sent nothing, twice: a person at the terminal chooses what happens next (the runtime holds only attended runs)
		holdOnStall: true,
		hooks: {
			onRetry: async (info) => {
				setRetryShown({ attempt: info.attempt, maxRetries: info.maxRetries, code: info.code, until: Date.now() + info.delayMs });
			},
		},
	};
	return createAgent(definition);
}

/** 0.49.0 C1: the effort the subagent extension hands a child running on its
 *  conversation's profile (KISO_CHILD_REASONING). Read only in a child — a
 *  top-level kiso ignores a stray variable — and only in its known shape. */
function childReasoning(): ReasoningSetting | null {
	if (!delegatedChild()) return null;
	const raw = process.env.KISO_CHILD_REASONING;
	if (raw === undefined || raw === "") return null;
	try {
		const r = JSON.parse(raw) as { thinking?: unknown; effort?: unknown };
		return typeof r.thinking === "string" && typeof r.effort === "string" ? ({ thinking: r.thinking, effort: r.effort } as ReasoningSetting) : null;
	} catch {
		return null;
	}
}
