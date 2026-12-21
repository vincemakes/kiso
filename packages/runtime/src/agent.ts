/**
 * AgentRuntime + createAgent — the high-level entry point (Phase C).
 *
 *   const agent = createAgent({ model, systemPrompt, tools, store,
 *                              permissionPolicy, provider });
 *   const session = await agent.session({ id: "demo" });
 *   for await (const event of session.run("Inspect this repository")) { }
 *
 * The runtime is provider-agnostic: an adapter may be injected directly, or
 * a provider name triggers a lazy import of the matching @kiso provider
 * package (optional peers — an unused provider costs nothing). The kernel
 * itself stays dependency-free; the SDKs live in the provider packages.
 */

import { resolveContinuationScope } from "./provider/manifest.js";
import { assessProfileDrift, buildProfile, profilePath, readProfile, writeProfile } from "./profile.js";
import { EventLog, ToolRegistry, type Adapter, type Event, type HookHost, type KisoExtension, type PermissionDecision, type Tool } from "@vincemakes/kiso-core";
import { recallTool } from "./recall.js";
import { AgentSession, onSessionRunSettled, sessionHasActiveRun, type SessionConfig } from "./session.js";
import { onSessionClose, type SessionStore } from "./store.js";
import { snapshotCheckpointSections } from "./summarize.js";

export interface PermissionRule {
	readonly tool: string;
	readonly action: "allow" | "deny" | "defer";
}

export interface PermissionPolicy {
	/** First matching rule wins. */
	readonly rules: readonly PermissionRule[];
	/** Default for tools without a rule — deny is the safe default. */
	readonly default?: "allow" | "deny" | "defer";
}

export interface AgentDefinition {
	readonly model: string;
	readonly systemPrompt?: string;
	/** 0.40.0: the root a NEW session starts in, recorded once in its
	 *  profile (revision 1) — the resume picker scopes by it. Never read
	 *  for an existing session: where it started is history. */
	readonly workspace?: string;
	/** 0.40.0: the config profile that named this binding, recorded per
	 *  revision for display. Never part of drift. */
	readonly profileName?: string;
	/** B1: a NEW session's initial reasoning (the CLI passes the effort last
	 *  picked for the profile). Recorded in the session's first profile
	 *  revision; never read for a session that has a recorded profile — its
	 *  own wins, and a changed binding resets to defaults as before.
	 *  `setModelBinding` stays the one way to change a live binding. */
	readonly reasoning?: import("./provider/metadata.js").ReasoningSetting;
	/** `Tool<any>` like the registry: typed tools register without casts. */
	readonly tools: readonly Tool<any>[];
	readonly store: SessionStore;
	readonly permissionPolicy?: PermissionPolicy;
	/** Raw loop hooks (observers, custom permission logic). With `permissionPolicy` set too, `onPreTool` and the policy both
	 *  answer and the more restrictive answer stands (deny, then defer, then allow): the hook narrows the policy, never widens it. */
	readonly hooks?: HookHost;
	/** Direct adapter injection (tests, faux, custom providers). */
	readonly adapter?: Adapter;
	/** The adapter off-trajectory requests (session.title, session.sideQuery) go through. A host that wraps `adapter`
	 *  (facts injected, views rewritten, tokens counted) passes the unwrapped one here so a title never meets the wrapper.
	 *  Absent: those requests use `adapter`, as before. */
	readonly sideAdapter?: Adapter;
	/** ADR-0062 Amendment 1: whether THIS host's tool table has the sessions tools. A Work follows the host that opens it:
	 *  once its first event is written (so its lock is held) the sidecar's mark is set or cleared to match, and if the tool
	 *  table differs from the recorded one the next profile revision records it. A refused open writes nothing. Absent: the
	 *  host does not say (an SDK caller), and the mark and the revisions are left alone. */
	readonly sessionsTools?: boolean;
	/** Finding 64: whether a person is at this host (`kiso -p`, a piped line and a subagent child say false; an interactive terminal and
	 *  kiso web say true). A new session started with false is saved but not listed; a person's line clears that. Absent: nothing is marked. */
	readonly attended?: boolean;
	/** ADR-0063 M1: register the `recall` tool, which searches and re-reads the calling session's own log. Registered once,
	 *  with the static tools, so its spec is in every session's tool table from the first request and fixed for the
	 *  session's life. The coding hosts (terminal and web) turn it on; absent or false, no tool and no byte changes. */
	readonly recall?: boolean;
	/** Lazy provider: "anthropic" | "openai-compat" | "openai-responses"
	 *  (imports the peer package). */
	readonly provider?: "anthropic" | "openai-compat" | "openai-responses";
	readonly apiKey?: string;
	readonly baseUrl?: string;
	/** OR-1: the Responses adapter's ChatGPT target — a thunk that yields
	 *  a FRESH token per request (the CLI's calls the credential store's
	 *  refresh). Its presence is what selects that target; `apiKey`
	 *  selects the first-party one. Ignored by the other providers. */
	readonly oauth?: () => Promise<{ readonly access: string; readonly accountId: string }>;
	/** OR-1: the ChatGPT backend's prefix-cache key — the session id, so
	 *  one session's requests share a cache lane. */
	readonly promptCacheKey?: string;
	/** PH-1c.1: opt-in Anthropic prompt caching (cache_control
	 *  breakpoints) — OFF by default; the openai-compat path ignores it
	 *  (that dialect's caching is server-automatic). Type-only additive. */
	readonly promptCaching?: boolean;
	/** Headers the endpoint needs on every request (a gateway's session
	 *  header, say), passed to whichever provider builds the adapter.
	 *  Never a credential — that is `apiKey` / `oauth`. Type-only additive. */
	readonly headers?: Readonly<Record<string, string>>;
	readonly maxTurns?: number;
	readonly maxTokens?: number;
	readonly temperature?: number;
	/** The session context policy (the in-run tiers, the checkpoint sections). */
	readonly contextPolicy?: import("./session.js").ContextPolicy;
	readonly maxRetries?: number;
	/** LT-1: the stream watchdog — milliseconds between adapter events
	 *  before the request is aborted and retried (default 120 s; 0 off).
	 *  Type-only additive; read by the runtime's idle guard. */
	readonly streamIdleMs?: number;
	/** The bound (ms) before an attempt's FIRST model output — no thinking,
	 *  text or tool call yet — apart from streamIdleMs, which keeps watching a
	 *  stream that has started (default 120 s). */
	readonly firstEventIdleMs?: number;
	/** The deadline (ms) of an attempt's first model output, which transport
	 *  keep-alives do not extend (default 10 minutes; never under
	 *  firstEventIdleMs). An attempt that reaches it is not resent by itself. */
	readonly firstOutputDeadlineMs?: number;
	/** The host can ask the person: when the model sends nothing on a turn
	 *  twice in a row, or once says nothing to the deadline, the run is HELD before its next attempt (the wait's
	 *  phase "held") until `session.answerStall()` or a stop, instead of
	 *  ending the turn. Ignored when `attended` is false. */
	readonly holdOnStall?: boolean;
	/** Live, never logged: told when a request for the model's next response
	 *  goes out, when the model first says something, when an attempt fails
	 *  (the clock keeps running into the retry) and when the wait is over.
	 *  For a status line that must tell waiting from stuck. */
	readonly onWait?: (wait: import("./request-wait.js").RequestWait) => void;
	/** R1 (2026-09-23): the tool table's vocabulary rows — the product's
	 *  routing policy, one line per tool NAME, injected only while that tool
	 *  is active. Absent = no vocabulary lines (the fixed directives and the
	 *  tools' own snippets still compose). Type-only additive; never part of
	 *  the profile digest. */
	readonly toolRules?: ReadonlyArray<{ readonly tool: string; readonly line: string }>;
	/** 0.42.0: "off" withholds the generated "Tool use:" block entirely —
	 *  no fixed directives, no snippets, no guidelines — so the system
	 *  prompt is exactly the configured text (a host matching another
	 *  system byte for byte). The tool schemas still ride the request.
	 *  Default "on". Type-only additive; never part of the profile digest. */
	readonly toolTable?: "on" | "off";
	/** E1: loaded extensions — their tools merge into the registry (a name
	 *  collision with a built-in is a loud startup error), their hooks
	 *  compose after the agent's own (the existing come first), their approvals join the
	 *  loop's policy chain. */
	readonly extensions?: readonly KisoExtension[];
}

/** First-party (`./internal`, never the root): how many sessions the agent holds for recall's live-log read. A test probe. */
let liveSessionCount: (agent: AgentRuntime) => number;
export function agentLiveSessionCount(agent: AgentRuntime): number {
	return liveSessionCount(agent);
}

/** The agent's step when its store closes a session (set by the class's static block: it is private). */
let retireSession: (agent: AgentRuntime, sessionId: string) => void;
/** Removes the close listener of an agent the host dropped without `close()`. */
const forgetCollected = new FinalizationRegistry<() => void>((unsubscribe) => unsubscribe());

/** Hear the store's session closes for one agent. A store outlives its agents, and a host may drop an agent without
 *  `close()` (the web builds one per Work open and per rebuild on one shared store, and never closes them: `close()` closes
 *  the whole store). So the listener holds the agent only through a WeakRef: the store never reaches an agent, its registry
 *  or its sessions, and the listener goes once the agent is collected. The returned function removes it at once (`close()`). */
function hearCloses(store: SessionStore, agent: AgentRuntime): () => void {
	const ref = new WeakRef(agent);
	const unsubscribe = onSessionClose(store, (id) => {
		const live = ref.deref();
		if (live === undefined) unsubscribe();
		else retireSession(live, id);
	});
	forgetCollected.register(agent, unsubscribe, unsubscribe);
	return () => {
		forgetCollected.unregister(unsubscribe);
		unsubscribe();
	};
}

/** @deprecated the canonical name is `Agent` (root export, 1.1.0); this alias is removed in the next major. */
export class AgentRuntime {
	readonly #definition: AgentDefinition;
	/** 0.51.0: the context policy sessions receive — `checkpointSections` validated and copied at construction (a host that mutates its array afterwards changes nothing); every other field stays the host's own reference, as before. */
	readonly #contextPolicy: import("./session.js").ContextPolicy | undefined;
	readonly #registry: ToolRegistry;
	/** M1: the latest session opened under each id, for `recall` to read its log while it is open here. 0.60: an entry
	 *  leaves when its session is closed (`store.close(id)`, or `close()` here) and no run of it is in flight; a close that
	 *  lands during a run takes the entry out when that run settles. Before, every session an agent opened stayed. */
	readonly #liveSessions = new Map<string, AgentSession>();
	/** Sessions closed while a run of theirs was in flight: their entry leaves when that run settles. */
	readonly #closedWhileRunning = new WeakSet<AgentSession>();
	/** Removes this agent's close listener from the store; `close()` calls it. */
	#stopHearingCloses: (() => void) | undefined;
	static {
		liveSessionCount = (agent) => agent.#liveSessions.size;
		retireSession = (agent, sessionId) => agent.#retire(sessionId);
	}
	readonly #adapterPromise: Promise<Adapter>;

	constructor(definition: AgentDefinition) {
		this.#definition = definition;
		const sections = snapshotCheckpointSections(definition.contextPolicy?.checkpointSections);
		this.#contextPolicy = sections === undefined || definition.contextPolicy === undefined ? definition.contextPolicy : { ...definition.contextPolicy, checkpointSections: sections };
		this.#registry = new ToolRegistry();
		for (const tool of definition.tools) this.#registry.register(tool);
		// ADR-0063 M1: the session's own log, read live at each call (a name collision with a host tool throws here)
		if (definition.recall === true) {
			const live = (id: string): readonly Event[] | undefined => this.#liveSessions.get(id)?.log.all;
			this.#registry.register(recallTool((id) => (id === undefined ? undefined : live(id))));
			this.#stopHearingCloses = hearCloses(definition.store, this);
		}
		// E1: extension tools join the registry — a collision with a built-in
		// name throws here, at agent creation: a loud startup failure.
		for (const ext of definition.extensions ?? []) {
			// CX-1 F7a (audit F7): extension tools are reached ONLY through
			// their live source — never frozen into static entries that would
			// win every lookup and mask a background refresh (the MCP bridge
			// replacing its cached definitions). The loud startup collision
			// stays: a startup tool sharing a built-in's name (or an earlier
			// extension's) throws here, at agent creation.
			for (const tool of ext.tools ?? []) {
				if (this.#registry.has(tool.name)) throw new Error(`Tool already registered: ${tool.name} (extension ${ext.name})`);
			}
			this.#registry.registerLive(() => ext.tools ?? [], ext.name);
		}
		this.#adapterPromise = resolveAdapter(definition);
	}

	/** The ids alone, from the directory — no log is read (store.ids). */
	sessionIds(): string[] {
		return this.#definition.store.ids();
	}

	/** Session metadata for listings (`kiso sessions`). */
	sessions() {
		return this.#definition.store.list();
	}

	/** Release every held fd and writer lock (E group: the CLI closes on exit). A Promise since 2026-11-25: it waits for the appends
	 *  in flight and their syncs; await it before exiting or removing a session's files. */
	close(): Promise<void> {
		this.#stopHearingCloses?.();
		this.#stopHearingCloses = undefined;
		for (const id of [...this.#liveSessions.keys()]) this.#retire(id);
		return this.#definition.store.closeAll();
	}

	/** A session was closed: drop its live entry now, or, while a run of it is in flight, when that run settles. */
	#retire(id: string): void {
		const session = this.#liveSessions.get(id);
		if (session === undefined) return;
		if (sessionHasActiveRun(session)) this.#closedWhileRunning.add(session);
		else this.#liveSessions.delete(id);
	}

	/** Load an existing session from disk, or create a fresh one.
	 *
	 *  `acceptDrift` is accepted and INERT — the CLI's historical
	 *  `--accept-drift`, kept so the flag keeps parsing. Since the owner's
	 *  ruling of 2026-09-21 a changed binding never needs an
	 *  acknowledgement: the current configuration wins and is recorded. */
	async session(options: { id: string; acceptDrift?: boolean }): Promise<AgentSession> {
		const store = this.#definition.store;
		const records = store.load(options.id);
		const log = new EventLog(records.map((r) => r.event));
		const adapter = await this.#adapterPromise;
		const startupScope = resolveContinuationScope(this.#definition.provider, this.#definition.model, this.#definition.baseUrl);
		// ── XP-1: the durable execution profile, FAIL-CLOSED ─────────────
		const meta = readProfile(store.root, options.id);
		if (meta.kind === "corrupt") {
			throw new Error(
				`the session profile ${profilePath(store.root, options.id)} is unreadable (${meta.error}) — BLOCKED: restore the file, or re-create the session; a corrupt profile is never silently rebuilt under today's defaults`,
			);
		}
		const hasEnvelope = log.all.some((e) => e.type === "stop" && (e as { continuation?: unknown }).continuation !== undefined);
		if (meta.kind === "absent" && hasEnvelope) {
			throw new Error(
				`the session log carries scoped continuation envelopes but ${profilePath(store.root, options.id)} is missing — BLOCKED: an XP-era session without its profile is an integrity failure, never a legacy session`,
			);
		}
		// The CURRENT candidate — what THIS process would run.
		const candidate = buildProfile({
			revision: 0,
			modelId: this.#definition.model,
			provider: startupScope ?? null,
			profileName: this.#definition.profileName ?? null,
			workspace: this.#definition.workspace ?? null,
			...(this.#definition.systemPrompt !== undefined ? { systemPrompt: this.#definition.systemPrompt } : {}),
			registry: this.#registry,
		});
		let restored: { model: string; reasoning: import("./provider/metadata.js").ReasoningSetting; scope: typeof startupScope } | null = null;
		let profilePending = false;
		let newSession: { readonly workspace: string | null } | null = null;
		let driftAcknowledgement: DriftAcknowledgement | null = null;
		let pendingProfile: (() => void) | null = null;
		if (meta.kind === "ok") {
			const drift = assessProfileDrift(meta.profile, {
				provider: startupScope ?? null,
				modelId: this.#definition.model,
				systemPromptDigest: candidate.systemPromptDigest,
				tools: candidate.tools,
			});
			if (drift.kind === "material") {
				// 0.40.1 (the owner's ruling of 2026-09-21): a DIFFERENT BINDING
				// never blocks. A person may simply have switched models, so the
				// CURRENT configuration wins — DURABLY, as the next revision —
				// and the session says so. It used to refuse without an explicit
				// `acceptDrift`, which turned "I moved to another provider"
				// into an error the resume could not pass at all.
				//
				// Nothing provider-specific crosses the change: every adapter
				// withholds foreign reasoning/continuation (MG-1 A5), so a new
				// binding loses cache state, never correctness. The reasoning
				// resets to defaults (owner-ruled: the recorded effort was a
				// choice for the model that no longer answers) — and the session
				// says so through `driftAcknowledgement`. The field's NAME is
				// history: nothing is acknowledged any more, the change is
				// recorded and stated.
				driftAcknowledgement = { reasons: drift.reasons, reasoningReset: meta.profile.reasoning };
				// ADR-0067 (9.6): opening a session writes nothing. The revision is handed to the session, which writes it at its first
				// write, under its owner's lock; a newer revision written before then (a model switch) supersedes it
				const revision = meta.profile.revision + 1;
				const workspace = meta.profile.workspace;
				pendingProfile = () => writeProfile(store.root, options.id, {
					...buildProfile({
						revision,
						modelId: this.#definition.model,
						provider: startupScope ?? null,
						profileName: this.#definition.profileName ?? null,
						// history: where the session started is not where the
						// acknowledging process happens to be
						workspace,
						...(this.#definition.systemPrompt !== undefined ? { systemPrompt: this.#definition.systemPrompt } : {}),
						registry: this.#registry,
					}),
				});
			} else {
				// RESTORE — the recorded profile wins over the process default
				// (the truthfulness core: the row and the request agree).
				const scope = meta.profile.provider === null ? undefined : meta.profile.provider;
				restored = { model: meta.profile.modelId, reasoning: meta.profile.reasoning, scope };
			}
		} else if (log.all.length === 0) {
			// a NEW session. DC-60: nothing of it reaches the disk before its
			// first durable event — revision 1 (with the workspace it opened in)
			// lands WITH that event, still before it (session.ts persist).
			newSession = { workspace: candidate.workspace };
		} else {
			// legacy (pre-XP log, no sidecar): generation absence is not
			// drift — restore under current configuration; revision 1 lands
			// at the next explicit selection or first request.
			profilePending = true;
		}
		const config: SessionConfig = {
			model: restored?.model ?? this.#definition.model,
			...(this.#definition.provider !== undefined ? { provider: this.#definition.provider } : {}),
			// OR-1: the endpoint rides with the provider — the cost path and
			// the window lookup key on (model, endpoint), never on the id alone.
			...(this.#definition.baseUrl !== undefined ? { baseUrl: this.#definition.baseUrl } : {}),
			...((restored !== null ? restored.scope : startupScope) !== undefined
				? { continuationScope: (restored !== null ? restored.scope : startupScope)! }
				: {}),
			...(restored !== null
				? { reasoning: restored.reasoning }
				: newSession !== null && this.#definition.reasoning !== undefined
					? { reasoning: this.#definition.reasoning }
					: {}),
			...(profilePending ? { profilePending: true } : {}),
			...(pendingProfile !== null ? { pendingProfile } : {}),
			...(newSession !== null ? { newSession } : {}),
			...(this.#definition.profileName !== undefined ? { profileName: this.#definition.profileName } : {}),
			...(driftAcknowledgement !== null ? { driftAcknowledgement } : {}),
			...(this.#definition.systemPrompt !== undefined ? { systemPrompt: this.#definition.systemPrompt } : {}),
			registry: this.#registry,
			...(this.#definition.permissionPolicy !== undefined || this.#definition.hooks !== undefined
				? {
						hooks: this.#definition.permissionPolicy === undefined ? { ...this.#definition.hooks } : policyHooks(this.#definition.permissionPolicy, this.#definition.hooks),
					}
				: {}),
			...(this.#definition.maxTurns !== undefined ? { maxTurns: this.#definition.maxTurns } : {}),
			...(this.#definition.maxTokens !== undefined ? { maxTokens: this.#definition.maxTokens } : {}),
			...(this.#definition.temperature !== undefined ? { temperature: this.#definition.temperature } : {}),
			...(this.#contextPolicy !== undefined ? { contextPolicy: this.#contextPolicy } : {}),
			...(this.#definition.maxRetries !== undefined ? { maxRetries: this.#definition.maxRetries } : {}),
			...(this.#definition.streamIdleMs !== undefined ? { streamIdleMs: this.#definition.streamIdleMs } : {}),
			...(this.#definition.onWait !== undefined ? { onWait: this.#definition.onWait } : {}),
			...(this.#definition.firstEventIdleMs !== undefined ? { firstEventIdleMs: this.#definition.firstEventIdleMs } : {}),
			...(this.#definition.firstOutputDeadlineMs !== undefined ? { firstOutputDeadlineMs: this.#definition.firstOutputDeadlineMs } : {}),
			...(this.#definition.holdOnStall !== undefined ? { holdOnStall: this.#definition.holdOnStall } : {}),
			...(this.#definition.toolRules !== undefined ? { toolRules: this.#definition.toolRules } : {}),
			...(this.#definition.toolTable !== undefined ? { toolTable: this.#definition.toolTable } : {}),
			...(this.#definition.extensions !== undefined ? { extensions: this.#definition.extensions } : {}),
			...(this.#definition.attended !== undefined ? { attended: this.#definition.attended } : {}),
			...(this.#definition.sessionsTools !== undefined ? { followHost: { sessionsTools: this.#definition.sessionsTools } } : {}),
		};
		// 0.40.0: the last bill's time rides the RECORD, not the event.
		let lastUsageAt: number | undefined;
		for (let i = records.length - 1; i >= 0; i--) {
			const e = records[i]!.event;
			if (e.type === "usage" && e.known) {
				lastUsageAt = records[i]!.ts;
				break;
			}
		}
		const session = new AgentSession(options.id, log, store, adapter, config, lastUsageAt);
		session.setSideAdapter(this.#definition.sideAdapter);
		if (this.#definition.recall !== undefined && this.#definition.recall !== false) {
			this.#liveSessions.set(options.id, session);
			onSessionRunSettled(session, () => {
				if (this.#closedWhileRunning.has(session) && this.#liveSessions.get(options.id) === session) this.#liveSessions.delete(options.id);
			});
		}
		return session;
	}
}

/** 0.40.0 — what an acknowledged drift replaced: the reasons it was
 *  material, and the reasoning setting the acknowledgement reset. */
export interface DriftAcknowledgement {
	readonly reasons: readonly string[];
	readonly reasoningReset: import("./provider/metadata.js").ReasoningSetting;
}

/** The one-liner the README promises. */
export function createAgent(definition: AgentDefinition): AgentRuntime {
	return new AgentRuntime(definition);
}

/**
 * Wire a PermissionPolicy into the loop's onPreTool hook, beside the
 * definition's own hooks.
 *
 * Finding #51: the policy's hook used to REPLACE the definition's
 * `onPreTool`, so a host that set both had its own deny never asked,
 * silently, and the tool ran whenever the policy allowed it. Both answer
 * now, the definition's first, and the more restrictive answer stands:
 * deny, then defer, then allow. A hook can narrow what the policy allows;
 * it cannot widen it. (Extension hooks still compose after this one, first
 * decisive answer wins: `composeHooks`.)
 */
function policyHooks(policy: PermissionPolicy, own: HookHost | undefined): HookHost {
	const byPolicy = (name: string): PermissionDecision => {
		for (const rule of policy.rules) {
			if (rule.tool === name) {
				return rule.action === "allow"
					? { action: "allow" }
					: rule.action === "deny"
						? { action: "deny", reason: `denied by policy rule for ${name}` }
						: { action: "defer" };
			}
		}
		switch (policy.default ?? "deny") {
			case "allow":
				return { action: "allow" };
			case "defer":
				return { action: "defer" };
			default:
				return { action: "deny", reason: `no policy rule for ${name} (default deny)` };
		}
	};
	const ownPreTool = own?.onPreTool;
	return {
		...own,
		onPreTool: async (call, ctx) => {
			if (ownPreTool === undefined) return byPolicy(call.name);
			const first = await ownPreTool(call, ctx);
			if (first.action === "deny") return first;
			const second = byPolicy(call.name);
			if (second.action === "deny") return second;
			return first.action === "defer" ? first : second;
		},
	};
}

/**
 * merge round B: the adapter factory the CLI uses for /model switches — the
 * same lazy provider resolution as createAgent's (the CLI never imports
 * provider SDKs directly; the runtime owns them here). Returns a NEW
 * adapter each call; the caller (session.setAdapter) decides when it
 * takes effect.
 */
export async function buildAdapter(
	provider: "anthropic" | "openai-compat" | "openai-responses",
	opts: {
		readonly apiKey?: string;
		readonly baseUrl?: string;
		readonly promptCaching?: boolean;
		readonly oauth?: () => Promise<{ readonly access: string; readonly accountId: string }>;
		readonly promptCacheKey?: string;
		readonly headers?: Readonly<Record<string, string>>;
	} = {},
): Promise<Adapter> {
	// resolveAdapter consumes only the provider-side fields of the
	// definition (credential, endpoint, caching, headers) — the rest is
	// irrelevant for a bare adapter build.
	return resolveAdapter({ provider, ...opts } as AgentDefinition);
}

async function resolveAdapter(definition: AgentDefinition): Promise<Adapter> {
	if (definition.adapter) return definition.adapter;
	switch (definition.provider) {
		// round 7: the runtime imports ONLY the provider package — its high-level
		// factory owns the SDK and builds the adapter from config. The SDKs
		// are private dependencies of the provider packages, so a nested
		// consumer install resolves them next to the provider, never through
		// a hoisted root that may not exist.
		case "anthropic": {
			const { createAnthropicProvider } = await import("@vincemakes/kiso-provider-anthropic");
			return createAnthropicProvider({
				...(definition.apiKey !== undefined ? { apiKey: definition.apiKey } : {}),
				...(definition.baseUrl !== undefined ? { baseUrl: definition.baseUrl } : {}),
				...(definition.promptCaching !== undefined ? { promptCaching: definition.promptCaching } : {}),
				...(definition.headers !== undefined ? { headers: definition.headers } : {}),
			});
		}
		case "openai-compat": {
			const { createOpenAICompatProvider } = await import("@vincemakes/kiso-provider-openai");
			// MG-1 (A5): the adapter's replay identity — the SAME resolution
			// the run's stamping scope uses, so emit and replay agree.
			const scope = resolveContinuationScope("openai-compat", "", definition.baseUrl);
			return createOpenAICompatProvider({
				...(definition.apiKey !== undefined ? { apiKey: definition.apiKey } : {}),
				...(definition.baseUrl !== undefined ? { baseUrl: definition.baseUrl } : {}),
				...(definition.headers !== undefined ? { headers: definition.headers } : {}),
				...(scope !== undefined
					? { scope: { providerId: scope.providerId, ...(scope.endpoint !== undefined ? { endpoint: scope.endpoint } : {}) } }
					: {}),
			});
		}
		case "openai-responses": {
			const { createOpenAIResponsesProvider } = await import("@vincemakes/kiso-provider-openai-responses");
			// MG-1 (A5): the adapter's replay identity is the SAME one the
			// run's stamping scope uses, so emit and replay agree — the
			// openai-compat case's rule, one dialect over.
			const scope = resolveContinuationScope("openai-responses", "", definition.baseUrl);
			// The adapter picks its TARGET from these options — an `oauth`
			// thunk is the ChatGPT backend, an `apiKey` is the first-party
			// API — so no separate switch exists to disagree with the
			// credential the CLI resolved.
			return createOpenAIResponsesProvider({
				...(scope !== undefined ? { scope: { providerId: scope.providerId } } : {}),
				...(definition.apiKey !== undefined ? { apiKey: definition.apiKey } : {}),
				...(definition.oauth !== undefined ? { oauth: definition.oauth } : {}),
				...(definition.baseUrl !== undefined ? { baseUrl: definition.baseUrl } : {}),
				...(definition.promptCacheKey !== undefined ? { promptCacheKey: definition.promptCacheKey } : {}),
				...(definition.headers !== undefined ? { headers: definition.headers } : {}),
			});
		}
		default:
			throw new Error("createAgent: pass an `adapter` or a `provider` (\"anthropic\" | \"openai-compat\" | \"openai-responses\")");
	}
}

