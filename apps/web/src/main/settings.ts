import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
	applyEffortDeclarations,
	contextWindowOf,
	demoScript,
	authForProfile,
	effortOptions,
	loadUserConfig,
	mergeConfigs,
	preferences,
	preferencesPath,
	profileAvailable,
	rememberEffort,
	setPreference,
	startingEffort,
	usePreferences,
	type KisoConfig,
	type ModelProfile,
} from "@vincemakes/kiso-code/config";
import { MODE_LABEL, OFFERED_MODES } from "@vincemakes/kiso-code/policy";
import { lookupInputModalities } from "@vincemakes/kiso-runtime/internal";
import type { CompactAt } from "@vincemakes/kiso-runtime";
import type { ModelChoice, PermissionMode } from "./agent.js";
import { fauxSkip } from "./faux.js";
import { LockedFile, without } from "./locked-file.js";
import { servedBy, storeKey } from "./login.js";
import type { Pr } from "./prs.js";
import { runModelOp, type ModelOp } from "./model-setup.js";
import type { ModelOpReply, SettingsPatch, SettingsReply } from "../shared/settings.js";

/**
 * The web app's settings over the terminal's configuration: the profiles in
 * `~/.kiso/config.json` and the sign-in in `~/.kiso/auth.json` are read through
 * the `./config` door, never copied, so one login serves both products. What
 * the web app keeps of its own is small (`desktop.json` in the kiso home, the name from when it was a desktop app, kept so the choices carry over):
 * the profile new Works run on and the permission tier. The effort a profile
 * starts at is the terminal's own remembered one (`preferences.json`).
 * Changes reach Works opened after them; the tier reaches every Work at once
 * (it is process-wide until a Work carries its own, in S5). A Work can carry
 * its own profile and effort too (the composer's model pill): the host
 * rebuilds that Work between runs, from the same log.
 */

interface Own {
	readonly lastFolder?: string;
	readonly profile?: string;
	/** the tier new Works start with */
	readonly mode?: string;
	/** a tier per Work (session id), for Works whose tier was set */
	readonly tiers?: Readonly<Record<string, string>>;
	/** a profile and an effort per Work, for Works whose model was switched in the composer */
	readonly works?: Readonly<Record<string, Work>>;
	/** where a forked Work came from: history, never authority (a fork is a peer of its parent) */
	readonly forks?: Readonly<Record<string, Fork>>;
	/** pinned Works, the latest pin first */
	readonly pins?: readonly string[];
	/** Works kept out of the list */
	readonly archived?: readonly string[];
	/** Works whose run ended while the person looked elsewhere, until they look at it */
	readonly unread?: readonly string[];
	/** the pull request each Work made or was linked to */
	readonly prs?: Readonly<Record<string, Pr>>;
	/** the pull requests a Work was linked to by hand or opened from the rail (the ones its log does not print), newest first */
	readonly prLinks?: Readonly<Record<string, readonly Pr[]>>;
	readonly recent?: readonly string[];
	/** the Settings switch for the check for a newer release: absent means on */
	readonly updateCheck?: boolean;
	/** the release whose pill the person closed */
	readonly updateHidden?: string;
	/** Works deleted here, as `key/id`, the latest first: never opened again, whatever asks (a tab still open, a poll) */
	readonly deleted?: readonly string[];
	readonly buriedAt?: Readonly<Record<string, number>>; // when each was deleted (ms): the startup sweep tells its sidecar from a later one
}

interface Work {
	readonly profile?: string;
	readonly effort?: string;
}

export interface Fork {
	readonly parent: string;
	/** the parent's title when it was forked (for the fork's notice and its first line) */
	readonly title: string;
	readonly atSeq: number;
	readonly at: number;
}

const MAX_RECENT = 10;
const SAFE_SESSION = /^[A-Za-z0-9._-]+$/;
/** What the model table (its route's row, else the release snapshot of the model's weights) says of reading pictures: true, false (its input modalities are listed without "image": evidence), or null (unknown). */
export const imagesOf = (modalities: readonly string[] | null | undefined): boolean | null => (modalities === null || modalities === undefined ? null : modalities.includes("image"));
const readsImages = (p: ModelProfile): boolean | null => imagesOf(lookupInputModalities(p.model, p.baseUrl));
const isTier = (value: unknown): value is PermissionMode => OFFERED_MODES.some((m) => m === value);

export class Settings {
	readonly #file: LockedFile<Own>;
	readonly #prefs: string;
	/** a scripted model (the proofs); the shared configuration is then not read */
	readonly #fixed: ModelChoice | null;
	/** the tier new Works start with until one is saved */
	readonly #start: PermissionMode;
	/** the scripted tour, once started: a factory for its model (the demo script after the turns a Work has used) */
	#demo: ((skip: number) => ModelChoice) | null = null;

	constructor(home: string, fixed: ModelChoice | null, mode: PermissionMode) {
		this.#file = new LockedFile(join(home, "desktop.json"));
		this.#prefs = preferencesPath(home); // the terminal's remembered choices (preferences.json): one file, both apps
		usePreferences(this.#prefs);
		this.#fixed = fixed;
		this.#start = mode;
	}

	/** The tier of one Work, else the one new Works start with: read by the policy on every decision, from the file, so a tier set in
	 *  another host (the app and kiso web over one home) applies to the next action here. */
	tierOf(sessionId?: string): PermissionMode {
		const { tiers, mode } = this.#read();
		const own = sessionId === undefined ? undefined : tiers?.[sessionId];
		return isTier(own) ? own : isTier(mode) ? mode : this.#start;
	}

	/** Folders the person picked, newest first; and one more picked now. */
	recents(): readonly string[] {
		return this.#read().recent ?? [];
	}

	addRecent(path: string): void {
		this.write((own) => ({ recent: [path, ...(own.recent ?? []).filter((p) => p !== path)].slice(0, MAX_RECENT) }));
	}

	/** Told when a model exists now (the tour started, or one was saved): the host rebuilds the Works opened without one, before the reply, so a line sent on it reaches the model. */
	onModel: () => Promise<unknown> = async () => {};

	/** Start the scripted tour: no key, the terminal's own demo script, for Works opened from now on. */
	async startDemo(): Promise<void> {
		const { createFauxProvider } = await import("@vincemakes/kiso-evals");
		this.#demo = (skip) => ({ kind: "adapter", adapter: createFauxProvider(demoScript().slice(skip)), model: "demo", route: "adapter" });
		await this.onModel();
	}

	#read(): Own {
		return this.#file.read();
	}

	/** Change `desktop.json` (the folder memory lives there too): what changes is worked out from the settings as they are when they are
	 *  saved, never from an earlier read, so another host's change is kept (locked-file.ts). */
	write(patch: Own | ((own: Own) => Own)): void {
		this.#file.change(typeof patch === "function" ? patch : () => patch);
	}

	/** What the person chose about the check for a newer release (kiso web's own, update-check.ts). */
	updateChoices(): { readonly enabled: () => boolean; readonly hidden: () => string | undefined } {
		return { enabled: () => this.#read().updateCheck !== false, hidden: () => this.#read().updateHidden };
	}

	setUpdateCheck(on: boolean): void {
		this.write({ updateCheck: on });
	}

	hideUpdate(version: string): void {
		this.write({ updateHidden: version });
	}

	lastFolder(): string | undefined {
		return this.#read().lastFolder;
	}

	#config(): KisoConfig {
		const merged = mergeConfigs(loadUserConfig(), null);
		applyEffortDeclarations(merged);
		return merged;
	}

	/** The profile in use: the Work's own pick, else the person's pick for new Works, if it still exists, else the configuration's own default. */
	#chosen(config: KisoConfig, session?: string): string | null {
		const models = config.models ?? {};
		const own = session === undefined ? undefined : this.#read().works?.[session]?.profile;
		if (own !== undefined && models[own] !== undefined) return own;
		const picked = this.#read().profile;
		if (picked !== undefined && models[picked] !== undefined) return picked;
		return config.model !== undefined && models[config.model] !== undefined ? config.model : null;
	}

	/** The model a Work opened now runs on; throws, in words, when none can. */
	model(ctx?: { readonly sessionId: string; readonly sessionsDir: string }): ModelChoice {
		if (this.#fixed !== null) return this.#fixed;
		if (this.#demo !== null) return this.#demo(ctx === undefined ? 0 : fauxSkip(ctx.sessionsDir, ctx.sessionId));
		const config = this.#config();
		const name = this.#chosen(config, ctx?.sessionId);
		if (name === null) throw new Error("no model is configured: add a profile to ~/.kiso/config.json (see the terminal's docs) and choose it in Settings");
		const profile = config.models![name]!;
		const auth = authForProfile(name, profile);
		const effort = startingEffort(profile, this.#effortOf(name, ctx?.sessionId));
		return {
			kind: "profile",
			name,
			profile,
			auth: auth.type === "oauth" ? { type: "oauth", providerId: auth.providerId } : { type: "api-key", apiKey: auth.apiKey },
			contextWindow: contextWindowOf(profile, config) ?? undefined,
			...(effort !== null ? { reasoning: { thinking: "default", effort } as NonNullable<Extract<ModelChoice, { kind: "profile" }>["reasoning"]> } : {}),
		};
	}

	/** The effort a Work asked for (when it is one of the profile's levels), else the terminal's remembered one for the profile. */
	#effortOf(name: string, session?: string): string | undefined {
		const own = session === undefined ? undefined : this.#read().works?.[session]?.effort;
		if (own === undefined) usePreferences(this.#prefs); // read again: a choice the terminal made since counts
		return own ?? preferences().effort?.[name];
	}

	/** A Work's own model choice (to put back when its rebuild is refused). */
	workOf(session: string): Work | undefined {
		return this.#read().works?.[session];
	}

	/** A fork starts with its parent's own tier, model and effort, and remembers where it came from. */
	forked(parent: string, child: string, fork: Fork): void {
		this.started(parent, child);
		this.write((own) => ({ forks: { ...own.forks, [child]: fork } }));
	}

	/** ADR-0062: a Work another started (or forked) takes its starter's tier, model and effort. */
	started(parent: string, child: string): void {
		this.write((own) => {
			const tier = own.tiers?.[parent];
			const work = own.works?.[parent];
			return { ...(tier !== undefined ? { tiers: { ...own.tiers, [child]: tier } } : {}), ...(work !== undefined ? { works: { ...own.works, [child]: work } } : {}) };
		});
	}

	forkOf(session: string): Fork | undefined {
		return this.#read().forks?.[session];
	}

	/** Pin, archive or mark unread a Work (a pin goes first), or take it off. */
	mark(session: string, list: "pins" | "archived" | "unread", on: boolean): void {
		this.write((own) => ({ [list]: [...(on ? [session] : []), ...(own[list] ?? []).filter((id) => id !== session)] }));
	}

	/** A Work's pull request, or none. */
	setPr(session: string, pr: Pr | null): void {
		this.write((own) => ({ prs: without(own.prs, session, pr ?? undefined) }));
	}

	/** A pull request the Work was linked to or opened from the rail: it is the Work's latest and joins its list. */
	linkPr(session: string, pr: Pr): void {
		this.write((own) => ({ prs: { ...own.prs, [session]: pr }, prLinks: { ...own.prLinks, [session]: [pr, ...(own.prLinks?.[session] ?? []).filter((p) => p.url !== pr.url)].slice(0, 20) } }));
	}

	/** Unlink: the latest link goes, from the list too; a pull request the log printed stays in the rail. */
	unlinkPr(session: string): void {
		this.write((own) => {
			const url = own.prs?.[session]?.url;
			return { prs: without(own.prs, session), ...(url === undefined ? {} : { prLinks: { ...own.prLinks, [session]: (own.prLinks?.[session] ?? []).filter((p) => p.url !== url) } }) };
		});
	}

	prLinksOf(session: string): readonly Pr[] {
		return this.#read().prLinks?.[session] ?? [];
	}

	/** What the sidebar shows of a Work beyond its log: the fork's parent, its pin's place, whether it is archived or unread, its PR. */
	marksOf(session: string): { readonly parent?: string; readonly pinned?: number; readonly archived?: true; readonly unread?: true; readonly pr?: Pr } {
		const own = this.#read();
		const parent = own.forks?.[session]?.parent;
		const pinned = own.pins?.indexOf(session) ?? -1;
		const pr = own.prs?.[session];
		return { ...(parent !== undefined ? { parent } : {}), ...(pinned >= 0 ? { pinned } : {}), ...(own.archived?.includes(session) ? { archived: true as const } : {}), ...(own.unread?.includes(session) ? { unread: true as const } : {}), ...(pr !== undefined ? { pr } : {}) };
	}

	/** A deleted Work leaves nothing here; a fork's record of it stays (its notice still names the parent). */
	forget(session: string): void {
		const rest = (list: readonly string[] | undefined): readonly string[] => (list ?? []).filter((id) => id !== session);
		this.write((own) => ({ tiers: without(own.tiers, session), works: without(own.works, session), forks: without(own.forks, session), pins: rest(own.pins), archived: rest(own.archived), unread: rest(own.unread), prs: without(own.prs, session), prLinks: without(own.prLinks, session) }));
	}

	/** A deleted Work's tombstone: its id is never opened again in that folder (kept across restarts, the latest 2,000). */
	bury(key: string, session: string): void {
		const id = `${key}/${session}`, at = Date.now();
		this.write((own) => {
			const deleted = [id, ...(own.deleted ?? []).filter((d) => d !== id)].slice(0, 2000), kept = new Set(deleted);
			return { deleted, buriedAt: { ...Object.fromEntries(Object.entries(own.buriedAt ?? {}).filter(([d]) => kept.has(d))), [id]: at } };
		});
	}

	/** For the startup sweep: the ids deleted in one folder, and whether anything here still names a Work (what `forget` drops). */
	buriedIn = (key: string, own = this.#read()): { session: string; at?: number }[] => (own.deleted ?? []).filter((d) => d.startsWith(`${key}/`)).map((d) => ({ session: d.slice(key.length + 1), ...(own.buriedAt?.[d] !== undefined ? { at: own.buriedAt[d] } : {}) }));
	remembers = (session: string, own = this.#read()): boolean => [own.tiers, own.works, own.forks, own.prs, own.prLinks].some((m) => m !== undefined && session in m) || [own.pins, own.archived, own.unread].some((l) => l?.includes(session) === true);

	buried(key: string, session: string): boolean {
		return this.#read().deleted?.includes(`${key}/${session}`) ?? false;
	}

	restoreWork(session: string, work: Work | undefined): void {
		this.write((own) => ({ works: without(own.works, session, work) }));
	}

	/** The names of the environment variables that hold a key: no shell child may inherit them. */
	secretEnvNames(): readonly string[] {
		const config = this.#config();
		return [...Object.values(config.models ?? {}), ...(config.webSearch !== undefined ? [config.webSearch] : [])].flatMap((p) => ("apiKeyEnv" in p && p.apiKeyEnv !== undefined ? [p.apiKeyEnv] : []));
	}

	/** What the home screen should offer: nothing, a key for a profile, a profile to add, or the tour already on. */
	#setup(config: KisoConfig, name: string | null): SettingsReply["setup"] {
		if (this.#fixed !== null) return "ready";
		if (this.#demo !== null) return "demo";
		const models = config.models ?? {};
		if (Object.keys(models).length === 0) return "noprofile";
		return name !== null && profileAvailable(models[name]!, name) ? "ready" : "signin";
	}

	/** Store a key for a profile (the terminal's credential file); a sign-in ends the tour. */
	saveKey(profile: string, key: unknown): void {
		storeKey(this.#config().models?.[profile], key);
		this.#demo = null;
		this.write((own) => (own.profile === undefined ? { profile } : {}));
	}

	/** Add a profile (tested first), change its key or remove it (model-setup.ts); a saved one is the default when none was chosen and ends the tour. */
	async models(op: ModelOp, probe?: Parameters<typeof runModelOp>[1]): Promise<ModelOpReply> {
		const done = await runModelOp(op, probe);
		// a removed profile left as the pick is passed over (#chosen reads only profiles that exist)
		if (done.saved && op["op"] !== "remove") {
			this.#demo = null;
			this.write((own) => (own.profile === undefined ? { profile: done.name } : {}));
			await this.onModel();
		}
		return { saved: done.saved, ...(done.test !== undefined ? { test: done.test } : {}), settings: this.snapshot() };
	}

	snapshot(session?: string): SettingsReply {
		const config = this.#config();
		const models = config.models ?? {};
		const name = this.#chosen(config, session);
		const profile: ModelProfile | undefined = name === null ? undefined : models[name];
		const levels = profile === undefined ? null : effortOptions(profile);
		return {
			profiles: Object.entries(models).map(([n, p]) => ({ name: n, same: Object.keys(models).filter((o) => isDeepStrictEqual(models[o], p)).sort((a, b) => a.length - b.length)[0]!, model: p.model, available: profileAvailable(p, n), images: readsImages(p), ...servedBy(p), signIn: signInOf(n, p) })),
			profile: name,
			effort: levels === null || name === null ? null : { ...levels, current: startingEffort(profile!, this.#effortOf(name, session)) },
			mode: this.tierOf(session),
			setup: this.#setup(config, name),
			modes: OFFERED_MODES.map((value) => ({ value, label: MODE_LABEL[value] })),
		};
	}

	/** Apply a patch; returns the Work whose model binding it changed (the host rebuilds that Work), else null. */
	apply(patch: SettingsPatch): string | null {
		const at = patch.compactAt;
		if (at === "auto" || at === "max" || (Number.isSafeInteger(at) && (at as number) > 0)) setPreference("compactAt", at as CompactAt); // every conversation's, the terminal's too
		const config = this.#config();
		const session = patch.session !== undefined && SAFE_SESSION.test(patch.session) ? patch.session : undefined;
		if (session !== undefined && (patch.profile !== undefined || patch.effort !== undefined)) {
			// one Work's model: its own profile and effort, the new-Work default untouched
			const was = this.workOf(session) ?? {};
			const profileName = patch.profile !== undefined && config.models?.[patch.profile] !== undefined ? patch.profile : (was.profile ?? this.#chosen(config, session) ?? undefined);
			const profile = profileName === undefined ? undefined : config.models?.[profileName];
			const effort = patch.effort !== undefined && profile !== undefined && effortOptions(profile)?.levels.includes(patch.effort) === true ? patch.effort : patch.profile !== undefined ? undefined : was.effort;
			const next: Work = { ...(profileName !== undefined ? { profile: profileName } : {}), ...(effort !== undefined ? { effort } : {}) };
			if (next.profile === was.profile && next.effort === was.effort) return null;
			this.write((own) => ({ works: { ...own.works, [session]: next } }));
			if (patch.effort !== undefined && effort === patch.effort && profileName !== undefined) rememberEffort(profileName, effort); // new Works start there, as the terminal's choice does
			return session;
		}
		if (patch.profile !== undefined && config.models?.[patch.profile] !== undefined) {
			this.write({ profile: patch.profile });
			// choosing a profile that can run ends the tour
			if (profileAvailable(config.models[patch.profile]!, patch.profile)) this.#demo = null;
		}
		const name = patch.profile ?? this.#chosen(config);
		const profile = name === null ? undefined : config.models?.[name];
		if (patch.effort !== undefined && name !== null && profile !== undefined && effortOptions(profile)?.levels.includes(patch.effort) === true) rememberEffort(name, patch.effort);
		if (isTier(patch.mode)) {
			const { mode, session: of } = patch;
			if (of === undefined) this.write({ mode });
			else if (SAFE_SESSION.test(of)) this.write((own) => ({ tiers: { ...own.tiers, [of]: mode } }));
		}
		return null;
	}
}

/** Where a profile's sign-in comes from, in words; the secret is never part of it. */
function signInOf(name: string, profile: ModelProfile): string {
	try {
		const auth = authForProfile(name, profile);
		if (auth.type === "oauth") return `Signed in with ${auth.providerId} (shared with the terminal)`;
		if (auth.source === "store") return "Signed in: a key stored by the terminal's login";
		if (auth.source === "env") return `Using the key in the environment variable ${profile.apiKeyEnv ?? ""}`;
		return "This endpoint needs no key";
	} catch (error) {
		return error instanceof Error ? error.message : String(error);
	}
}

