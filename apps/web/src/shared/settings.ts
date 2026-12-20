/** What `GET /desk/settings` answers and `POST /desk/settings` takes. No credential is ever in it: only where the sign-in comes from. */

export interface ProfileRow {
	readonly name: string;
	readonly same: string; // the shortest name among the profiles that are this one in all but their names (its own when there is no other)
	/** the model id the profile names */
	readonly model: string;
	readonly available: boolean;
	/** who serves it: what a forwarder says it forwards to, else a known provider's id, else its endpoint's host ("" when the profile states none) */
	readonly from: string;
	/** where its sign-in comes from, or what is missing, in words; never a secret */
	readonly signIn: string;
	/** the page may store a key for it (`POST /desk/login`); a sign-in through a browser is the terminal's */
	readonly takesKey: boolean;
	/** the model table says this model reads images (null: unknown, a picture is sent with a quiet line saying so; false: the table says it does not, the picture is held) */
	readonly images: boolean | null;
}

export interface SettingsReply {
	/** the profiles of the shared configuration (`~/.kiso/config.json`) */
	readonly profiles: readonly ProfileRow[];
	/** the profile new Works run on, or null when none resolves */
	readonly profile: string | null;
	/** the levels the profile's route accepts, the one it uses when none is sent, and the one new Works start at */
	readonly effort: { readonly levels: readonly string[]; readonly default: string | null; readonly current: string | null } | null;
	/** the permission tier: this Work's when a Work is asked about, else the one new Works start with; and the tiers on offer */
	readonly mode: string;
	/** ready: a profile can run; signin: profiles exist but the chosen one has no sign-in; noprofile: none configured; demo: the scripted tour is on */
	readonly setup: "ready" | "signin" | "noprofile" | "demo";
	readonly modes: readonly { readonly value: string; readonly label: string }[];
}

/** One folder row of a Work's Environment: where it came from decides what it grants (primary and added do; recent only records). */
export interface EnvFolder {
	readonly kind: "primary" | "added" | "recent";
	/** the full real path (what Copy path copies) and the home-shortened one the row shows */
	readonly path: string;
	readonly shown: string;
	/** the folder's own name and the home-shortened folder it is in, as the host's path module spells them (the page splits no path) */
	readonly name: string;
	readonly parent: string;
	readonly branch: string | null;
	/** `owner/repo` of its GitHub remote, when it has one */
	readonly github: string | null;
	readonly missing: boolean;
	/** a recent folder that may be added (not inside, or around, the primary or an added folder: those are refused as nested) */
	readonly addable?: boolean;
}
/** A repository this Work has a pull request in. */
export interface EnvRepo {
	readonly repo: string;
	readonly number: number;
	readonly url: string;
	/** the pull request's branch, once `gh` has said (asked in the background, as the state is) */
	readonly branch?: string;
}

/** What `GET /desk/env?key=` answers: where a Work runs. `mode` is the permission tier's value. */
export interface EnvReply {
	readonly folder: string;
	readonly path: string;
	/** the folder's full real path: the stream shows paths inside it relative to it */
	readonly root: string;
	readonly branch: string | null;
	readonly mode: string;
	/** when the Work asked about is a fork: what it was forked from, and when */
	readonly fork?: { readonly parent: string; readonly title: string; readonly at: number };
	/** ADR-0062: the Work that started this one, in this folder */
	readonly started?: { readonly parent: string; readonly folder: string };
	/** ADR-0062: the Work's inbox, oldest first: messages not read yet, `held` ones waiting for the person */
	readonly inbox?: readonly { readonly id: string; readonly from: string; readonly title: string; readonly text: string; readonly held: boolean }[];
	/** ADR-0062: the cards this Work's start_session calls drew, by call id */
	readonly cards?: Readonly<Record<string, { readonly state: "pending" | "started" | "dismissed" | "here"; readonly title: string; readonly at: number; readonly work?: string }>>;
	/** with a session: the Environment rows (primary, added, recent), its repositories, the doors the host can open, and whether the added list is damaged */
	readonly rows?: { readonly folders: readonly EnvFolder[]; readonly repos: readonly EnvRepo[]; readonly doors: readonly ("reveal" | "terminal")[]; readonly damaged: boolean };
}

/** `POST /desk/models` (this computer only): `{ op: "add", name, kind, model, baseUrl?, key?, replace?, anyway? }`, `{ op: "key", name, key,
 *  anyway? }` or `{ op: "remove", name }`. Add and key make one test request first and save only if it works, unless `anyway`. The key is
 *  sent once and never answered. The test's outcome: */
export type ModelTest =
	| { readonly outcome: "works"; readonly model: string; readonly latencyMs: number }
	| { readonly outcome: "key-refused" | "no-credit" | "model-not-found" | "failed"; readonly status?: number }
	| { readonly outcome: "unreachable"; readonly reason: "network" | "timeout" };
export interface ModelOpReply {
	readonly saved: boolean;
	readonly test?: ModelTest;
	readonly settings: SettingsReply;
}

export interface SettingsPatch {
	/** with `session`, that Work's profile (the host rebuilds it before its next run); without, the profile new Works run on */
	readonly profile?: string;
	/** with `session`, that Work's effort; without, the effort the profile starts at */
	readonly effort?: string;
	/** with `session`, that Work's tier; without, the tier new Works start with */
	readonly mode?: string;
	/** where every conversation's context is compacted: "auto", "max" or a number of tokens */
	readonly compactAt?: "auto" | "max" | number;
	readonly session?: string;
}

/** What `GET /desk/context?session=` answers: what a Work's requests always carry, in bytes (the page estimates tokens from them and
 *  says so), and where its context is compacted: the choice, and the runtime's numbers for this model (`assumed`: no window is stated). */
export interface ContextParts {
	readonly system: number;
	readonly instructions: number;
	readonly tools: { readonly count: number; readonly bytes: number };
	readonly compaction: { readonly at: "auto" | "max" | number; readonly trigger: number; readonly auto: number; readonly max: number; readonly min: number; readonly window: number; readonly assumed: boolean };
}
